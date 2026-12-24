import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  MessageAlert,
  PortalInfo,
  PortalViewerInfo,
  ShiftEndReason,
  StaffShift,
  StaffUser,
} from '../shared/types';
import type { AppStore } from './store';
import type { ZaloPcManager } from './zaloPcManager';
import type { ZaloPcWindowHost } from './zaloPcWindowHost';

export interface PortalServerOptions {
  store: AppStore;
  zaloPcManager: ZaloPcManager;
  windowHost: ZaloPcWindowHost;
  staticDir: string;
  /** Called when portal info (running/urls), viewers, shifts or alerts change. */
  onChanged: () => void;
  /** Called once when a pending alert crosses the miss threshold (admin notification). */
  onAlertMissed?: (alert: MessageAlert) => void;
}

export interface PortalShiftInfo {
  id: string;
  checkInAt: number;
}

export interface PortalAlertInfo {
  id: string;
  instanceId: string;
  instanceName: string;
  customerName: string;
  preview: string;
  receivedAt: number;
  lastMessageAt: number;
  deadlineAt: number;
  missedAt: number | null;
  status: 'pending' | 'missed';
  thresholdMs: number;
}

interface PortalInstanceInfo {
  id: string;
  name: string;
  running: boolean;
  lastError: string | null;
}

interface SessionRecord {
  userId: string;
  expiresAt: number;
}

interface PortalClient {
  ws: WebSocket;
  token: string;
  userId: string;
  instanceId: string | null;
}

interface CaptureStream {
  instanceId: string;
  timer: NodeJS.Timeout | null;
  stopped: boolean;
  inFlight: boolean;
  width: number;
  height: number;
}

const SESSION_COOKIE = 'zpc_portal_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const SESSION_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
const MAX_BODY_BYTES = 32 * 1024;
const FRAME_INTERVAL_MS = 140;
const FRAME_MAX_WIDTH = 1100;
const FRAME_QUALITY = 72;
const MAX_INPUT_TEXT_LENGTH = 4000;
const MISS_THRESHOLD_DEFAULT_MS = 15 * 60 * 1000;
const ALERT_TICK_INTERVAL_MS = 500;
const DUPLICATE_MESSAGE_WINDOW_MS = 2500;

function resolveMissThresholdMs(): number {
  const raw = process.env.ZPC_MISS_THRESHOLD_MS;
  if (raw) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 200 && parsed <= 24 * 60 * 60 * 1000) {
      return Math.trunc(parsed);
    }
  }
  return MISS_THRESHOLD_DEFAULT_MS;
}

function toPortalShift(shift: StaffShift | undefined): PortalShiftInfo | null {
  if (!shift) return null;
  return { id: shift.id, checkInAt: shift.checkInAt };
}

function toPortalAlert(alert: MessageAlert): PortalAlertInfo {
  return {
    id: alert.id,
    instanceId: alert.instanceId,
    instanceName: alert.instanceName,
    customerName: alert.customerName,
    preview: alert.preview,
    receivedAt: alert.receivedAt,
    lastMessageAt: alert.lastMessageAt,
    deadlineAt: alert.receivedAt + alert.thresholdMs,
    missedAt: alert.missedAt,
    status: alert.status === 'missed' ? 'missed' : 'pending',
    thresholdMs: alert.thresholdMs,
  };
}

const STATIC_FILES: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
  '/logo.png': { file: 'logo.png', type: 'image/png' },
  '/favicon.ico': { file: 'logo.png', type: 'image/png' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
};

const ALLOWED_INSTANCE_ID_RE = /^zp-[a-z0-9]+$/i;

function networkUrls(port: number): string[] {
  const urls: string[] = [];
  try {
    const interfaces = networkInterfaces();
    for (const entries of Object.values(interfaces)) {
      for (const entry of entries ?? []) {
        if (entry.family === 'IPv4' && !entry.internal) {
          urls.push(`http://${entry.address}:${port}`);
        }
      }
    }
  } catch {
    // Ignore network interface errors; localhost still works.
  }
  urls.push(`http://localhost:${port}`);
  return [...new Set(urls)];
}

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(value);
    } catch {
      result[key] = value;
    }
  }
  return result;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendJsonToSocket(ws: WebSocket, payload: unknown): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // Ignore send errors; close handler cleans up.
  }
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let rejected = false;
    req.on('data', (chunk: Buffer) => {
      if (rejected) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        rejected = true;
        reject(new Error('Dữ liệu gửi lên quá lớn'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (rejected) return;
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) {
          resolve({});
          return;
        }
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new Error('Dữ liệu không hợp lệ'));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new Error('Dữ liệu không hợp lệ'));
      }
    });
    req.on('error', () => reject(new Error('Không đọc được dữ liệu')));
  });
}

/**
 * LAN portal for Zalo PC. Staff users sign in with the accounts created in the
 * admin app and can only see/control Zalo PC instances assigned to them. Frames
 * come from the native window host helper (PrintWindow), input is forwarded via
 * PostMessage; no Zalo Web / Chromium remote debugging is involved.
 */
export class PortalServer {
  private server: ReturnType<typeof createServer> | null = null;
  private wss: WebSocketServer | null = null;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private alertTimer: NodeJS.Timeout | null = null;
  private info: PortalInfo;
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly clients = new Set<PortalClient>();
  private readonly streams = new Map<string, CaptureStream>();
  private readonly recentMessages = new Map<string, number>();
  private lastViewersJson = '';
  private stopping = false;

  constructor(private readonly options: PortalServerOptions) {
    this.info = { running: false, port: 8686, urls: [] };
  }

  public getInfo(): PortalInfo {
    return { ...this.info, urls: [...this.info.urls] };
  }

  public getViewers(): Record<string, PortalViewerInfo[]> {
    const result: Record<string, PortalViewerInfo[]> = {};
    const seen = new Map<string, Set<string>>();
    for (const client of this.clients) {
      if (!client.instanceId) continue;
      const user = this.options.store.getStaffUserById(client.userId);
      if (!user || !user.active) continue;
      if (!user.zaloPcInstanceIds.includes(client.instanceId)) continue;
      if (!this.options.store.getZaloPcInstanceById(client.instanceId)) continue;
      if (!this.isInstanceRunning(client.instanceId)) continue;
      let seenForInstance = seen.get(client.instanceId);
      if (!seenForInstance) {
        seenForInstance = new Set<string>();
        seen.set(client.instanceId, seenForInstance);
      }
      if (seenForInstance.has(user.id)) continue;
      seenForInstance.add(user.id);
      const list = result[client.instanceId] ?? [];
      list.push({
        instanceId: client.instanceId,
        userId: user.id,
        username: user.username,
        displayName: user.displayName || user.username,
      });
      result[client.instanceId] = list;
    }
    for (const list of Object.values(result)) {
      list.sort((a, b) => a.displayName.localeCompare(b.displayName));
    }
    return result;
  }

  public async start(port: number): Promise<void> {
    await this.stop();
    this.stopping = false;
    this.info = { running: false, port, urls: [] };

    const server = createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    const wss = new WebSocketServer({ noServer: true });
    this.server = server;
    this.wss = wss;

    server.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket as Duplex, head);
    });

    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => {
          server.removeListener('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.removeListener('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, '0.0.0.0');
      });
    } catch (error) {
      try {
        wss.close();
      } catch {
        // Ignore
      }
      try {
        server.close();
      } catch {
        // Ignore
      }
      if (this.server === server) this.server = null;
      if (this.wss === wss) this.wss = null;
      const message =
        error && typeof error === 'object' && 'code' in error && error.code === 'EADDRINUSE'
          ? `Cổng ${port} đang được ứng dụng khác sử dụng. Hãy chọn cổng khác.`
          : error instanceof Error
            ? error.message
            : String(error);
      this.info = { running: false, port, urls: [], error: message };
      this.options.onChanged();
      return;
    }

    this.info = { running: true, port, urls: networkUrls(port) };
    server.on('error', (error) => {
      if (this.server !== server) return;
      this.info = {
        ...this.info,
        running: false,
        urls: [],
        error: `Portal gặp lỗi: ${error.message}`,
      };
      this.options.onChanged();
    });

    this.cleanupTimer = setInterval(() => this.cleanupSessions(), SESSION_CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref?.();
    this.alertTimer = setInterval(() => this.tickAlerts(), ALERT_TICK_INTERVAL_MS);
    this.alertTimer.unref?.();
    this.options.onChanged();
  }

  public async stop(): Promise<void> {
    this.stopping = true;
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    if (this.alertTimer) {
      clearInterval(this.alertTimer);
      this.alertTimer = null;
    }
    for (const stream of [...this.streams.values()]) {
      this.stopStream(stream.instanceId);
    }
    for (const client of [...this.clients]) {
      try {
        client.ws.close(1001, 'Portal đang tắt');
      } catch {
        // Ignore
      }
      try {
        client.ws.terminate();
      } catch {
        // Ignore
      }
    }
    this.clients.clear();
    this.sessions.clear();

    // Staff cannot stay in a shift once the portal goes down. Any pending alert is considered
    // handled by the system (missed alerts stay visible until the admin acknowledges them).
    const endedShifts = this.options.store.endAllActiveShifts('portal-stopped');
    const resolvedPending = this.options.store.resolvePendingMessageAlerts(
      'portal-stopped',
      'Hệ thống',
    );
    this.recentMessages.clear();

    const wss = this.wss;
    this.wss = null;
    if (wss) {
      try {
        wss.clients.forEach((ws) => ws.terminate());
        wss.close();
      } catch {
        // Ignore
      }
    }

    const server = this.server;
    this.server = null;
    if (server) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1200);
        timer.unref?.();
        try {
          server.close(() => {
            clearTimeout(timer);
            resolve();
          });
          server.closeAllConnections?.();
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    }

    this.info = {
      running: false,
      port: this.info.port,
      urls: [],
    };
    this.stopping = false;
    this.updateViewers();
    if (endedShifts.length > 0 || resolvedPending.length > 0) {
      this.options.onChanged();
    }
  }

  public notifyStateChanged(): void {
    // Close pending alerts of instances that were stopped or deleted.
    this.reconcileAlertsWithInstances();

    // Close shifts/sessions of expired, locked or deleted staff even when they have no open
    // WebSocket connection (e.g. closed tab but session cookie still valid).
    const now = Date.now();
    for (const [token, session] of [...this.sessions.entries()]) {
      if (session.expiresAt <= now) {
        this.dropSession(token, 'session-expired');
        continue;
      }
      const sessionUser = this.options.store.getStaffUserById(session.userId);
      if (!sessionUser || !sessionUser.active) {
        this.dropSession(token, !sessionUser ? 'deleted' : 'deactivated');
      }
    }

    const invalidClients: PortalClient[] = [];
    for (const client of [...this.clients]) {
      const user = this.getValidUserForToken(client.token);
      if (!user) {
        invalidClients.push(client);
        continue;
      }
      if (client.instanceId) {
        const allowed =
          ALLOWED_INSTANCE_ID_RE.test(client.instanceId) &&
          user.zaloPcInstanceIds.includes(client.instanceId) &&
          Boolean(this.options.store.getZaloPcInstanceById(client.instanceId));
        if (!allowed) {
          client.instanceId = null;
          sendJsonToSocket(client.ws, {
            type: 'view-ended',
            message: 'Bạn không còn được phân công Zalo PC này.',
          });
        }
      }
      sendJsonToSocket(client.ws, {
        type: 'instances',
        instances: this.instancesForUser(user),
        alerts: this.unresolvedAlertsForUser(user),
      });
    }
    for (const client of invalidClients) {
      sendJsonToSocket(client.ws, {
        type: 'session-invalid',
        message: 'Phiên đăng nhập đã hết hạn hoặc tài khoản đã bị khóa.',
      });
      try {
        client.ws.close(4001, 'Phiên đăng nhập không còn hợp lệ');
      } catch {
        // Ignore
      }
      this.removeClient(client);
    }
    this.syncStreams();
    this.updateViewers();
  }

  // ---------------------------------------------------------------- HTTP

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const method = (req.method ?? 'GET').toUpperCase();
      const url = new URL(req.url ?? '/', 'http://localhost');
      const pathname = url.pathname;

      if (method === 'POST' && pathname === '/api/login') {
        await this.handleLogin(req, res);
        return;
      }
      if (method === 'POST' && pathname === '/api/logout') {
        this.handleLogout(req, res);
        return;
      }
      if (method === 'GET' && pathname === '/api/session') {
        const user = this.getUserFromRequest(req);
        if (!user) {
          sendJson(res, 401, { error: 'Chưa đăng nhập hoặc phiên đã hết hạn.' });
          return;
        }
        sendJson(res, 200, {
          user,
          instances: this.instancesForUser(user),
          shift: toPortalShift(this.options.store.getActiveShiftForUser(user.id)),
          alerts: this.unresolvedAlertsForUser(user),
        });
        return;
      }
      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: 'Không tìm thấy API.' });
        return;
      }
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, POST' });
        res.end('Method Not Allowed');
        return;
      }
      if (pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      const entry = STATIC_FILES[pathname];
      if (!entry) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      const filePath = join(this.options.staticDir, entry.file);
      let body: Buffer;
      try {
        body = await readFile(filePath);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Portal chưa được build. Hãy chạy lại npm run build.');
        return;
      }
      res.writeHead(200, {
        'Content-Type': entry.type,
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws: wss:; base-uri 'none'; frame-ancestors 'none'",
      });
      if (method === 'HEAD') res.end();
      else res.end(body);
    } catch (error) {
      try {
        sendJson(res, 500, { error: error instanceof Error ? error.message : 'Lỗi máy chủ portal.' });
      } catch {
        // Ignore
      }
    }
  }

  private async handleLogin(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : 'Dữ liệu không hợp lệ.' });
      return;
    }
    const username = typeof body.username === 'string' ? body.username : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!username.trim() || !password) {
      sendJson(res, 400, { error: 'Vui lòng nhập tên đăng nhập và mật khẩu.' });
      return;
    }
    const user = this.options.store.verifyStaffUser(username, password);
    if (!user) {
      sendJson(res, 401, { error: 'Sai tên đăng nhập hoặc mật khẩu, hoặc tài khoản đã bị khóa.' });
      return;
    }
    const token = randomBytes(32).toString('hex');
    this.sessions.set(token, { userId: user.id, expiresAt: Date.now() + SESSION_TTL_MS });
    const shift = this.options.store.startShift(user);
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(
        SESSION_TTL_MS / 1000,
      )}`,
    );
    sendJson(res, 200, {
      user,
      instances: this.instancesForUser(user),
      shift: toPortalShift(shift),
      alerts: this.unresolvedAlertsForUser(user),
    });
    this.options.onChanged();
  }

  private handleLogout(req: IncomingMessage, res: ServerResponse): void {
    const token = this.getSessionToken(req);
    let checkOutAt: number | null = null;
    let userId: string | null = null;
    if (token) {
      userId = this.sessions.get(token)?.userId ?? null;
      this.sessions.delete(token);
      for (const client of [...this.clients]) {
        if (client.token !== token) continue;
        try {
          client.ws.close(4001, 'Đã đăng xuất');
        } catch {
          // Ignore
        }
        this.removeClient(client);
      }
    }
    if (userId) {
      const ended = this.endShiftIfNoSessions(userId, 'logout');
      if (ended) {
        checkOutAt = ended.checkOutAt;
        this.options.onChanged();
      }
    }
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    sendJson(res, 200, { ok: true, checkOutAt });
  }

  // ---------------------------------------------------------------- auth helpers

  private getSessionToken(req: IncomingMessage): string | null {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE];
    return token && /^[a-f0-9]{64}$/.test(token) ? token : null;
  }

  private dropSession(token: string, reason: ShiftEndReason): StaffShift | null {
    const session = this.sessions.get(token);
    if (!session) return null;
    this.sessions.delete(token);
    return this.endShiftIfNoSessions(session.userId, reason);
  }

  /** Ends the user's open shift once no other active portal session of that user remains. */
  private endShiftIfNoSessions(userId: string, reason: ShiftEndReason): StaffShift | null {
    const now = Date.now();
    for (const session of this.sessions.values()) {
      if (session.userId === userId && session.expiresAt > now) return null;
    }
    const ended = this.options.store.endShiftForUser(userId, reason);
    if (ended) {
      this.options.onChanged();
    }
    return ended;
  }

  private getValidUserForToken(token: string): StaffUser | null {
    const session = this.sessions.get(token);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      this.dropSession(token, 'session-expired');
      return null;
    }
    const user = this.options.store.getStaffUserById(session.userId);
    if (!user || !user.active) {
      this.dropSession(token, !user ? 'deleted' : 'deactivated');
      return null;
    }
    return user;
  }

  private getUserFromRequest(req: IncomingMessage): StaffUser | null {
    const token = this.getSessionToken(req);
    if (!token) return null;
    return this.getValidUserForToken(token);
  }

  private cleanupSessions(): void {
    const now = Date.now();
    for (const [token, session] of [...this.sessions.entries()]) {
      if (session.expiresAt <= now) {
        this.dropSession(token, 'session-expired');
      }
    }
    for (const [key, timestamp] of [...this.recentMessages.entries()]) {
      if (now - timestamp > 60_000) this.recentMessages.delete(key);
    }
  }

  // ---------------------------------------------------------------- instances

  private instancesForUser(user: StaffUser): PortalInstanceInfo[] {
    const runtime = this.options.zaloPcManager.getState().runtime;
    const assigned = new Set(user.zaloPcInstanceIds);
    return this.options.store
      .getZaloPcInstances()
      .filter((instance) => assigned.has(instance.id))
      .map((instance) => {
        const rt = runtime[instance.id];
        return {
          id: instance.id,
          name: instance.name,
          running: rt?.running === true,
          lastError: rt?.running ? null : (rt?.lastError ?? null),
        };
      });
  }

  private canAccessInstance(user: StaffUser, instanceId: string): boolean {
    return (
      ALLOWED_INSTANCE_ID_RE.test(instanceId) &&
      user.zaloPcInstanceIds.includes(instanceId) &&
      Boolean(this.options.store.getZaloPcInstanceById(instanceId))
    );
  }

  // ---------------------------------------------------------------- WebSocket

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      const token = this.getSessionToken(req);
      const user = token ? this.getValidUserForToken(token) : null;
      const wss = this.wss;
      if (!token || !user || !wss) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        this.handleConnection(ws, token, user);
      });
    } catch {
      try {
        socket.destroy();
      } catch {
        // Ignore
      }
    }
  }

  private handleConnection(ws: WebSocket, token: string, user: StaffUser): void {
    const client: PortalClient = {
      ws,
      token,
      userId: user.id,
      instanceId: null,
    };
    this.clients.add(client);
    sendJsonToSocket(ws, {
      type: 'hello',
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
      },
      instances: this.instancesForUser(user),
      shift: toPortalShift(this.options.store.getActiveShiftForUser(user.id)),
      alerts: this.unresolvedAlertsForUser(user),
    });

    ws.on('message', (data) => {
      try {
        const raw = typeof data === 'string' ? data : data.toString('utf8');
        if (raw.length > 64 * 1024) return;
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        this.handleClientMessage(client, parsed as Record<string, unknown>);
      } catch {
        // Ignore malformed client messages.
      }
    });
    ws.on('close', () => this.removeClient(client));
    ws.on('error', () => this.removeClient(client));
  }

  private removeClient(client: PortalClient): void {
    if (!this.clients.delete(client)) return;
    if (client.instanceId) {
      // Stop streams with no remaining subscribers.
      this.syncStreams();
    }
    this.updateViewers();
  }

  private handleClientMessage(client: PortalClient, msg: Record<string, unknown>): void {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    const user = this.getValidUserForToken(client.token);
    if (!user) {
      sendJsonToSocket(client.ws, {
        type: 'session-invalid',
        message: 'Phiên đăng nhập đã hết hạn hoặc tài khoản đã bị khóa.',
      });
      try {
        client.ws.close(4001, 'Phiên đăng nhập không còn hợp lệ');
      } catch {
        // Ignore
      }
      this.removeClient(client);
      return;
    }

    const type = typeof msg.type === 'string' ? msg.type : '';
    if (type === 'ping') {
      sendJsonToSocket(client.ws, { type: 'pong' });
      return;
    }
    if (type === 'view') {
      const instanceId =
        typeof msg.instanceId === 'string' && msg.instanceId ? msg.instanceId : null;
      if (instanceId === null) {
        client.instanceId = null;
        sendJsonToSocket(client.ws, { type: 'view-ack', instanceId: null, ok: true });
        this.syncStreams();
        this.updateViewers();
        return;
      }
      if (!this.canAccessInstance(user, instanceId)) {
        sendJsonToSocket(client.ws, {
          type: 'view-error',
          message: 'Bạn không được phân công Zalo PC này.',
        });
        return;
      }
      const changed = client.instanceId !== instanceId;
      client.instanceId = instanceId;
      sendJsonToSocket(client.ws, { type: 'view-ack', instanceId, ok: true });
      sendJsonToSocket(client.ws, {
        type: 'instances',
        instances: this.instancesForUser(user),
        alerts: this.unresolvedAlertsForUser(user),
      });
      if (changed) {
        this.syncStreams();
        this.updateViewers();
      }
      return;
    }
    if (type === 'input') {
      if (!client.instanceId) return;
      if (!this.canAccessInstance(user, client.instanceId)) return;
      this.handleInput(client.instanceId, msg, user);
    }
  }

  private handleInput(
    instanceId: string,
    msg: Record<string, unknown>,
    user: StaffUser,
  ): void {
    const kind = typeof msg.kind === 'string' ? msg.kind : '';
    const stream = this.streams.get(instanceId);
    if (!stream || stream.width <= 0 || stream.height <= 0) return;
    const toPixel = (value: unknown, max: number): number => {
      const num = typeof value === 'number' && Number.isFinite(value) ? value : 0;
      const clamped = Math.max(0, Math.min(1, num));
      return Math.max(0, Math.min(max - 1, Math.floor(clamped * max)));
    };

    if (kind === 'mouse') {
      const action = typeof msg.action === 'string' ? msg.action : '';
      const px = toPixel(msg.x, stream.width);
      const py = toPixel(msg.y, stream.height);
      if (action === 'move') {
        this.options.windowHost.sendInput(instanceId, 'MOUSEMOVE', px, py);
        return;
      }
      if (action === 'down' || action === 'up') {
        const button =
          typeof msg.button === 'number' && Number.isInteger(msg.button)
            ? Math.max(0, Math.min(2, msg.button))
            : 0;
        this.options.windowHost.sendInput(
          instanceId,
          action === 'down' ? 'MOUSEDOWN' : 'MOUSEUP',
          button,
          px,
          py,
        );
      }
      return;
    }
    if (kind === 'wheel') {
      const rawDelta =
        typeof msg.delta === 'number' && Number.isFinite(msg.delta) ? msg.delta : 0;
      const delta = Math.max(-1200, Math.min(1200, Math.round(rawDelta)));
      if (delta === 0) return;
      const px = toPixel(msg.x, stream.width);
      const py = toPixel(msg.y, stream.height);
      this.options.windowHost.sendInput(instanceId, 'WHEEL', delta, px, py);
      return;
    }
    if (kind === 'key') {
      const action = typeof msg.action === 'string' ? msg.action : '';
      const vk =
        typeof msg.vk === 'number' && Number.isInteger(msg.vk) ? Math.trunc(msg.vk) : 0;
      if (vk <= 0 || vk > 255) return;
      if (action === 'down') {
        this.options.windowHost.sendInput(instanceId, 'KEYDOWN', vk);
        this.handleStaffReply(instanceId, user);
      } else if (action === 'up') {
        this.options.windowHost.sendInput(instanceId, 'KEYUP', vk);
      }
      return;
    }
    if (kind === 'text') {
      const text = typeof msg.text === 'string' ? msg.text : '';
      if (!text) return;
      const limited = text.slice(0, MAX_INPUT_TEXT_LENGTH);
      const encoded = Buffer.from(limited, 'utf8').toString('base64');
      this.options.windowHost.sendInput(instanceId, 'TEXT', encoded);
      this.handleStaffReply(instanceId, user);
    }
  }

  /** Typing or pressing a key for an instance counts as the staff member handling its alerts. */
  private handleStaffReply(instanceId: string, user: StaffUser): void {
    const resolved = this.options.store.resolveAlertsForInstance(
      instanceId,
      'staff-input',
      user.displayName || user.username,
      false,
    );
    if (resolved.length === 0) return;
    for (const alert of resolved) {
      this.broadcastAlertResolved(alert.id, 'staff-input', alert.resolvedBy);
    }
    this.options.onChanged();
  }

  // ---------------------------------------------------------------- customer message alerts

  private unresolvedAlertsForUser(user: StaffUser): PortalAlertInfo[] {
    const assigned = new Set(user.zaloPcInstanceIds);
    return this.options.store
      .getMessageAlerts()
      .filter((alert) => alert.status !== 'resolved' && assigned.has(alert.instanceId))
      .map(toPortalAlert);
  }

  private clientsForInstance(instanceId: string): PortalClient[] {
    const result: PortalClient[] = [];
    for (const client of this.clients) {
      const user = this.getValidUserForToken(client.token);
      if (!user || !user.zaloPcInstanceIds.includes(instanceId)) continue;
      result.push(client);
    }
    return result;
  }

  private broadcastAlertResolved(
    alertId: string,
    reason: MessageAlert['resolveReason'],
    resolvedBy: string | null,
  ): void {
    for (const client of this.clients) {
      sendJsonToSocket(client.ws, {
        type: 'alert-resolved',
        id: alertId,
        reason,
        resolvedBy,
      });
    }
  }

  private broadcastAlertUpdate(alert: MessageAlert): void {
    const payload = toPortalAlert(alert);
    for (const client of this.clientsForInstance(alert.instanceId)) {
      sendJsonToSocket(client.ws, { type: 'alert-update', alert: payload });
    }
  }

  /**
   * Called by the main process when the native helper detects a new customer notification from
   * a Zalo PC instance. Creates/updates an alert and notifies assigned staff through the portal.
   */
  public handleCustomerMessage(
    instanceId: string,
    customerNameRaw: string,
    previewRaw: string,
    receivedAt: number = Date.now(),
  ): void {
    if (!this.info.running) return;
    const instance = this.options.store.getZaloPcInstanceById(instanceId);
    if (!instance) return;
    const customerName = (customerNameRaw || '').trim().slice(0, 120) || 'Khách hàng';
    const preview = (previewRaw || '').trim().slice(0, 500);

    const signature = `${instanceId}\u0000${customerName.toLowerCase()}\u0000${preview}`;
    const now = Date.now();
    const lastSeen = this.recentMessages.get(signature);
    if (lastSeen !== undefined && now - lastSeen < DUPLICATE_MESSAGE_WINDOW_MS) return;
    this.recentMessages.set(signature, now);

    const assignedStaff = this.options.store
      .getStaffUsers()
      .filter((user) => user.active && user.zaloPcInstanceIds.includes(instanceId));
    if (assignedStaff.length === 0) return;
    const onShiftStaff = assignedStaff.filter((user) =>
      Boolean(this.options.store.getActiveShiftForUser(user.id)),
    );

    const result = this.options.store.upsertMessageAlert({
      instanceId,
      instanceName: instance.name,
      customerName,
      preview,
      receivedAt,
      thresholdMs: resolveMissThresholdMs(),
      assignedStaffNames: assignedStaff.map((user) => user.displayName || user.username),
      onShiftStaffNames: onShiftStaff.map((user) => user.displayName || user.username),
    });
    const payload = toPortalAlert(result.alert);
    for (const client of this.clientsForInstance(instanceId)) {
      sendJsonToSocket(client.ws, { type: 'new-message', alert: payload });
    }
    this.options.onChanged();
  }

  private tickAlerts(): void {
    const now = Date.now();
    const missed: MessageAlert[] = [];
    for (const alert of this.options.store.getMessageAlerts()) {
      if (alert.status !== 'pending') continue;
      if (now - alert.receivedAt < alert.thresholdMs) continue;
      const updated = this.options.store.markMessageAlertMissed(alert.id, now);
      if (!updated) continue;
      missed.push(updated);
      this.broadcastAlertUpdate(updated);
    }
    if (missed.length === 0) return;
    for (const alert of missed) {
      try {
        this.options.onAlertMissed?.(alert);
      } catch {
        // Notification failures must not break the alert loop.
      }
    }
    this.options.onChanged();
  }

  /** Pending alerts of stopped/deleted instances are closed; missed ones stay for the admin. */
  private reconcileAlertsWithInstances(): void {
    const resolved: MessageAlert[] = [];
    for (const alert of this.options.store.getMessageAlerts()) {
      if (alert.status !== 'pending') continue;
      const instance = this.options.store.getZaloPcInstanceById(alert.instanceId);
      if (!instance) {
        resolved.push(
          ...this.options.store.resolveAlertsForInstance(
            alert.instanceId,
            'instance-deleted',
            'Hệ thống',
            true,
          ),
        );
      } else if (!this.isInstanceRunning(alert.instanceId)) {
        resolved.push(
          ...this.options.store.resolveAlertsForInstance(
            alert.instanceId,
            'instance-stopped',
            'Hệ thống',
            true,
          ),
        );
      }
    }
    for (const alert of resolved) {
      this.broadcastAlertResolved(alert.id, alert.resolveReason, alert.resolvedBy);
    }
  }

  // ---------------------------------------------------------------- streams

  private subscribersFor(instanceId: string): PortalClient[] {
    const result: PortalClient[] = [];
    for (const client of this.clients) {
      if (client.instanceId === instanceId) result.push(client);
    }
    return result;
  }

  private isInstanceRunning(instanceId: string): boolean {
    const runtime = this.options.zaloPcManager.getState().runtime;
    return runtime[instanceId]?.running === true;
  }

  private syncStreams(): void {
    // Stop streams with no subscribers or stopped instances.
    for (const instanceId of [...this.streams.keys()]) {
      if (this.subscribersFor(instanceId).length === 0 || !this.isInstanceRunning(instanceId)) {
        this.stopStream(instanceId);
      }
    }
    if (this.stopping || !this.server) return;
    for (const client of this.clients) {
      if (!client.instanceId) continue;
      if (!this.isInstanceRunning(client.instanceId)) continue;
      this.ensureStream(client.instanceId);
    }
  }

  private ensureStream(instanceId: string): void {
    if (this.streams.has(instanceId) || this.stopping || !this.server) return;
    const stream: CaptureStream = {
      instanceId,
      timer: null,
      stopped: false,
      inFlight: false,
      width: 0,
      height: 0,
    };
    this.streams.set(instanceId, stream);
    this.scheduleTick(stream, 0);
  }

  private scheduleTick(stream: CaptureStream, delay: number): void {
    if (stream.stopped) return;
    if (stream.timer) clearTimeout(stream.timer);
    stream.timer = setTimeout(() => {
      stream.timer = null;
      this.tickStream(stream);
    }, Math.max(0, delay));
    stream.timer.unref?.();
  }

  private tickStream(stream: CaptureStream): void {
    if (stream.stopped) return;
    if (
      this.subscribersFor(stream.instanceId).length === 0 ||
      !this.isInstanceRunning(stream.instanceId)
    ) {
      this.stopStream(stream.instanceId);
      return;
    }
    if (stream.inFlight) return;
    stream.inFlight = true;
    const startedAt = Date.now();
    let settled = false;
    const fallback = setTimeout(() => {
      if (settled) return;
      settled = true;
      stream.inFlight = false;
      if (!stream.stopped) this.scheduleTick(stream, 250);
    }, 3000);
    fallback.unref?.();

    this.options.windowHost.requestFrame(
      stream.instanceId,
      FRAME_MAX_WIDTH,
      FRAME_QUALITY,
      (frame) => {
        if (settled) return;
        settled = true;
        clearTimeout(fallback);
        stream.inFlight = false;
        if (stream.stopped) return;
        if (!frame) {
          this.scheduleTick(stream, 400);
          return;
        }
        stream.width = frame.width;
        stream.height = frame.height;
        this.broadcastFrame(stream.instanceId, frame.data);
        const elapsed = Date.now() - startedAt;
        this.scheduleTick(stream, Math.max(20, FRAME_INTERVAL_MS - elapsed));
      },
    );
  }

  private stopStream(instanceId: string): void {
    const stream = this.streams.get(instanceId);
    if (!stream) return;
    stream.stopped = true;
    if (stream.timer) {
      clearTimeout(stream.timer);
      stream.timer = null;
    }
    this.streams.delete(instanceId);
  }

  private broadcastFrame(instanceId: string, jpeg: Buffer): void {
    for (const client of this.clients) {
      if (client.instanceId !== instanceId) continue;
      const ws = client.ws;
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (ws.bufferedAmount > 2 * 1024 * 1024) continue;
      try {
        ws.send(jpeg, { binary: true });
      } catch {
        // Ignore send errors; close handler cleans up.
      }
    }
  }

  private updateViewers(): void {
    const viewers = this.getViewers();
    const json = JSON.stringify(viewers);
    if (json === this.lastViewersJson) return;
    this.lastViewersJson = json;
    if (!this.stopping) {
      this.options.onChanged();
    }
  }
}

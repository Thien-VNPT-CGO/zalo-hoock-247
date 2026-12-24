import { app } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type {
  AppSettings,
  MessageAlert,
  MessageAlertResolveReason,
  MessageAlertStatus,
  ShiftEndReason,
  StaffShift,
  StaffUser,
  StaffUserInput,
  ZaloPcInstance,
  ZaloPcInstanceInput,
  ZaloPcProxyConfig,
  ZaloPcProxyProtocol,
} from '../shared/types';

interface StoredUser extends StaffUser {
  passwordHash: string;
  salt: string;
}

interface PersistedData {
  settings: AppSettings;
  users: StoredUser[];
  zaloPcInstances: ZaloPcInstance[];
  zaloPcSourcePath: string | null;
  staffShifts: StaffShift[];
  messageAlerts: MessageAlert[];
}

export interface UpsertMessageAlertInput {
  instanceId: string;
  instanceName: string;
  customerName: string;
  preview: string;
  receivedAt: number;
  thresholdMs: number;
  assignedStaffNames: string[];
  onShiftStaffNames: string[];
}

export interface UpsertMessageAlertResult {
  alert: MessageAlert;
  created: boolean;
  updated: boolean;
}

const MAX_STORED_SHIFTS = 800;
const MAX_RESOLVED_ALERTS = 250;

const SHIFT_END_REASONS: ShiftEndReason[] = [
  'logout',
  'session-expired',
  'deactivated',
  'deleted',
  'replaced',
  'portal-stopped',
  'disconnected',
];

const ALERT_RESOLVE_REASONS: MessageAlertResolveReason[] = [
  'staff-input',
  'admin',
  'instance-stopped',
  'instance-deleted',
  'portal-stopped',
];

const ALERT_STATUSES: MessageAlertStatus[] = ['pending', 'missed', 'resolved'];

function cloneShift(shift: StaffShift): StaffShift {
  return { ...shift };
}

function cloneAlert(alert: MessageAlert): MessageAlert {
  return {
    ...alert,
    assignedStaffNames: [...alert.assignedStaffNames],
    onShiftStaffNames: [...alert.onShiftStaffNames],
  };
}

function sanitizeStoredShifts(raw: unknown): StaffShift[] {
  if (!Array.isArray(raw)) return [];
  const result: StaffShift[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Partial<StaffShift>;
    if (
      typeof candidate.id !== 'string' ||
      typeof candidate.userId !== 'string' ||
      typeof candidate.checkInAt !== 'number' ||
      !Number.isFinite(candidate.checkInAt)
    ) {
      continue;
    }
    const checkOutAt =
      typeof candidate.checkOutAt === 'number' && Number.isFinite(candidate.checkOutAt)
        ? candidate.checkOutAt
        : null;
    const endReason =
      checkOutAt !== null &&
      typeof candidate.endReason === 'string' &&
      (SHIFT_END_REASONS as string[]).includes(candidate.endReason)
        ? (candidate.endReason as ShiftEndReason)
        : null;
    const username = typeof candidate.username === 'string' && candidate.username ? candidate.username : 'nhanvien';
    result.push({
      id: candidate.id,
      userId: candidate.userId,
      username,
      displayName:
        typeof candidate.displayName === 'string' && candidate.displayName
          ? candidate.displayName
          : username,
      checkInAt: candidate.checkInAt,
      checkOutAt,
      endReason,
    });
  }
  return result;
}

function sanitizeStoredAlerts(raw: unknown): MessageAlert[] {
  if (!Array.isArray(raw)) return [];
  const result: MessageAlert[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Partial<MessageAlert>;
    if (
      typeof candidate.id !== 'string' ||
      typeof candidate.instanceId !== 'string' ||
      typeof candidate.receivedAt !== 'number' ||
      !Number.isFinite(candidate.receivedAt)
    ) {
      continue;
    }
    const status =
      typeof candidate.status === 'string' && (ALERT_STATUSES as string[]).includes(candidate.status)
        ? (candidate.status as MessageAlertStatus)
        : 'pending';
    const thresholdMs =
      typeof candidate.thresholdMs === 'number' && Number.isFinite(candidate.thresholdMs) && candidate.thresholdMs > 0
        ? candidate.thresholdMs
        : 15 * 60 * 1000;
    const resolveReason =
      typeof candidate.resolveReason === 'string' &&
      (ALERT_RESOLVE_REASONS as string[]).includes(candidate.resolveReason)
        ? (candidate.resolveReason as MessageAlertResolveReason)
        : null;
    result.push({
      id: candidate.id,
      instanceId: candidate.instanceId,
      instanceName:
        typeof candidate.instanceName === 'string' && candidate.instanceName
          ? candidate.instanceName
          : candidate.instanceId,
      customerName:
        typeof candidate.customerName === 'string' && candidate.customerName.trim()
          ? candidate.customerName
          : 'Kh?ch h?ng',
      preview: typeof candidate.preview === 'string' ? candidate.preview : '',
      receivedAt: candidate.receivedAt,
      lastMessageAt:
        typeof candidate.lastMessageAt === 'number' && Number.isFinite(candidate.lastMessageAt)
          ? candidate.lastMessageAt
          : candidate.receivedAt,
      missedAt:
        typeof candidate.missedAt === 'number' && Number.isFinite(candidate.missedAt)
          ? candidate.missedAt
          : null,
      status,
      resolvedAt:
        typeof candidate.resolvedAt === 'number' && Number.isFinite(candidate.resolvedAt)
          ? candidate.resolvedAt
          : null,
      resolvedBy: typeof candidate.resolvedBy === 'string' ? candidate.resolvedBy : null,
      resolveReason,
      assignedStaffNames: Array.isArray(candidate.assignedStaffNames)
        ? candidate.assignedStaffNames.filter((name): name is string => typeof name === 'string')
        : [],
      onShiftStaffNames: Array.isArray(candidate.onShiftStaffNames)
        ? candidate.onShiftStaffNames.filter((name): name is string => typeof name === 'string')
        : [],
      thresholdMs,
    });
  }
  return result;
}

function cloneZaloPcInstance(instance: ZaloPcInstance): ZaloPcInstance {
  return { ...instance, proxy: { ...instance.proxy } };
}

function normalizeZaloPcProxy(raw: Partial<ZaloPcProxyConfig> | undefined): ZaloPcProxyConfig {
  const protocol: ZaloPcProxyProtocol = raw?.protocol === 'socks5' ? 'socks5' : 'http';
  const host = typeof raw?.host === 'string' ? raw.host.trim() : '';
  const rawPort = raw?.port;
  const parsedPort = typeof rawPort === 'number' ? rawPort : NaN;
  const port =
    Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : null;
  const username = typeof raw?.username === 'string' ? raw.username.trim() : '';
  const password = typeof raw?.password === 'string' ? raw.password : '';
  const enabled = Boolean(raw?.enabled);

  if (enabled) {
    if (!host) throw new Error('Vui lòng nhập địa chỉ proxy (host/IP)');
    if (/[\s/]/.test(host)) {
      throw new Error('Địa chỉ proxy chỉ gồm IP hoặc tên miền, không kèm http:// hay dấu /');
    }
    if (port === null) throw new Error('Cổng proxy phải là số nguyên từ 1 đến 65535');
    if (password && !username) throw new Error('Đã nhập mật khẩu proxy nhưng thiếu tài khoản');
  }

  return { enabled, protocol, host, port, username, password };
}

function sanitizeStoredZaloPcInstances(raw: unknown): ZaloPcInstance[] {
  if (!Array.isArray(raw)) return [];
  const result: ZaloPcInstance[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Partial<ZaloPcInstance>;
    if (
      typeof candidate.id !== 'string' ||
      typeof candidate.name !== 'string' ||
      typeof candidate.dataFolder !== 'string' ||
      !/^ZaloData_ZPC_[a-z0-9]+$/i.test(candidate.dataFolder)
    ) {
      continue;
    }
    try {
      result.push({
        id: candidate.id,
        name: candidate.name,
        dataFolder: candidate.dataFolder,
        proxy: normalizeZaloPcProxy(candidate.proxy),
        createdAt: typeof candidate.createdAt === 'number' ? candidate.createdAt : Date.now(),
      });
    } catch {
      // Ignore malformed persisted entries instead of blocking app startup.
    }
  }
  return result;
}

function sanitizeStoredUsers(
  raw: unknown,
  validInstanceIds: Set<string>,
): StoredUser[] {
  if (!Array.isArray(raw)) return [];
  const result: StoredUser[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Partial<StoredUser> & { accountIds?: unknown };
    if (
      typeof candidate.id !== 'string' ||
      typeof candidate.username !== 'string' ||
      typeof candidate.passwordHash !== 'string' ||
      typeof candidate.salt !== 'string'
    ) {
      continue;
    }
    // Legacy Zalo Web stores used `accountIds`; those ids never match Zalo PC ids
    // so they are filtered out, while the staff account itself is preserved.
    const rawIds = Array.isArray(candidate.zaloPcInstanceIds)
      ? candidate.zaloPcInstanceIds
      : Array.isArray(candidate.accountIds)
        ? candidate.accountIds
        : [];
    const zaloPcInstanceIds = [
      ...new Set(
        rawIds.filter(
          (id): id is string => typeof id === 'string' && validInstanceIds.has(id),
        ),
      ),
    ];
    result.push({
      id: candidate.id,
      username: candidate.username,
      displayName:
        typeof candidate.displayName === 'string' && candidate.displayName.trim()
          ? candidate.displayName
          : candidate.username,
      role: 'staff',
      active: candidate.active !== false,
      zaloPcInstanceIds,
      createdAt: typeof candidate.createdAt === 'number' ? candidate.createdAt : Date.now(),
      passwordHash: candidate.passwordHash,
      salt: candidate.salt,
    });
  }
  return result;
}

function hashPassword(password: string, salt: string): string {
  return scryptSync(password, salt, 64).toString('hex');
}

function sanitizeUser(user: StoredUser): StaffUser {
  const { passwordHash: _passwordHash, salt: _salt, ...rest } = user;
  return { ...rest, zaloPcInstanceIds: [...rest.zaloPcInstanceIds] };
}

const DEFAULT_SETTINGS: AppSettings = {
  minimizeToTray: true,
  portalEnabled: true,
  portalPort: 8686,
};

export class AppStore {
  private readonly filePath: string;
  private data: PersistedData;

  constructor() {
    const userData = app.getPath('userData');
    mkdirSync(userData, { recursive: true });
    this.filePath = join(userData, 'zalo-multi-chat-store.json');
    this.data = this.load();
  }

  public getDataPath(): string {
    return app.getPath('userData');
  }

  private load(): PersistedData {
    if (!existsSync(this.filePath)) {
      const initial: PersistedData = {
        settings: { ...DEFAULT_SETTINGS },
        users: [],
        zaloPcInstances: [],
        zaloPcSourcePath: null,
        staffShifts: [],
        messageAlerts: [],
      };
      this.saveData(initial);
      return initial;
    }

    try {
      const raw = readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<PersistedData> & {
        settings?: Partial<AppSettings>;
      };
      const zaloPcInstances = sanitizeStoredZaloPcInstances(parsed.zaloPcInstances);
      const validIds = new Set(zaloPcInstances.map((instance) => instance.id));
      const rawPort = parsed.settings?.portalPort;
      const portalPort =
        typeof rawPort === 'number' && Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535
          ? rawPort
          : DEFAULT_SETTINGS.portalPort;
      return {
        settings: {
          minimizeToTray:
            typeof parsed.settings?.minimizeToTray === 'boolean'
              ? parsed.settings.minimizeToTray
              : DEFAULT_SETTINGS.minimizeToTray,
          portalEnabled:
            typeof parsed.settings?.portalEnabled === 'boolean'
              ? parsed.settings.portalEnabled
              : DEFAULT_SETTINGS.portalEnabled,
          portalPort,
        },
        users: sanitizeStoredUsers(parsed.users, validIds),
        zaloPcInstances,
        zaloPcSourcePath:
          typeof parsed.zaloPcSourcePath === 'string' && parsed.zaloPcSourcePath.trim()
            ? parsed.zaloPcSourcePath
            : null,
        staffShifts: sanitizeStoredShifts(parsed.staffShifts),
        messageAlerts: sanitizeStoredAlerts(parsed.messageAlerts),
      };
    } catch {
      return {
        settings: { ...DEFAULT_SETTINGS },
        users: [],
        zaloPcInstances: [],
        zaloPcSourcePath: null,
        staffShifts: [],
        messageAlerts: [],
      };
    }
  }

  private saveData(data: PersistedData): void {
    const tempPath = `${this.filePath}.tmp`;
    writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf-8');
    renameSync(tempPath, this.filePath);
  }

  private pruneHistory(): void {
    const shifts = this.data.staffShifts;
    if (shifts.length > MAX_STORED_SHIFTS) {
      // Keep every active shift, drop the oldest closed ones.
      const active = shifts.filter((shift) => shift.checkOutAt === null);
      const closed = shifts
        .filter((shift) => shift.checkOutAt !== null)
        .sort((a, b) => b.checkInAt - a.checkInAt)
        .slice(0, Math.max(0, MAX_STORED_SHIFTS - active.length));
      const keep = new Set([...active, ...closed].map((shift) => shift.id));
      this.data.staffShifts = shifts.filter((shift) => keep.has(shift.id));
    }
    const alerts = this.data.messageAlerts;
    const resolved = alerts.filter((alert) => alert.status === 'resolved');
    if (resolved.length > MAX_RESOLVED_ALERTS) {
      const sorted = [...resolved].sort(
        (a, b) => (b.resolvedAt ?? b.receivedAt) - (a.resolvedAt ?? a.receivedAt),
      );
      const keepResolved = new Set(sorted.slice(0, MAX_RESOLVED_ALERTS).map((alert) => alert.id));
      this.data.messageAlerts = alerts.filter(
        (alert) => alert.status !== 'resolved' || keepResolved.has(alert.id),
      );
    }
  }

  private persist(): void {
    this.pruneHistory();
    this.saveData(this.data);
  }

  public getSettings(): AppSettings {
    return { ...this.data.settings };
  }

  public updateSettings(patch: Partial<AppSettings>): AppSettings {
    if (typeof patch.minimizeToTray === 'boolean') {
      this.data.settings.minimizeToTray = patch.minimizeToTray;
    }
    if (typeof patch.portalEnabled === 'boolean') {
      this.data.settings.portalEnabled = patch.portalEnabled;
    }
    if (typeof patch.portalPort === 'number') {
      const port = Math.trunc(patch.portalPort);
      if (Number.isInteger(port) && port >= 1024 && port <= 65535) {
        this.data.settings.portalPort = port;
      }
    }
    this.persist();
    return this.getSettings();
  }

  // ------------------------------------------------- Staff users

  public getStaffUsers(): StaffUser[] {
    return this.data.users.map(sanitizeUser);
  }

  public getStaffUserById(id: string): StaffUser | undefined {
    const user = this.data.users.find((item) => item.id === id);
    return user ? sanitizeUser(user) : undefined;
  }

  private normalizeZaloPcIds(instanceIds: string[]): string[] {
    const existing = new Set(this.data.zaloPcInstances.map((instance) => instance.id));
    const unique = new Set<string>();
    for (const id of instanceIds) {
      if (typeof id === 'string' && existing.has(id)) unique.add(id);
    }
    return [...unique];
  }

  private normalizeUsername(raw: string): string {
    const username = raw.trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
      throw new Error('Tên đăng nhập phải dài 3–32 ký tự, chỉ gồm chữ thường, số và dấu . _ -');
    }
    return username;
  }

  public addStaffUser(input: StaffUserInput): StaffUser {
    const username = this.normalizeUsername(input.username);
    if (this.data.users.some((user) => user.username.toLowerCase() === username)) {
      throw new Error('Tên đăng nhập đã tồn tại');
    }
    const password = input.password ?? '';
    if (password.length < 6) {
      throw new Error('Mật khẩu phải có ít nhất 6 ký tự');
    }
    const salt = randomBytes(16).toString('hex');
    const user: StoredUser = {
      id: `u-${randomUUID().slice(0, 8)}`,
      username,
      displayName: input.displayName.trim() || username,
      role: 'staff',
      active: input.active !== false,
      zaloPcInstanceIds: this.normalizeZaloPcIds(input.zaloPcInstanceIds ?? []),
      createdAt: Date.now(),
      salt,
      passwordHash: hashPassword(password, salt),
    };
    this.data.users.push(user);
    this.persist();
    return sanitizeUser(user);
  }

  public updateStaffUser(id: string, input: Partial<StaffUserInput>): StaffUser | null {
    const user = this.data.users.find((item) => item.id === id);
    if (!user) return null;

    if (typeof input.username === 'string') {
      const username = this.normalizeUsername(input.username);
      if (
        this.data.users.some(
          (item) => item.id !== id && item.username.toLowerCase() === username,
        )
      ) {
        throw new Error('Tên đăng nhập đã tồn tại');
      }
      user.username = username;
    }
    if (typeof input.displayName === 'string') {
      user.displayName = input.displayName.trim() || user.username;
    }
    if (typeof input.active === 'boolean') {
      user.active = input.active;
    }
    if (Array.isArray(input.zaloPcInstanceIds)) {
      user.zaloPcInstanceIds = this.normalizeZaloPcIds(input.zaloPcInstanceIds);
    }
    if (typeof input.password === 'string' && input.password.length > 0) {
      if (input.password.length < 6) {
        throw new Error('Mật khẩu phải có ít nhất 6 ký tự');
      }
      user.salt = randomBytes(16).toString('hex');
      user.passwordHash = hashPassword(input.password, user.salt);
    }
    this.persist();
    return sanitizeUser(user);
  }

  public deleteStaffUser(id: string): boolean {
    const idx = this.data.users.findIndex((item) => item.id === id);
    if (idx === -1) return false;
    this.data.users.splice(idx, 1);
    this.persist();
    return true;
  }

  public verifyStaffUser(username: string, password: string): StaffUser | null {
    const normalized = username.trim().toLowerCase();
    const user = this.data.users.find(
      (item) => item.username.toLowerCase() === normalized,
    );
    if (!user) {
      // Keep roughly similar work on unknown usernames.
      scryptSync(password, 'zalo-multi-chat-dummy-salt', 64);
      return null;
    }
    const expected = Buffer.from(user.passwordHash, 'hex');
    const candidate = scryptSync(password, user.salt, 64);
    if (expected.length !== candidate.length || !timingSafeEqual(expected, candidate)) {
      return null;
    }
    if (!user.active) return null;
    return sanitizeUser(user);
  }

  // ------------------------------------------------- Staff shifts

  public getStaffShifts(): StaffShift[] {
    return [...this.data.staffShifts]
      .sort((a, b) => b.checkInAt - a.checkInAt)
      .map(cloneShift);
  }

  public getActiveShiftForUser(userId: string): StaffShift | undefined {
    const shift = this.data.staffShifts.find(
      (item) => item.userId === userId && item.checkOutAt === null,
    );
    return shift ? cloneShift(shift) : undefined;
  }

  public getActiveStaffShifts(): StaffShift[] {
    return this.data.staffShifts
      .filter((item) => item.checkOutAt === null)
      .map(cloneShift);
  }

  /** Starts a shift for the user; reuses the open shift when the user signs in on multiple devices. */
  public startShift(user: StaffUser): StaffShift {
    const existing = this.getActiveShiftForUser(user.id);
    if (existing) return existing;
    const shift: StaffShift = {
      id: `sh-${randomUUID().slice(0, 8)}`,
      userId: user.id,
      username: user.username,
      displayName: user.displayName || user.username,
      checkInAt: Date.now(),
      checkOutAt: null,
      endReason: null,
    };
    this.data.staffShifts.push(shift);
    this.persist();
    return cloneShift(shift);
  }

  public endShiftForUser(userId: string, reason: ShiftEndReason): StaffShift | null {
    const shift = this.data.staffShifts.find(
      (item) => item.userId === userId && item.checkOutAt === null,
    );
    if (!shift) return null;
    shift.checkOutAt = Date.now();
    shift.endReason = reason;
    this.persist();
    return cloneShift(shift);
  }

  public endAllActiveShifts(reason: ShiftEndReason): StaffShift[] {
    const ended: StaffShift[] = [];
    const now = Date.now();
    for (const shift of this.data.staffShifts) {
      if (shift.checkOutAt !== null) continue;
      shift.checkOutAt = now;
      shift.endReason = reason;
      ended.push(cloneShift(shift));
    }
    if (ended.length > 0) this.persist();
    return ended;
  }

  // ------------------------------------------------- Message alerts (miss > threshold)

  public getMessageAlerts(): MessageAlert[] {
    return [...this.data.messageAlerts]
      .sort((a, b) => b.receivedAt - a.receivedAt)
      .map(cloneAlert);
  }

  /**
   * Creates a pending alert for a customer message, or updates the still-unresolved alert of the
   * same customer on the same instance (keeping the original receivedAt / deadline).
   */
  public upsertMessageAlert(input: UpsertMessageAlertInput): UpsertMessageAlertResult {
    const instanceId = input.instanceId;
    const customerKey = input.customerName.trim().toLowerCase();
    const existing = this.data.messageAlerts.find(
      (alert) =>
        alert.instanceId === instanceId &&
        alert.status !== 'resolved' &&
        alert.customerName.trim().toLowerCase() === customerKey,
    );
    if (existing) {
      const nextPreview = input.preview.trim();
      const changedPreview = nextPreview.length > 0 && nextPreview !== existing.preview;
      existing.lastMessageAt = Math.max(existing.lastMessageAt, input.receivedAt);
      if (nextPreview) existing.preview = nextPreview;
      existing.instanceName = input.instanceName;
      existing.assignedStaffNames = [...input.assignedStaffNames];
      existing.onShiftStaffNames = [...input.onShiftStaffNames];
      this.persist();
      return { alert: cloneAlert(existing), created: false, updated: changedPreview };
    }
    const receivedAt = Number.isFinite(input.receivedAt) ? input.receivedAt : Date.now();
    const alert: MessageAlert = {
      id: `al-${randomUUID().slice(0, 8)}`,
      instanceId,
      instanceName: input.instanceName,
      customerName: input.customerName.trim() || 'Khách hàng',
      preview: input.preview.trim(),
      receivedAt,
      lastMessageAt: receivedAt,
      missedAt: null,
      status: 'pending',
      resolvedAt: null,
      resolvedBy: null,
      resolveReason: null,
      assignedStaffNames: [...input.assignedStaffNames],
      onShiftStaffNames: [...input.onShiftStaffNames],
      thresholdMs:
        Number.isFinite(input.thresholdMs) && input.thresholdMs > 0
          ? input.thresholdMs
          : 15 * 60 * 1000,
    };
    this.data.messageAlerts.push(alert);
    this.persist();
    return { alert: cloneAlert(alert), created: true, updated: false };
  }

  public markMessageAlertMissed(id: string, missedAt: number): MessageAlert | null {
    const alert = this.data.messageAlerts.find((item) => item.id === id);
    if (!alert || alert.status !== 'pending') return null;
    if (missedAt - alert.receivedAt < alert.thresholdMs) return null;
    alert.status = 'missed';
    alert.missedAt = missedAt;
    this.persist();
    return cloneAlert(alert);
  }

  public resolveMessageAlert(
    id: string,
    resolvedBy: string | null,
    reason: MessageAlertResolveReason,
  ): MessageAlert | null {
    const alert = this.data.messageAlerts.find((item) => item.id === id);
    if (!alert || alert.status === 'resolved') return null;
    alert.status = 'resolved';
    alert.resolvedAt = Date.now();
    alert.resolvedBy = resolvedBy;
    alert.resolveReason = reason;
    this.persist();
    return cloneAlert(alert);
  }

  /** Resolves unresolved alerts of an instance; pendingOnly keeps missed alerts for the admin. */
  public resolveAlertsForInstance(
    instanceId: string,
    reason: MessageAlertResolveReason,
    resolvedBy: string | null,
    pendingOnly: boolean,
  ): MessageAlert[] {
    const resolved: MessageAlert[] = [];
    const now = Date.now();
    for (const alert of this.data.messageAlerts) {
      if (alert.instanceId !== instanceId || alert.status === 'resolved') continue;
      if (pendingOnly && alert.status !== 'pending') continue;
      alert.status = 'resolved';
      alert.resolvedAt = now;
      alert.resolvedBy = resolvedBy;
      alert.resolveReason = reason;
      resolved.push(cloneAlert(alert));
    }
    if (resolved.length > 0) this.persist();
    return resolved;
  }

  public resolvePendingMessageAlerts(
    reason: MessageAlertResolveReason,
    resolvedBy: string | null,
  ): MessageAlert[] {
    const resolved: MessageAlert[] = [];
    const now = Date.now();
    for (const alert of this.data.messageAlerts) {
      if (alert.status !== 'pending') continue;
      alert.status = 'resolved';
      alert.resolvedAt = now;
      alert.resolvedBy = resolvedBy;
      alert.resolveReason = reason;
      resolved.push(cloneAlert(alert));
    }
    if (resolved.length > 0) this.persist();
    return resolved;
  }

  public resolveAllUnresolvedAlerts(
    resolvedBy: string | null,
    reason: MessageAlertResolveReason,
  ): MessageAlert[] {
    const resolved: MessageAlert[] = [];
    const now = Date.now();
    for (const alert of this.data.messageAlerts) {
      if (alert.status === 'resolved') continue;
      alert.status = 'resolved';
      alert.resolvedAt = now;
      alert.resolvedBy = resolvedBy;
      alert.resolveReason = reason;
      resolved.push(cloneAlert(alert));
    }
    if (resolved.length > 0) this.persist();
    return resolved;
  }

  // ------------------------------------------------- Zalo PC instances

  public getZaloPcInstances(): ZaloPcInstance[] {
    return this.data.zaloPcInstances.map(cloneZaloPcInstance);
  }

  public getZaloPcInstanceById(id: string): ZaloPcInstance | undefined {
    const found = this.data.zaloPcInstances.find((item) => item.id === id);
    return found ? cloneZaloPcInstance(found) : undefined;
  }

  public addZaloPcInstance(input: ZaloPcInstanceInput): ZaloPcInstance {
    const proxy = normalizeZaloPcProxy(input.proxy);
    const name = (input.name ?? '').trim().slice(0, 60) || `Zalo PC ${this.data.zaloPcInstances.length + 1}`;
    const id = `zp-${randomUUID().slice(0, 8)}`;
    let dataFolder = '';
    do {
      dataFolder = `ZaloData_ZPC_${randomUUID().slice(0, 8)}`;
    } while (this.data.zaloPcInstances.some((item) => item.dataFolder === dataFolder));

    const instance: ZaloPcInstance = {
      id,
      name,
      dataFolder,
      proxy,
      createdAt: Date.now(),
    };
    this.data.zaloPcInstances.push(instance);
    this.persist();
    return cloneZaloPcInstance(instance);
  }

  public updateZaloPcInstance(
    id: string,
    input: Partial<ZaloPcInstanceInput>,
  ): ZaloPcInstance | null {
    const target = this.data.zaloPcInstances.find((item) => item.id === id);
    if (!target) return null;
    if (typeof input.name === 'string') {
      target.name = input.name.trim().slice(0, 60) || target.name;
    }
    if (input.proxy) {
      target.proxy = normalizeZaloPcProxy(input.proxy);
    }
    this.persist();
    return cloneZaloPcInstance(target);
  }

  public deleteZaloPcInstance(id: string): ZaloPcInstance | null {
    const idx = this.data.zaloPcInstances.findIndex((item) => item.id === id);
    if (idx === -1) return null;
    const [removed] = this.data.zaloPcInstances.splice(idx, 1);
    for (const user of this.data.users) {
      user.zaloPcInstanceIds = user.zaloPcInstanceIds.filter(
        (instanceId) => instanceId !== id,
      );
    }
    this.persist();
    return cloneZaloPcInstance(removed);
  }

  public getZaloPcSourcePath(): string | null {
    return this.data.zaloPcSourcePath;
  }

  public setZaloPcSourcePath(sourcePath: string | null): void {
    this.data.zaloPcSourcePath =
      typeof sourcePath === 'string' && sourcePath.trim() ? sourcePath.trim() : null;
    this.persist();
  }
}

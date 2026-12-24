import { createConnection, createServer, isIP, type Server, type Socket } from 'node:net';
import type { ZaloPcProxyConfig } from '../shared/types';

/**
 * Local, localhost-only proxy relay for one Zalo PC instance.
 *
 * Why this exists:
 *  - Zalo PC builds Chromium's `proxyRules` as `protocol://user:pass@host:port,direct://`.
 *    Chromium (Electron 36 / Zalo 26.12.10) does NOT accept credentials inside `proxyRules`
 *    and parses the rule as DIRECT, so any proxy with a username/password is silently bypassed.
 *  - To make authenticated proxies work without modifying Zalo further, we listen on
 *    127.0.0.1:<random>, tell Zalo that address as a plain (no-auth) HTTP proxy and relay every
 *    connection to the real upstream proxy, adding the `Proxy-Authorization` header (HTTP) or
 *    performing the RFC 1929 username/password handshake (SOCKS5).
 *
 * Security notes:
 *  - Listens on 127.0.0.1 only; upstream is fixed to the configured proxy.
 *  - Zalo still appends `,direct://` to the proxy rules itself, so if this relay dies or the
 *    upstream refuses a connection, Zalo may fall back to a direct connection.
 */

const HEAD_END = Buffer.from('\r\n\r\n', 'latin1');
const MAX_HEAD_BYTES = 64 * 1024;
const HANDSHAKE_TIMEOUT_MS = 15000;
const BAD_GATEWAY_RESPONSE =
  'HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n';

type WarningFn = (warning: string | null) => void;

interface TunnelResult {
  socket: Socket;
  leftover: Buffer;
}

class SocketReader {
  private chunks: Buffer[] = [];
  private buffered = 0;
  private waiter: (() => void) | null = null;
  private closedError: Error | null = null;
  private released = false;

  private readonly onData = (chunk: Buffer): void => {
    if (this.released) return;
    this.chunks.push(chunk);
    this.buffered += chunk.length;
    this.wake();
  };

  private readonly onClose = (): void => {
    if (this.released) return;
    if (!this.closedError) this.closedError = new Error('Kết nối đã đóng');
    this.wake();
  };

  private readonly onError = (error: Error): void => {
    if (this.released) return;
    if (!this.closedError) this.closedError = error;
    this.wake();
  };

  constructor(private readonly socket: Socket) {
    socket.on('data', this.onData);
    socket.on('close', this.onClose);
    socket.on('end', this.onClose);
    socket.on('error', this.onError);
  }

  private wake(): void {
    const waiter = this.waiter;
    this.waiter = null;
    waiter?.();
  }

  private waitForData(timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        reject(new Error('Hết thời gian chờ phản hồi'));
      }, timeoutMs);
      this.waiter = () => {
        clearTimeout(timer);
        if (this.buffered > 0) resolve();
        else reject(this.closedError ?? new Error('Kết nối đã đóng'));
      };
    });
  }

  private take(n: number): Buffer {
    const all = Buffer.concat(this.chunks, this.buffered);
    const out = Buffer.from(all.subarray(0, n));
    const remain = all.subarray(n);
    this.chunks = remain.length ? [remain] : [];
    this.buffered = remain.length;
    return out;
  }

  public async readExactly(n: number, timeoutMs = HANDSHAKE_TIMEOUT_MS): Promise<Buffer> {
    while (this.buffered < n) {
      if (this.closedError) throw this.closedError;
      await this.waitForData(timeoutMs);
    }
    return this.take(n);
  }

  public async readUntil(
    delimiter: Buffer,
    maxBytes: number,
    timeoutMs = HANDSHAKE_TIMEOUT_MS,
  ): Promise<Buffer> {
    while (true) {
      const joined = Buffer.concat(this.chunks, this.buffered);
      const index = joined.indexOf(delimiter);
      if (index !== -1) {
        const end = index + delimiter.length;
        const out = Buffer.from(joined.subarray(0, end));
        const remain = joined.subarray(end);
        this.chunks = remain.length ? [remain] : [];
        this.buffered = remain.length;
        return out;
      }
      if (this.buffered > maxBytes) throw new Error('Dữ liệu gửi tới quá lớn');
      if (this.closedError) throw this.closedError;
      await this.waitForData(timeoutMs);
    }
  }

  /** Stop consuming socket events and hand the remaining buffered bytes back. */
  public release(): { rest: Buffer } {
    if (this.released) return { rest: Buffer.alloc(0) };
    this.released = true;
    this.socket.pause();
    this.socket.removeListener('data', this.onData);
    this.socket.removeListener('close', this.onClose);
    this.socket.removeListener('end', this.onClose);
    this.socket.removeListener('error', this.onError);
    const rest = this.buffered ? Buffer.concat(this.chunks, this.buffered) : Buffer.alloc(0);
    this.chunks = [];
    this.buffered = 0;
    this.waiter = null;
    return { rest };
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || String(error);
  return String(error);
}

function parseHostPort(value: string): { host: string; port: number } {
  const lastColon = value.lastIndexOf(':');
  if (lastColon <= 0) throw new Error('Địa chỉ đích không hợp lệ');
  let host = value.slice(0, lastColon).trim();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  const port = Number(value.slice(lastColon + 1));
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Địa chỉ đích không hợp lệ');
  }
  return { host, port };
}

function formatHostPort(host: string, port: number): string {
  const safeHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${safeHost}:${port}`;
}

function basicAuthHeader(upstream: ZaloPcProxyConfig): string | null {
  if (!upstream.username) return null;
  const token = Buffer.from(`${upstream.username}:${upstream.password}`, 'utf8').toString('base64');
  return `Basic ${token}`;
}

function encodeSocksAddress(host: string): Buffer {
  if (isIP(host) === 4) {
    const parts = host.split('.').map((part) => Number(part) & 0xff);
    return Buffer.from([0x01, parts[0], parts[1], parts[2], parts[3]]);
  }
  const domain = Buffer.from(host, 'utf8');
  if (domain.length === 0 || domain.length > 255) {
    throw new Error('Địa chỉ đích quá dài cho SOCKS5');
  }
  return Buffer.concat([Buffer.from([0x03, domain.length]), domain]);
}

function socksReplyMessage(code: number): string {
  switch (code) {
    case 0x01:
      return 'Proxy SOCKS5 báo lỗi chung';
    case 0x02:
      return 'Proxy SOCKS5 từ chối kết nối (quy tắc cho phép)';
    case 0x03:
      return 'Proxy SOCKS5 báo mạng không khả dụng';
    case 0x04:
      return 'Proxy SOCKS5 báo host đích không kết nối được';
    case 0x05:
      return 'Proxy SOCKS5 báo kết nối bị từ chối';
    case 0x06:
      return 'Proxy SOCKS5 báo TTL hết hạn';
    case 0x07:
      return 'Proxy SOCKS5 không hỗ trợ lệnh CONNECT';
    case 0x08:
      return 'Proxy SOCKS5 không hỗ trợ loại địa chỉ đích';
    default:
      return `Proxy SOCKS5 từ chối kết nối (mã ${code})`;
  }
}

export class ZaloPcProxyRelay {
  private server: Server | null = null;
  private port: number | null = null;
  private readonly sockets = new Set<Socket>();
  private stopped = false;

  constructor(
    private readonly upstream: ZaloPcProxyConfig,
    private readonly onWarning: WarningFn,
  ) {}

  public getPort(): number | null {
    return this.port;
  }

  public async start(): Promise<number> {
    if (!this.upstream.host || !this.upstream.port) {
      throw new Error('Cấu hình proxy của instance không hợp lệ');
    }
    const server = createServer((client) => this.handleClient(client));
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const onError = (error: Error) => rejectPromise(error);
      server.once('error', onError);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', onError);
        resolvePromise();
      });
    }).catch((error) => {
      try {
        server.close();
      } catch {
        // Ignore.
      }
      throw error;
    });
    server.on('error', () => {});
    const address = server.address();
    if (!address || typeof address === 'string') {
      server.close();
      throw new Error('Không lấy được cổng cầu nối proxy nội bộ');
    }
    this.server = server;
    this.port = address.port;
    return this.port;
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    for (const socket of this.sockets) {
      socket.destroy();
    }
    this.sockets.clear();
    const server = this.server;
    this.server = null;
    this.port = null;
    if (server) {
      await new Promise<void>((resolvePromise) => {
        const timer = setTimeout(resolvePromise, 500);
        server.close(() => {
          clearTimeout(timer);
          resolvePromise();
        });
      });
    }
  }

  // ---------------------------------------------------------------- plumbing

  private track(socket: Socket): void {
    if (this.stopped) {
      socket.destroy();
      return;
    }
    this.sockets.add(socket);
    socket.once('close', () => {
      this.sockets.delete(socket);
    });
  }

  private reportWarning(message: string | null): void {
    if (this.stopped) return;
    this.onWarning(message);
  }

  private connectTcp(host: string, port: number, label: string): Promise<Socket> {
    return new Promise<Socket>((resolvePromise, rejectPromise) => {
      const socket = createConnection({ host, port });
      const timer = setTimeout(() => {
        socket.destroy();
        rejectPromise(new Error(`Hết thời gian kết nối ${label} ${host}:${port}`.trim()));
      }, HANDSHAKE_TIMEOUT_MS);
      const onError = (error: Error) => {
        clearTimeout(timer);
        socket.destroy();
        rejectPromise(new Error(`Không kết nối được ${label} ${host}:${port}: ${error.message}`));
      };
      socket.once('error', onError);
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.removeListener('error', onError);
        // Permanent no-op error listener; the socket is always either piped or destroyed explicitly.
        socket.on('error', () => {});
        resolvePromise(socket);
      });
    });
  }

  private handleClient(client: Socket): void {
    if (this.stopped) {
      client.destroy();
      return;
    }
    this.track(client);
    // Permanent no-op error listener (tunnels/crashes must not crash the app).
    client.on('error', () => {});
    void this.processClient(client).catch(() => {
      try {
        if (!client.destroyed) {
          client.end(BAD_GATEWAY_RESPONSE);
          const timer = setTimeout(() => client.destroy(), 1000);
          timer.unref?.();
        }
      } catch {
        // Ignore.
      }
    });
  }

  private pipeTunnel(client: Socket, upstream: Socket, clientLeftover: Buffer, upstreamLeftover: Buffer): void {
    if (client.destroyed || upstream.destroyed) {
      client.destroy();
      upstream.destroy();
      return;
    }
    if (upstreamLeftover.length) client.write(upstreamLeftover);
    if (clientLeftover.length) upstream.write(clientLeftover);
    client.once('close', () => upstream.destroy());
    upstream.once('close', () => client.destroy());
    client.pipe(upstream);
    upstream.pipe(client);
    client.resume();
  }

  private async processClient(client: Socket): Promise<void> {
    const reader = new SocketReader(client);
    let headBuf: Buffer;
    try {
      headBuf = await reader.readUntil(HEAD_END, MAX_HEAD_BYTES, 10000);
    } catch {
      reader.release();
      throw new Error('Yêu cầu proxy không hợp lệ');
    }
    const { rest } = reader.release();
    if (this.stopped) {
      client.destroy();
      return;
    }

    const headText = headBuf.toString('latin1');
    const headerEnd = headText.indexOf('\r\n\r\n');
    const lines = headText.slice(0, headerEnd).split('\r\n');
    const requestParts = (lines[0] ?? '').trim().split(/\s+/);
    const method = (requestParts[0] ?? '').toUpperCase();
    const target = requestParts[1] ?? '';
    const version = requestParts[2] || 'HTTP/1.1';
    if (!method || !target) throw new Error('Yêu cầu proxy không hợp lệ');

    if (method === 'CONNECT') {
      const { host, port } = parseHostPort(target);
      const tunnel = await this.openTunnel(host, port);
      this.track(tunnel.socket);
      if (this.stopped) {
        client.destroy();
        tunnel.socket.destroy();
        return;
      }
      client.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: ZaloPC-Manager-Relay\r\n\r\n');
      this.pipeTunnel(client, tunnel.socket, rest, tunnel.leftover);
      return;
    }

    // Plain HTTP request sent to us as an HTTP proxy (absolute-form request target).
    let url: URL;
    try {
      url = new URL(target);
    } catch {
      throw new Error('Địa chỉ HTTP không hợp lệ');
    }
    if (url.protocol !== 'http:') {
      throw new Error('Cầu nối chỉ hỗ trợ HTTP/HTTPS');
    }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const port = url.port ? Number(url.port) : 80;

    const forwardedHeaders: string[] = [];
    for (const line of lines.slice(1)) {
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      const name = line.slice(0, colon).trim().toLowerCase();
      if (
        name === 'proxy-authorization' ||
        name === 'proxy-connection' ||
        name === 'connection' ||
        name === 'keep-alive'
      ) {
        continue;
      }
      forwardedHeaders.push(line);
    }
    forwardedHeaders.push('Connection: close');

    if (this.upstream.protocol === 'socks5') {
      const tunnel = await this.openSocks5Tunnel(host, port);
      this.track(tunnel.socket);
      if (this.stopped) {
        client.destroy();
        tunnel.socket.destroy();
        return;
      }
      const requestLine = `${method} ${url.pathname}${url.search} ${version}`;
      const head = Buffer.from(`${requestLine}\r\n${forwardedHeaders.join('\r\n')}\r\n\r\n`, 'latin1');
      tunnel.socket.write(head);
      this.pipeTunnel(client, tunnel.socket, rest, tunnel.leftover);
      return;
    }

    const auth = basicAuthHeader(this.upstream);
    if (auth) forwardedHeaders.push(`Proxy-Authorization: ${auth}`);
    const requestLine = `${method} ${url.href} ${version}`;
    const head = Buffer.from(`${requestLine}\r\n${forwardedHeaders.join('\r\n')}\r\n\r\n`, 'latin1');

    let upstream: Socket;
    try {
      upstream = await this.connectTcp(this.upstream.host, this.upstream.port ?? 0, 'proxy');
    } catch (error) {
      const message = errorMessage(error);
      this.reportWarning(message);
      throw new Error(message);
    }
    this.track(upstream);
    if (this.stopped) {
      client.destroy();
      upstream.destroy();
      return;
    }
    this.reportWarning(null);
    upstream.write(head);
    this.pipeTunnel(client, upstream, rest, Buffer.alloc(0));
  }

  private async openTunnel(host: string, port: number): Promise<TunnelResult> {
    if (this.upstream.protocol === 'socks5') {
      return this.openSocks5Tunnel(host, port);
    }
    return this.openHttpConnectTunnel(host, port);
  }

  private async openHttpConnectTunnel(host: string, port: number): Promise<TunnelResult> {
    let socket: Socket;
    try {
      socket = await this.connectTcp(this.upstream.host, this.upstream.port ?? 0, 'proxy');
    } catch (error) {
      const message = errorMessage(error);
      this.reportWarning(message);
      throw new Error(message);
    }
    const reader = new SocketReader(socket);
    try {
      const target = formatHostPort(host, port);
      const lines = [`CONNECT ${target} HTTP/1.1`, `Host: ${target}`, 'Proxy-Connection: Keep-Alive'];
      const auth = basicAuthHeader(this.upstream);
      if (auth) lines.push(`Proxy-Authorization: ${auth}`);
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
      const head = await reader.readUntil(HEAD_END, MAX_HEAD_BYTES, HANDSHAKE_TIMEOUT_MS);
      const statusLine = head.toString('latin1').split('\r\n')[0] ?? '';
      const match = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/.exec(statusLine);
      const status = match ? Number(match[1]) : 0;
      const { rest } = reader.release();
      if (status === 200) {
        this.reportWarning(null);
        return { socket, leftover: rest };
      }
      socket.destroy();
      const message =
        status === 407
          ? 'Proxy từ chối xác thực (407) — kiểm tra tài khoản/mật khẩu proxy'
          : `Proxy từ chối kết nối CONNECT (mã ${status || 'không rõ'})`;
      this.reportWarning(message);
      throw new Error(message);
    } catch (error) {
      reader.release();
      socket.destroy();
      const message = errorMessage(error);
      if (!message.includes('Proxy từ chối')) this.reportWarning(message);
      throw error;
    }
  }

  private async openSocks5Tunnel(host: string, port: number): Promise<TunnelResult> {
    let socket: Socket;
    try {
      socket = await this.connectTcp(this.upstream.host, this.upstream.port ?? 0, 'proxy SOCKS5');
    } catch (error) {
      const message = errorMessage(error);
      this.reportWarning(message);
      throw new Error(message);
    }
    const reader = new SocketReader(socket);
    try {
      const username = this.upstream.username;
      const password = this.upstream.password;
      const methods = username ? [0x00, 0x02] : [0x00];
      socket.write(Buffer.from([0x05, methods.length, ...methods]));
      const greeting = await reader.readExactly(2, HANDSHAKE_TIMEOUT_MS);
      if (greeting[0] !== 0x05) throw new Error('Phản hồi SOCKS5 không hợp lệ');
      const chosen = greeting[1];
      if (chosen === 0x02) {
        if (!username) {
          throw new Error('Proxy SOCKS5 yêu cầu đăng nhập nhưng chưa nhập tài khoản');
        }
        const userBuf = Buffer.from(username, 'utf8');
        const passBuf = Buffer.from(password, 'utf8');
        if (userBuf.length > 255 || passBuf.length > 255) {
          throw new Error('Tài khoản/mật khẩu SOCKS5 quá dài');
        }
        socket.write(
          Buffer.concat([
            Buffer.from([0x01, userBuf.length]),
            userBuf,
            Buffer.from([passBuf.length]),
            passBuf,
          ]),
        );
        const authReply = await reader.readExactly(2, HANDSHAKE_TIMEOUT_MS);
        if (authReply[0] !== 0x01 || authReply[1] !== 0x00) {
          throw new Error('Proxy SOCKS5 từ chối xác thực (sai tài khoản/mật khẩu)');
        }
      } else if (chosen !== 0x00) {
        throw new Error('Proxy SOCKS5 không chấp nhận phương thức xác thực');
      }

      const addrBuf = encodeSocksAddress(host);
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(port, 0);
      socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), addrBuf, portBuf]));
      const replyHead = await reader.readExactly(4, HANDSHAKE_TIMEOUT_MS);
      if (replyHead[0] !== 0x05) throw new Error('Phản hồi SOCKS5 không hợp lệ');
      const rep = replyHead[1] ?? 0xff;
      if (rep !== 0x00) throw new Error(socksReplyMessage(rep));
      const atyp = replyHead[3];
      if (atyp === 0x01) {
        await reader.readExactly(4 + 2, HANDSHAKE_TIMEOUT_MS);
      } else if (atyp === 0x04) {
        await reader.readExactly(16 + 2, HANDSHAKE_TIMEOUT_MS);
      } else if (atyp === 0x03) {
        const lenBuf = await reader.readExactly(1, HANDSHAKE_TIMEOUT_MS);
        await reader.readExactly((lenBuf[0] ?? 0) + 2, HANDSHAKE_TIMEOUT_MS);
      } else {
        throw new Error('Phản hồi SOCKS5 không hợp lệ');
      }
      const { rest } = reader.release();
      this.reportWarning(null);
      return { socket, leftover: rest };
    } catch (error) {
      reader.release();
      socket.destroy();
      const message = errorMessage(error);
      this.reportWarning(message);
      throw error;
    }
  }
}

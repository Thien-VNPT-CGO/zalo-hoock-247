import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { ZaloPcHostRect } from '../shared/types';

export interface ZaloPcHostStatus {
  embedded: boolean;
  warning: string | null;
}

export interface ZaloPcCapturedFrame {
  data: Buffer;
  width: number;
  height: number;
}

export type ZaloPcFrameCallback = (frame: ZaloPcCapturedFrame | null) => void;

export interface ZaloPcNotificationEvent {
  instanceId: string;
  customerName: string;
  preview: string;
  rawText: string;
}

const STATUS_MESSAGES: Record<string, string> = {
  not_found:
    'Chưa tìm thấy cửa sổ Zalo PC để nhúng vào tool (Zalo có thể còn đang khởi động).',
  embed_failed:
    'Không thể nhúng cửa sổ Zalo PC vào tool. Cửa sổ Zalo có thể vẫn đang mở riêng trên desktop.',
};

interface PendingFrame {
  instanceId: string;
  callback: ZaloPcFrameCallback;
}

/**
 * Bridges the Electron main process to the small native helper
 * (`zaloPcWindowHost.exe`) that:
 *  - reparents portable Zalo PC windows into the tool window using Win32
 *    SetParent for the admin view;
 *  - keeps other running instances visible in an offscreen host window so the
 *    LAN portal can capture them (Zalo PC 26.12.10 refuses remote debugging, so
 *    native PrintWindow capture + PostMessage input is used instead of CDP);
 *  - streams JPEG frames and forwards portal input.
 */
export class ZaloPcWindowHost {
  private helper: ChildProcess | null = null;
  private helperUnavailable = false;
  private stdoutBuffer = '';
  private readonly instances = new Map<string, number>();
  private readonly statuses = new Map<string, ZaloPcHostStatus>();
  private readonly pendingFrames = new Map<number, PendingFrame>();
  private frameSeq = 0;
  private stage: { instanceId: string | null; visible: boolean; rect: ZaloPcHostRect | null } = {
    instanceId: null,
    visible: false,
    rect: null,
  };

  constructor(
    private readonly helperPath: string,
    private readonly parentHwnd: string,
    private readonly onStatus: (instanceId: string, status: ZaloPcHostStatus) => void,
    private readonly onNotification?: (event: ZaloPcNotificationEvent) => void,
  ) {}

  public attach(instanceId: string, pid: number): void {
    this.instances.set(instanceId, pid);
    this.ensureHelper();
    this.sync();
  }

  public detach(instanceId: string): void {
    if (!this.instances.delete(instanceId)) return;
    this.statuses.delete(instanceId);
    this.failFrames(instanceId);
    this.sync();
    if (this.instances.size === 0) this.stopHelper();
  }

  public isAttached(instanceId: string): boolean {
    return this.instances.has(instanceId);
  }

  public setStage(
    instanceId: string | null,
    rect: ZaloPcHostRect | null,
    visible: boolean,
  ): void {
    const nextId = instanceId && visible ? instanceId : null;
    this.stage = {
      instanceId: nextId,
      visible: Boolean(nextId && visible),
      rect,
    };
    this.sync();
  }

  /**
   * Requests a single JPEG frame of an attached Zalo PC instance. The callback
   * receives null when the helper is unavailable or cannot capture the window.
   */
  public requestFrame(
    instanceId: string,
    maxWidth: number,
    quality: number,
    callback: ZaloPcFrameCallback,
  ): void {
    if (!this.instances.has(instanceId) || !this.ensureHelper()) {
      callback(null);
      return;
    }
    const child = this.helper;
    if (!child || child.exitCode !== null || !child.stdin || child.stdin.destroyed) {
      callback(null);
      return;
    }
    const seq = ++this.frameSeq;
    this.pendingFrames.set(seq, { instanceId, callback });
    try {
      child.stdin.write(`CAPTURE\t${instanceId}\t${seq}\t${maxWidth}\t${quality}\n`);
    } catch {
      this.pendingFrames.delete(seq);
      callback(null);
    }
  }

  /**
   * Sends a raw input command line for an attached instance:
   * `MOUSEMOVE x y`, `MOUSEDOWN button x y`, `WHEEL delta x y`, `KEYDOWN vk`,
   * `TEXT <base64>`, ...
   */
  public sendInput(instanceId: string, command: string, ...args: Array<string | number>): void {
    if (!this.instances.has(instanceId)) return;
    const child = this.helper;
    if (!child || child.exitCode !== null || !child.stdin || child.stdin.destroyed) return;
    const safeArgs = args.map((arg) =>
      String(arg).replace(/[\t\r\n]/g, ' ').slice(0, 8192),
    );
    const line = ['INPUT', instanceId, command, ...safeArgs].join('\t');
    try {
      child.stdin.write(`${line}\n`);
    } catch {
      // Ignore write errors; 'exit' event handles cleanup.
    }
  }

  public shutdown(): void {
    this.instances.clear();
    this.statuses.clear();
    this.failAllFrames();
    this.stage = { instanceId: null, visible: false, rect: null };
    this.stopHelper();
  }

  private ensureHelper(): boolean {
    if (this.helper && this.helper.exitCode === null) return true;
    if (this.helperUnavailable) {
      this.warnAll('Bộ nhúng cửa sổ Zalo PC chưa sẵn sàng. Hãy build lại ứng dụng rồi khởi động lại.');
      return false;
    }
    if (!existsSync(this.helperPath)) {
      this.helperUnavailable = true;
      this.warnAll(
        'Thiếu bộ nhúng cửa sổ Zalo PC (zaloPcWindowHost.exe). Hãy build lại ứng dụng.',
      );
      return false;
    }

    try {
      const child = spawn(this.helperPath, [], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.helper = child;
      this.stdoutBuffer = '';
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => this.handleStdout(chunk));
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        const line = chunk.trim();
        if (line) console.warn('[ZaloPcWindowHost]', line);
      });
      child.on('error', (error) => {
        console.error('[ZaloPcWindowHost] helper error:', error);
        this.handleHelperExit(child);
      });
      child.on('exit', () => this.handleHelperExit(child));
      child.stdin?.on('error', () => {
        // Ignore EPIPE when the helper exits while a sync is being written.
      });
      this.sync();
      return true;
    } catch (error) {
      this.helperUnavailable = true;
      this.warnAll(
        `Không khởi động được bộ nhúng cửa sổ Zalo PC: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }

  private handleHelperExit(child: ChildProcess): void {
    if (this.helper !== child) return;
    this.helper = null;
    this.failAllFrames();
    if (this.instances.size > 0) {
      this.warnAll(
        'Bộ nhúng cửa sổ Zalo PC đã dừng. Hãy bấm Dừng rồi Mở lại instance để nhúng lại.',
      );
    }
  }

  private stopHelper(): void {
    const child = this.helper;
    this.helper = null;
    this.failAllFrames();
    if (!child) return;
    try {
      child.stdin?.end();
    } catch {
      // Ignore
    }
    const timer = setTimeout(() => {
      if (child.exitCode === null) {
        try {
          child.kill();
        } catch {
          // Ignore
        }
      }
    }, 1800);
    timer.unref?.();
  }

  private warnAll(warning: string): void {
    for (const instanceId of this.instances.keys()) {
      this.emitStatus(instanceId, { embedded: false, warning });
    }
  }

  private sync(): void {
    const child = this.helper;
    if (!child || child.exitCode !== null || !child.stdin || child.stdin.destroyed) return;

    const rect = this.stage.rect;
    const x = rect ? Math.max(0, Math.round(rect.x)) : 0;
    const y = rect ? Math.max(0, Math.round(rect.y)) : 0;
    const width = rect ? Math.max(1, Math.round(rect.width)) : 1;
    const height = rect ? Math.max(1, Math.round(rect.height)) : 1;
    const stageId = this.stage.instanceId && this.stage.visible ? this.stage.instanceId : '-';
    const visible = stageId !== '-' ? 1 : 0;
    const instances =
      this.instances.size > 0
        ? [...this.instances.entries()].map(([id, pid]) => `${id}:${pid}`).join(',')
        : '-';
    const line = `SYNC\t${this.parentHwnd}\t${stageId}\t${visible}\t${x}\t${y}\t${width}\t${height}\t${instances}\n`;
    try {
      child.stdin.write(line);
    } catch {
      // Ignore write errors; 'exit' event handles cleanup.
    }
  }

  private handleStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    let newline = this.stdoutBuffer.indexOf('\n');
    while (newline !== -1) {
      const line = this.stdoutBuffer.slice(0, newline).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (line.startsWith('STATUS\t')) {
        const parts = line.split('\t');
        const instanceId = parts[1] ?? '';
        const embedded = parts[2] === '1';
        const code = parts[3] ?? '-';
        if (instanceId && this.instances.has(instanceId)) {
          const warning = embedded ? null : (STATUS_MESSAGES[code] ?? code ?? 'Không nhúng được cửa sổ Zalo PC.');
          this.emitStatus(instanceId, { embedded, warning: warning === '-' ? null : warning });
        }
      } else if (line.startsWith('FRAME\t')) {
        this.handleFrame(line);
      } else if (line.startsWith('CAPERR\t')) {
        const parts = line.split('\t');
        const seq = Number(parts[2]);
        if (Number.isInteger(seq)) this.failFrame(seq);
      } else if (line.startsWith('NOTI\t')) {
        this.handleNotificationLine(line);
      }
      newline = this.stdoutBuffer.indexOf('\n');
    }
  }

  private handleFrame(line: string): void {
    const parts = line.split('\t');
    // FRAME <instanceId> <seq> <width> <height> <base64>
    const seq = Number(parts[2]);
    const width = Number(parts[3]);
    const height = Number(parts[4]);
    const encoded = parts[5] ?? '';
    const pending = this.pendingFrames.get(seq);
    if (!pending) return;
    this.pendingFrames.delete(seq);
    if (!Number.isInteger(seq) || !Number.isFinite(width) || !Number.isFinite(height)) {
      pending.callback(null);
      return;
    }
    try {
      const data = Buffer.from(encoded, 'base64');
      if (data.length === 0) {
        pending.callback(null);
        return;
      }
      pending.callback({ data, width, height });
    } catch {
      pending.callback(null);
    }
  }

  private handleNotificationLine(line: string): void {
    if (!this.onNotification) return;
    const parts = line.split('\t');
    const instanceId = parts[1] ?? '';
    if (!instanceId || !this.instances.has(instanceId)) return;
    const encoded = parts[2] ?? '';
    let rawText = '';
    if (encoded && encoded !== '-') {
      try {
        rawText = Buffer.from(encoded, 'base64').toString('utf8');
      } catch {
        rawText = '';
      }
    }
    const lines = rawText
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    let customerName = 'Khách hàng';
    let preview = '';
    if (lines.length >= 2) {
      customerName = lines[0].slice(0, 120);
      preview = lines.slice(1).join(' — ').slice(0, 500);
    } else if (lines.length === 1) {
      customerName = lines[0].slice(0, 120);
    }
    try {
      this.onNotification({ instanceId, customerName, preview, rawText });
    } catch (error) {
      console.warn('[ZaloPcWindowHost] notification handler error:', error);
    }
  }

  private failFrame(seq: number): void {
    const pending = this.pendingFrames.get(seq);
    if (!pending) return;
    this.pendingFrames.delete(seq);
    pending.callback(null);
  }

  private failFrames(instanceId: string): void {
    for (const [seq, pending] of [...this.pendingFrames.entries()]) {
      if (pending.instanceId !== instanceId) continue;
      this.pendingFrames.delete(seq);
      pending.callback(null);
    }
  }

  private failAllFrames(): void {
    const pending = [...this.pendingFrames.values()];
    this.pendingFrames.clear();
    for (const item of pending) {
      try {
        item.callback(null);
      } catch {
        // Ignore callback errors.
      }
    }
  }

  private emitStatus(instanceId: string, status: ZaloPcHostStatus): void {
    const previous = this.statuses.get(instanceId);
    if (
      previous &&
      previous.embedded === status.embedded &&
      (previous.warning ?? null) === (status.warning ?? null)
    ) {
      return;
    }
    this.statuses.set(instanceId, status);
    this.onStatus(instanceId, status);
  }
}

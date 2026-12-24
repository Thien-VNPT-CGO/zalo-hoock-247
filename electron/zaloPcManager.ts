import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createConnection } from 'node:net';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
  writeSync,
  closeSync,
} from 'node:fs';
import {
  copyFile,
  link,
  mkdir,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { app } from 'electron';
import type {
  ZaloPcInstance,
  ZaloPcInstanceInput,
  ZaloPcPortableStatus,
  ZaloPcProxyTestResult,
  ZaloPcRuntimeState,
  ZaloPcState,
} from '../shared/types';
import type { AppStore } from './store';
import { ZaloPcProxyRelay } from './zaloPcProxyRelay';
import type { ZaloPcWindowHost } from './zaloPcWindowHost';

/**
 * Prototype "Zalo PC (Beta)" manager.
 *
 * How it works:
 *  - Builds a portable copy of the installed Zalo PC in the app's userData folder.
 *  - Only `Zalo.exe` and `resources/app.asar` are copied; the rest of the install is hardlinked
 *    (falls back to copy if hardlinks are not possible) so the real Zalo install is never touched.
 *  - `app.asar` is patched in place (same byte length, header untouched) so Zalo reads its profile
 *    folder from the ZPCP environment variable instead of the fixed "ZaloData" folder.
 *  - The portable exe has its Electron fuses flipped (ASAR integrity check disabled + load app
 *    from asar not forced) so the patched archive can load. The real Zalo.exe is not modified.
 *  - Each managed instance gets its own profile folder `%APPDATA%\\ZaloData_ZPC_<id>`.
 *  - Zalo PC's built-in proxy (`<profile>\\config.json` key `proxy`) is pointed at a local
 *    no-auth relay (`ZaloPcProxyRelay`, 127.0.0.1:<random>) while the instance runs, because
 *    Chromium in Zalo PC silently ignores proxy rules containing `user:pass@`. The relay adds
 *    upstream proxy credentials (HTTP Basic / SOCKS5 RFC 1929) and is stopped when Zalo stops.
 */

const ASAR_PATCH_RE =
  /ngh0:function\(e,t,([a-z])\)\{e\.exports=Object\.freeze\(\{zalo_app_version:3,enable_backup_old_zalo:1,appFolder:"ZaloData",appFolderOld:"ZaloApp"\}\)\}/g;
const ASAR_PATCH_REPL =
  'ngh0:function(e){e.exports={zalo_app_version:3,enable_backup_old_zalo:1,appFolder:process.env.ZPCP||"ZaloData",appFolderOld:"ZaloApp"}}';

const FUSE_SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX';
const EXCLUDED_ROOT_ITEMS = new Set(['Uninstall Zalo.exe', 'Update.exe', 'update_meta.json']);
const PORTABLE_META_FILE = '.zalo-pc-portable.json';
const PROFILE_FOLDER_RE = /^ZaloData_ZPC_[a-z0-9]+$/i;

interface PortableMeta {
  version: string;
  sourcePath: string;
  builtAt: number;
  patchedFiles: string[];
}

interface AsarNode {
  files?: Record<string, AsarNode>;
  offset?: string;
  size?: number;
  unpacked?: boolean;
}

interface ExecResult {
  stdout: string;
  stderr: string;
}

function execFileAsync(
  file: string,
  args: string[],
  options: {
    env?: NodeJS.ProcessEnv;
    timeout?: number;
    maxBuffer?: number;
    windowsHide?: boolean;
  } = {},
): Promise<ExecResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      file,
      args,
      {
        env: options.env,
        timeout: options.timeout,
        maxBuffer: options.maxBuffer,
        windowsHide: options.windowsHide,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (error) {
          rejectPromise(error);
          return;
        }
        resolvePromise({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    );
  });
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || String(error);
  return String(error);
}

function stoppedRuntime(): ZaloPcRuntimeState {
  return {
    running: false,
    pid: null,
    startedAt: null,
    relayPort: null,
    proxyWarning: null,
    embedded: false,
    embedWarning: null,
  };
}

function versionFromDir(dir: string): string {
  const name = basename(dir);
  return name.replace(/^Zalo[-_\s]*/i, '') || name;
}

function compareVersions(a: string, b: string): number {
  const parse = (value: string) =>
    value
      .split(/[^0-9]+/)
      .filter(Boolean)
      .map((part) => Number.parseInt(part, 10));
  const left = parse(a);
  const right = parse(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

function isZaloSourceDir(dir: string): boolean {
  return (
    existsSync(join(dir, 'Zalo.exe')) &&
    existsSync(join(dir, 'resources', 'app.asar'))
  );
}

function sourceFreshness(dir: string): number {
  try {
    // Directory mtime reflects when this version folder was installed/updated; file
    // mtimes inside old version folders may be newer than the currently used one.
    return statSync(dir).mtimeMs;
  } catch {
    return 0;
  }
}

export class ZaloPcManager {
  private readonly runtime = new Map<string, ZaloPcRuntimeState>();
  private readonly liveChildren = new Map<string, ChildProcess>();
  private readonly relays = new Map<string, ZaloPcProxyRelay>();
  private readonly startLocks = new Set<string>();
  private preparing = false;
  private prepareError: string | null = null;

  constructor(
    private readonly store: AppStore,
    private readonly notifyState: () => void,
    private readonly windowHost: ZaloPcWindowHost,
  ) {}

  public setHostStatus(
    id: string,
    status: { embedded: boolean; warning: string | null },
  ): void {
    const current = this.runtime.get(id);
    if (!current?.running) return;
    const embedded = Boolean(status.embedded);
    const embedWarning = status.warning?.trim() ? status.warning : null;
    if (current.embedded === embedded && (current.embedWarning ?? null) === embedWarning) {
      return;
    }
    this.runtime.set(id, { ...current, embedded, embedWarning });
    this.notifyState();
  }

  // ---------------------------------------------------------------- paths

  private get userDataDir(): string {
    return app.getPath('userData');
  }

  private get appDataDir(): string {
    return app.getPath('appData');
  }

  private get baseDir(): string {
    return join(this.userDataDir, 'zalo-pc-portable');
  }

  private get buildDir(): string {
    return join(this.userDataDir, 'zalo-pc-portable.building');
  }

  private get exePath(): string {
    return join(this.baseDir, 'Zalo.exe');
  }

  private get asarPath(): string {
    return join(this.baseDir, 'resources', 'app.asar');
  }

  private get metaPath(): string {
    return join(this.baseDir, PORTABLE_META_FILE);
  }

  // ---------------------------------------------------------------- state

  public getState(): ZaloPcState {
    const instances = this.store.getZaloPcInstances();
    const runtime: Record<string, ZaloPcRuntimeState> = {};
    for (const instance of instances) {
      runtime[instance.id] = this.runtime.get(instance.id) ?? stoppedRuntime();
    }
    return {
      portable: this.getPortableStatus(),
      instances,
      runtime,
    };
  }

  private getPortableStatus(): ZaloPcPortableStatus {
    const source = this.detectSource();
    const meta = this.readPortableMeta();
    const prepared =
      existsSync(this.exePath) && existsSync(this.asarPath) && meta !== null;
    const needsRebuild = Boolean(prepared && source && meta && meta.version !== source.version);

    let message: string;
    if (this.preparing) {
      message = 'Đang dựng bản portable Zalo PC...';
    } else if (this.prepareError) {
      message = this.prepareError;
    } else if (!prepared && !source) {
      message =
        'Không tìm thấy bản cài Zalo PC (Zalo.exe + resources\\app.asar). Hãy chọn đúng thư mục cài đặt Zalo PC.';
    } else if (!prepared) {
      message = `Sẵn sàng dựng bản portable từ Zalo PC ${source?.version ?? ''}.`;
    } else if (needsRebuild) {
      message = `Bản portable đang dùng ${meta?.version ?? '?'}, nguồn hiện tại là ${source?.version ?? '?'}. Nên dựng lại bản portable trước khi mở.`;
    } else if (!source) {
      message = `Bản portable ${meta?.version ?? ''} đã sẵn sàng. Không tìm thấy nguồn Zalo PC để dựng lại.`;
    } else {
      message = `Bản portable Zalo PC ${meta?.version ?? ''} đã sẵn sàng.`;
    }

    return {
      prepared,
      preparing: this.preparing,
      basePath: this.baseDir,
      sourcePath: source?.dir ?? null,
      sourceVersion: source?.version ?? null,
      sourceOverride: Boolean(this.store.getZaloPcSourcePath()),
      builtVersion: prepared ? (meta?.version ?? null) : null,
      builtAt: prepared ? (meta?.builtAt ?? null) : null,
      needsRebuild,
      canBuild: Boolean(source) && !this.preparing,
      message,
    };
  }

  private readPortableMeta(): PortableMeta | null {
    if (!existsSync(this.metaPath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(this.metaPath, 'utf8')) as Partial<PortableMeta>;
      if (typeof parsed.version !== 'string' || typeof parsed.builtAt !== 'number') return null;
      return {
        version: parsed.version,
        sourcePath: typeof parsed.sourcePath === 'string' ? parsed.sourcePath : '',
        builtAt: parsed.builtAt,
        patchedFiles: Array.isArray(parsed.patchedFiles)
          ? parsed.patchedFiles.filter((item): item is string => typeof item === 'string')
          : [],
      };
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------- source detection

  private detectSource(): { dir: string; version: string } | null {
    const override = this.store.getZaloPcSourcePath();
    if (override) {
      const dir = resolve(override);
      return isZaloSourceDir(dir) ? { dir, version: versionFromDir(dir) } : null;
    }

    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) return null;
    const root = join(localAppData, 'Programs', 'Zalo');
    if (!existsSync(root)) return null;

    let candidates: string[] = [];
    try {
      candidates = readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(root, entry.name))
        .filter(isZaloSourceDir);
    } catch {
      return null;
    }
    if (candidates.length === 0) return null;
    // Zalo keeps several old version folders side by side; the current install is the
    // one whose executable/archive was written most recently (not always the highest
    // version string, e.g. Zalo-27.12.31 can be older than Zalo-26.12.10).
    candidates.sort(
      (a, b) =>
        sourceFreshness(b) - sourceFreshness(a) ||
        compareVersions(versionFromDir(b), versionFromDir(a)),
    );
    const dir = candidates[0];
    return { dir, version: versionFromDir(dir) };
  }

  public setSourcePath(sourcePath: string | null): void {
    if (sourcePath === null) {
      this.store.setZaloPcSourcePath(null);
      this.prepareError = null;
      this.notifyState();
      return;
    }
    const dir = resolve(sourcePath);
    if (!isZaloSourceDir(dir)) {
      throw new Error(
        'Thư mục đã chọn không chứa Zalo.exe và resources\\app.asar. Hãy chọn thư mục cài đặt Zalo PC (ví dụ Zalo-26.12.10).',
      );
    }
    this.store.setZaloPcSourcePath(dir);
    this.prepareError = null;
    this.notifyState();
  }

  // ---------------------------------------------------------------- portable build

  private anyInstanceRunning(): boolean {
    for (const state of this.runtime.values()) {
      if (state.running) return true;
    }
    for (const child of this.liveChildren.values()) {
      if (child.exitCode === null) return true;
    }
    return false;
  }

  public async preparePortable(): Promise<void> {
    if (this.preparing) throw new Error('Đang dựng bản portable, vui lòng chờ...');
    await this.refreshRuntime();
    if (this.anyInstanceRunning()) {
      throw new Error(
        'Hãy dừng tất cả Zalo PC đang chạy trước khi dựng lại bản portable.',
      );
    }
    const source = this.detectSource();
    if (!source) {
      throw new Error(
        'Không tìm thấy bản cài Zalo PC. Hãy chọn đúng thư mục cài đặt Zalo PC.',
      );
    }

    this.preparing = true;
    this.prepareError = null;
    // Electron patches `fs` to treat `*.asar` paths as archives; disable that while we
    // copy and patch the raw app.asar file.
    const previousNoAsar = process.noAsar;
    process.noAsar = true;
    this.notifyState();
    try {
      await rm(this.buildDir, { recursive: true, force: true, maxRetries: 2, retryDelay: 150 });
      await mkdir(this.buildDir, { recursive: true });
      await this.copyPortableTree(source.dir, this.buildDir);

      const patchedFiles = this.patchAsar(join(this.buildDir, 'resources', 'app.asar'));
      if (patchedFiles.length === 0) {
        throw new Error(
          'Phiên bản Zalo PC này chưa được hỗ trợ (không tìm thấy mã appFolder trong main-dist).',
        );
      }
      this.patchExeFuses(join(this.buildDir, 'Zalo.exe'));

      const meta: PortableMeta = {
        version: source.version,
        sourcePath: source.dir,
        builtAt: Date.now(),
        patchedFiles,
      };
      await writeFile(
        join(this.buildDir, PORTABLE_META_FILE),
        JSON.stringify(meta, null, 2),
        'utf8',
      );

      if (existsSync(this.baseDir)) {
        try {
          await rm(this.baseDir, { recursive: true, force: true, maxRetries: 2, retryDelay: 150 });
        } catch {
          throw new Error(
            'Không thể thay thế bản portable cũ (có thể tệp đang được sử dụng). Hãy đóng Zalo PC đang chạy rồi thử lại.',
          );
        }
      }
      await rename(this.buildDir, this.baseDir);
    } catch (error) {
      this.prepareError = errorMessage(error);
      try {
        await rm(this.buildDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors.
      }
      throw new Error(this.prepareError);
    } finally {
      process.noAsar = previousNoAsar;
      this.preparing = false;
      this.notifyState();
    }
  }

  private async copyPortableTree(srcRoot: string, dstRoot: string, rel = ''): Promise<void> {
    const srcDir = rel ? join(srcRoot, ...rel.split('/')) : srcRoot;
    const dstDir = rel ? join(dstRoot, ...rel.split('/')) : dstRoot;
    const entries = await readdir(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (!rel && EXCLUDED_ROOT_ITEMS.has(entry.name)) continue;
      const from = join(srcDir, entry.name);
      const to = join(dstDir, entry.name);
      if (entry.isDirectory()) {
        await mkdir(to, { recursive: true });
        await this.copyPortableTree(srcRoot, dstRoot, relPath);
        continue;
      }
      if (!entry.isFile()) continue;
      // Only these two files are modified, everything else can be hardlinked.
      if (relPath === 'Zalo.exe' || relPath === 'resources/app.asar') {
        await copyFile(from, to);
        continue;
      }
      try {
        await link(from, to);
      } catch {
        await copyFile(from, to);
      }
    }
  }

  private patchAsar(asarPath: string): string[] {
    const fd = openSync(asarPath, 'r+');
    try {
      const head = Buffer.alloc(16);
      if (readSync(fd, head, 0, 16, 0) !== 16) throw new Error('Tệp app.asar không hợp lệ');
      const headerPickleSize = head.readUInt32LE(4);
      const jsonSize = head.readUInt32LE(12);
      if (!headerPickleSize || !jsonSize) throw new Error('Tệp app.asar không hợp lệ');
      const jsonBuf = Buffer.alloc(jsonSize);
      if (readSync(fd, jsonBuf, 0, jsonSize, 16) !== jsonSize) {
        throw new Error('Không đọc được header app.asar');
      }
      const header = JSON.parse(jsonBuf.toString('utf8')) as { files?: Record<string, AsarNode> };
      const baseOffset = 8 + headerPickleSize;
      const patched: string[] = [];

      const walk = (node: AsarNode, prefix: string): void => {
        for (const [name, child] of Object.entries(node.files ?? {})) {
          const rel = prefix ? `${prefix}/${name}` : name;
          if (child.files) {
            walk(child, rel);
            continue;
          }
          if (child.unpacked) continue;
          // Only Node-context bundles (main process, preloads, utility processes); never renderer bundles.
          if (!rel.startsWith('main-dist/') || !rel.endsWith('.js')) continue;
          if (typeof child.size !== 'number' || typeof child.offset !== 'string') continue;
          if (child.size <= 0 || child.size > 128 * 1024 * 1024) continue;

          const position = baseOffset + Number(child.offset);
          const buf = Buffer.alloc(child.size);
          if (readSync(fd, buf, 0, child.size, position) !== child.size) {
            throw new Error(`Không đọc được ${rel} trong app.asar`);
          }
          const text = buf.toString('latin1');
          let out = '';
          let last = 0;
          let count = 0;
          let match: RegExpExecArray | null;
          ASAR_PATCH_RE.lastIndex = 0;
          while ((match = ASAR_PATCH_RE.exec(text))) {
            if (match[0].length < ASAR_PATCH_REPL.length) {
              throw new Error(`Mẫu patch app.asar không khớp độ dài trong ${rel}`);
            }
            count++;
            out +=
              text.slice(last, match.index) +
              ASAR_PATCH_REPL +
              ' '.repeat(match[0].length - ASAR_PATCH_REPL.length);
            last = match.index + match[0].length;
          }
          if (count === 0) continue;
          out += text.slice(last);
          if (out.length !== text.length) {
            throw new Error(`Độ dài tệp thay đổi khi patch ${rel}`);
          }
          writeSync(fd, Buffer.from(out, 'latin1'), 0, out.length, position);
          patched.push(rel);
        }
      };
      walk(header, '');
      return patched;
    } finally {
      closeSync(fd);
    }
  }

  private patchExeFuses(exePath: string): void {
    chmodSync(exePath, 0o666);
    const buf = readFileSync(exePath);
    const sentinel = Buffer.from(FUSE_SENTINEL, 'latin1');
    let found = 0;
    let cursor = 0;
    while (true) {
      const idx = buf.indexOf(sentinel, cursor);
      if (idx === -1) break;
      cursor = idx + sentinel.length;
      const wirePos = idx + sentinel.length;
      // Fuse wire format after the sentinel: [version=1][count][count bytes of '0'/'1' fuse values].
      // (The current Electron build used by Zalo PC has 9 fuses: "010011011".)
      if (buf[wirePos] !== 0x01) continue;
      const wireLength = buf[wirePos + 1] ?? 0;
      if (wireLength < 6) continue;
      // Fuse #4 EnableEmbeddedAsarIntegrityValidation -> DISABLE ('0' = 0x30)
      // Fuse #5 OnlyLoadAppFromAsar -> DISABLE ('0' = 0x30)
      buf[wirePos + 2 + 4] = 0x30;
      buf[wirePos + 2 + 5] = 0x30;
      found++;
    }
    if (found === 0) {
      throw new Error(
        'Không tìm thấy fuse Electron trong Zalo.exe — phiên bản Zalo PC này chưa được hỗ trợ.',
      );
    }
    writeFileSync(exePath, buf);
  }

  // ---------------------------------------------------------------- profile / proxy config

  /**
   * Writes Zalo PC's profile `config.json`. When `relayPort` is given, the instance is about to
   * start through the local no-auth relay so Zalo's `proxy` key points at `127.0.0.1:<relayPort>`.
   * When the instance is stopped (`relayPort === null`) we avoid writing a dead local port:
   * enabling a proxy leaves any existing config untouched (the next start rewrites it before
   * spawning Zalo), disabling a proxy removes the `proxy` key.
   */
  private writeProfileConfig(instance: ZaloPcInstance, relayPort: number | null): void {
    const profileDir = join(this.appDataDir, instance.dataFolder);
    mkdirSync(profileDir, { recursive: true });
    const configPath = join(profileDir, 'config.json');
    const configExists = existsSync(configPath);

    let cfg: Record<string, unknown> = {};
    if (configExists) {
      const raw = readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '');
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error(
          'Tệp config.json của profile Zalo PC bị lỗi. Hãy sao lưu/sửa hoặc xóa profile trước khi mở.',
        );
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Tệp config.json của profile Zalo PC không hợp lệ.');
      }
      cfg = parsed as Record<string, unknown>;
    }

    const { proxy } = instance;
    if (proxy.enabled) {
      if (!proxy.host || proxy.port === null) {
        throw new Error('Cấu hình proxy của instance không hợp lệ.');
      }
      if (relayPort === null) {
        // Nothing to write while stopped: keep the file (and any existing proxy block) as is.
        return;
      }
      cfg.proxy = {
        protocol: 'http',
        host: '127.0.0.1',
        port: relayPort,
        username: '',
        pass: '',
      };
    } else {
      delete cfg.proxy;
    }

    if (!configExists && !('proxy' in cfg)) return;
    const tmpPath = `${configPath}.zpc-tmp`;
    writeFileSync(tmpPath, JSON.stringify(cfg, null, 2), 'utf8');
    renameSync(tmpPath, configPath);
  }

  // ---------------------------------------------------------------- instance CRUD

  public addInstance(input: ZaloPcInstanceInput): ZaloPcInstance {
    const instance = this.store.addZaloPcInstance(input);
    try {
      this.writeProfileConfig(instance, null);
    } catch (error) {
      this.store.deleteZaloPcInstance(instance.id);
      throw error;
    }
    this.runtime.set(instance.id, stoppedRuntime());
    this.notifyState();
    return instance;
  }

  public async updateInstance(
    id: string,
    input: Partial<ZaloPcInstanceInput>,
  ): Promise<ZaloPcInstance | null> {
    const existing = this.store.getZaloPcInstanceById(id);
    if (!existing) throw new Error('Không tìm thấy Zalo PC instance');
    await this.refreshRuntime();
    if (this.runtime.get(id)?.running) {
      throw new Error('Hãy dừng Zalo PC trước khi sửa cấu hình.');
    }
    const updated = this.store.updateZaloPcInstance(id, input);
    if (!updated) return null;
    try {
      this.writeProfileConfig(updated, null);
    } catch (error) {
      this.store.updateZaloPcInstance(id, { name: existing.name, proxy: existing.proxy });
      throw error;
    }
    this.notifyState();
    return updated;
  }

  public async deleteInstance(id: string): Promise<void> {
    const instance = this.store.getZaloPcInstanceById(id);
    if (!instance) throw new Error('Không tìm thấy Zalo PC instance');
    await this.refreshRuntime();
    if (this.runtime.get(id)?.running) {
      throw new Error('Hãy dừng Zalo PC trước khi xóa instance.');
    }
    await this.disposeRelay(id);
    const profileDir = join(this.appDataDir, instance.dataFolder);
    if (existsSync(profileDir)) {
      if (
        !PROFILE_FOLDER_RE.test(instance.dataFolder) ||
        dirname(profileDir).toLowerCase() !== resolve(this.appDataDir).toLowerCase()
      ) {
        throw new Error('Đường dẫn profile không hợp lệ, từ chối xóa.');
      }
      try {
        await rm(profileDir, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 });
      } catch (error) {
        throw new Error(`Không thể xóa thư mục profile: ${errorMessage(error)}`);
      }
    }
    this.windowHost.detach(id);
    this.store.deleteZaloPcInstance(id);
    this.runtime.delete(id);
    this.liveChildren.delete(id);
    this.notifyState();
  }

  // ---------------------------------------------------------------- process control

  private async disposeRelay(id: string): Promise<void> {
    const relay = this.relays.get(id);
    if (!relay) return;
    this.relays.delete(id);
    try {
      await relay.stop();
    } catch {
      // Ignore shutdown errors.
    }
  }

  private setProxyWarning(id: string, warning: string | null): void {
    const current = this.runtime.get(id);
    if (!current?.running) return;
    const next = warning && warning.trim() ? warning : null;
    if ((current.proxyWarning ?? null) === next) return;
    this.runtime.set(id, { ...current, proxyWarning: next });
    this.notifyState();
  }

  public hasRunningInstances(): boolean {
    if (this.relays.size > 0) return true;
    for (const state of this.runtime.values()) {
      if (state.running) return true;
    }
    return false;
  }

  /**
   * Called when the manager app is about to quit. Zalo PC instances run detached, but their
   * local proxy relay lives in this process, so leaving them open would silently drop the proxy.
   */
  public async shutdown(): Promise<void> {
    const killedPids = new Set<number>();
    for (const state of this.runtime.values()) {
      if (!state.running || !state.pid) continue;
      killedPids.add(state.pid);
      await execFileAsync('taskkill.exe', ['/PID', String(state.pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 8000,
      }).catch(() => {});
    }
    // Safety net: kill managed main processes still visible via WMI but missing from runtime.
    try {
      const rows = await this.queryRunningProcesses();
      if (rows) {
        const instanceIds = new Set(this.store.getZaloPcInstances().map((item) => item.id));
        for (const row of rows) {
          if (!instanceIds.has(row.instanceId) || killedPids.has(row.pid)) continue;
          killedPids.add(row.pid);
          await execFileAsync('taskkill.exe', ['/PID', String(row.pid), '/T', '/F'], {
            windowsHide: true,
            timeout: 5000,
          }).catch(() => {});
        }
      }
    } catch {
      // Ignore detection errors during shutdown.
    }
    for (const id of [...this.relays.keys()]) {
      await this.disposeRelay(id);
    }
    for (const id of [...this.runtime.keys()]) {
      this.windowHost.detach(id);
    }
    for (const [id, state] of this.runtime) {
      if (state.running) this.runtime.set(id, stoppedRuntime());
    }
    this.liveChildren.clear();
    this.notifyState();
  }

  public async startInstance(id: string): Promise<void> {
    const instance = this.store.getZaloPcInstanceById(id);
    if (!instance) throw new Error('Không tìm thấy Zalo PC instance');
    if (this.preparing) throw new Error('Đang dựng bản portable, vui lòng chờ...');
    if (this.startLocks.has(id)) throw new Error('Zalo PC instance này đang được mở.');
    const meta = this.readPortableMeta();
    if (!existsSync(this.exePath) || !existsSync(this.asarPath) || !meta) {
      throw new Error('Chưa có bản portable Zalo PC. Hãy bấm "Dựng bản portable" trước.');
    }
    this.startLocks.add(id);
    try {
      await this.refreshRuntime();
      if (this.runtime.get(id)?.running) {
        throw new Error('Zalo PC instance này đang chạy rồi.');
      }

      let relayPort: number | null = null;
      if (instance.proxy.enabled) {
        const relay = new ZaloPcProxyRelay(instance.proxy, (warning) => {
          this.setProxyWarning(id, warning);
        });
        try {
          relayPort = await relay.start();
        } catch (error) {
          await relay.stop().catch(() => {});
          throw new Error(`Không thể mở cầu nối proxy nội bộ: ${errorMessage(error)}`);
        }
        this.relays.set(id, relay);
      }

      try {
        this.writeProfileConfig(instance, relayPort);
      } catch (error) {
        await this.disposeRelay(id);
        throw error;
      }

      let child: ChildProcess;
      try {
        child = spawn(
          this.exePath,
          [`--zpc-instance=${instance.id}`, '--force-renderer-accessibility'],
          {
          cwd: this.baseDir,
          env: { ...process.env, ZPCP: instance.dataFolder },
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
      } catch (error) {
        await this.disposeRelay(id);
        throw new Error(`Không thể mở Zalo PC: ${errorMessage(error)}`);
      }

      try {
        await new Promise<void>((resolvePromise, rejectPromise) => {
          const onSpawn = () => {
            child.removeListener('error', onError);
            resolvePromise();
          };
          const onError = (error: Error) => {
            child.removeListener('spawn', onSpawn);
            rejectPromise(error);
          };
          child.once('spawn', onSpawn);
          child.once('error', onError);
        });
      } catch (error) {
        await this.disposeRelay(id);
        throw new Error(`Không thể mở Zalo PC: ${errorMessage(error)}`);
      }

      child.unref();
      // Avoid unhandled 'error' events after the process has started.
      child.on('error', () => {});
      const pid = child.pid ?? null;
      if (!pid) {
        await this.disposeRelay(id);
        throw new Error('Không lấy được PID của Zalo PC.');
      }

      this.liveChildren.set(id, child);
      this.runtime.set(id, {
        running: true,
        pid,
        startedAt: Date.now(),
        relayPort,
        proxyWarning: null,
        embedded: false,
        embedWarning: null,
      });
      this.windowHost.attach(id, pid);
      child.once('exit', (code) => {
        if (this.liveChildren.get(id) === child) this.liveChildren.delete(id);
        this.windowHost.detach(id);
        void this.disposeRelay(id);
        const current = this.runtime.get(id);
        if (current?.running && current.pid === pid) {
          this.runtime.set(id, {
            ...stoppedRuntime(),
            lastError:
              typeof code === 'number' && code !== 0
                ? `Zalo PC đã thoát (mã ${code})`
                : undefined,
          });
          this.notifyState();
        }
      });
      this.notifyState();
    } finally {
      this.startLocks.delete(id);
    }
  }

  public async stopInstance(id: string): Promise<void> {
    await this.refreshRuntime();
    const pid = this.runtime.get(id)?.pid ?? this.liveChildren.get(id)?.pid ?? null;
    if (!pid) {
      await this.disposeRelay(id);
      return;
    }
    try {
      await execFileAsync(
        'taskkill.exe',
        ['/PID', String(pid), '/T', '/F'],
        { windowsHide: true, timeout: 15000 },
      );
    } catch (error) {
      let stillAlive = true;
      try {
        process.kill(pid, 0);
      } catch {
        stillAlive = false;
      }
      if (stillAlive) {
        throw new Error(`Không thể dừng Zalo PC (PID ${pid}): ${errorMessage(error)}`);
      }
    }
    this.liveChildren.delete(id);
    this.windowHost.detach(id);
    await this.disposeRelay(id);
    this.runtime.set(id, stoppedRuntime());
    this.notifyState();
  }

  // ---------------------------------------------------------------- runtime detection

  public async refreshRuntime(): Promise<void> {
    const rows = await this.queryRunningProcesses();
    if (rows === null) return;

    const instances = this.store.getZaloPcInstances();
    const ids = new Set(instances.map((instance) => instance.id));
    const pidByInstance = new Map<string, number>();
    for (const row of rows) {
      if (!ids.has(row.instanceId)) continue;
      const existing = pidByInstance.get(row.instanceId);
      if (existing === undefined || row.pid < existing) {
        pidByInstance.set(row.instanceId, row.pid);
      }
    }

    let changed = false;
    for (const instance of instances) {
      const pid = pidByInstance.get(instance.id) ?? null;
      const previous = this.runtime.get(instance.id);
      if (pid !== null) {
        if (previous?.running && previous.pid === pid) {
          // Same running process; keep startedAt, relay port and proxy warnings.
          continue;
        }
        const relayPort = this.relays.get(instance.id)?.getPort() ?? null;
        let proxyWarning: string | null = null;
        if (instance.proxy.enabled && relayPort === null) {
          proxyWarning =
            'Instance đang chạy nhưng không qua cầu nối proxy của tool — có thể đang dùng IP thật. Hãy bấm Dừng rồi Mở lại.';
        }
        this.runtime.set(instance.id, {
          running: true,
          pid,
          startedAt: Date.now(),
          relayPort,
          proxyWarning,
          embedded: previous?.embedded ?? false,
          embedWarning: previous?.embedWarning ?? null,
        });
        // Detect/adopt a managed Zalo PC process that is not embedded yet (e.g. left from
        // a previous manager session) so its window still shows up inside the tool.
        this.windowHost.attach(instance.id, pid);
        changed = true;
      } else if (
        previous?.running ||
        (previous &&
          (previous.pid !== null ||
            previous.relayPort !== null ||
            previous.proxyWarning ||
            previous.embedded ||
            previous.embedWarning))
      ) {
        this.windowHost.detach(instance.id);
        void this.disposeRelay(instance.id);
        this.runtime.set(instance.id, {
          ...stoppedRuntime(),
          lastError: previous.lastError,
        });
        changed = true;
      } else if (!previous) {
        this.runtime.set(instance.id, stoppedRuntime());
      }
    }
    for (const key of [...this.runtime.keys()]) {
      if (!ids.has(key)) {
        this.runtime.delete(key);
        changed = true;
      }
    }
    if (changed) this.notifyState();
  }

  private async queryRunningProcesses(): Promise<
    Array<{ instanceId: string; pid: number }> | null
  > {
    if (process.platform !== 'win32' || !existsSync(this.exePath)) return null;
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      "$items = @(Get-CimInstance Win32_Process -Filter \"Name='Zalo.exe'\" | Where-Object { $_.ExecutablePath -eq $env:ZPC_QUERY_EXE -and $_.CommandLine -match '--zpc-instance=' -and $_.CommandLine -notmatch '--type=' } | Select-Object ProcessId, CommandLine)",
      "if ($items.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject $items -Compress }",
    ].join('; ');

    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        {
          env: { ...process.env, ZPC_QUERY_EXE: this.exePath },
          timeout: 15000,
          maxBuffer: 1024 * 1024,
          windowsHide: true,
        },
      );
      const text = stdout.trim();
      if (!text) return [];
      const parsed = JSON.parse(text) as unknown;
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      const result: Array<{ instanceId: string; pid: number }> = [];
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const item = row as { ProcessId?: unknown; CommandLine?: unknown };
        const pid = Number(item.ProcessId);
        const cmd = typeof item.CommandLine === 'string' ? item.CommandLine : '';
        const match = /--zpc-instance=([a-z0-9-]+)/i.exec(cmd);
        if (Number.isInteger(pid) && pid > 0 && match) {
          result.push({ instanceId: match[1], pid });
        }
      }
      return result;
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------- proxy test

  public async testProxyTcp(host: string, port: number): Promise<ZaloPcProxyTestResult> {
    const targetHost = host.trim();
    if (!targetHost) {
      return { ok: false, latencyMs: null, error: 'Chưa nhập địa chỉ proxy' };
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, latencyMs: null, error: 'Cổng proxy không hợp lệ' };
    }
    return new Promise<ZaloPcProxyTestResult>((resolvePromise) => {
      const started = Date.now();
      const socket = createConnection({ host: targetHost, port });
      let settled = false;
      const finish = (result: ZaloPcProxyTestResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.removeAllListeners();
        socket.destroy();
        resolvePromise(result);
      };
      const timer = setTimeout(() => {
        finish({ ok: false, latencyMs: null, error: 'Quá thời gian kết nối (5 giây)' });
      }, 5000);
      socket.once('connect', () => {
        finish({ ok: true, latencyMs: Date.now() - started });
      });
      socket.once('error', (error: NodeJS.ErrnoException) => {
        const reason =
          error.code === 'ECONNREFUSED'
            ? 'Kết nối bị từ chối (sai cổng hoặc proxy chưa chạy)'
            : error.code === 'ENOTFOUND'
              ? 'Không phân giải được địa chỉ proxy'
              : error.code === 'ETIMEDOUT'
                ? 'Hết thời gian kết nối'
                : error.message;
        finish({ ok: false, latencyMs: null, error: reason });
      });
    });
  }
}

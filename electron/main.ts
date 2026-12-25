import {
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  app,
  dialog,
  ipcMain,
  nativeImage,
  screen,
  shell,
  type OpenDialogOptions,
} from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AppSettings,
  AppStateSnapshot,
  MessageAlert,
  StaffUserInput,
  ZaloPcHostRect,
  ZaloPcInstanceInput,
  ZaloPcProxyConfig,
  ZaloPcStageUpdate,
} from '../shared/types';
import { AppStore } from './store';
import { ZaloPcManager } from './zaloPcManager';
import { ZaloPcWindowHost } from './zaloPcWindowHost';
import { PortalServer } from './portalServer';
import { startAutoUpdate } from './updater';
import { autoUpdater } from 'electron-updater';

// Keep userData path stable across dev & packaged runs so instances never reset
app.setName('ZaloMultiChat');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.zalomultichat.app');
}

// Prevent duplicate instances from locking profile/portable files
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let store: AppStore | null = null;
let zaloPcManager: ZaloPcManager | null = null;
let zaloPcWindowHost: ZaloPcWindowHost | null = null;
let portalServer: PortalServer | null = null;
let isQuitting = false;
let quitCleanupStarted = false;
let lastStageUpdate: ZaloPcStageUpdate | null = null;
let portalChain: Promise<void> = Promise.resolve();

const APP_TITLE = 'BỐI STORE — Quản lý nhiều Zalo PC';

function createAppIcon(): Electron.NativeImage {
  const icoPath = join(__dirname, 'icon.ico');
  if (existsSync(icoPath)) {
    const fromIco = nativeImage.createFromPath(icoPath);
    if (!fromIco.isEmpty()) return fromIco;
  }
  const pngPath = join(__dirname, 'icon.png');
  return existsSync(pngPath) ? nativeImage.createFromPath(pngPath) : nativeImage.createEmpty();
}

function createTrayIcon() {
  return createAppIcon();
}

function buildSnapshot(): AppStateSnapshot {
  if (!store || !zaloPcManager) {
    throw new Error('AppStore or ZaloPcManager not initialized');
  }
  const settings = store.getSettings();
  return {
    settings,
    dataPath: store.getDataPath(),
    zaloPc: zaloPcManager.getState(),
    staffUsers: store.getStaffUsers(),
    staffShifts: store.getStaffShifts(),
    messageAlerts: store.getMessageAlerts(),
    portal: portalServer?.getInfo() ?? {
      running: false,
      port: settings.portalPort,
      urls: [],
    },
    portalViewers: portalServer?.getViewers() ?? {},
  };
}

function broadcastState(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const snapshot = buildSnapshot();
  mainWindow.webContents.send('app:state-changed', snapshot);
  mainWindow.setTitle(APP_TITLE);
  if (tray) {
    tray.setToolTip('BỐI STORE — Đang chạy');
  }
}

function handleStateChanged(): void {
  portalServer?.notifyStateChanged();
  broadcastState();
}

function handleZaloPcNotification(
  instanceId: string,
  notification: { customerName: string; preview: string },
): void {
  portalServer?.handleCustomerMessage(
    instanceId,
    notification.customerName,
    notification.preview,
  );
}

function notifyAdminMissedAlert(alert: MessageAlert): void {
  try {
    if (!Notification.isSupported()) return;
    const notification = new Notification({
      title: `Miss tin nhắn — ${alert.instanceName}`,
      body: `${alert.customerName}: ${alert.preview || '(không có nội dung)'}`,
      icon: createAppIcon(),
      silent: false,
    });
    notification.on('click', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    });
    notification.show();
  } catch {
    // The in-app alert banner still notifies the admin if native notifications fail.
  }
}

function queuePortalTask(task: () => Promise<void>): Promise<void> {
  portalChain = portalChain
    .then(task)
    .catch((error) => {
      console.warn('[Portal] task failed:', error);
    });
  return portalChain;
}

function resolvePortalStaticDir(): string {
  return join(__dirname, '../dist-portal');
}

function applyZaloPcStage(): void {
  if (!zaloPcWindowHost || !mainWindow || mainWindow.isDestroyed()) return;
  const payload = lastStageUpdate;
  const instanceId =
    payload && typeof payload.instanceId === 'string' && payload.instanceId
      ? payload.instanceId
      : null;
  const rect = payload?.rect;
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    zaloPcWindowHost.setStage(null, null, false);
    return;
  }
  const windowUsable = mainWindow.isVisible() && !mainWindow.isMinimized();
  const visible = Boolean(payload?.visible && instanceId && windowUsable);
  let scale = 1;
  try {
    scale = screen.getDisplayMatching(mainWindow.getBounds()).scaleFactor || 1;
  } catch {
    scale = 1;
  }
  const physical: ZaloPcHostRect = {
    x: Math.max(0, rect.x) * scale,
    y: Math.max(0, rect.y) * scale,
    width: Math.max(1, rect.width) * scale,
    height: Math.max(1, rect.height) * scale,
  };
  zaloPcWindowHost.setStage(instanceId, physical, visible);
}

function createTray(): void {
  if (tray) return;
  tray = new Tray(createTrayIcon());
  tray.setToolTip('BỐI STORE');

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Mở BỐI STORE',
      click: () => {
        if (!mainWindow) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      },
    },
    { type: 'separator' },
    {
      label: 'Thoát hoàn toàn',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on('click', () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible()) {
      mainWindow.focus();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function resolveZaloPcHelperPath(): string {
  const packed = join(__dirname, 'zaloPcWindowHost.exe');
  if (!packed.includes('app.asar')) return packed;
  const unpacked = packed.replace('app.asar', 'app.asar.unpacked');
  return existsSync(unpacked) ? unpacked : packed;
}

async function createMainWindow(): Promise<void> {
  store = new AppStore();

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: '#020617',
    icon: createTrayIcon(),
    autoHideMenuBar: true,
    title: APP_TITLE,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  Menu.setApplicationMenu(null);
  const nativeHandle = mainWindow.getNativeWindowHandle();
  const parentHwnd =
    nativeHandle.length >= 8
      ? nativeHandle.readBigUInt64LE(0).toString()
      : BigInt(nativeHandle.readUInt32LE(0)).toString();
  const helperPath = resolveZaloPcHelperPath();
  zaloPcWindowHost = new ZaloPcWindowHost(
    helperPath,
    parentHwnd,
    (instanceId, status) => zaloPcManager?.setHostStatus(instanceId, status),
    (event) => handleZaloPcNotification(event.instanceId, event),
  );
  zaloPcManager = new ZaloPcManager(store, () => handleStateChanged(), zaloPcWindowHost);
  portalServer = new PortalServer({
    store,
    zaloPcManager,
    windowHost: zaloPcWindowHost,
    staticDir: resolvePortalStaticDir(),
    onChanged: () => broadcastState(),
    onAlertMissed: (alert) => notifyAdminMissedAlert(alert),
  });
  createTray();

  mainWindow.on('close', (event) => {
    if (!isQuitting && store?.getSettings().minimizeToTray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('minimize', () => applyZaloPcStage());
  mainWindow.on('restore', () => applyZaloPcStage());
  mainWindow.on('show', () => applyZaloPcStage());
  mainWindow.on('hide', () => applyZaloPcStage());

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    await mainWindow.loadURL(devUrl);
  } else {
    await mainWindow.loadFile(join(__dirname, '../dist/index.html'));
  }

  // Detect any Zalo PC instances left running from a previous manager session.
  void zaloPcManager.refreshRuntime();

  const initialSettings = store.getSettings();
  if (initialSettings.portalEnabled) {
    const port = initialSettings.portalPort;
    void queuePortalTask(async () => {
      if (!portalServer) return;
      await portalServer.start(port);
    });
  }
}

async function shutdownServices(): Promise<void> {
  try {
    await portalServer?.stop();
  } catch {
    // Ignore portal shutdown errors.
  }
  try {
    await zaloPcManager?.shutdown();
  } catch {
    // Ignore Zalo PC shutdown errors.
  }
  zaloPcWindowHost?.shutdown();
}

async function restartAndInstallUpdate(): Promise<void> {
  if (quitCleanupStarted) return;
  isQuitting = true;
  quitCleanupStarted = true;
  await shutdownServices();
  // Silent install, then relaunch.
  autoUpdater.quitAndInstall(true, true);
}

function registerIpcHandlers(): void {
  ipcMain.handle('app:get-state', () => buildSnapshot());

  ipcMain.on('layout:set-overlay', (_e, isOpen: boolean) => {
    if (isOpen && mainWindow && !mainWindow.isDestroyed()) {
      // Return keyboard focus from any embedded Zalo PC window to the tool UI
      // so modals and dialogs receive typing immediately.
      mainWindow.webContents.focus();
    }
  });

  ipcMain.handle('settings:update', (_e, patch: Partial<AppSettings>) => {
    if (!store) throw new Error('Not initialized');
    const previous = store.getSettings();
    const updated = store.updateSettings(patch);
    const portalChanged =
      previous.portalEnabled !== updated.portalEnabled ||
      previous.portalPort !== updated.portalPort;
    if (portalChanged && portalServer) {
      const server = portalServer;
      void queuePortalTask(async () => {
        if (!updated.portalEnabled) {
          await server.stop();
        } else if (
          !server.getInfo().running ||
          server.getInfo().port !== updated.portalPort ||
          !previous.portalEnabled
        ) {
          await server.start(updated.portalPort);
        }
        broadcastState();
      });
    } else {
      broadcastState();
    }
    return updated;
  });

  // ------------------------------------------------- Staff users + LAN portal

  const requireStore = (): AppStore => {
    if (!store) throw new Error('Not initialized');
    return store;
  };

  ipcMain.handle('staff:list', () => requireStore().getStaffUsers());

  ipcMain.handle('staff:add', (_e, input: StaffUserInput) => {
    const created = requireStore().addStaffUser(input);
    handleStateChanged();
    return created;
  });

  ipcMain.handle('staff:update', (_e, id: string, input: Partial<StaffUserInput>) => {
    const updated = requireStore().updateStaffUser(id, input);
    if (!updated) throw new Error('Không tìm thấy nhân viên');
    handleStateChanged();
    return updated;
  });

  ipcMain.handle('staff:delete', (_e, id: string) => {
    const deleted = requireStore().deleteStaffUser(id);
    if (deleted) handleStateChanged();
    return deleted;
  });

  ipcMain.handle('alerts:resolve', (_e, id: string) => {
    const resolved = requireStore().resolveMessageAlert(id, 'Quản trị viên', 'admin');
    if (resolved) handleStateChanged();
    return resolved;
  });

  ipcMain.handle('alerts:resolve-all', () => {
    const resolved = requireStore().resolveAllUnresolvedAlerts('Quản trị viên', 'admin');
    if (resolved.length > 0) handleStateChanged();
    return resolved.length;
  });

  // ------------------------------------------------- Zalo PC instances

  const requireZaloPc = (): ZaloPcManager => {
    if (!zaloPcManager) throw new Error('Not initialized');
    return zaloPcManager;
  };

  ipcMain.handle('zalo-pc:prepare-portable', async () => {
    await requireZaloPc().preparePortable();
  });

  ipcMain.handle('zalo-pc:choose-source', async () => {
    const manager = requireZaloPc();
    const options: OpenDialogOptions = {
      title: 'Chọn thư mục cài đặt Zalo PC (chứa Zalo.exe)',
      properties: ['openDirectory'],
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    const selected = result.filePaths[0];
    if (result.canceled || !selected) return false;
    manager.setSourcePath(selected);
    return true;
  });

  ipcMain.handle('zalo-pc:reset-source', () => {
    requireZaloPc().setSourcePath(null);
  });

  ipcMain.handle('zalo-pc:add-instance', (_e, input: ZaloPcInstanceInput) => {
    return requireZaloPc().addInstance(input);
  });

  ipcMain.handle(
    'zalo-pc:update-instance',
    async (_e, id: string, input: Partial<ZaloPcInstanceInput>) => {
      return requireZaloPc().updateInstance(id, input);
    },
  );

  ipcMain.handle('zalo-pc:delete-instance', async (_e, id: string) => {
    await requireZaloPc().deleteInstance(id);
  });

  ipcMain.handle('zalo-pc:start-instance', async (_e, id: string) => {
    await requireZaloPc().startInstance(id);
  });

  ipcMain.handle('zalo-pc:stop-instance', async (_e, id: string) => {
    await requireZaloPc().stopInstance(id);
  });

  ipcMain.handle('zalo-pc:refresh', async () => {
    await requireZaloPc().refreshRuntime();
  });

  ipcMain.handle('zalo-pc:test-proxy', (_e, proxy: ZaloPcProxyConfig) => {
    return requireZaloPc().testProxyTcp(proxy?.host ?? '', Number(proxy?.port));
  });

  ipcMain.on('zalo-pc:set-stage', (_e, payload: ZaloPcStageUpdate) => {
    lastStageUpdate = payload ?? null;
    applyZaloPcStage();
  });

  ipcMain.handle('app:open-data-folder', async () => {
    if (!store) return;
    await shell.openPath(store.getDataPath());
  });
}

if (hasSingleInstanceLock) {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    registerIpcHandlers();
    await createMainWindow();
    startAutoUpdate(() => mainWindow, restartAndInstallUpdate);
  });

  app.on('before-quit', (event) => {
    isQuitting = true;
    if (quitCleanupStarted) return;
    quitCleanupStarted = true;
    event.preventDefault();
    void (async () => {
      await shutdownServices();
      app.quit();
    })();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !store?.getSettings().minimizeToTray) {
      app.quit();
    }
  });
}

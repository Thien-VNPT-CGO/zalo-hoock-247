'use strict';

/**
 * Zalo Multi Chat - Nhân viên (Staff Client).
 *
 * Vỏ Electron nhỏ, chỉ mở portal nhân viên trên máy chủ qua HTTPS/HTTP.
 * Không chứa Zalo PC, proxy, store hay quyền quản trị. Toàn bộ giao diện và
 * nghiệp vụ được tải từ máy chủ nên khi máy chủ cập nhật portal, app tự tải lại.
 */

const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  nativeImage,
  session,
  shell,
} = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const APP_NAME = 'ZaloMultiChatStaff';
const DEFAULT_SERVER_URL = 'https://zalo-hub-247.duckdns.org';
const OFFLINE_RETRY_MS = 10000;
const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const PORTAL_CHECK_INTERVAL_MS = clampInt(
  Number(process.env.ZPC_STAFF_PORTAL_CHECK_MS),
  10000,
  3600000,
  60000,
);

app.setName(APP_NAME);

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  run();
}

function clampInt(value, min, max, fallback) {
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function run() {
  /** @type {BrowserWindow | null} */
  let mainWindow = null;
  /** @type {'portal' | 'offline' | 'settings'} */
  let currentView = 'portal';
  let serverUrl = resolveInitialServerUrl();
  let offlineError = '';
  let portalHash = '';
  let portalPollTimer = null;
  let offlineRetryTimer = null;

  /** @type {typeof import('electron-updater').autoUpdater | null} */
  let autoUpdater = null;
  let updateStatus = '';
  let manualUpdateCheck = false;
  let updateDialogShown = false;

  const offlinePagePath = path.join(__dirname, 'offline.html');
  const preloadPath = path.join(__dirname, 'preload.cjs');

  // ---------------------------------------------------------------- config

  function configPath() {
    return path.join(app.getPath('userData'), 'staff-client-config.json');
  }

  function normalizeServerUrl(input) {
    if (typeof input !== 'string') return null;
    let raw = input.trim();
    if (!raw) return null;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return parsed.origin;
  }

  function savedServerUrl() {
    try {
      const raw = fs.readFileSync(configPath(), 'utf8');
      const parsed = JSON.parse(raw);
      return normalizeServerUrl(parsed?.serverUrl);
    } catch {
      return null;
    }
  }

  function argServerUrl() {
    for (const arg of process.argv) {
      if (typeof arg === 'string' && arg.startsWith('--server-url=')) {
        return normalizeServerUrl(arg.slice('--server-url='.length));
      }
    }
    return null;
  }

  function resolveInitialServerUrl() {
    return (
      normalizeServerUrl(process.env.ZPC_STAFF_PORTAL_URL) ||
      argServerUrl() ||
      savedServerUrl() ||
      DEFAULT_SERVER_URL
    );
  }

  function persistServerUrl(url) {
    try {
      fs.mkdirSync(path.dirname(configPath()), { recursive: true });
      fs.writeFileSync(configPath(), JSON.stringify({ serverUrl: url }, null, 2), 'utf8');
    } catch (error) {
      console.warn('Không lưu được cấu hình máy chủ:', error);
    }
  }

  // ---------------------------------------------------------------- portal loading

  function isPortalUrl(target) {
    try {
      const parsed = new URL(target);
      return parsed.origin === new URL(serverUrl).origin;
    } catch {
      return false;
    }
  }

  function isOfflineUrl(target) {
    return target === pathToFileURL(offlinePagePath).toString();
  }

  function clearPortalPolling() {
    if (portalPollTimer) {
      clearInterval(portalPollTimer);
      portalPollTimer = null;
    }
  }

  function clearOfflineRetry() {
    if (offlineRetryTimer) {
      clearTimeout(offlineRetryTimer);
      offlineRetryTimer = null;
    }
  }

  function showOffline(reason) {
    if (!mainWindow) return;
    currentView = 'offline';
    offlineError = reason || '';
    portalHash = '';
    clearPortalPolling();
    mainWindow.loadFile(offlinePagePath).catch(() => {});
    scheduleOfflineRetry();
  }

  function showServerSettings() {
    if (!mainWindow) return;
    currentView = 'settings';
    offlineError = '';
    clearPortalPolling();
    clearOfflineRetry();
    mainWindow.loadFile(offlinePagePath).catch(() => {});
  }

  function loadPortal() {
    if (!mainWindow) return;
    clearOfflineRetry();
    clearPortalPolling();
    offlineError = '';
    currentView = 'portal';
    mainWindow.loadURL(`${serverUrl}/`).catch(() => {
      // did-fail-load handles navigation errors.
    });
  }

  function scheduleOfflineRetry() {
    clearOfflineRetry();
    offlineRetryTimer = setTimeout(async () => {
      offlineRetryTimer = null;
      if (!mainWindow || currentView !== 'offline') return;
      try {
        const res = await fetch(`${serverUrl}/?_=${Date.now()}`, {
          headers: { 'Cache-Control': 'no-cache' },
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok && mainWindow && currentView === 'offline') {
          loadPortal();
          return;
        }
      } catch {
        // Still offline, retry again below.
      }
      if (mainWindow && currentView === 'offline') scheduleOfflineRetry();
    }, OFFLINE_RETRY_MS);
  }

  async function fetchText(url) {
    const res = await fetch(url, {
      headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  }

  async function fetchPortalHash() {
    const stamp = `_=${Date.now()}`;
    const base = serverUrl;
    const [indexHtml, appJs, styleCss] = await Promise.all([
      fetchText(`${base}/?${stamp}`),
      fetchText(`${base}/app.js?${stamp}`),
      fetchText(`${base}/style.css?${stamp}`),
    ]);
    return crypto
      .createHash('sha256')
      .update(indexHtml)
      .update('\n--app.js--\n')
      .update(appJs)
      .update('\n--style.css--\n')
      .update(styleCss)
      .digest('hex');
  }

  async function startPortalPolling() {
    clearPortalPolling();
    try {
      portalHash = await fetchPortalHash();
    } catch {
      portalHash = '';
    }
    portalPollTimer = setInterval(async () => {
      if (!mainWindow || currentView !== 'portal') return;
      try {
        const nextHash = await fetchPortalHash();
        if (!portalHash) {
          portalHash = nextHash;
          return;
        }
        if (nextHash !== portalHash) {
          portalHash = nextHash;
          // Portal trên máy chủ vừa được cập nhật: tải lại để nhận giao diện/logic mới.
          if (mainWindow && currentView === 'portal') {
            mainWindow.webContents.reload();
          }
        }
      } catch {
        // Lỗi mạng tạm thời: thử lại ở lần kiểm tra kế tiếp.
      }
    }, PORTAL_CHECK_INTERVAL_MS);
  }

  // ---------------------------------------------------------------- window

  function loadStaffIcon() {
    try {
      const icoPath = path.join(__dirname, 'logo.ico');
      const pngPath = path.join(__dirname, 'logo.png');
      const image = nativeImage.createFromPath(fs.existsSync(icoPath) ? icoPath : pngPath);
      return image.isEmpty() ? undefined : image;
    } catch {
      return undefined;
    }
  }

  function createWindow() {
    const win = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 1024,
      minHeight: 680,
      title: 'Zalo Multi Chat - Nhân viên',
      backgroundColor: '#0b1220',
      icon: loadStaffIcon(),
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: true,
      },
    });
    mainWindow = win;

    win.once('ready-to-show', () => {
      win.show();
    });

    win.on('closed', () => {
      if (mainWindow === win) mainWindow = null;
      clearPortalPolling();
      clearOfflineRetry();
    });

    win.webContents.on('did-finish-load', () => {
      if (currentView !== 'portal') return;
      const loadedUrl = win.webContents.getURL();
      if (!isPortalUrl(loadedUrl)) return;
      startPortalPolling();
    });

    win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame) return;
      if (errorCode === -3) return; // ERR_ABORTED: do người dùng điều hướng tiếp.
      if (typeof validatedURL === 'string' && validatedURL.startsWith('file:')) return;
      if (typeof validatedURL === 'string' && validatedURL.startsWith('devtools://')) return;
      const detail = errorDescription || `mã lỗi ${errorCode}`;
      showOffline(`Không kết nối được tới ${serverUrl} (${detail}).`);
    });

    win.webContents.on('will-navigate', (event, targetUrl) => {
      if (isPortalUrl(targetUrl) || isOfflineUrl(targetUrl)) return;
      event.preventDefault();
      if (/^https?:\/\//i.test(targetUrl)) {
        shell.openExternal(targetUrl).catch(() => {});
      }
    });

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) {
        shell.openExternal(url).catch(() => {});
      }
      return { action: 'deny' };
    });

    loadPortal();
  }

  function focusMainWindow() {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }

  // ---------------------------------------------------------------- updater

  function initUpdater() {
    if (!app.isPackaged || process.env.ZPC_STAFF_DISABLE_UPDATE === '1') return;
    try {
      const updaterModule = require('electron-updater');
      autoUpdater = updaterModule.autoUpdater;
    } catch (error) {
      console.warn('Không khởi tạo được tính năng tự cập nhật:', error);
      return;
    }

    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowPrerelease = false;
    autoUpdater.logger = console;

    autoUpdater.on('update-available', (info) => {
      const version = info && info.version ? `v${info.version}` : 'mới';
      updateStatus = `Đang tải bản cập nhật ${version}...`;
      if (manualUpdateCheck) {
        manualUpdateCheck = false;
        showMessageBox({
          type: 'info',
          title: 'Cập nhật phần mềm',
          message: `Có bản cập nhật ${version}`,
          detail: 'Ứng dụng đang tải bản cập nhật ở chế độ nền. Khi tải xong sẽ hỏi bạn khởi động lại.',
        });
      }
    });

    autoUpdater.on('update-not-available', () => {
      updateStatus = '';
      if (!manualUpdateCheck) return;
      manualUpdateCheck = false;
      showMessageBox({
        type: 'info',
        title: 'Kiểm tra cập nhật',
        message: 'Bạn đang dùng phiên bản mới nhất.',
        detail: `Phiên bản hiện tại: v${app.getVersion()}`,
      });
    });

    autoUpdater.on('error', (error) => {
      updateStatus = '';
      if (!manualUpdateCheck) return;
      manualUpdateCheck = false;
      dialog.showErrorBox(
        'Kiểm tra cập nhật thất bại',
        `Không kiểm tra được bản cập nhật. Vui lòng thử lại sau.\n\n${error instanceof Error ? error.message : String(error)}`,
      );
    });

    autoUpdater.on('update-downloaded', (info) => {
      updateStatus = '';
      if (updateDialogShown) return;
      updateDialogShown = true;
      const version = info && info.version ? `v${info.version}` : 'mới';
      showMessageBox({
        type: 'info',
        title: 'Cập nhật phần mềm',
        message: `Đã tải xong bản cập nhật ${version}`,
        detail:
          'Khởi động lại ứng dụng để dùng bản mới. Nếu chọn "Để sau", bản cập nhật sẽ được cài khi bạn thoát ứng dụng.',
        buttons: ['Cập nhật ngay', 'Để sau'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      }).then((result) => {
        updateDialogShown = false;
        if (result.response === 0 && autoUpdater) {
          setImmediate(() => {
            autoUpdater.quitAndInstall();
          });
        }
      });
    });

    autoUpdater.checkForUpdates().catch(() => {});
    setInterval(() => {
      if (autoUpdater) autoUpdater.checkForUpdates().catch(() => {});
    }, UPDATE_CHECK_INTERVAL_MS);
  }

  function showMessageBox(options) {
    const opts = { ...options, noLink: true, buttons: options.buttons || ['OK'] };
    const promise = mainWindow
      ? dialog.showMessageBox(mainWindow, opts)
      : dialog.showMessageBox(opts);
    return promise;
  }

  async function checkForUpdates(manual) {
    if (!autoUpdater) {
      const message = app.isPackaged
        ? 'Không thể kiểm tra cập nhật lúc này.'
        : 'Chức năng tự cập nhật chỉ hoạt động ở bản cài đặt (.exe).';
      if (manual) {
        await showMessageBox({
          type: 'info',
          title: 'Kiểm tra cập nhật',
          message,
        });
      }
      return { ok: false, message };
    }
    manualUpdateCheck = Boolean(manual);
    updateStatus = 'Đang kiểm tra cập nhật...';
    try {
      await autoUpdater.checkForUpdates();
      return { ok: true, message: 'Đang kiểm tra cập nhật...' };
    } catch (error) {
      updateStatus = '';
      if (manual) {
        manualUpdateCheck = false;
        dialog.showErrorBox(
          'Kiểm tra cập nhật thất bại',
          `Không kiểm tra được bản cập nhật. Vui lòng thử lại sau.\n\n${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      return { ok: false, message: 'Không kiểm tra được cập nhật.' };
    }
  }

  // ---------------------------------------------------------------- IPC

  function registerIpc() {
    ipcMain.handle('staff:get-state', () => ({
      mode: currentView === 'settings' ? 'settings' : 'offline',
      serverUrl,
      offlineError,
      appVersion: app.getVersion(),
      updateStatus,
    }));

    ipcMain.handle('staff:save-server', (_event, input) => {
      const normalized = normalizeServerUrl(String(input ?? ''));
      if (!normalized) {
        return {
          ok: false,
          error: 'Địa chỉ máy chủ không hợp lệ. Ví dụ: https://zalo-hub-247.duckdns.org',
        };
      }
      serverUrl = normalized;
      persistServerUrl(normalized);
      loadPortal();
      return { ok: true, serverUrl: normalized };
    });

    ipcMain.handle('staff:retry', () => {
      loadPortal();
      return { ok: true };
    });

    ipcMain.handle('staff:go-back', () => {
      loadPortal();
      return { ok: true };
    });

    ipcMain.handle('staff:check-update', () => checkForUpdates(true));
  }

  function buildMenu() {
    const template = [
      {
        label: 'Ứng dụng',
        submenu: [
          {
            label: 'Đổi địa chỉ máy chủ...',
            click: () => showServerSettings(),
          },
          {
            label: 'Kiểm tra cập nhật',
            click: () => {
              checkForUpdates(true).catch(() => {});
            },
          },
          { type: 'separator' },
          { label: 'Thoát', role: 'quit' },
        ],
      },
      {
        label: 'Chỉnh sửa',
        submenu: [
          { label: 'Hoàn tác', role: 'undo' },
          { label: 'Làm lại', role: 'redo' },
          { type: 'separator' },
          { label: 'Cắt', role: 'cut' },
          { label: 'Sao chép', role: 'copy' },
          { label: 'Dán', role: 'paste' },
          { label: 'Chọn tất cả', role: 'selectAll' },
        ],
      },
      {
        label: 'Xem',
        submenu: [
          { label: 'Tải lại', role: 'reload' },
          { type: 'separator' },
          { label: 'Thu nhỏ', role: 'zoomOut' },
          { label: 'Phóng to', role: 'zoomIn' },
          { label: 'Kích thước mặc định', role: 'resetZoom' },
          { type: 'separator' },
          { label: 'Toàn màn hình', role: 'togglefullscreen' },
        ],
      },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

  function lockDownSession() {
    try {
      const ses = session.defaultSession;
      const allowed = new Set(['clipboard-read', 'clipboard-sanitized-write']);
      ses.setPermissionRequestHandler((_webContents, permission, callback) => {
        callback(allowed.has(permission));
      });
      ses.setPermissionCheckHandler((_webContents, permission) => allowed.has(permission));
    } catch (error) {
      console.warn('Không cấu hình được quyền session:', error);
    }
  }

  // ---------------------------------------------------------------- app lifecycle

  app.on('second-instance', () => {
    focusMainWindow();
  });

  app.whenReady().then(() => {
    registerIpc();
    lockDownSession();
    buildMenu();
    initUpdater();
    createWindow();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}

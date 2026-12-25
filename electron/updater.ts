import { app, dialog, type BrowserWindow } from 'electron';
import { autoUpdater } from 'electron-updater';

const CHECK_INTERVAL_MS = 30 * 60 * 1000;

/**
 * Admin auto-update. The feed URL comes from `build.publish` in package.json (release `admin-latest`),
 * kept apart from the Staff Client, which follows the repo's "latest" release.
 */
export function startAutoUpdate(
  getWindow: () => BrowserWindow | null,
  restartAndInstall: () => Promise<void>,
): void {
  if (!app.isPackaged) return;

  autoUpdater.autoDownload = true;
  // Choosing "later" installs silently the next time the app is closed completely.
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('error', (error) => console.warn('[Update] failed:', error));

  let prompted = false;
  autoUpdater.on('update-downloaded', (info) => {
    if (prompted) return;
    prompted = true;
    const options = {
      type: 'info' as const,
      title: 'Có bản cập nhật',
      message: `Đã tải xong BỐI STORE ${info.version}.`,
      detail:
        'Khởi động lại sẽ tạm dừng các Zalo PC và portal nhân viên; bạn cần mở lại Zalo PC sau khi cập nhật. Chọn "Để sau" để cài khi thoát hẳn ứng dụng.',
      buttons: ['Khởi động lại ngay', 'Để sau'],
      defaultId: 1,
      cancelId: 1,
    };
    const window = getWindow();
    const shown = window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
    void shown.then(({ response }) => {
      if (response === 0) void restartAndInstall();
    });
  });

  const check = () => {
    autoUpdater.checkForUpdates().catch(() => {
      // Offline or no admin release yet; retried on the next interval.
    });
  };
  check();
  setInterval(check, CHECK_INTERVAL_MS).unref();
}

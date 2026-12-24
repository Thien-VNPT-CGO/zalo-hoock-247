import React, { useEffect, useState } from 'react';
import { AlertTriangle, FolderOpen, Minimize2, ShieldCheck, Wifi, X } from 'lucide-react';
import type { AppSettings, PortalInfo } from '../../shared/types';

interface SettingsModalProps {
  settings: AppSettings;
  portal: PortalInfo;
  dataPath: string;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onOpenDataFolder: () => Promise<void>;
}

function messageOf(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^(?:Error:\s*)+/i, '')
    .trim();
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  portal,
  dataPath,
  onClose,
  onUpdateSettings,
  onOpenDataFolder,
}) => {
  const [portInput, setPortInput] = useState(String(settings.portalPort));
  const [portBusy, setPortBusy] = useState(false);
  const [portError, setPortError] = useState('');

  useEffect(() => {
    setPortInput(String(settings.portalPort));
  }, [settings.portalPort]);

  const handleSavePort = async () => {
    setPortError('');
    const parsed = Number(portInput.trim());
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      setPortError('Cổng portal phải là số nguyên từ 1024 đến 65535.');
      return;
    }
    if (parsed === settings.portalPort) return;
    setPortBusy(true);
    try {
      await onUpdateSettings({ portalPort: parsed });
    } catch (error) {
      setPortError(messageOf(error) || 'Không lưu được cổng portal.');
    } finally {
      setPortBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
      <div className="flex max-h-[88vh] w-full max-w-xl flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div>
            <h2 className="text-lg font-semibold text-white">Cài đặt hệ thống</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Tùy chọn vận hành Zalo Multi Chat
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white transition"
            title="Đóng"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-6">
          <label className="flex items-start justify-between gap-4 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 cursor-pointer hover:border-slate-700 transition">
            <div className="flex items-start gap-3">
              <Minimize2 className="h-4 w-4 text-emerald-400 mt-0.5 shrink-0" />
              <div>
                <div className="text-sm font-medium text-slate-100">
                  Thu nhỏ xuống khay hệ thống (System Tray) khi bấm dấu X
                </div>
                <div className="text-xs text-slate-400 mt-0.5">
                  Giữ app chạy ngầm cùng các Zalo PC đang mở. Chuột phải vào icon dưới khay đồng hồ để thoát hoàn toàn.
                </div>
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.minimizeToTray}
              onChange={(e) => void onUpdateSettings({ minimizeToTray: e.target.checked })}
              className="mt-1 h-4 w-4 rounded border-slate-600 bg-slate-900 text-sky-500"
            />
          </label>

          <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3.5 space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <Wifi
                  className={`mt-0.5 h-4 w-4 shrink-0 ${
                    portal.running ? 'text-emerald-400' : 'text-slate-500'
                  }`}
                />
                <div>
                  <div className="text-sm font-medium text-slate-100">
                    Bật Portal LAN cho nhân viên
                  </div>
                  <div className="mt-0.5 text-xs text-slate-400">
                    Nhân viên mở trình duyệt trong mạng LAN để xem và thao tác các Zalo PC được phân công.
                  </div>
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.portalEnabled}
                disabled={portBusy}
                onChange={(e) => {
                  setPortError('');
                  void onUpdateSettings({ portalEnabled: e.target.checked }).catch((error) => {
                    setPortError(messageOf(error) || 'Không cập nhật được portal.');
                  });
                }}
                className="mt-1 h-4 w-4 rounded border-slate-600 bg-slate-900 text-sky-500"
              />
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <label className="min-w-[140px] flex-1">
                <span className="mb-1 block text-[11px] font-medium text-slate-400">
                  Cổng portal (1024–65535)
                </span>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={portInput}
                  disabled={portBusy}
                  onChange={(e) => setPortInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleSavePort();
                  }}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                />
              </label>
              <button
                type="button"
                disabled={portBusy || portInput.trim() === String(settings.portalPort)}
                onClick={() => void handleSavePort()}
                className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition disabled:cursor-not-allowed disabled:opacity-50"
              >
                {portBusy ? 'Đang lưu...' : 'Lưu cổng'}
              </button>
            </div>

            {portError && (
              <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11.5px] text-rose-300">
                {portError}
              </p>
            )}

            <div
              className={`rounded-lg border px-3 py-2 text-[11.5px] ${
                portal.running
                  ? 'border-emerald-500/25 bg-emerald-500/5 text-emerald-200'
                  : portal.error
                    ? 'border-rose-500/25 bg-rose-500/5 text-rose-200'
                    : 'border-slate-800 bg-slate-900/70 text-slate-400'
              }`}
            >
              {portal.running ? (
                <div className="space-y-1">
                  <div className="font-medium">
                    Portal đang chạy ở cổng {portal.port}. Mở bằng một trong các địa chỉ:
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {portal.urls.map((url) => (
                      <code
                        key={url}
                        className="rounded-md bg-slate-950/70 px-1.5 py-0.5 font-mono text-[11px] text-emerald-200"
                      >
                        {url}
                      </code>
                    ))}
                  </div>
                </div>
              ) : portal.error ? (
                <span>{portal.error}</span>
              ) : settings.portalEnabled ? (
                <span>Đang khởi động portal...</span>
              ) : (
                <span>Portal đang tắt. Bật để nhân viên truy cập qua trình duyệt LAN.</span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              Portal dùng HTTP thường (không mã hóa) nên chỉ dùng trong mạng nội bộ tin cậy. Tài khoản nhân viên và phân công Zalo PC quản lý ở mục <strong className="text-slate-300">Nhân viên &amp; Portal</strong>.
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Thư mục dữ liệu ứng dụng
              </span>
              <button
                type="button"
                onClick={() => void onOpenDataFolder()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-800 transition"
              >
                <FolderOpen className="h-3.5 w-3.5 text-sky-400" />
                Mở thư mục
              </button>
            </div>
            <div className="rounded-lg bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-400 break-all">
              {dataPath}
            </div>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              Chứa cấu hình instance/proxy, bản portable Zalo PC và thư mục dựng tạm.
            </p>
          </div>

          <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-3.5 text-xs text-amber-100/80 space-y-1.5">
            <div className="flex items-center gap-1.5 font-semibold text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              Lưu ý khi dùng Zalo PC + proxy
            </div>
            <ul className="list-disc pl-4 space-y-1 text-amber-100/75">
              <li>
                Mỗi instance dùng profile riêng trong{' '}
                <span className="font-mono">%APPDATA%\ZaloData_ZPC_*</span>; không sửa/xóa profile hoặc dựng lại bản portable khi instance đang chạy.
              </li>
              <li>
                Zalo PC có cơ chế dự phòng <span className="font-mono">direct://</span>: nếu proxy hoặc cầu nối lỗi, Zalo có thể ra Internet bằng IP thật. Cuộc gọi/video và lưu lượng UDP cũng có thể không qua proxy.
              </li>
              <li>
                Thoát ứng dụng sẽ tự dừng toàn bộ instance Zalo PC đang chạy để tránh mất proxy.
              </li>
            </ul>
          </div>

          <div className="rounded-xl border border-sky-500/20 bg-sky-500/5 p-3.5 text-xs text-slate-300 space-y-1.5">
            <div className="flex items-center gap-1.5 font-semibold text-sky-300">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              Cửa sổ Zalo PC nhúng trong tool
            </div>
            <p className="text-slate-400 leading-relaxed">
              Khi đang xem một instance, cửa sổ Zalo PC được nhúng trực tiếp vào khung chính của tool; đóng khung hoặc mở hộp thoại chỉ ẩn cửa sổ khỏi giao diện quản trị, Zalo PC vẫn chạy và nhân viên vẫn xem được qua Portal LAN nếu instance đang chạy.
            </p>
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-800 px-6 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-slate-800 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 transition"
          >
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
};

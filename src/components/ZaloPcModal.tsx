import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  FolderOpen,
  Globe,
  Loader2,
  Eye,
  Monitor,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ZaloPcInstance,
  ZaloPcInstanceInput,
  ZaloPcProxyConfig,
  ZaloPcProxyProtocol,
  ZaloPcProxyTestResult,
  ZaloPcState,
} from '../../shared/types';

interface ZaloPcModalProps {
  zaloPc: ZaloPcState;
  onClose: () => void;
  onPreparePortable: () => Promise<void>;
  onChooseSource: () => Promise<boolean>;
  onResetSource: () => Promise<void>;
  onAddInstance: (input: ZaloPcInstanceInput) => Promise<void>;
  onUpdateInstance: (id: string, input: Partial<ZaloPcInstanceInput>) => Promise<void>;
  onDeleteInstance: (id: string) => Promise<void>;
  onStartInstance: (id: string) => Promise<void>;
  onStopInstance: (id: string) => Promise<void>;
  onViewInstance: (id: string) => void;
  onRefresh: () => Promise<void>;
  onTestProxy: (proxy: ZaloPcProxyConfig) => Promise<ZaloPcProxyTestResult>;
}

function messageOf(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^(?:Error:\s*)+/i, '')
    .trim();
}

function formatTime(timestamp: number | null): string {
  if (!timestamp) return '';
  try {
    return new Date(timestamp).toLocaleString('vi-VN');
  } catch {
    return new Date(timestamp).toString();
  }
}

export const ZaloPcModal: React.FC<ZaloPcModalProps> = ({
  zaloPc,
  onClose,
  onPreparePortable,
  onChooseSource,
  onResetSource,
  onAddInstance,
  onUpdateInstance,
  onDeleteInstance,
  onStartInstance,
  onStopInstance,
  onViewInstance,
  onRefresh,
  onTestProxy,
}) => {
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [proxyEnabled, setProxyEnabled] = useState(false);
  const [protocol, setProtocol] = useState<ZaloPcProxyProtocol>('http');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState('');
  const [listError, setListError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [proxyTest, setProxyTest] = useState<ZaloPcProxyTestResult | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    void onRefresh().catch(() => {});
    // Refresh running state once when the modal opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const portable = zaloPc.portable;
  const runningCount = Object.values(zaloPc.runtime).filter((state) => state.running).length;
  const anyRunning = runningCount > 0;

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setProxyEnabled(false);
    setProtocol('http');
    setHost('');
    setPort('');
    setUsername('');
    setPassword('');
    setProxyTest(null);
    setFormError('');
  };

  const openCreate = () => {
    resetForm();
    setFormOpen(true);
  };

  const openEdit = (instance: ZaloPcInstance) => {
    setEditingId(instance.id);
    setName(instance.name);
    setProxyEnabled(instance.proxy.enabled);
    setProtocol(instance.proxy.protocol);
    setHost(instance.proxy.host);
    setPort(instance.proxy.port !== null ? String(instance.proxy.port) : '');
    setUsername(instance.proxy.username);
    setPassword(instance.proxy.password);
    setProxyTest(null);
    setFormError('');
    setFormOpen(true);
  };

  const closeForm = () => {
    setFormOpen(false);
    resetForm();
  };

  const buildProxy = (): ZaloPcProxyConfig | null => {
    const trimmedHost = host.trim();
    const trimmedPort = port.trim();
    const parsedPort = trimmedPort ? Number(trimmedPort) : null;
    if (proxyEnabled) {
      if (!trimmedHost) {
        setFormError('Vui lòng nhập địa chỉ proxy (host/IP)');
        return null;
      }
      if (/[\s/]/.test(trimmedHost)) {
        setFormError('Địa chỉ proxy chỉ gồm IP hoặc tên miền, không kèm http:// hay dấu /');
        return null;
      }
      if (
        parsedPort === null ||
        !Number.isInteger(parsedPort) ||
        parsedPort < 1 ||
        parsedPort > 65535
      ) {
        setFormError('Cổng proxy phải là số nguyên từ 1 đến 65535');
        return null;
      }
      if (password && !username.trim()) {
        setFormError('Đã nhập mật khẩu proxy nhưng thiếu tài khoản');
        return null;
      }
    }
    return {
      enabled: proxyEnabled,
      protocol,
      host: trimmedHost,
      port: parsedPort,
      username: username.trim(),
      password,
    };
  };

  const handleTestProxy = async () => {
    setFormError('');
    setProxyTest(null);
    const trimmedHost = host.trim();
    if (!trimmedHost) {
      setFormError('Nhập host/IP proxy trước khi kiểm tra');
      return;
    }
    const parsedPort = Number(port.trim());
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      setFormError('Cổng proxy không hợp lệ');
      return;
    }
    setTesting(true);
    try {
      const result = await onTestProxy({
        enabled: true,
        protocol,
        host: trimmedHost,
        port: parsedPort,
        username: username.trim(),
        password,
      });
      setProxyTest(result);
    } catch (error) {
      setProxyTest({ ok: false, latencyMs: null, error: messageOf(error) });
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError('');
    const proxy = buildProxy();
    if (!proxy) return;
    setBusy('form');
    try {
      if (editingId) {
        await onUpdateInstance(editingId, { name: name.trim(), proxy });
      } else {
        await onAddInstance({ name: name.trim(), proxy });
      }
      closeForm();
    } catch (error) {
      setFormError(messageOf(error));
    } finally {
      setBusy(null);
    }
  };

  const handlePrepare = async () => {
    setListError('');
    setBusy('prepare');
    try {
      await onPreparePortable();
    } catch (error) {
      setListError(messageOf(error));
    } finally {
      setBusy(null);
    }
  };

  const handleChooseSource = async () => {
    setListError('');
    setBusy('source');
    try {
      await onChooseSource();
    } catch (error) {
      setListError(messageOf(error));
    } finally {
      setBusy(null);
    }
  };

  const handleResetSource = async () => {
    setListError('');
    setBusy('source');
    try {
      await onResetSource();
    } catch (error) {
      setListError(messageOf(error));
    } finally {
      setBusy(null);
    }
  };

  const handleRefresh = async () => {
    setListError('');
    setBusy('refresh');
    try {
      await onRefresh();
    } catch (error) {
      setListError(messageOf(error));
    } finally {
      setBusy(null);
    }
  };

  const handleStart = async (instance: ZaloPcInstance) => {
    setListError('');
    setBusy(`inst:${instance.id}`);
    try {
      await onStartInstance(instance.id);
    } catch (error) {
      setListError(messageOf(error));
    } finally {
      setBusy(null);
    }
  };

  const handleStop = async (instance: ZaloPcInstance) => {
    setListError('');
    setBusy(`inst:${instance.id}`);
    try {
      await onStopInstance(instance.id);
    } catch (error) {
      setListError(messageOf(error));
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async (instance: ZaloPcInstance) => {
    const confirmed = window.confirm(
      `Xóa Zalo PC "${instance.name}"?\nThư mục profile %APPDATA%\\${instance.dataFolder} (cookie, phiên đăng nhập Zalo PC) sẽ bị xóa vĩnh viễn.`,
    );
    if (!confirmed) return;
    setListError('');
    setBusy(`inst:${instance.id}`);
    try {
      await onDeleteInstance(instance.id);
    } catch (error) {
      setListError(messageOf(error));
    } finally {
      setBusy(null);
    }
  };

  const preparing = portable.preparing || busy === 'prepare';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/15 text-sky-300">
              <Monitor className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold text-white">Zalo PC — nhiều instance + proxy riêng</h2>
                <span className="rounded-md bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                  Beta
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Mỗi instance Zalo PC dùng profile và proxy riêng, chạy ẩn và được nhúng trực tiếp vào giao diện tool.
              </p>
            </div>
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

        {/* Body */}
        <div className="flex-1 space-y-3.5 overflow-y-auto p-6">
          {/* Portable status */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-2.5">
                <Monitor className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium text-slate-100">
                      Bản portable Zalo PC
                    </span>
                    {portable.prepared ? (
                      <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                        Đã dựng {portable.builtVersion ?? ''}
                      </span>
                    ) : preparing ? (
                      <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                        Đang dựng...
                      </span>
                    ) : (
                      <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-400">
                        Chưa dựng
                      </span>
                    )}
                  </div>
                  <p
                    className={`mt-1 text-xs leading-relaxed ${
                      portable.message && !preparing && (listError || portable.message.includes('Không tìm thấy') || portable.message.includes('chưa được hỗ trợ'))
                        ? 'text-amber-200/90'
                        : 'text-slate-400'
                    }`}
                  >
                    {portable.message}
                  </p>
                  <div className="mt-2 space-y-0.5 text-[11px] text-slate-500">
                    <div className="break-all">
                      Nguồn:{' '}
                      <span className="font-mono text-slate-400">
                        {portable.sourcePath ?? 'Chưa tìm thấy'}
                        {portable.sourceVersion ? ` (${portable.sourceVersion})` : ''}
                      </span>
                    </div>
                    <div className="break-all">
                      Portable: <span className="font-mono text-slate-400">{portable.basePath}</span>
                    </div>
                    {portable.builtAt && (
                      <div>
                        Dựng lúc:{' '}
                        <span className="text-slate-400">{formatTime(portable.builtAt)}</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 flex-col items-end gap-1.5">
                <button
                  type="button"
                  disabled={!portable.canBuild || preparing || busy !== null || anyRunning}
                  onClick={() => void handlePrepare()}
                  title={
                    anyRunning
                      ? 'Dừng tất cả Zalo PC trước khi dựng lại bản portable'
                      : portable.prepared
                        ? 'Dựng lại bản portable từ nguồn Zalo PC hiện tại'
                        : 'Sao chép và patch bản Zalo PC portable'
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 transition disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {preparing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : portable.prepared ? (
                    <RefreshCw className="h-3.5 w-3.5" />
                  ) : (
                    <FolderOpen className="h-3.5 w-3.5" />
                  )}
                  {preparing
                    ? 'Đang dựng...'
                    : portable.prepared
                      ? 'Dựng lại bản portable'
                      : 'Dựng bản portable'}
                </button>
                <div className="flex items-center gap-1.5">
                  {portable.sourceOverride && (
                    <button
                      type="button"
                      disabled={busy !== null || portable.preparing}
                      onClick={() => void handleResetSource()}
                      className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-800 transition disabled:opacity-50"
                      title="Xóa đường dẫn tự chọn, quay lại tự động dò"
                    >
                      Tự động dò
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy !== null || portable.preparing}
                    onClick={() => void handleChooseSource()}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-800 transition disabled:opacity-50"
                  >
                    <FolderOpen className="h-3 w-3" />
                    Chọn nguồn...
                  </button>
                </div>
              </div>
            </div>

            {portable.needsRebuild && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-200">
                Zalo PC đã có phiên bản khác với bản portable. Hãy dừng hết instance và bấm{' '}
                <strong>Dựng lại bản portable</strong> để patch đúng phiên bản mới (nếu phiên bản đó
                còn hỗ trợ).
              </div>
            )}

            {!portable.prepared && portable.canBuild && !preparing && (
              <div className="rounded-lg border border-sky-500/20 bg-sky-500/5 px-3 py-2 text-[11px] leading-relaxed text-slate-300">
                Bấm <strong>Dựng bản portable</strong> một lần để tạo bản Zalo PC riêng trong thư mục
                dữ liệu của app (khoảng 400 MB; các tệp không sửa được hardlink tới bản cài thật để
                tiết kiệm dung lượng). Tool chỉ sửa bản sao, không đụng bản cài Zalo PC thật hay thư
                mục <span className="font-mono">ZaloData</span> thật.
              </div>
            )}

            {anyRunning && portable.prepared && (
              <p className="text-[11px] text-slate-500">
                Có {runningCount} instance đang chạy — dừng tất cả trước khi dựng lại bản portable.
              </p>
            )}
          </div>

          {/* Warnings */}
          <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-3.5 text-[11px] leading-relaxed text-amber-100/80 space-y-1">
            <div className="flex items-center gap-1.5 font-semibold text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              Lưu ý prototype (chỉ dùng nội bộ)
            </div>
            <ul className="list-disc space-y-0.5 pl-4">
              <li>
                Phụ thuộc phiên bản Zalo PC (đã thử với 26.12.10). Zalo PC cập nhật có thể làm bản
                portable lỗi thời hoặc không patch được.
              </li>
              <li>
                Proxy tích hợp của Zalo PC có cơ chế dự phòng{' '}
                <span className="font-mono">direct://</span>: nếu proxy lỗi hoặc sai xác thực, Zalo
                có thể ra Internet bằng IP thật. Cuộc gọi/video hoặc tiến trình native cũng có thể
                không qua proxy.
              </li>
              <li>
                Khi bật proxy, tool chạy cầu nối proxy nội bộ trên{' '}
                <span className="font-mono">127.0.0.1</span> (chỉ trong máy, tắt khi instance dừng).
                Đóng/thoát ứng dụng quản lý sẽ tự dừng các instance Zalo PC đang mở để tránh mất
                proxy.
              </li>
              <li>
                Khi đang mở, cửa sổ Zalo PC được nhúng trực tiếp vào khung chính của tool (không
                hiện cửa sổ rời trên desktop/taskbar). Bấm Đóng ở thanh trên để ẩn khung — Zalo PC
                vẫn chạy ẩn và mở lại từ danh sách bên trái.
              </li>
              <li>
                Zalo PC hiển thị bằng cửa sổ native nhúng, không phải stream ảnh, nên chuột/phím/
                kéo thả dùng như cửa sổ thật.
              </li>
            </ul>
          </div>

          {listError && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {listError}
            </div>
          )}

          {formOpen ? (
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">
                  {editingId ? 'Sửa Zalo PC' : 'Thêm Zalo PC'}
                </h3>
                <button
                  type="button"
                  onClick={closeForm}
                  disabled={busy === 'form'}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white transition disabled:opacity-50"
                  title="Đóng biểu mẫu"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-3.5">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Tên gợi nhớ
                  </label>
                  <input
                    type="text"
                    value={name}
                    maxLength={60}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="VD: Zalo bán hàng 1"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                  />
                </div>

                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-800 bg-slate-900/70 p-3">
                  <input
                    type="checkbox"
                    checked={proxyEnabled}
                    onChange={(event) => {
                      setProxyEnabled(event.target.checked);
                      setProxyTest(null);
                    }}
                    className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 text-sky-500"
                  />
                  <div>
                    <div className="text-sm font-medium text-slate-100">
                      Dùng proxy riêng cho instance này
                    </div>
                    <div className="mt-0.5 text-[11px] leading-relaxed text-slate-400">
                      Khi mở, Zalo PC đi qua cầu nối proxy nội bộ trên máy rồi tới proxy này (hỗ trợ
                      cả proxy cần tài khoản/mật khẩu). Bỏ chọn để dùng Internet trực tiếp (IP máy).
                    </div>
                  </div>
                </label>

                {proxyEnabled && (
                  <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                    <div className="grid grid-cols-3 gap-2">
                      <label className="block">
                        <span className="mb-1 block text-[11px] font-medium text-slate-300">
                          Giao thức
                        </span>
                        <select
                          value={protocol}
                          onChange={(event) =>
                            setProtocol(event.target.value === 'socks5' ? 'socks5' : 'http')
                          }
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
                        >
                          <option value="http">HTTP / HTTPS</option>
                          <option value="socks5">SOCKS5</option>
                        </select>
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[11px] font-medium text-slate-300">
                          Host / IP
                        </span>
                        <input
                          type="text"
                          value={host}
                          onChange={(event) => setHost(event.target.value)}
                          placeholder="127.0.0.1 hoặc proxy..."
                          spellCheck={false}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[11px] font-medium text-slate-300">
                          Cổng
                        </span>
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          value={port}
                          onChange={(event) => setPort(event.target.value)}
                          placeholder="8080"
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <label className="block">
                        <span className="mb-1 block text-[11px] font-medium text-slate-300">
                          Tài khoản (tùy chọn)
                        </span>
                        <input
                          type="text"
                          value={username}
                          onChange={(event) => setUsername(event.target.value)}
                          autoComplete="off"
                          spellCheck={false}
                          placeholder="Để trống nếu proxy không cần đăng nhập"
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[11px] font-medium text-slate-300">
                          Mật khẩu (tùy chọn)
                        </span>
                        <input
                          type="password"
                          value={password}
                          onChange={(event) => setPassword(event.target.value)}
                          autoComplete="new-password"
                          placeholder="Để trống nếu không có"
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-white placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={testing || busy === 'form'}
                        onClick={() => void handleTestProxy()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-slate-800 transition disabled:opacity-50"
                      >
                        {testing ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Globe className="h-3.5 w-3.5" />
                        )}
                        Kiểm tra kết nối TCP
                      </button>
                      {proxyTest &&
                        (proxyTest.ok ? (
                          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300">
                            <Check className="h-3.5 w-3.5" />
                            Kết nối được ({proxyTest.latencyMs} ms)
                          </span>
                        ) : (
                          <span className="text-[11px] text-rose-300">
                            {proxyTest.error ?? 'Không kết nối được'}
                          </span>
                        ))}
                    </div>

                    <p className="text-[10.5px] leading-relaxed text-slate-500">
                      Kiểm tra TCP chỉ xác nhận proxy mở cổng, chưa xác thực tài khoản/mật khẩu.
                      Zalo PC không nhận proxy có sẵn user:pass trong proxyRules (Chromium bỏ qua và
                      đi trực tiếp), nên tool dùng cầu nối nội bộ{' '}
                      <span className="font-mono">127.0.0.1</span> để gửi xác thực thay Zalo; mật
                      khẩu chỉ lưu trong cấu hình tool, không ghi vào{' '}
                      <span className="font-mono">config.json</span> của Zalo. Với SOCKS5, lưu lượng
                      UDP/cuộc gọi có thể không đi qua proxy.
                    </p>
                  </div>
                )}

                {formError && (
                  <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                    {formError}
                  </div>
                )}

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={closeForm}
                    disabled={busy === 'form'}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition disabled:opacity-50"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={busy === 'form'}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 transition disabled:opacity-50"
                  >
                    {busy === 'form' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {busy === 'form'
                      ? 'Đang lưu...'
                      : editingId
                        ? 'Lưu thay đổi'
                        : 'Thêm Zalo PC'}
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <div>
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Instance Zalo PC ({zaloPc.instances.length})
                  {runningCount > 0 && (
                    <span className="ml-1.5 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold normal-case text-emerald-300">
                      {runningCount} đang chạy
                    </span>
                  )}
                </h3>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy !== null || portable.preparing}
                    onClick={() => void handleRefresh()}
                    className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 transition disabled:opacity-50"
                    title="Làm mới trạng thái instance đang chạy"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${busy === 'refresh' ? 'animate-spin' : ''}`}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={openCreate}
                    disabled={busy === 'prepare' || portable.preparing}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 transition disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Thêm Zalo PC
                  </button>
                </div>
              </div>

              {zaloPc.instances.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-700 bg-slate-950/50 px-4 py-7 text-center">
                  <Monitor className="mx-auto h-7 w-7 text-slate-600" />
                  <p className="mt-2 text-sm font-medium text-slate-300">
                    Chưa có instance Zalo PC nào
                  </p>
                  <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-500">
                    Dựng bản portable Zalo PC (nếu chưa), sau đó bấm{' '}
                    <strong className="text-slate-400">Thêm Zalo PC</strong> để tạo một instance với
                    thư mục profile và proxy riêng. Mỗi instance chạy Zalo PC độc lập và hiển thị
                    trong khung chính của tool để đăng nhập nick riêng.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {zaloPc.instances.map((instance) => {
                    const runtime = zaloPc.runtime[instance.id] ?? {
                      running: false,
                      pid: null,
                      startedAt: null,
                      relayPort: null,
                      proxyWarning: null,
                      embedded: false,
                      embedWarning: null,
                    };
                    const busyInstance = busy === `inst:${instance.id}`;
                    const proxy = instance.proxy;
                    const actionsDisabled = busy !== null;
                    return (
                      <div
                        key={instance.id}
                        className={`rounded-xl border p-3 transition ${
                          runtime.running
                            ? 'border-emerald-500/30 bg-emerald-500/5'
                            : 'border-slate-800 bg-slate-950/70'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-sm font-semibold text-white">
                                {instance.name}
                              </span>
                              {runtime.running ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                                  Đang chạy{runtime.pid ? ` · PID ${runtime.pid}` : ''}
                                </span>
                              ) : (
                                <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-400">
                                  Đã dừng
                                </span>
                              )}
                            </div>
                            <div className="mt-1.5 space-y-0.5 text-[11px] text-slate-400">
                              <div className="break-all">
                                Profile:{' '}
                                <span className="font-mono text-slate-300">
                                  %APPDATA%\\{instance.dataFolder}
                                </span>
                              </div>
                              <div className="flex items-start gap-1.5">
                                <Globe
                                  className={`mt-0.5 h-3 w-3 shrink-0 ${
                                    proxy.enabled ? 'text-emerald-400' : 'text-slate-600'
                                  }`}
                                />
                                {proxy.enabled ? (
                                  <span className="min-w-0 break-words">
                                    Proxy:{' '}
                                    <span className="font-mono text-sky-300">
                                      {proxy.protocol}://{proxy.host}:{proxy.port ?? '?'}
                                    </span>
                                    {proxy.username && (
                                      <span className="text-slate-400">
                                        {' '}
                                        · user{' '}
                                        <span className="font-mono text-slate-300">
                                          {proxy.username}
                                        </span>
                                        {proxy.password ? ' · có mật khẩu' : ''}
                                      </span>
                                    )}
                                  </span>
                                ) : (
                                  <span>Không dùng proxy — ra Internet trực tiếp bằng IP máy</span>
                                )}
                              </div>
                              {proxy.enabled && runtime.running && runtime.relayPort && (
                                <div className="text-slate-500">
                                  Cầu nối proxy nội bộ:{' '}
                                  <span className="font-mono text-slate-400">
                                    127.0.0.1:{runtime.relayPort}
                                  </span>
                                </div>
                              )}
                            </div>
                            {runtime.proxyWarning && (
                              <p className="mt-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200">
                                {runtime.proxyWarning}
                              </p>
                            )}
                            {runtime.running && runtime.embedWarning && (
                              <p className="mt-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200">
                                {runtime.embedWarning}
                              </p>
                            )}
                            {runtime.lastError && (
                              <p className="mt-1.5 text-[11px] text-rose-300">{runtime.lastError}</p>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            {runtime.running ? (
                              <>
                                <button
                                  type="button"
                                  disabled={actionsDisabled}
                                  onClick={() => onViewInstance(instance.id)}
                                  title="Xem và thao tác Zalo PC ngay trong cửa sổ tool"
                                  className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-sky-500 transition disabled:opacity-50"
                                >
                                  <Eye className="h-3.5 w-3.5" />
                                  Xem
                                </button>
                                <button
                                  type="button"
                                  disabled={actionsDisabled}
                                  onClick={() => void handleStop(instance)}
                                  title="Dừng Zalo PC (buộc). Nên đóng cửa sổ Zalo bình thường trước nếu có thể."
                                  className="inline-flex items-center gap-1 rounded-lg bg-rose-600/90 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-rose-500 transition disabled:opacity-50"
                                >
                                  {busyInstance ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Square className="h-3.5 w-3.5" />
                                  )}
                                  Dừng
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={
                                  actionsDisabled ||
                                  !portable.prepared ||
                                  portable.preparing ||
                                  portable.needsRebuild
                                }
                                onClick={() => void handleStart(instance)}
                                title={
                                  !portable.prepared
                                    ? 'Chưa dựng bản portable'
                                    : portable.needsRebuild
                                      ? 'Cần dựng lại bản portable cho phiên bản Zalo PC hiện tại'
                                      : 'Mở Zalo PC và hiển thị trong tool'
                                }
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 transition disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                {busyInstance ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Play className="h-3.5 w-3.5" />
                                )}
                                Mở
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={actionsDisabled || runtime.running}
                              onClick={() => openEdit(instance)}
                              title={
                                runtime.running
                                  ? 'Dừng Zalo PC trước khi sửa cấu hình'
                                  : 'Sửa tên / cấu hình proxy'
                              }
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white transition disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Pencil className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              disabled={actionsDisabled || runtime.running}
                              onClick={() => void handleDelete(instance)}
                              title={
                                runtime.running
                                  ? 'Dừng Zalo PC trước khi xóa'
                                  : 'Xóa instance và thư mục profile'
                              }
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300 transition disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {zaloPc.instances.length > 0 && (
                <p className="mt-2.5 text-[11px] leading-relaxed text-slate-500">
                  Instance đang chạy phải bấm <strong className="text-slate-400">Dừng</strong> trước
                  khi sửa, xóa hoặc dựng lại bản portable. Nút Dừng dùng{' '}
                  <span className="font-mono">taskkill /T /F</span>; nên đóng cửa sổ Zalo bình thường
                  trước nếu cần an toàn dữ liệu.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

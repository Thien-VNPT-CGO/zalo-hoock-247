import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCheck,
  Clock,
  Loader2,
  Monitor,
  Users,
  X,
} from 'lucide-react';
import type { MessageAlert } from '../../shared/types';

interface AlertsModalProps {
  messageAlerts: MessageAlert[];
  onClose: () => void;
  onResolveAlert: (id: string) => Promise<void>;
  onResolveAll: () => Promise<number>;
}

export function formatClock(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleTimeString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

export function formatDateTime(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  } catch {
    return '';
  }
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0p';
  const totalMinutes = Math.floor(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) return `${hours}g ${minutes}p`;
  const seconds = Math.floor((ms % 60000) / 1000);
  if (totalMinutes === 0) return `${seconds}s`;
  return `${totalMinutes}p`;
}

function remainingLabel(alert: MessageAlert, now: number): string {
  if (alert.status === 'missed') return 'Đã quá hạn';
  const remaining = alert.receivedAt + alert.thresholdMs - now;
  if (remaining <= 0) return 'Sắp quá hạn';
  const total = Math.ceil(remaining / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `Còn ${minutes}:${String(seconds).padStart(2, '0')}`;
}

export const AlertsModal: React.FC<AlertsModalProps> = ({
  messageAlerts,
  onClose,
  onResolveAlert,
  onResolveAll,
}) => {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const activeAlerts = useMemo(
    () =>
      messageAlerts
        .filter((alert) => alert.status !== 'resolved')
        .sort((a, b) => {
          if (a.status !== b.status) return a.status === 'missed' ? -1 : 1;
          return a.receivedAt - b.receivedAt;
        }),
    [messageAlerts],
  );
  const resolvedAlerts = useMemo(
    () =>
      messageAlerts
        .filter((alert) => alert.status === 'resolved')
        .sort((a, b) => (b.resolvedAt ?? b.receivedAt) - (a.resolvedAt ?? a.receivedAt))
        .slice(0, 15),
    [messageAlerts],
  );
  const missedCount = activeAlerts.filter((alert) => alert.status === 'missed').length;
  const pendingCount = activeAlerts.filter((alert) => alert.status === 'pending').length;

  const handleResolve = async (id: string) => {
    setError('');
    setBusy(id);
    try {
      await onResolveAlert(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleResolveAll = async () => {
    setError('');
    setBusy('all');
    try {
      await onResolveAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const resolveReasonLabel = (alert: MessageAlert): string => {
    switch (alert.resolveReason) {
      case 'staff-input':
        return `Nhân viên ${alert.resolvedBy ?? ''} đã thao tác`.trim();
      case 'admin':
        return 'Quản trị viên đã xử lý';
      case 'instance-stopped':
        return 'Zalo PC đã dừng';
      case 'instance-deleted':
        return 'Zalo PC đã bị xóa';
      case 'portal-stopped':
        return 'Portal đã dừng';
      default:
        return alert.resolvedBy ?? 'Đã xử lý';
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 px-6 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold text-white">
              <Bell className="h-5 w-5 text-amber-400" />
              Cảnh báo tin nhắn khách hàng
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Cảnh báo khi nhân viên chat chưa xử lý tin nhắn khách hàng sau 15 phút. Quá hạn được
              tính từ lúc nhận tin nhắn mới nhất của khách.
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
          <div className="grid grid-cols-2 gap-2.5">
            <div
              className={`rounded-xl border p-3 ${
                missedCount > 0
                  ? 'border-rose-500/30 bg-rose-500/10'
                  : 'border-slate-800 bg-slate-950/60'
              }`}
            >
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Quá hạn chưa xử lý
              </div>
              <div
                className={`mt-1 text-2xl font-bold ${
                  missedCount > 0 ? 'text-rose-300' : 'text-slate-500'
                }`}
              >
                {missedCount}
              </div>
            </div>
            <div
              className={`rounded-xl border p-3 ${
                pendingCount > 0
                  ? 'border-amber-500/25 bg-amber-500/5'
                  : 'border-slate-800 bg-slate-950/60'
              }`}
            >
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Đang chờ xử lý
              </div>
              <div
                className={`mt-1 text-2xl font-bold ${
                  pendingCount > 0 ? 'text-amber-300' : 'text-slate-500'
                }`}
              >
                {pendingCount}
              </div>
            </div>
          </div>

          {error && (
            <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </p>
          )}

          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Tin nhắn cần xử lý ({activeAlerts.length})
            </span>
            {activeAlerts.length > 0 && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleResolveAll()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/20 transition disabled:opacity-50"
              >
                {busy === 'all' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCheck className="h-3.5 w-3.5" />
                )}
                Đánh dấu tất cả đã xử lý
              </button>
            )}
          </div>

          {activeAlerts.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-700 px-4 py-8 text-center">
              <Bell className="mx-auto mb-2 h-6 w-6 text-slate-600" />
              <p className="text-sm text-slate-400">Không có cảnh báo nào đang chờ xử lý</p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {activeAlerts.map((alert) => {
                const missed = alert.status === 'missed';
                const isBusy = busy === alert.id;
                return (
                  <div
                    key={alert.id}
                    className={`rounded-xl border p-3.5 ${
                      missed
                        ? 'border-rose-500/35 bg-rose-500/10'
                        : 'border-slate-800 bg-slate-950/60'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-semibold text-white">
                            {alert.customerName}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 text-[10.5px] text-sky-300">
                            <Monitor className="h-3 w-3" />
                            {alert.instanceName}
                          </span>
                          {missed ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/20 px-2 py-0.5 text-[10.5px] font-semibold text-rose-200">
                              <AlertTriangle className="h-3 w-3" />
                              Quá hạn xử lý
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10.5px] font-semibold text-amber-200">
                              <Clock className="h-3 w-3" />
                              {remainingLabel(alert, now)}
                            </span>
                          )}
                        </div>
                        <div className="rounded-lg bg-slate-900/80 px-2.5 py-2 text-xs text-slate-200 leading-relaxed break-words">
                          {alert.preview || '(không có nội dung)'}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                          <span>Nhận lúc {formatDateTime(alert.receivedAt)}</span>
                          {alert.lastMessageAt > alert.receivedAt && (
                            <span>Tin mới nhất {formatClock(alert.lastMessageAt)}</span>
                          )}
                          {alert.missedAt && <span>Quá hạn lúc {formatClock(alert.missedAt)}</span>}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                          <span className="inline-flex items-center gap-1">
                            <Users className="h-3 w-3 text-slate-500" />
                            Được gán: {alert.assignedStaffNames.length > 0 ? alert.assignedStaffNames.join(', ') : '(chưa có)'}
                          </span>
                          <span
                            className={
                              alert.onShiftStaffNames.length > 0
                                ? 'text-emerald-300'
                                : 'text-rose-300'
                            }
                          >
                            Trong ca:{' '}
                            {alert.onShiftStaffNames.length > 0
                              ? alert.onShiftStaffNames.join(', ')
                              : 'không có nhân viên nào'}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleResolve(alert.id)}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 transition disabled:opacity-50"
                      >
                        {isBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Check className="h-3.5 w-3.5" />
                        )}
                        Đã xử lý
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {resolvedAlerts.length > 0 && (
            <div className="space-y-2 pt-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Đã xử lý gần đây
              </div>
              <div className="space-y-1.5">
                {resolvedAlerts.map((alert) => (
                  <div
                    key={alert.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-950/40 px-3 py-2 text-[11.5px] text-slate-400"
                  >
                    <span className="min-w-0 truncate">
                      <strong className="text-slate-300">{alert.customerName}</strong>
                      {' · '}
                      {alert.instanceName}
                      {alert.preview ? ` — ${alert.preview}` : ''}
                    </span>
                    <span className="shrink-0 text-slate-500">
                      {resolveReasonLabel(alert)}
                      {alert.resolvedAt ? ` · ${formatClock(alert.resolvedAt)}` : ''}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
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

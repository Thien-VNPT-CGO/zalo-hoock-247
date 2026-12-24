import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  Clock,
  Eye,
  History,
  KeyRound,
  Loader2,
  Monitor,
  Pencil,
  Plus,
  Trash2,
  UserCheck,
  UserX,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import type {
  MessageAlert,
  PortalInfo,
  PortalViewerInfo,
  ShiftEndReason,
  StaffShift,
  StaffUser,
  StaffUserInput,
  ZaloPcInstance,
  ZaloPcRuntimeState,
} from '../../shared/types';
import { formatClock, formatDateTime, formatDuration } from './AlertsModal';

interface StaffModalProps {
  staffUsers: StaffUser[];
  staffShifts: StaffShift[];
  messageAlerts: MessageAlert[];
  zaloPcInstances: ZaloPcInstance[];
  zaloPcRuntime: Record<string, ZaloPcRuntimeState>;
  portal: PortalInfo;
  portalViewers: Record<string, PortalViewerInfo[]>;
  onClose: () => void;
  onAddStaff: (input: StaffUserInput) => Promise<void>;
  onUpdateStaff: (id: string, input: Partial<StaffUserInput>) => Promise<void>;
  onDeleteStaff: (id: string) => Promise<void>;
}

function shiftEndReasonLabel(reason: ShiftEndReason | null): string {
  switch (reason) {
    case 'logout':
      return 'Đăng xuất';
    case 'session-expired':
      return 'Hết phiên đăng nhập';
    case 'deactivated':
      return 'Tài khoản bị khóa';
    case 'deleted':
      return 'Tài khoản bị xóa';
    case 'replaced':
      return 'Đăng nhập thay thế';
    case 'portal-stopped':
      return 'Portal dừng';
    case 'disconnected':
      return 'Mất kết nối';
    default:
      return '';
  }
}

function messageOf(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^(?:Error:\s*)+/i, '')
    .trim();
}

function formatTime(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleDateString('vi-VN');
  } catch {
    return '';
  }
}

export const StaffModal: React.FC<StaffModalProps> = ({
  staffUsers,
  staffShifts,
  messageAlerts,
  zaloPcInstances,
  zaloPcRuntime,
  portal,
  portalViewers,
  onClose,
  onAddStaff,
  onUpdateStaff,
  onDeleteStaff,
}) => {
  const [now, setNow] = useState(Date.now());
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [active, setActive] = useState(true);
  const [assignedIds, setAssignedIds] = useState<string[]>([]);
  const [formError, setFormError] = useState('');
  const [listError, setListError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const viewersByUser = useMemo(() => {
    const map = new Map<string, Array<{ instanceId: string; instanceName: string }>>();
    for (const [instanceId, viewers] of Object.entries(portalViewers)) {
      const instanceName =
        zaloPcInstances.find((instance) => instance.id === instanceId)?.name ?? instanceId;
      for (const viewer of viewers) {
        const list = map.get(viewer.userId) ?? [];
        if (!list.some((item) => item.instanceId === instanceId)) {
          list.push({ instanceId, instanceName });
        }
        map.set(viewer.userId, list);
      }
    }
    return map;
  }, [portalViewers, zaloPcInstances]);

  const activeViewerCount = useMemo(
    () => Object.values(portalViewers).reduce((sum, viewers) => sum + viewers.length, 0),
    [portalViewers],
  );

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const activeShiftByUser = useMemo(() => {
    const map = new Map<string, StaffShift>();
    for (const shift of staffShifts) {
      if (shift.checkOutAt === null) map.set(shift.userId, shift);
    }
    return map;
  }, [staffShifts]);

  const activeShifts = useMemo(
    () =>
      staffShifts
        .filter((shift) => shift.checkOutAt === null)
        .sort((a, b) => a.checkInAt - b.checkInAt),
    [staffShifts],
  );

  const closedShifts = useMemo(
    () =>
      staffShifts
        .filter((shift) => shift.checkOutAt !== null)
        .sort((a, b) => (b.checkOutAt ?? 0) - (a.checkOutAt ?? 0))
        .slice(0, 12),
    [staffShifts],
  );

  const alertsByUser = useMemo(() => {
    const map = new Map<string, { pending: number; missed: number }>();
    const unresolved = messageAlerts.filter((alert) => alert.status !== 'resolved');
    for (const user of staffUsers) {
      let pending = 0;
      let missed = 0;
      for (const alert of unresolved) {
        if (!user.zaloPcInstanceIds.includes(alert.instanceId)) continue;
        if (alert.status === 'missed') missed += 1;
        else pending += 1;
      }
      map.set(user.id, { pending, missed });
    }
    return map;
  }, [messageAlerts, staffUsers]);

  const resetForm = () => {
    setEditingId(null);
    setDisplayName('');
    setUsername('');
    setPassword('');
    setActive(true);
    setAssignedIds([]);
    setFormError('');
  };

  const openCreate = () => {
    resetForm();
    setFormOpen(true);
  };

  const openEdit = (user: StaffUser) => {
    setEditingId(user.id);
    setDisplayName(user.displayName);
    setUsername(user.username);
    setPassword('');
    setActive(user.active);
    setAssignedIds([...user.zaloPcInstanceIds]);
    setFormError('');
    setFormOpen(true);
  };

  const closeForm = () => {
    setFormOpen(false);
    resetForm();
  };

  const toggleAssigned = (instanceId: string) => {
    setAssignedIds((prev) =>
      prev.includes(instanceId)
        ? prev.filter((id) => id !== instanceId)
        : [...prev, instanceId],
    );
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError('');
    const trimmedUsername = username.trim().toLowerCase();
    const trimmedName = displayName.trim();
    if (!/^[a-z0-9._-]{3,32}$/.test(trimmedUsername)) {
      setFormError('Tên đăng nhập phải dài 3–32 ký tự, chỉ gồm chữ thường, số và dấu . _ -');
      return;
    }
    if (!editingId && password.length < 6) {
      setFormError('Mật khẩu phải có ít nhất 6 ký tự');
      return;
    }
    if (editingId && password.length > 0 && password.length < 6) {
      setFormError('Mật khẩu phải có ít nhất 6 ký tự');
      return;
    }
    const validIds = new Set(zaloPcInstances.map((instance) => instance.id));
    const nextAssigned = assignedIds.filter((id) => validIds.has(id));

    setBusy(editingId ?? 'new');
    try {
      if (editingId) {
        const patch: Partial<StaffUserInput> = {
          username: trimmedUsername,
          displayName: trimmedName,
          active,
          zaloPcInstanceIds: nextAssigned,
        };
        if (password) patch.password = password;
        await onUpdateStaff(editingId, patch);
      } else {
        await onAddStaff({
          username: trimmedUsername,
          displayName: trimmedName,
          password,
          active,
          zaloPcInstanceIds: nextAssigned,
        });
      }
      closeForm();
    } catch (error) {
      setFormError(messageOf(error) || 'Không lưu được nhân viên.');
    } finally {
      setBusy(null);
    }
  };

  const handleToggleActive = async (user: StaffUser) => {
    setListError('');
    setBusy(user.id);
    try {
      await onUpdateStaff(user.id, { active: !user.active });
    } catch (error) {
      setListError(messageOf(error) || 'Không cập nhật được trạng thái nhân viên.');
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async (user: StaffUser) => {
    const confirmed = window.confirm(
      `Xóa nhân viên “${user.displayName || user.username}”? Tài khoản này sẽ không đăng nhập được vào portal nữa.`,
    );
    if (!confirmed) return;
    setListError('');
    setBusy(user.id);
    try {
      await onDeleteStaff(user.id);
      if (editingId === user.id) closeForm();
    } catch (error) {
      setListError(messageOf(error) || 'Không xóa được nhân viên.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 px-6 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold text-white">
              <Users className="h-5 w-5 text-sky-400" />
              Nhân viên &amp; Portal LAN
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Tạo tài khoản nhân viên và gán Zalo PC được phép xem/thao tác qua trình duyệt trong mạng LAN.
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
          <div
            className={`rounded-xl border p-3.5 ${
              portal.running
                ? 'border-emerald-500/25 bg-emerald-500/5'
                : 'border-slate-800 bg-slate-950/70'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Wifi
                  className={`h-4 w-4 shrink-0 ${
                    portal.running ? 'text-emerald-400' : 'text-slate-500'
                  }`}
                />
                <div>
                  <div className="text-sm font-medium text-slate-100">
                    {portal.running ? 'Portal LAN đang bật' : 'Portal LAN đang tắt'}
                  </div>
                  <div className="text-xs text-slate-400">
                    {portal.running
                      ? `Cổng ${portal.port} · ${activeViewerCount} lượt xem đang hoạt động · ${activeShifts.length} nhân viên trong ca`
                      : portal.error
                        ? portal.error
                        : 'Bật trong Cài đặt để nhân viên truy cập bằng trình duyệt.'}
                  </div>
                </div>
              </div>
              {portal.running && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {portal.urls.map((url) => (
                    <code
                      key={url}
                      className="rounded-lg border border-emerald-500/20 bg-slate-950/70 px-2 py-1 text-[11px] text-emerald-200"
                    >
                      {url}
                    </code>
                  ))}
                </div>
              )}
            </div>
          </div>

          {listError && (
            <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {listError}
            </p>
          )}

          {formOpen ? (
            <form
              onSubmit={(e) => void handleSubmit(e)}
              className="rounded-xl border border-sky-500/25 bg-slate-950/70 p-4 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
                  {editingId ? (
                    <>
                      <Pencil className="h-4 w-4 text-sky-400" />
                      Sửa nhân viên
                    </>
                  ) : (
                    <>
                      <Plus className="h-4 w-4 text-sky-400" />
                      Thêm nhân viên
                    </>
                  )}
                </h3>
                <button
                  type="button"
                  onClick={closeForm}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white transition"
                  title="Đóng biểu mẫu"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-300">Tên hiển thị</span>
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="vd: Nguyễn Văn A"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-300">
                    Tên đăng nhập
                  </span>
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="vd: nhanvien1"
                    autoComplete="off"
                    required
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-300">
                    {editingId ? 'Mật khẩu mới (để trống nếu không đổi)' : 'Mật khẩu'}
                  </span>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={editingId ? '••••••••' : 'Ít nhất 6 ký tự'}
                    autoComplete="new-password"
                    required={!editingId}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                  />
                </label>
                <label className="flex items-center gap-2.5 self-end rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={active}
                    onChange={(e) => setActive(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-sky-500"
                  />
                  <span className="text-sm text-slate-200">
                    Cho phép đăng nhập portal
                  </span>
                </label>
              </div>

              <div>
                <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Phân công Zalo PC ({assignedIds.length}/{zaloPcInstances.length})
                </div>
                {zaloPcInstances.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-slate-700 px-3 py-4 text-center text-xs text-slate-500">
                    Chưa có Zalo PC nào. Hãy thêm Zalo PC trước rồi quay lại phân công.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {zaloPcInstances.map((instance) => {
                      const checked = assignedIds.includes(instance.id);
                      const running = zaloPcRuntime[instance.id]?.running === true;
                      return (
                        <label
                          key={instance.id}
                          className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 cursor-pointer transition ${
                            checked
                              ? 'border-sky-500/40 bg-sky-500/10'
                              : 'border-slate-800 bg-slate-900/60 hover:border-slate-700'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleAssigned(instance.id)}
                            className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-sky-500"
                          />
                          <Monitor
                            className={`h-4 w-4 shrink-0 ${
                              running ? 'text-emerald-400' : 'text-slate-500'
                            }`}
                          />
                          <span className="min-w-0 flex-1 truncate text-sm text-slate-200">
                            {instance.name}
                          </span>
                          <span
                            className={`text-[10.5px] font-medium ${
                              running ? 'text-emerald-300' : 'text-slate-500'
                            }`}
                          >
                            {running ? 'Đang chạy' : 'Đã dừng'}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
                <p className="mt-2 text-[11px] text-slate-500">
                  Nhân viên chỉ thấy và thao tác được các Zalo PC được tick ở trên và chỉ khi Zalo PC đang chạy.
                </p>
              </div>

              {formError && (
                <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {formError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={closeForm}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 transition"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={busy !== null}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 transition disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy !== null ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  {editingId ? 'Lưu thay đổi' : 'Tạo nhân viên'}
                </button>
              </div>
            </form>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Danh sách nhân viên ({staffUsers.length})
              </span>
              <button
                type="button"
                onClick={openCreate}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition"
              >
                <Plus className="h-3.5 w-3.5" />
                Thêm nhân viên
              </button>
            </div>
          )}

          {!formOpen &&
            (staffUsers.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-700 px-4 py-10 text-center">
                <Users className="mx-auto mb-2 h-7 w-7 text-slate-600" />
                <p className="text-sm text-slate-400">Chưa có nhân viên nào</p>
                <p className="mt-1 text-xs text-slate-500">
                  Bấm “Thêm nhân viên” để tạo tài khoản đầu tiên và gán Zalo PC.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {staffUsers.map((user) => {
                  const viewing = viewersByUser.get(user.id) ?? [];
                  const isBusy = busy === user.id;
                  const activeShift = activeShiftByUser.get(user.id) ?? null;
                  const alertCounts = alertsByUser.get(user.id) ?? { pending: 0, missed: 0 };
                  return (
                    <div
                      key={user.id}
                      className={`rounded-xl border p-3.5 ${
                        user.active
                          ? 'border-slate-800 bg-slate-950/60'
                          : 'border-slate-800/70 bg-slate-950/30 opacity-80'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex min-w-0 items-start gap-3">
                          <div
                            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-sm font-bold ${
                              user.active
                                ? 'bg-gradient-to-br from-sky-500 to-blue-600 text-white'
                                : 'bg-slate-800 text-slate-500'
                            }`}
                          >
                            {(user.displayName || user.username).charAt(0).toUpperCase()}
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-sm font-semibold text-white">
                                {user.displayName || user.username}
                              </span>
                              <span className="text-xs text-slate-500">@{user.username}</span>
                              {user.active ? (
                                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-medium text-emerald-300">
                                  <UserCheck className="h-3 w-3" />
                                  Đang hoạt động
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10.5px] font-medium text-slate-400">
                                  <UserX className="h-3 w-3" />
                                  Đã khóa
                                </span>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
                              <span>Tạo ngày {formatTime(user.createdAt)}</span>
                              {activeShift ? (
                                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-300">
                                  <Clock className="h-3 w-3" />
                                  Trong ca từ {formatClock(activeShift.checkInAt)} (
                                  {formatDuration(now - activeShift.checkInAt)})
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10.5px] text-slate-500">
                                  <Clock className="h-3 w-3" />
                                  Chưa vào ca
                                </span>
                              )}
                              {alertCounts.missed > 0 && (
                                <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-rose-200">
                                  <Bell className="h-3 w-3" />
                                  {alertCounts.missed} quá hạn
                                </span>
                              )}
                              {alertCounts.pending > 0 && (
                                <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10.5px] font-semibold text-amber-200">
                                  <Bell className="h-3 w-3" />
                                  {alertCounts.pending} chờ xử lý
                                </span>
                              )}
                            </div>
                            <div className="mt-2 flex flex-wrap items-center gap-1.5">
                              {user.zaloPcInstanceIds.length === 0 ? (
                                <span className="text-[11px] text-amber-300/80">
                                  Chưa được phân công Zalo PC nào
                                </span>
                              ) : (
                                user.zaloPcInstanceIds.map((instanceId) => {
                                  const instance = zaloPcInstances.find(
                                    (item) => item.id === instanceId,
                                  );
                                  const running =
                                    zaloPcRuntime[instanceId]?.running === true;
                                  return (
                                    <span
                                      key={instanceId}
                                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300"
                                    >
                                      <span
                                        className={`h-1.5 w-1.5 rounded-full ${
                                          running ? 'bg-emerald-400' : 'bg-slate-600'
                                        }`}
                                      />
                                      {instance?.name ?? '(đã xóa)'}
                                    </span>
                                  );
                                })
                              )}
                            </div>
                            {viewing.length > 0 && (
                              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-sky-300">
                                <Eye className="h-3.5 w-3.5" />
                                Đang xem:
                                {viewing.map((item) => (
                                  <span
                                    key={item.instanceId}
                                    className="rounded-md bg-sky-500/10 px-1.5 py-0.5 text-sky-200"
                                  >
                                    {item.instanceName}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => openEdit(user)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11.5px] font-medium text-slate-200 hover:bg-slate-800 transition disabled:opacity-50"
                          >
                            <Pencil className="h-3.5 w-3.5 text-sky-400" />
                            Sửa
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggleActive(user)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11.5px] font-medium text-slate-200 hover:bg-slate-800 transition disabled:opacity-50"
                          >
                            <KeyRound
                              className={`h-3.5 w-3.5 ${
                                user.active ? 'text-amber-400' : 'text-emerald-400'
                              }`}
                            />
                            {user.active ? 'Khóa' : 'Mở khóa'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDelete(user)}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-[11.5px] font-medium text-rose-300 hover:bg-rose-500/20 transition disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                            Xóa
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}

          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Clock className="h-4 w-4 text-emerald-400" />
                Ca làm việc
                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-300">
                  {activeShifts.length} đang trong ca
                </span>
              </div>
              <span className="text-[11px] text-slate-500">
                Tự ghi giờ vào ca khi đăng nhập portal và giờ ra ca khi đăng xuất / hết phiên.
              </span>
            </div>

            {activeShifts.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-700 px-3 py-3 text-center text-xs text-slate-500">
                Hiện không có nhân viên nào trong ca.
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {activeShifts.map((shift) => (
                  <div
                    key={shift.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-slate-100">
                        {shift.displayName || shift.username}
                        <span className="ml-1.5 font-normal text-slate-500">@{shift.username}</span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-emerald-300">
                        Vào ca lúc {formatClock(shift.checkInAt)} · {formatDateTime(shift.checkInAt)}
                      </div>
                    </div>
                    <span className="shrink-0 rounded-md bg-slate-900/80 px-2 py-1 text-[11px] font-semibold text-emerald-200 tabular-nums">
                      {formatDuration(now - shift.checkInAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {closedShifts.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <History className="h-3.5 w-3.5" />
                  Lịch sử ca gần đây ({closedShifts.length})
                </div>
                <div className="overflow-hidden rounded-lg border border-slate-800">
                  <table className="w-full text-left text-[11.5px]">
                    <thead className="bg-slate-900/80 text-[10.5px] uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="px-2.5 py-1.5 font-medium">Nhân viên</th>
                        <th className="px-2.5 py-1.5 font-medium">Vào ca</th>
                        <th className="px-2.5 py-1.5 font-medium">Ra ca</th>
                        <th className="px-2.5 py-1.5 font-medium">Thời lượng</th>
                        <th className="px-2.5 py-1.5 font-medium">Kết thúc</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80 text-slate-300">
                      {closedShifts.map((shift) => (
                        <tr key={shift.id} className="hover:bg-slate-900/50">
                          <td className="px-2.5 py-1.5">
                            <span className="font-medium text-slate-200">
                              {shift.displayName || shift.username}
                            </span>
                            <span className="ml-1 text-slate-500">@{shift.username}</span>
                          </td>
                          <td className="whitespace-nowrap px-2.5 py-1.5 tabular-nums">
                            {formatDateTime(shift.checkInAt)}
                          </td>
                          <td className="whitespace-nowrap px-2.5 py-1.5 tabular-nums">
                            {shift.checkOutAt ? formatDateTime(shift.checkOutAt) : '—'}
                          </td>
                          <td className="whitespace-nowrap px-2.5 py-1.5 tabular-nums text-slate-400">
                            {shift.checkOutAt
                              ? formatDuration(shift.checkOutAt - shift.checkInAt)
                              : '—'}
                          </td>
                          <td className="whitespace-nowrap px-2.5 py-1.5 text-[11px] text-slate-400">
                            {shiftEndReasonLabel(shift.endReason)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {activeShifts.length === 0 && closedShifts.length === 0 && (
              <p className="text-[11px] text-slate-500">
                Chưa có dữ liệu ca làm việc. Khi nhân viên đăng nhập portal, giờ vào ca sẽ hiển thị tại đây.
              </p>
            )}
          </div>

          <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-3.5 text-xs text-amber-100/80 space-y-1.5">
            <div className="flex items-center gap-1.5 font-semibold text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              Lưu ý bảo mật Portal LAN
            </div>
            <ul className="list-disc pl-4 space-y-1 text-amber-100/75">
              <li>
                Portal hoạt động qua HTTP thường (không mã hóa) nên chỉ dùng trong mạng nội bộ tin cậy.
              </li>
              <li>
                Nhân viên chỉ xem/thao tác được Zalo PC đang chạy và đang được gán; không thấy proxy hay mật khẩu proxy.
              </li>
              <li>
                Khóa tài khoản hoặc bỏ gán Zalo PC sẽ ngắt lượt xem đang mở của nhân viên đó.
              </li>
            </ul>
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

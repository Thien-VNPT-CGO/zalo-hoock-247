import React, { useMemo, useState } from 'react';
import { Bell, Globe, Monitor, Plus, Search, Settings, Users, Wifi, WifiOff } from 'lucide-react';
import logoUrl from '../assets/logo.png';
import type {
  PortalInfo,
  ZaloPcInstance,
  ZaloPcRuntimeState,
} from '../../shared/types';

interface SidebarProps {
  zaloPcInstances: ZaloPcInstance[];
  zaloPcRuntime: Record<string, ZaloPcRuntimeState>;
  activeZaloPcStageId: string | null;
  onSelectZaloPc: (id: string) => void;
  onOpenSettings: () => void;
  onOpenZaloPc: () => void;
  onOpenStaff: () => void;
  onOpenAlerts: () => void;
  portal: PortalInfo;
  staffCount: number;
  activeShiftCount: number;
  activeAlertCount: number;
  missedAlertCount: number;
  activeViewerCount: number;
  zaloPcCount: number;
  zaloPcRunningCount: number;
}

export const Sidebar: React.FC<SidebarProps> = ({
  zaloPcInstances,
  zaloPcRuntime,
  activeZaloPcStageId,
  onSelectZaloPc,
  onOpenSettings,
  onOpenZaloPc,
  onOpenStaff,
  onOpenAlerts,
  portal,
  staffCount,
  activeShiftCount,
  activeAlertCount,
  missedAlertCount,
  activeViewerCount,
  zaloPcCount,
  zaloPcRunningCount,
}) => {
  const [search, setSearch] = useState('');

  const filteredInstances = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return zaloPcInstances;
    return zaloPcInstances.filter((instance) =>
      instance.name.toLowerCase().includes(q),
    );
  }, [zaloPcInstances, search]);

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-slate-800/90 bg-slate-900/95 select-none">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-800/90 px-4 py-3.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src={logoUrl}
            alt="Trung tâm quản lý mọi group Zalo"
            className="h-9 w-9 shrink-0 rounded-xl object-contain drop-shadow"
          />
          <div className="min-w-0">
            <h1 className="truncate text-sm font-bold text-white">Zalo Multi Chat</h1>
            <p className="text-[11px] text-slate-400">
              {zaloPcRunningCount}/{zaloPcCount} Zalo PC đang chạy
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenZaloPc}
          className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-600 text-white hover:bg-sky-500 transition shadow-sm"
          title="Quản lý Zalo PC"
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>

      {/* Search */}
      <div className="px-3 pt-3 pb-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Tìm Zalo PC..."
            className="w-full rounded-lg border border-slate-800 bg-slate-950/90 py-1.5 pl-8 pr-2.5 text-xs text-slate-200 placeholder-slate-500 focus:border-sky-500/70 focus:outline-none"
          />
        </div>
      </div>

      {/* Zalo PC instance list */}
      <div className="flex-1 overflow-y-auto px-2.5 py-1 space-y-1">
        <div className="mb-1.5 flex items-center justify-between px-1">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
            Zalo PC
          </span>
          <span className="text-[10px] font-medium text-slate-500">
            {zaloPcRunningCount}/{zaloPcCount} đang chạy
          </span>
        </div>

        {filteredInstances.length === 0 ? (
          <div className="px-3 py-8 text-center">
            <p className="text-xs text-slate-500">
              {zaloPcInstances.length === 0
                ? 'Chưa có Zalo PC nào. Bấm nút + để thêm instance đầu tiên.'
                : 'Không tìm thấy Zalo PC phù hợp.'}
            </p>
          </div>
        ) : (
          <div className="space-y-1">
            {filteredInstances.map((instance) => {
              const rt = zaloPcRuntime[instance.id];
              const isRunning = rt?.running === true;
              const isActive = activeZaloPcStageId === instance.id;
              return (
                <button
                  key={instance.id}
                  type="button"
                  onClick={() => onSelectZaloPc(instance.id)}
                  title={
                    isRunning
                      ? 'Xem Zalo PC trong tool'
                      : 'Zalo PC đang dừng — bấm để mở quản lý Zalo PC'
                  }
                  className={`flex w-full items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition ${
                    isActive
                      ? 'border-sky-500/40 bg-sky-500/12 text-white shadow-sm'
                      : isRunning
                        ? 'border-transparent text-slate-300 hover:bg-slate-800/70 hover:text-white'
                        : 'border-transparent text-slate-500 hover:bg-slate-800/50 hover:text-slate-300'
                  }`}
                >
                  <Monitor
                    className={`h-4 w-4 shrink-0 ${
                      isActive
                        ? 'text-sky-300'
                        : isRunning
                          ? 'text-sky-400'
                          : 'text-slate-600'
                    }`}
                  />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium">
                    {instance.name}
                  </span>
                  {isRunning && instance.proxy.enabled && (
                    <Globe className="h-3 w-3 shrink-0 text-emerald-400" />
                  )}
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      isRunning ? 'bg-emerald-400' : 'bg-slate-600'
                    }`}
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Footer actions */}
      <div className="border-t border-slate-800/90 p-2.5 space-y-1.5">
        <button
          type="button"
          onClick={onOpenZaloPc}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs font-medium text-slate-200 hover:border-sky-500/40 hover:bg-slate-800/80 transition"
        >
          <Monitor className="h-4 w-4 text-sky-400" />
          Quản lý Zalo PC
          {zaloPcCount > 0 && (
            <span className="rounded-full bg-slate-800 px-1.5 py-0.2 text-[10px] font-semibold text-slate-300">
              {zaloPcRunningCount}/{zaloPcCount}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={onOpenStaff}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs font-medium text-slate-200 hover:border-sky-500/40 hover:bg-slate-800/80 transition"
          title="Quản lý nhân viên, ca làm việc và Portal LAN"
        >
          <Users className="h-4 w-4 text-sky-400" />
          Nhân viên &amp; Portal
          {staffCount > 0 && (
            <span className="rounded-full bg-slate-800 px-1.5 py-0.2 text-[10px] font-semibold text-slate-300">
              {staffCount}
            </span>
          )}
          {activeShiftCount > 0 && (
            <span
              className="rounded-full bg-emerald-500/15 px-1.5 py-0.2 text-[10px] font-semibold text-emerald-300"
              title={`${activeShiftCount} nhân viên đang trong ca`}
            >
              {activeShiftCount} trong ca
            </span>
          )}
          {activeViewerCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-1.5 py-0.2 text-[10px] font-semibold text-sky-300">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              {activeViewerCount}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={onOpenAlerts}
          className={`flex w-full items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition ${
            missedAlertCount > 0
              ? 'border-rose-500/40 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20'
              : activeAlertCount > 0
                ? 'border-amber-500/35 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                : 'border-slate-800 bg-slate-950/70 text-slate-200 hover:border-sky-500/40 hover:bg-slate-800/80'
          }`}
          title="Cảnh báo tin nhắn khách hàng chưa xử lý"
        >
          <Bell
            className={`h-4 w-4 ${
              missedAlertCount > 0
                ? 'text-rose-300'
                : activeAlertCount > 0
                  ? 'text-amber-300'
                  : 'text-slate-400'
            }`}
          />
          Cảnh báo tin nhắn
          {activeAlertCount > 0 && (
            <span
              className={`rounded-full px-1.5 py-0.2 text-[10px] font-bold text-white ${
                missedAlertCount > 0 ? 'bg-rose-500' : 'bg-amber-500'
              }`}
            >
              {missedAlertCount > 0 ? missedAlertCount : activeAlertCount}
            </span>
          )}
        </button>
        <div className="flex items-center justify-between gap-2 px-1 pt-0.5">
          <span
            className="inline-flex min-w-0 items-center gap-1.5 text-[10.5px] text-slate-500"
            title={
              portal.running
                ? portal.urls.join('\n')
                : portal.error || 'Portal LAN đang tắt'
            }
          >
            {portal.running ? (
              <Wifi className="h-3 w-3 shrink-0 text-emerald-400" />
            ) : (
              <WifiOff className="h-3 w-3 shrink-0 text-slate-600" />
            )}
            <span className="truncate">
              {portal.running ? `Portal LAN :${portal.port}` : 'Portal LAN tắt'}
            </span>
          </span>
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
          >
            <Settings className="h-3.5 w-3.5" />
            Cài đặt
          </button>
        </div>
      </div>
    </aside>
  );
};

import React from 'react';
import { Bell, Clock, Eye, Globe, Monitor, Settings2, X } from 'lucide-react';

export interface TopBarZaloPcStage {
  name: string;
  running: boolean;
  pid: number | null;
  proxyLabel: string | null;
  portalViewers: string[];
}

interface TopBarProps {
  zaloPcStage: TopBarZaloPcStage | null;
  missedAlertCount: number;
  pendingAlertCount: number;
  activeShiftCount: number;
  onOpenAlerts: () => void;
  onOpenZaloPcManager: () => void;
  onCloseZaloPcStage: () => void;
}

const AlertBellButton: React.FC<{
  missedAlertCount: number;
  pendingAlertCount: number;
  onOpenAlerts: () => void;
}> = ({ missedAlertCount, pendingAlertCount, onOpenAlerts }) => {
  const total = missedAlertCount + pendingAlertCount;
  const hasMissed = missedAlertCount > 0;
  return (
    <button
      type="button"
      onClick={onOpenAlerts}
      className={`relative inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
        hasMissed
          ? 'border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
          : total > 0
            ? 'border-amber-500/35 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
            : 'border-slate-700/80 bg-slate-800/70 text-slate-200 hover:bg-slate-700'
      }`}
      title={
        hasMissed
          ? `${missedAlertCount} tin nhắn khách quá hạn chưa xử lý${pendingAlertCount > 0 ? `, ${pendingAlertCount} đang chờ` : ''}`
          : pendingAlertCount > 0
            ? `${pendingAlertCount} tin nhắn khách đang chờ xử lý`
            : 'Không có cảnh báo tin nhắn khách'
      }
    >
      <Bell
        className={`h-3.5 w-3.5 ${
          hasMissed ? 'text-rose-300' : total > 0 ? 'text-amber-300' : 'text-slate-400'
        } ${hasMissed ? 'animate-pulse' : ''}`}
      />
      <span className="hidden sm:inline">Cảnh báo</span>
      {total > 0 && (
        <span
          className={`inline-flex h-4 min-w-[1rem] items-center justify-center rounded-full px-1 text-[10px] font-bold text-white ${
            hasMissed ? 'bg-rose-500' : 'bg-amber-500'
          }`}
        >
          {hasMissed ? missedAlertCount : pendingAlertCount}
        </span>
      )}
    </button>
  );
};

export const TopBar: React.FC<TopBarProps> = ({
  zaloPcStage,
  missedAlertCount,
  pendingAlertCount,
  activeShiftCount,
  onOpenAlerts,
  onOpenZaloPcManager,
  onCloseZaloPcStage,
}) => {
  if (zaloPcStage) {
    return (
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-slate-800/90 bg-slate-900/80 px-4 select-none">
        <div className="flex items-center gap-2.5 min-w-0">
          <Monitor className="h-4 w-4 shrink-0 text-sky-400" />
          <span className="truncate text-sm font-semibold text-white">
            {zaloPcStage.name}
          </span>
          <span className="rounded-md bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
            Zalo PC
          </span>
          {zaloPcStage.running ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              Đang chạy{zaloPcStage.pid ? ` · PID ${zaloPcStage.pid}` : ''}
            </span>
          ) : (
            <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-400">
              Đã dừng
            </span>
          )}
          {zaloPcStage.proxyLabel && (
            <span
              className="hidden md:inline-flex items-center gap-1 rounded-full bg-slate-800/90 px-2 py-0.5 text-[11px] font-mono text-emerald-300"
              title={zaloPcStage.proxyLabel}
            >
              <Globe className="h-3 w-3" />
              {zaloPcStage.proxyLabel}
            </span>
          )}
          {zaloPcStage.portalViewers.length > 0 && (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-200"
              title={`Đang xem qua Portal LAN: ${zaloPcStage.portalViewers.join(', ')}`}
            >
              <Eye className="h-3 w-3" />
              {zaloPcStage.portalViewers.length} nhân viên đang xem
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {activeShiftCount > 0 && (
            <span
              className="hidden lg:inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-200"
              title="Nhân viên đang trong ca làm việc"
            >
              <Clock className="h-3 w-3" />
              {activeShiftCount} trong ca
            </span>
          )}
          <AlertBellButton
            missedAlertCount={missedAlertCount}
            pendingAlertCount={pendingAlertCount}
            onOpenAlerts={onOpenAlerts}
          />
          <button
            type="button"
            onClick={onOpenZaloPcManager}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
            title="Quản lý các instance Zalo PC + proxy"
          >
            <Settings2 className="h-3.5 w-3.5 text-sky-400" />
            <span className="hidden sm:inline">Quản lý Zalo PC</span>
          </button>
          <button
            type="button"
            onClick={onCloseZaloPcStage}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
            title="Đóng khung Zalo PC (Zalo vẫn chạy ẩn trong tool)"
          >
            <X className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Đóng</span>
          </button>
        </div>
      </header>
    );
  }

  return (
    <header className="flex h-12 shrink-0 items-center justify-between border-b border-slate-800/90 bg-slate-900/80 px-4 select-none">
      <div className="flex items-center gap-2.5 min-w-0">
        <Monitor className="h-4 w-4 shrink-0 text-sky-400" />
        <span className="truncate text-sm font-semibold text-white">Zalo PC</span>
        <span className="rounded-md bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
          Nhiều instance + proxy riêng
        </span>
        {activeShiftCount > 0 && (
          <span
            className="hidden md:inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-200"
            title="Nhân viên đang trong ca làm việc"
          >
            <Clock className="h-3 w-3" />
            {activeShiftCount} trong ca
          </span>
        )}
      </div>
      <div className="flex items-center gap-2">
        <AlertBellButton
          missedAlertCount={missedAlertCount}
          pendingAlertCount={pendingAlertCount}
          onOpenAlerts={onOpenAlerts}
        />
        <button
          type="button"
          onClick={onOpenZaloPcManager}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
          title="Quản lý các instance Zalo PC + proxy"
        >
          <Settings2 className="h-3.5 w-3.5 text-sky-400" />
          <span className="hidden sm:inline">Quản lý Zalo PC</span>
        </button>
      </div>
    </header>
  );
};

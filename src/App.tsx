import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Bell, Check, Monitor, Play, Settings2, ShieldCheck, Sparkles, Users, X } from 'lucide-react';
import logoUrl from './assets/logo.png';
import type {
  AppSettings,
  AppStateSnapshot,
  MessageAlert,
  StaffUserInput,
  ZaloPcInstanceInput,
  ZaloPcProxyConfig,
} from '../shared/types';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { SettingsModal } from './components/SettingsModal';
import { ZaloPcModal } from './components/ZaloPcModal';
import { ZaloPcStage } from './components/ZaloPcStage';
import { StaffModal } from './components/StaffModal';
import { AlertsModal, formatClock } from './components/AlertsModal';

export const App: React.FC = () => {
  const [snapshot, setSnapshot] = useState<AppStateSnapshot | null>(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [zaloPcModalOpen, setZaloPcModalOpen] = useState(false);
  const [staffModalOpen, setStaffModalOpen] = useState(false);
  const [alertsModalOpen, setAlertsModalOpen] = useState(false);
  const [zaloPcStageId, setZaloPcStageId] = useState<string | null>(null);
  const [missedToasts, setMissedToasts] = useState<MessageAlert[]>([]);
  const knownMissedRef = useRef<Set<string> | null>(null);
  const audioRef = useRef<AudioContext | null>(null);

  const anyModalOpen =
    settingsModalOpen || zaloPcModalOpen || staffModalOpen || alertsModalOpen;

  const staffUsers = snapshot?.staffUsers ?? [];
  const staffShifts = snapshot?.staffShifts ?? [];
  const messageAlerts = snapshot?.messageAlerts ?? [];
  const activeAlerts = useMemo(
    () => messageAlerts.filter((alert) => alert.status !== 'resolved'),
    [messageAlerts],
  );
  const missedAlerts = useMemo(
    () => activeAlerts.filter((alert) => alert.status === 'missed'),
    [activeAlerts],
  );
  const pendingAlertCount = activeAlerts.length - missedAlerts.length;
  const activeShiftCount = useMemo(
    () => staffShifts.filter((shift) => shift.checkOutAt === null).length,
    [staffShifts],
  );
  const portal = snapshot?.portal ?? {
    running: false,
    port: snapshot?.settings.portalPort ?? 8686,
    urls: [],
  };
  const portalViewers = snapshot?.portalViewers ?? {};
  const activeViewerCount = Object.values(portalViewers).reduce(
    (sum, viewers) => sum + viewers.length,
    0,
  );

  const zaloPcInstances = snapshot?.zaloPc.instances ?? [];
  const zaloPcRuntime = snapshot?.zaloPc.runtime ?? {};
  const stageInstance = zaloPcStageId
    ? (zaloPcInstances.find((instance) => instance.id === zaloPcStageId) ?? null)
    : null;

  useEffect(() => {
    let mounted = true;
    void window.zaloBridge.getState().then((initial) => {
      if (mounted) setSnapshot(initial);
    });
    const unsubscribe = window.zaloBridge.onStateChange((next) => {
      if (mounted) setSnapshot(next);
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    window.zaloBridge.setOverlayOpen(anyModalOpen);
  }, [anyModalOpen]);

  // Notify the admin with a persistent toast + sound whenever a customer message crosses the
  // 15-minute threshold without any staff input from the portal.
  useEffect(() => {
    if (!snapshot) return;
    const missed = snapshot.messageAlerts.filter((alert) => alert.status === 'missed');
    const missedById = new Map(missed.map((alert) => [alert.id, alert]));

    // Keep existing toasts up to date and drop ones that were handled.
    setMissedToasts((prev) =>
      prev
        .map((toast) => missedById.get(toast.id))
        .filter((alert): alert is MessageAlert => Boolean(alert)),
    );

    if (knownMissedRef.current === null) {
      knownMissedRef.current = new Set(missed.map((alert) => alert.id));
      if (missed.length > 0) {
        setMissedToasts(
          [...missed].sort((a, b) => (b.missedAt ?? 0) - (a.missedAt ?? 0)),
        );
      }
      return;
    }

    const known = knownMissedRef.current;
    const fresh: MessageAlert[] = [];
    for (const alert of missed) {
      if (known.has(alert.id)) continue;
      known.add(alert.id);
      fresh.push(alert);
    }
    if (fresh.length === 0) return;
    setMissedToasts((prev) => {
      const map = new Map(prev.map((alert) => [alert.id, alert]));
      for (const alert of fresh) map.set(alert.id, alert);
      return [...map.values()].sort((a, b) => (b.missedAt ?? 0) - (a.missedAt ?? 0));
    });
    playAlertChime();
  }, [snapshot]);

  const playAlertChime = () => {
    try {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      if (!audioRef.current) audioRef.current = new Ctor();
      const ctx = audioRef.current;
      void ctx.resume();
      const start = ctx.currentTime;
      [784, 523.25, 784].forEach((freq, index) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.value = freq;
        const at = start + index * 0.2;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.2, at + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.32);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(at);
        osc.stop(at + 0.34);
      });
    } catch {
      // Sound is best-effort; the toast + badge still warn the admin.
    }
  };

  const dismissMissedToast = (id: string) => {
    setMissedToasts((prev) => prev.filter((alert) => alert.id !== id));
  };

  const handleResolveAlert = async (id: string) => {
    await window.zaloBridge.resolveMessageAlert(id);
    setMissedToasts((prev) => prev.filter((alert) => alert.id !== id));
  };

  const handleResolveAllAlerts = async () => {
    const count = await window.zaloBridge.resolveAllMessageAlerts();
    setMissedToasts([]);
    return count;
  };

  // Close the stage if its instance was deleted from the manager.
  useEffect(() => {
    if (zaloPcStageId && !zaloPcInstances.some((instance) => instance.id === zaloPcStageId)) {
      setZaloPcStageId(null);
    }
  }, [zaloPcStageId, zaloPcInstances]);

  const settings = snapshot?.settings ?? {
    minimizeToTray: true,
    portalEnabled: true,
    portalPort: 8686,
  };

  const handleUpdateSettings = async (patch: Partial<AppSettings>) => {
    await window.zaloBridge.updateSettings(patch);
  };

  const handleAddStaff = async (input: StaffUserInput) => {
    await window.zaloBridge.addStaffUser(input);
  };

  const handleUpdateStaff = async (id: string, input: Partial<StaffUserInput>) => {
    await window.zaloBridge.updateStaffUser(id, input);
  };

  const handleDeleteStaff = async (id: string) => {
    await window.zaloBridge.deleteStaffUser(id);
  };

  const handlePrepareZaloPcPortable = async () => {
    await window.zaloBridge.prepareZaloPcPortable();
  };

  const handleChooseZaloPcSource = async () => {
    return window.zaloBridge.chooseZaloPcSource();
  };

  const handleResetZaloPcSource = async () => {
    await window.zaloBridge.resetZaloPcSource();
  };

  const handleAddZaloPcInstance = async (input: ZaloPcInstanceInput) => {
    await window.zaloBridge.addZaloPcInstance(input);
  };

  const handleUpdateZaloPcInstance = async (
    id: string,
    input: Partial<ZaloPcInstanceInput>,
  ) => {
    await window.zaloBridge.updateZaloPcInstance(id, input);
  };

  const handleDeleteZaloPcInstance = async (id: string) => {
    await window.zaloBridge.deleteZaloPcInstance(id);
  };

  const handleStartZaloPcInstance = async (id: string) => {
    await window.zaloBridge.startZaloPcInstance(id);
    setZaloPcModalOpen(false);
    setZaloPcStageId(id);
  };

  const handleStopZaloPcInstance = async (id: string) => {
    await window.zaloBridge.stopZaloPcInstance(id);
  };

  const handleViewZaloPcInstance = (id: string) => {
    setZaloPcModalOpen(false);
    setZaloPcStageId(id);
  };

  const handleSelectZaloPcInstance = (id: string) => {
    const rt = snapshot?.zaloPc.runtime[id];
    if (rt?.running) {
      setZaloPcStageId(id);
    } else {
      setZaloPcModalOpen(true);
    }
  };

  const handleRefreshZaloPc = async () => {
    await window.zaloBridge.refreshZaloPc();
  };

  const handleTestZaloPcProxy = async (proxy: ZaloPcProxyConfig) => {
    return window.zaloBridge.testZaloPcProxy(proxy);
  };

  if (!snapshot) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-950 text-slate-300">
        <div className="flex items-center gap-3">
          <img src={logoUrl} alt="" className="h-8 w-8 object-contain" />
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-sky-500 border-t-transparent" />
          <span className="text-sm">Đang khởi tạo Zalo Multi Chat...</span>
        </div>
      </div>
    );
  }

  const stageRuntime = stageInstance
    ? (zaloPcRuntime[stageInstance.id] ?? undefined)
    : undefined;
  const stagePortableReady =
    snapshot.zaloPc.portable.prepared &&
    !snapshot.zaloPc.portable.needsRebuild &&
    !snapshot.zaloPc.portable.preparing;
  const stageProxyLabel =
    stageInstance && stageInstance.proxy.enabled
      ? `${stageInstance.proxy.protocol}://${stageInstance.proxy.host}:${
          stageInstance.proxy.port ?? '?'
        }`
      : null;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-950 text-slate-100">
      <Sidebar
        zaloPcInstances={zaloPcInstances}
        zaloPcRuntime={zaloPcRuntime}
        activeZaloPcStageId={stageInstance?.id ?? null}
        onSelectZaloPc={handleSelectZaloPcInstance}
        onOpenSettings={() => setSettingsModalOpen(true)}
        onOpenZaloPc={() => setZaloPcModalOpen(true)}
        onOpenStaff={() => setStaffModalOpen(true)}
        onOpenAlerts={() => setAlertsModalOpen(true)}
        portal={portal}
        staffCount={staffUsers.length}
        activeShiftCount={activeShiftCount}
        activeAlertCount={activeAlerts.length}
        missedAlertCount={missedAlerts.length}
        activeViewerCount={activeViewerCount}
        zaloPcCount={snapshot.zaloPc.instances.length}
        zaloPcRunningCount={
          Object.values(snapshot.zaloPc.runtime).filter((state) => state.running).length
        }
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          zaloPcStage={
            stageInstance
              ? {
                  name: stageInstance.name,
                  running: stageRuntime?.running === true,
                  pid: stageRuntime?.pid ?? null,
                  proxyLabel: stageProxyLabel,
                  portalViewers: (portalViewers[stageInstance.id] ?? []).map(
                    (viewer) => viewer.displayName || viewer.username,
                  ),
                }
              : null
          }
          missedAlertCount={missedAlerts.length}
          pendingAlertCount={pendingAlertCount}
          activeShiftCount={activeShiftCount}
          onOpenAlerts={() => setAlertsModalOpen(true)}
          onOpenZaloPcManager={() => setZaloPcModalOpen(true)}
          onCloseZaloPcStage={() => setZaloPcStageId(null)}
        />

        <main className="relative flex-1 bg-slate-950 overflow-hidden">
          {stageInstance ? (
            <ZaloPcStage
              instance={stageInstance}
              runtime={stageRuntime}
              paused={anyModalOpen}
              canStart={stagePortableReady}
              onStart={() => handleStartZaloPcInstance(stageInstance.id)}
              onStop={() => handleStopZaloPcInstance(stageInstance.id)}
              onOpenManager={() => setZaloPcModalOpen(true)}
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center p-8">
              <div className="max-w-md text-center space-y-5">
                <img
                  src={logoUrl}
                  alt="Trung tâm quản lý mọi group Zalo"
                  className="mx-auto h-16 w-16 object-contain drop-shadow-xl"
                />
                <div className="space-y-2">
                  <h2 className="text-xl font-bold text-white">
                    Chào mừng đến với Zalo Multi Chat
                  </h2>
                  <p className="text-sm text-slate-400 leading-relaxed">
                    Quản lý nhiều Zalo PC với profile và proxy riêng, hiển thị trực tiếp trong
                    khung chính của tool.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2.5 text-left text-xs">
                  <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3">
                    <ShieldCheck className="h-4 w-4 text-emerald-400 mb-1.5" />
                    <div className="font-semibold text-slate-200">Cách ly &amp; proxy riêng</div>
                    <div className="text-slate-400 mt-0.5">
                      Mỗi instance dùng profile và cầu nối proxy riêng
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3">
                    <Sparkles className="h-4 w-4 text-sky-400 mb-1.5" />
                    <div className="font-semibold text-slate-200">Thao tác như cửa sổ thật</div>
                    <div className="text-slate-400 mt-0.5">
                      Zalo PC nhúng trực tiếp, dùng chuột/phím/paste bình thường
                    </div>
                  </div>
                </div>

                {zaloPcInstances.some((instance) => zaloPcRuntime[instance.id]?.running) && (
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {zaloPcInstances
                      .filter((instance) => zaloPcRuntime[instance.id]?.running)
                      .map((instance) => (
                        <button
                          key={instance.id}
                          type="button"
                          onClick={() => setZaloPcStageId(instance.id)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20 transition"
                        >
                          <Play className="h-3 w-3" />
                          Mở {instance.name}
                        </button>
                      ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setZaloPcModalOpen(true)}
                    className="inline-flex items-center gap-2 rounded-xl bg-sky-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-sky-500 transition shadow-lg shadow-sky-600/25"
                  >
                    <Settings2 className="h-4 w-4" />
                    Quản lý Zalo PC
                  </button>
                  <button
                    type="button"
                    onClick={() => setStaffModalOpen(true)}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800/70 px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-slate-700 transition"
                  >
                    <Users className="h-4 w-4 text-sky-400" />
                    Nhân viên &amp; Portal
                  </button>
                  <button
                    type="button"
                    onClick={() => setSettingsModalOpen(true)}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800/70 px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-slate-700 transition"
                  >
                    Cài đặt
                  </button>
                </div>
                {zaloPcInstances.length === 0 && (
                  <p className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                    <Monitor className="h-3.5 w-3.5" />
                    Bấm <strong className="text-slate-300">Quản lý Zalo PC</strong> để dựng bản
                    portable và thêm instance đầu tiên.
                  </p>
                )}
              </div>
            </div>
          )}
        </main>
      </div>

      {settingsModalOpen && (
        <SettingsModal
          settings={settings}
          portal={portal}
          dataPath={snapshot.dataPath}
          onClose={() => setSettingsModalOpen(false)}
          onUpdateSettings={handleUpdateSettings}
          onOpenDataFolder={() => window.zaloBridge.openDataFolder()}
        />
      )}

      {staffModalOpen && (
        <StaffModal
          staffUsers={staffUsers}
          staffShifts={staffShifts}
          messageAlerts={messageAlerts}
          zaloPcInstances={zaloPcInstances}
          zaloPcRuntime={zaloPcRuntime}
          portal={portal}
          portalViewers={portalViewers}
          onClose={() => setStaffModalOpen(false)}
          onAddStaff={handleAddStaff}
          onUpdateStaff={handleUpdateStaff}
          onDeleteStaff={handleDeleteStaff}
        />
      )}

      {alertsModalOpen && (
        <AlertsModal
          messageAlerts={messageAlerts}
          onClose={() => setAlertsModalOpen(false)}
          onResolveAlert={handleResolveAlert}
          onResolveAll={handleResolveAllAlerts}
        />
      )}

      {missedToasts.length > 0 && (
        <div className="pointer-events-none fixed bottom-4 right-4 z-40 flex w-[360px] max-w-[calc(100vw-2rem)] flex-col gap-2.5">
          {missedToasts.slice(0, 4).map((alert) => (
            <div
              key={alert.id}
              className="pointer-events-auto rounded-xl border border-rose-500/45 bg-slate-900/95 p-3.5 shadow-2xl shadow-rose-950/40 backdrop-blur"
            >
              <div className="flex items-start gap-2.5">
                <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-500/15 text-rose-300">
                  <AlertTriangle className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-rose-200">
                        Miss tin nhắn — {alert.instanceName}
                      </div>
                      <div className="mt-0.5 truncate text-sm font-semibold text-white">
                        {alert.customerName}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => dismissMissedToast(alert.id)}
                      className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white transition"
                      title="Ẩn thông báo"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <p className="mt-1.5 line-clamp-2 break-words text-xs leading-relaxed text-slate-300">
                    {alert.preview || '(không có nội dung)'}
                  </p>
                  <div className="mt-1 text-[11px] text-slate-500">
                    Nhận lúc {formatClock(alert.receivedAt)}
                    {alert.onShiftStaffNames.length > 0
                      ? ` · Trong ca: ${alert.onShiftStaffNames.join(', ')}`
                      : ' · Không có nhân viên trong ca'}
                  </div>
                  <div className="mt-2.5 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleResolveAlert(alert.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11.5px] font-semibold text-white hover:bg-emerald-500 transition"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Đã xử lý
                    </button>
                    <button
                      type="button"
                      onClick={() => setAlertsModalOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-[11.5px] font-medium text-slate-200 hover:bg-slate-700 transition"
                    >
                      <Bell className="h-3.5 w-3.5 text-amber-300" />
                      Xem chi tiết
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ))}
          {missedToasts.length > 4 && (
            <button
              type="button"
              onClick={() => setAlertsModalOpen(true)}
              className="pointer-events-auto rounded-lg border border-slate-700 bg-slate-900/90 px-3 py-1.5 text-[11.5px] text-slate-300 hover:bg-slate-800 transition"
            >
              +{missedToasts.length - 4} cảnh báo khác — xem tất cả
            </button>
          )}
        </div>
      )}

      {zaloPcModalOpen && (
        <ZaloPcModal
          zaloPc={snapshot.zaloPc}
          onClose={() => setZaloPcModalOpen(false)}
          onPreparePortable={handlePrepareZaloPcPortable}
          onChooseSource={handleChooseZaloPcSource}
          onResetSource={handleResetZaloPcSource}
          onAddInstance={handleAddZaloPcInstance}
          onUpdateInstance={handleUpdateZaloPcInstance}
          onDeleteInstance={handleDeleteZaloPcInstance}
          onStartInstance={handleStartZaloPcInstance}
          onStopInstance={handleStopZaloPcInstance}
          onViewInstance={handleViewZaloPcInstance}
          onRefresh={handleRefreshZaloPc}
          onTestProxy={handleTestZaloPcProxy}
        />
      )}
    </div>
  );
};

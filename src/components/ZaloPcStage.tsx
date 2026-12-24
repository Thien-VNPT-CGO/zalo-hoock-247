import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, Monitor, Play, Square } from 'lucide-react';
import type { ZaloPcInstance, ZaloPcRuntimeState } from '../../shared/types';

interface ZaloPcStageProps {
  instance: ZaloPcInstance;
  runtime: ZaloPcRuntimeState | undefined;
  paused: boolean;
  canStart: boolean;
  onStart: () => Promise<void>;
  onStop: () => Promise<void>;
  onOpenManager: () => void;
}

function messageOf(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^(?:Error:\s*)+/i, '')
    .trim();
}

export const ZaloPcStage: React.FC<ZaloPcStageProps> = ({
  instance,
  runtime,
  paused,
  canStart,
  onStart,
  onStop,
  onOpenManager,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const running = runtime?.running === true;
  const embedded = running && runtime?.embedded === true;

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    let raf = 0;
    const sendNow = () => {
      const rect = el.getBoundingClientRect();
      window.zaloBridge.setZaloPcStage({
        instanceId: instance.id,
        rect: {
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
        },
        visible: !paused && running,
      });
    };
    const push = () => {
      // Send immediately (works even when the window is occluded / throttled),
      // then once more after layout settles on the next frame.
      sendNow();
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(sendNow);
    };

    push();
    const observer = new ResizeObserver(push);
    observer.observe(el);
    window.addEventListener('resize', push);

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener('resize', push);
      window.zaloBridge.setZaloPcStage({
        instanceId: null,
        rect: null,
        visible: false,
      });
    };
  }, [instance.id, paused, running]);

  useEffect(() => {
    setActionError('');
  }, [instance.id, running]);

  const handleStart = async () => {
    setActionError('');
    setBusy(true);
    try {
      await onStart();
    } catch (error) {
      setActionError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    setActionError('');
    setBusy(true);
    try {
      await onStop();
    } catch (error) {
      setActionError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      ref={hostRef}
      className="relative h-full w-full overflow-hidden bg-slate-950"
    >
      {!running && (
        <div className="flex h-full w-full items-center justify-center p-8">
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-6 text-center space-y-4">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-sky-500/15 text-sky-300">
              <Monitor className="h-6 w-6" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-white">
                Zalo PC “{instance.name}” đang dừng
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                {runtime?.lastError
                  ? runtime.lastError
                  : canStart
                    ? 'Bấm Mở lại để khởi động Zalo PC với đúng profile và proxy riêng của instance này.'
                    : 'Chưa có bản portable Zalo PC hoặc cần dựng lại trước khi mở.'}
              </p>
            </div>
            {actionError && (
              <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {actionError}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                disabled={busy || !canStart}
                onClick={() => void handleStart()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                Mở lại
              </button>
              <button
                type="button"
                onClick={onOpenManager}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
              >
                <Monitor className="h-3.5 w-3.5 text-sky-400" />
                Quản lý Zalo PC
              </button>
            </div>
          </div>
        </div>
      )}

      {running && !embedded && (
        <div className="flex h-full w-full items-center justify-center p-8">
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-6 text-center space-y-3.5">
            {runtime?.embedWarning ? (
              <>
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-amber-500/15 text-amber-300">
                  <AlertTriangle className="h-6 w-6" />
                </div>
                <h3 className="text-sm font-semibold text-white">
                  Chưa hiển thị được Zalo PC trong tool
                </h3>
                <p className="text-xs leading-relaxed text-amber-200/90">
                  {runtime.embedWarning}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStop()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 transition disabled:opacity-50"
                  >
                    {busy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Square className="h-3.5 w-3.5" />
                    )}
                    Dừng Zalo PC
                  </button>
                  <button
                    type="button"
                    onClick={onOpenManager}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
                  >
                    Quản lý Zalo PC
                  </button>
                </div>
              </>
            ) : (
              <>
                <Loader2 className="mx-auto h-7 w-7 animate-spin text-sky-400" />
                <h3 className="text-sm font-semibold text-white">
                  Đang chờ cửa sổ Zalo PC “{instance.name}”...
                </h3>
                <p className="text-xs leading-relaxed text-slate-400">
                  Zalo PC đang khởi động và sẽ tự hiển thị trong khung này. Lần đầu có thể mất vài
                  giây.
                </p>
              </>
            )}
            {actionError && (
              <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {actionError}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

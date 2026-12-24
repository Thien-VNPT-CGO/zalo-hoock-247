import type { ZaloBridgeApi } from '../electron/preload';

declare global {
  interface Window {
    zaloBridge: ZaloBridgeApi;
  }
}

export {};

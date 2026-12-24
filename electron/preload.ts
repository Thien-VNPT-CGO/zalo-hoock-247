import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppSettings,
  AppStateSnapshot,
  MessageAlert,
  StaffUser,
  StaffUserInput,
  ZaloPcInstance,
  ZaloPcInstanceInput,
  ZaloPcProxyConfig,
  ZaloPcProxyTestResult,
  ZaloPcStageUpdate,
} from '../shared/types';

export interface ZaloBridgeApi {
  getState: () => Promise<AppStateSnapshot>;
  onStateChange: (callback: (snapshot: AppStateSnapshot) => void) => () => void;
  setOverlayOpen: (isOpen: boolean) => void;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  openDataFolder: () => Promise<void>;
  listStaffUsers: () => Promise<StaffUser[]>;
  addStaffUser: (input: StaffUserInput) => Promise<StaffUser>;
  updateStaffUser: (id: string, input: Partial<StaffUserInput>) => Promise<StaffUser>;
  deleteStaffUser: (id: string) => Promise<boolean>;
  resolveMessageAlert: (id: string) => Promise<MessageAlert | null>;
  resolveAllMessageAlerts: () => Promise<number>;
  prepareZaloPcPortable: () => Promise<void>;
  chooseZaloPcSource: () => Promise<boolean>;
  resetZaloPcSource: () => Promise<void>;
  addZaloPcInstance: (input: ZaloPcInstanceInput) => Promise<ZaloPcInstance>;
  updateZaloPcInstance: (
    id: string,
    input: Partial<ZaloPcInstanceInput>,
  ) => Promise<ZaloPcInstance | null>;
  deleteZaloPcInstance: (id: string) => Promise<void>;
  startZaloPcInstance: (id: string) => Promise<void>;
  stopZaloPcInstance: (id: string) => Promise<void>;
  refreshZaloPc: () => Promise<void>;
  testZaloPcProxy: (proxy: ZaloPcProxyConfig) => Promise<ZaloPcProxyTestResult>;
  setZaloPcStage: (update: ZaloPcStageUpdate) => void;
}

const api: ZaloBridgeApi = {
  getState: () => ipcRenderer.invoke('app:get-state'),
  onStateChange: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: AppStateSnapshot) => {
      callback(snapshot);
    };
    ipcRenderer.on('app:state-changed', listener);
    return () => ipcRenderer.removeListener('app:state-changed', listener);
  },
  setOverlayOpen: (isOpen) => ipcRenderer.send('layout:set-overlay', isOpen),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  openDataFolder: () => ipcRenderer.invoke('app:open-data-folder'),
  listStaffUsers: () => ipcRenderer.invoke('staff:list'),
  addStaffUser: (input) => ipcRenderer.invoke('staff:add', input),
  updateStaffUser: (id, input) => ipcRenderer.invoke('staff:update', id, input),
  deleteStaffUser: (id) => ipcRenderer.invoke('staff:delete', id),
  resolveMessageAlert: (id) => ipcRenderer.invoke('alerts:resolve', id),
  resolveAllMessageAlerts: () => ipcRenderer.invoke('alerts:resolve-all'),
  prepareZaloPcPortable: () => ipcRenderer.invoke('zalo-pc:prepare-portable'),
  chooseZaloPcSource: () => ipcRenderer.invoke('zalo-pc:choose-source'),
  resetZaloPcSource: () => ipcRenderer.invoke('zalo-pc:reset-source'),
  addZaloPcInstance: (input) => ipcRenderer.invoke('zalo-pc:add-instance', input),
  updateZaloPcInstance: (id, input) =>
    ipcRenderer.invoke('zalo-pc:update-instance', id, input),
  deleteZaloPcInstance: (id) => ipcRenderer.invoke('zalo-pc:delete-instance', id),
  startZaloPcInstance: (id) => ipcRenderer.invoke('zalo-pc:start-instance', id),
  stopZaloPcInstance: (id) => ipcRenderer.invoke('zalo-pc:stop-instance', id),
  refreshZaloPc: () => ipcRenderer.invoke('zalo-pc:refresh'),
  testZaloPcProxy: (proxy) => ipcRenderer.invoke('zalo-pc:test-proxy', proxy),
  setZaloPcStage: (update) => ipcRenderer.send('zalo-pc:set-stage', update),
};

contextBridge.exposeInMainWorld('zaloBridge', api);

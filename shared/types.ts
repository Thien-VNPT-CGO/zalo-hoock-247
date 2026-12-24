export type UserRole = 'admin' | 'staff';

export interface AppSettings {
  minimizeToTray: boolean;
  portalEnabled: boolean;
  portalPort: number;
}

export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ZaloPcProxyTestResult {
  ok: boolean;
  latencyMs: number | null;
  error?: string;
}

export type ZaloPcProxyProtocol = 'http' | 'socks5';

export interface ZaloPcProxyConfig {
  enabled: boolean;
  protocol: ZaloPcProxyProtocol;
  host: string;
  port: number | null;
  username: string;
  password: string;
}

export interface ZaloPcInstance {
  id: string;
  name: string;
  dataFolder: string;
  proxy: ZaloPcProxyConfig;
  createdAt: number;
}

export interface ZaloPcInstanceInput {
  name: string;
  proxy: ZaloPcProxyConfig;
}

export interface ZaloPcRuntimeState {
  running: boolean;
  pid: number | null;
  startedAt: number | null;
  relayPort: number | null;
  proxyWarning: string | null;
  /** True once the running Zalo PC window has been embedded in the tool window. */
  embedded: boolean;
  embedWarning: string | null;
  lastError?: string;
}

export interface ZaloPcHostRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ZaloPcStageUpdate {
  instanceId: string | null;
  rect: ViewportRect | null;
  visible: boolean;
}

export interface ZaloPcPortableStatus {
  prepared: boolean;
  preparing: boolean;
  basePath: string;
  sourcePath: string | null;
  sourceVersion: string | null;
  sourceOverride: boolean;
  builtVersion: string | null;
  builtAt: number | null;
  needsRebuild: boolean;
  canBuild: boolean;
  message: string;
}

export interface ZaloPcState {
  portable: ZaloPcPortableStatus;
  instances: ZaloPcInstance[];
  runtime: Record<string, ZaloPcRuntimeState>;
}

export interface StaffUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  active: boolean;
  zaloPcInstanceIds: string[];
  createdAt: number;
}

export interface StaffUserInput {
  username: string;
  displayName: string;
  password?: string;
  active: boolean;
  zaloPcInstanceIds: string[];
}

export interface PortalInfo {
  running: boolean;
  port: number;
  urls: string[];
  error?: string;
}

export interface PortalViewerInfo {
  instanceId: string;
  userId: string;
  username: string;
  displayName: string;
}

export type ShiftEndReason =
  | 'logout'
  | 'session-expired'
  | 'deactivated'
  | 'deleted'
  | 'replaced'
  | 'portal-stopped'
  | 'disconnected';

export interface StaffShift {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  checkInAt: number;
  checkOutAt: number | null;
  endReason: ShiftEndReason | null;
}

export type MessageAlertStatus = 'pending' | 'missed' | 'resolved';

export type MessageAlertResolveReason =
  | 'staff-input'
  | 'admin'
  | 'instance-stopped'
  | 'instance-deleted'
  | 'portal-stopped';

export interface MessageAlert {
  id: string;
  instanceId: string;
  instanceName: string;
  customerName: string;
  preview: string;
  receivedAt: number;
  lastMessageAt: number;
  missedAt: number | null;
  status: MessageAlertStatus;
  resolvedAt: number | null;
  resolvedBy: string | null;
  resolveReason: MessageAlertResolveReason | null;
  assignedStaffNames: string[];
  onShiftStaffNames: string[];
  thresholdMs: number;
}

export interface AppStateSnapshot {
  settings: AppSettings;
  dataPath: string;
  zaloPc: ZaloPcState;
  staffUsers: StaffUser[];
  staffShifts: StaffShift[];
  messageAlerts: MessageAlert[];
  portal: PortalInfo;
  /** Staff users currently viewing/controlling each Zalo PC instance via the LAN portal. */
  portalViewers: Record<string, PortalViewerInfo[]>;
}

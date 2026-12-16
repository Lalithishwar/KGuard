export type DeviceRole = 'parent' | 'child';

export type SyncMode = 'cloud' | 'local';

export type PairingStatus = 'waiting' | 'paired' | 'revoked';

export interface PermissionsState {
  allowLocation: boolean;
  allowContacts: boolean;
  allowRing: boolean;
  allowCheckIn: boolean;
  allowAppUsage: boolean;
  allowMessages: boolean;
  allowFolders: boolean;
}

export interface SafeZoneConfig {
  safeZoneName: string;
  safeZoneLat: number;
  safeZoneLng: number;
  safeZoneRadiusMeters: number;
}

export interface ProtectionConfig {
  tamperLockEnabled: boolean;
  guardianPinHash: string;
  dailyScreenLimitMinutes: number;
  bedtimeStart: string;
  bedtimeEnd: string;
  instantLockUntilMs?: number;
  uninstallLockRequired?: boolean;
}

export interface PairingSession extends PermissionsState, ProtectionConfig {
  id: string;
  parentUid: string;
  parentLabel: string;
  childUid: string;
  childLabel: string;
  codeHint: string;
  status: PairingStatus;
  stopRequestAtMs: number;
  batteryLevel: number;
  safeZoneName?: string;
  safeZoneLat?: number;
  safeZoneLng?: number;
  safeZoneRadiusMeters?: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface LiveLocation {
  lat: number;
  lng: number;
  accuracyMeters: number;
  speedMps: number;
  source: 'gps' | 'manual';
  updatedByUid: string;
  updatedAtMs: number;
}

export interface ChildContact {
  id: string;
  name: string;
  phone: string;
  relation: string;
  addedByUid: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export type SignalType =
  | 'ring'
  | 'location_request'
  | 'checkin'
  | 'sos'
  | 'app_installed'
  | 'tamper'
  | 'safety_message'
  | 'unknown_caller'
  | 'stream_request'
  | 'calls_sync_request';

export interface SafetySignal {
  id: string;
  type: SignalType;
  senderRole: DeviceRole;
  senderUid: string;
  message: string;
  status: 'active' | 'acknowledged';
  createdAtMs: number;
  updatedAtMs: number;
}

export type AppCategory =
  | 'Social'
  | 'Games'
  | 'Video'
  | 'Education'
  | 'Messaging'
  | 'Browser'
  | 'Other';

export interface TrackedApp {
  id: string;
  packageName: string;
  name: string;
  category: AppCategory;
  minutesUsedToday: number;
  dailyLimitMinutes: number;
  isHidden: boolean;
  isNewlyInstalled: boolean;
  installedAtMs: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export type MessageSource =
  | 'SMS'
  | 'WhatsApp'
  | 'Instagram'
  | 'Telegram'
  | 'Discord'
  | 'Other';

export type MessageSeverity = 'safe' | 'medium' | 'high';

export type MessageFlagCategory =
  | 'none'
  | 'scam'
  | 'threat'
  | 'grooming'
  | 'bullying'
  | 'self_harm';

export interface MonitoredMessage {
  id: string;
  senderName: string;
  senderHandle: string;
  appSource: MessageSource;
  body: string;
  severity: MessageSeverity;
  flagCategory: MessageFlagCategory;
  flagReason: string;
  reviewedByParent: boolean;
  receivedAtMs: number;
  expiresAtMs: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export type FolderFileKind = 'image' | 'pdf' | 'video' | 'audio' | 'document' | 'other';

export interface SharedFolderFile {
  id: string;
  folderId?: string;
  name: string;
  relativePath: string;
  mimeType: string;
  fileKind: FolderFileKind;
  sizeBytes: number;
  previewDataUrl: string;
  hasPreview: boolean;
  chunkCount?: number;
  createdAtMs: number;
}

export interface SharedFolder {
  id: string;
  name: string;
  androidPath: string;
  isShared: boolean;
  fileCount: number;
  totalSizeMb: number;
  sampleFiles: string[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface RoutePoint {
  id: string;
  lat: number;
  lng: number;
  accuracyMeters: number;
  speedMps: number;
  recordedAtMs: number;
  createdAtMs: number;
}

export type CallDirection = 'incoming' | 'outgoing' | 'missed' | 'rejected';

export type CallRiskLevel = 'safe' | 'medium' | 'high';

export interface CallLogEntry {
  id: string;
  phoneNumber: string;
  callerName: string;
  direction: CallDirection;
  durationSec: number;
  calledAtMs: number;
  isUnknownCaller: boolean;
  riskLevel: CallRiskLevel;
  riskReason: string;
  trustedByParent: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface AppNotificationEntry {
  id: string;
  appName: string;
  packageName: string;
  title: string;
  body: string;
  severity: MessageSeverity;
  flagCategory: MessageFlagCategory;
  flagReason: string;
  postedAtMs: number;
  expiresAtMs: number;
  createdAtMs: number;
}

export type StreamMode = 'screen' | 'camera' | 'audio';

export type StreamStatus = 'idle' | 'requested' | 'connecting' | 'live' | 'ended';

export type CameraFacing = 'environment' | 'user';

export interface LiveStreamSession {
  id: string;
  mode: StreamMode;
  status: StreamStatus;
  requestedByUid: string;
  offerSdp: string;
  answerSdp: string;
  parentIceCandidates: string[];
  childIceCandidates: string[];
  cameraFacing: CameraFacing;
  updatedAtMs: number;
}

export interface StreamMediaPacket {
  id: 'video' | 'audio';
  mediaType: 'video' | 'audio';
  mimeType: string;
  dataBase64: string;
  cameraFacing: CameraFacing;
  sampleRateHz: number;
  sequence: number;
  updatedAtMs: number;
}

export interface PushAlertPrefs {
  enabled: boolean;
  soundEnabled: boolean;
  sos: boolean;
  safetyMessages: boolean;
  unknownCallers: boolean;
  newApps: boolean;
  tamper: boolean;
  checkIn: boolean;
}

export interface GeneratedCredentials {
  code: string;
  password: string;
  pairingId: string;
  codeHint: string;
}

export interface LocalPairingRecord {
  session: PairingSession;
  location: LiveLocation | null;
  routePoints?: RoutePoint[];
  contacts: ChildContact[];
  callLogs?: CallLogEntry[];
  notifications?: AppNotificationEntry[];
  activeStream?: LiveStreamSession | null;
  streamMedia?: Partial<Record<'video' | 'audio', StreamMediaPacket>>;
  signals: SafetySignal[];
  apps: TrackedApp[];
  messages: MonitoredMessage[];
  folders: SharedFolder[];
  folderFiles?: Record<string, SharedFolderFile[]>;
  folderFileChunks?: Record<string, string[]>;
}

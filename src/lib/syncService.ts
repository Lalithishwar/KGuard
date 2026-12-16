import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import type {
  AppCategory,
  AppNotificationEntry,
  CallDirection,
  CallLogEntry,
  CameraFacing,
  ChildContact,
  DeviceRole,
  FolderFileKind,
  LiveLocation,
  LiveStreamSession,
  LocalPairingRecord,
  MessageSource,
  MonitoredMessage,
  PairingSession,
  PermissionsState,
  ProtectionConfig,
  RoutePoint,
  SafeZoneConfig,
  SafetySignal,
  SharedFolder,
  SharedFolderFile,
  SignalType,
  StreamMediaPacket,
  StreamMode,
  StreamStatus,
  SyncMode,
  TrackedApp,
} from '../types';
import {
  reassembleChunksToDataUrl,
  type UploadableFolderFileInput,
} from '../utils/fileMedia';
import {
  BLUEPRINT_LIMITS,
  derivePairingId,
  generatePairingCode,
  generatePairingPassword,
  sanitizeContactInput,
  sanitizeLabel,
  sanitizeSignalMessage,
} from '../utils/pairing';
import {
  analyzeMessageSafety,
  computeMessageExpiry,
  SEVEN_DAYS_MS,
} from '../utils/messageSafety';
import { hashGuardianPin } from '../utils/appControls';
import { shouldRecordRoutePoint, type RoutePointCandidate } from '../utils/routeHistory';
import {
  analyzeCallRisk,
  buildContactPhoneIndex,
  normalizePhoneDigits,
  type ParsedCallRecord,
} from '../utils/callSafety';
import {
  classifyAppNotification,
  computeNotificationFingerprint,
} from '../utils/notificationSync';

const lastRoutePointByPairing = new Map<string, RoutePointCandidate>();
const seenNotificationFingerprints = new Set<string>();

const LOCAL_STORAGE_KEY = 'kinguard_local_pairings_v2';
const LOCAL_CHANNEL_NAME = 'kinguard_sync_channel_v2';

const localChannel: BroadcastChannel | null =
  typeof window !== 'undefined' && 'BroadcastChannel' in window
    ? new BroadcastChannel(LOCAL_CHANNEL_NAME)
    : null;

function readLocalStore(): Record<string, LocalPairingRecord> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, LocalPairingRecord>;
  } catch {
    return {};
  }
}

function writeLocalStore(store: Record<string, LocalPairingRecord>) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(store));
    localChannel?.postMessage({ type: 'store-updated', ts: Date.now() });
    window.dispatchEvent(new CustomEvent('kinguard-local-sync'));
  } catch {
    // Ignore storage quota errors
  }
}

function subscribeLocal(emit: () => void): Unsubscribe {
  emit();
  const onStorage = (e: StorageEvent) => {
    if (e.key === LOCAL_STORAGE_KEY) emit();
  };
  const onCustom = () => emit();
  const onChannel = () => emit();
  window.addEventListener('storage', onStorage);
  window.addEventListener('kinguard-local-sync', onCustom);
  localChannel?.addEventListener('message', onChannel);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('kinguard-local-sync', onCustom);
    localChannel?.removeEventListener('message', onChannel);
  };
}

function toMs(value: unknown): number {
  if (value instanceof Timestamp) return value.toMillis();
  if (typeof value === 'number') return value;
  return Date.now();
}

function mapPairingDoc(id: string, data: Record<string, unknown>): PairingSession {
  return {
    id,
    parentUid: String(data.parentUid ?? ''),
    parentLabel: String(data.parentLabel ?? 'Parent Device'),
    childUid: String(data.childUid ?? ''),
    childLabel: String(data.childLabel ?? ''),
    codeHint: String(data.codeHint ?? '00'),
    status: (data.status as PairingSession['status']) ?? 'waiting',
    allowLocation: Boolean(data.allowLocation),
    allowContacts: Boolean(data.allowContacts),
    allowRing: Boolean(data.allowRing),
    allowCheckIn: Boolean(data.allowCheckIn),
    allowAppUsage: Boolean(data.allowAppUsage),
    allowMessages: Boolean(data.allowMessages),
    allowFolders: Boolean(data.allowFolders),
    tamperLockEnabled: Boolean(data.tamperLockEnabled),
    guardianPinHash: String(data.guardianPinHash ?? ''),
    dailyScreenLimitMinutes:
      typeof data.dailyScreenLimitMinutes === 'number' ? data.dailyScreenLimitMinutes : 0,
    bedtimeStart: String(data.bedtimeStart ?? ''),
    bedtimeEnd: String(data.bedtimeEnd ?? ''),
    stopRequestAtMs: typeof data.stopRequestAtMs === 'number' ? data.stopRequestAtMs : 0,
    batteryLevel: typeof data.batteryLevel === 'number' ? data.batteryLevel : -1,
    safeZoneName: typeof data.safeZoneName === 'string' ? data.safeZoneName : undefined,
    safeZoneLat: typeof data.safeZoneLat === 'number' ? data.safeZoneLat : undefined,
    safeZoneLng: typeof data.safeZoneLng === 'number' ? data.safeZoneLng : undefined,
    safeZoneRadiusMeters:
      typeof data.safeZoneRadiusMeters === 'number' ? data.safeZoneRadiusMeters : undefined,
    instantLockUntilMs:
      typeof data.instantLockUntilMs === 'number' ? data.instantLockUntilMs : 0,
    uninstallLockRequired: Boolean(data.uninstallLockRequired),
    createdAtMs: toMs(data.createdAt),
    updatedAtMs: toMs(data.updatedAt),
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`));
    }, ms);
    promise.then(
      (val) => {
        globalThis.clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        globalThis.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function createPairingViaRest(
  pairingId: string,
  payload: {
    parentUid: string;
    parentLabel: string;
    codeHint: string;
    tamperLockEnabled: boolean;
    guardianPinHash: string;
  }
): Promise<void> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in with Google to create a cloud pairing session.');
  }
  const idToken = await withTimeout(user.getIdToken(), 5000, 'Auth token fetch');
  const docBase = `projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents`;
  const commitUrl = `https://firestore.googleapis.com/v1/${docBase}:commit`;

  const body = {
    writes: [
      {
        update: {
          name: `${docBase}/pairings/${pairingId}`,
          fields: {
            parentUid: { stringValue: payload.parentUid },
            parentLabel: { stringValue: payload.parentLabel },
            childUid: { stringValue: '' },
            childLabel: { stringValue: '' },
            codeHint: { stringValue: payload.codeHint },
            status: { stringValue: 'waiting' },
            allowLocation: { booleanValue: false },
            allowContacts: { booleanValue: false },
            allowRing: { booleanValue: false },
            allowCheckIn: { booleanValue: false },
            allowAppUsage: { booleanValue: false },
            allowMessages: { booleanValue: false },
            allowFolders: { booleanValue: false },
            tamperLockEnabled: { booleanValue: payload.tamperLockEnabled },
            guardianPinHash: { stringValue: payload.guardianPinHash },
            dailyScreenLimitMinutes: { integerValue: '0' },
            bedtimeStart: { stringValue: '' },
            bedtimeEnd: { stringValue: '' },
            stopRequestAtMs: { integerValue: '0' },
            batteryLevel: { integerValue: '-1' },
          },
        },
        updateTransforms: [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      },
    ],
  };

  const controller = new AbortController();
  const abortTimer = globalThis.setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(commitUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => resp.statusText);
      throw new Error(`Cloud pairing write failed (${resp.status}): ${errText.slice(0, 180)}`);
    }
  } finally {
    globalThis.clearTimeout(abortTimer);
  }
}

export async function createPairingSession(
  mode: SyncMode,
  parentLabelRaw: string,
  initialGuardianPin?: string
): Promise<{ code: string; password: string; pairingId: string; session: PairingSession }> {
  const code = generatePairingCode();
  const password = generatePairingPassword();
  const pairingId = derivePairingId(code, password);
  const codeHint = code.slice(-2);
  const parentLabel = sanitizeLabel(parentLabelRaw, "Parent's Device", BLUEPRINT_LIMITS.parentLabelMax);
  const now = Date.now();
  const cleanPin = (initialGuardianPin ?? '').replace(/\D/g, '').slice(0, 6);
  const hasInitialPin = cleanPin.length >= 4 && cleanPin.length <= 6;
  const guardianPinHash = hasInitialPin ? hashGuardianPin(cleanPin, pairingId) : '';

  const baseSession: Omit<PairingSession, 'parentUid'> = {
    id: pairingId,
    parentLabel,
    childUid: '',
    childLabel: '',
    codeHint,
    status: 'waiting',
    allowLocation: false,
    allowContacts: false,
    allowRing: false,
    allowCheckIn: false,
    allowAppUsage: false,
    allowMessages: false,
    allowFolders: false,
    tamperLockEnabled: hasInitialPin,
    guardianPinHash,
    dailyScreenLimitMinutes: 0,
    bedtimeStart: '',
    bedtimeEnd: '',
    stopRequestAtMs: 0,
    batteryLevel: -1,
    createdAtMs: now,
    updatedAtMs: now,
  };

  if (mode === 'local') {
    const store = readLocalStore();
    const session: PairingSession = { ...baseSession, parentUid: 'local-parent' };
    store[pairingId] = {
      session,
      location: null,
      contacts: [],
      signals: [],
      apps: [],
      messages: [],
      folders: [],
      folderFiles: {},
    };
    writeLocalStore(store);
    return { code, password, pairingId, session };
  }

  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error('Please sign in with Google to create a cloud pairing session.');
  }

  const path = `pairings/${pairingId}`;
  try {
    // Race Firestore SDK write against a crisp 3.5s ceiling; if WebChannel stalls on mobile 5G/WebView,
    // immediately fall back to direct HTTPS Firestore REST :commit so QR & code generate in seconds!
    await withTimeout(
      setDoc(doc(db, 'pairings', pairingId), {
        parentUid: uid,
        parentLabel,
        childUid: '',
        childLabel: '',
        codeHint,
        status: 'waiting',
        allowLocation: false,
        allowContacts: false,
        allowRing: false,
        allowCheckIn: false,
        allowAppUsage: false,
        allowMessages: false,
        allowFolders: false,
        tamperLockEnabled: hasInitialPin,
        guardianPinHash,
        dailyScreenLimitMinutes: 0,
        bedtimeStart: '',
        bedtimeEnd: '',
        stopRequestAtMs: 0,
        batteryLevel: -1,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
      3500,
      'Cloud pairing creation'
    );
    return { code, password, pairingId, session: { ...baseSession, parentUid: uid } };
  } catch (sdkError) {
    const msg = sdkError instanceof Error ? sdkError.message : '';
    if (msg.includes('timed out') || msg.toLowerCase().includes('offline') || msg.toLowerCase().includes('unavailable')) {
      try {
        await createPairingViaRest(pairingId, {
          parentUid: uid,
          parentLabel,
          codeHint,
          tamperLockEnabled: hasInitialPin,
          guardianPinHash,
        });
        return { code, password, pairingId, session: { ...baseSession, parentUid: uid } };
      } catch (restError) {
        handleFirestoreError(restError, OperationType.CREATE, path);
      }
    }
    handleFirestoreError(sdkError, OperationType.CREATE, path);
  }
}

export async function lookupWaitingPairing(
  mode: SyncMode,
  code: string,
  password: string
): Promise<PairingSession | null> {
  const pairingId = derivePairingId(code, password);

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status !== 'waiting') return null;
    return record.session;
  }

  if (!auth.currentUser?.uid) {
    throw new Error('Please sign in with Google to verify a cloud pairing code.');
  }

  const path = `pairings/${pairingId}`;
  try {
    const docRef = doc(db, 'pairings', pairingId);
    const snap = await withTimeout(getDocFromServer(docRef), 4500, 'Pairing lookup').catch(() =>
      withTimeout(getDoc(docRef), 4500, 'Pairing cache lookup')
    );
    if (!snap.exists()) return null;
    const session = mapPairingDoc(snap.id, snap.data() as Record<string, unknown>);
    if (session.status !== 'waiting') return null;
    return session;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('insufficient')) {
      return null;
    }
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function completeChildPairing(
  mode: SyncMode,
  pairingId: string,
  childLabelRaw: string,
  permissions: PermissionsState,
  batteryLevel: number
): Promise<PairingSession> {
  const childLabel = sanitizeLabel(childLabelRaw, "Child's Phone", BLUEPRINT_LIMITS.childLabelMax);
  const safeBattery = Math.max(-1, Math.min(100, Math.round(batteryLevel)));
  const now = Date.now();

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status !== 'waiting') {
      throw new Error('This pairing code is no longer active. Ask your parent to generate a new one.');
    }
    record.session = {
      ...record.session,
      childUid: 'local-child',
      childLabel,
      status: 'paired',
      ...permissions,
      batteryLevel: safeBattery,
      updatedAtMs: now,
    };
    writeLocalStore(store);
    return record.session;
  }

  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error('Please sign in with Google to complete pairing.');
  }

  const path = `pairings/${pairingId}`;
  try {
    await updateDoc(doc(db, 'pairings', pairingId), {
      childUid: uid,
      childLabel,
      status: 'paired',
      allowLocation: permissions.allowLocation,
      allowContacts: permissions.allowContacts,
      allowRing: permissions.allowRing,
      allowCheckIn: permissions.allowCheckIn,
      allowAppUsage: permissions.allowAppUsage,
      allowMessages: permissions.allowMessages,
      allowFolders: permissions.allowFolders,
      batteryLevel: safeBattery,
      updatedAt: serverTimestamp(),
    });
    const snap = await getDoc(doc(db, 'pairings', pairingId));
    if (!snap.exists()) {
      throw new Error('Pairing document not found after update.');
    }
    return mapPairingDoc(snap.id, snap.data() as Record<string, unknown>);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateChildPermissions(
  mode: SyncMode,
  pairingId: string,
  permissions: PermissionsState,
  batteryLevel: number,
  childLabelRaw?: string
): Promise<void> {
  const safeBattery = Math.max(-1, Math.min(100, Math.round(batteryLevel)));
  const now = Date.now();

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status !== 'paired') return;
    record.session = {
      ...record.session,
      ...(childLabelRaw
        ? { childLabel: sanitizeLabel(childLabelRaw, record.session.childLabel, BLUEPRINT_LIMITS.childLabelMax) }
        : {}),
      ...permissions,
      batteryLevel: safeBattery,
      updatedAtMs: now,
    };
    if (!permissions.allowLocation) {
      record.location = null;
    }
    writeLocalStore(store);
    return;
  }

  const path = `pairings/${pairingId}`;
  try {
    const payload: Record<string, unknown> = {
      allowLocation: permissions.allowLocation,
      allowContacts: permissions.allowContacts,
      allowRing: permissions.allowRing,
      allowCheckIn: permissions.allowCheckIn,
      allowAppUsage: permissions.allowAppUsage,
      allowMessages: permissions.allowMessages,
      allowFolders: permissions.allowFolders,
      batteryLevel: safeBattery,
      updatedAt: serverTimestamp(),
    };
    if (childLabelRaw) {
      payload.childLabel = sanitizeLabel(childLabelRaw, "Child's Phone", BLUEPRINT_LIMITS.childLabelMax);
    }
    await updateDoc(doc(db, 'pairings', pairingId), payload);
    if (!permissions.allowLocation) {
      await deleteDoc(doc(db, 'pairings', pairingId, 'telemetry', 'live')).catch(() => {});
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateParentSafeZone(
  mode: SyncMode,
  pairingId: string,
  zone: SafeZoneConfig
): Promise<void> {
  const safeName = sanitizeLabel(zone.safeZoneName, 'Safe Zone', BLUEPRINT_LIMITS.safeZoneNameMax);
  const safeRadius = Math.max(
    BLUEPRINT_LIMITS.safeZoneRadiusMin,
    Math.min(BLUEPRINT_LIMITS.safeZoneRadiusMax, Math.round(zone.safeZoneRadiusMeters))
  );

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status === 'revoked') return;
    record.session = {
      ...record.session,
      safeZoneName: safeName,
      safeZoneLat: zone.safeZoneLat,
      safeZoneLng: zone.safeZoneLng,
      safeZoneRadiusMeters: safeRadius,
      updatedAtMs: Date.now(),
    };
    writeLocalStore(store);
    return;
  }

  const path = `pairings/${pairingId}`;
  try {
    await updateDoc(doc(db, 'pairings', pairingId), {
      safeZoneName: safeName,
      safeZoneLat: zone.safeZoneLat,
      safeZoneLng: zone.safeZoneLng,
      safeZoneRadiusMeters: safeRadius,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateParentProtectionConfig(
  mode: SyncMode,
  pairingId: string,
  config: Partial<ProtectionConfig> & { stopRequestAtMs?: number }
): Promise<void> {
  const payload: Record<string, unknown> = {};
  if (typeof config.tamperLockEnabled === 'boolean') {
    payload.tamperLockEnabled = config.tamperLockEnabled;
  }
  if (typeof config.guardianPinHash === 'string') {
    payload.guardianPinHash = config.guardianPinHash.slice(0, 32);
  }
  if (typeof config.dailyScreenLimitMinutes === 'number') {
    payload.dailyScreenLimitMinutes = Math.max(0, Math.min(1440, Math.round(config.dailyScreenLimitMinutes)));
  }
  if (typeof config.bedtimeStart === 'string') {
    payload.bedtimeStart = config.bedtimeStart.slice(0, 5);
  }
  if (typeof config.bedtimeEnd === 'string') {
    payload.bedtimeEnd = config.bedtimeEnd.slice(0, 5);
  }
  if (typeof config.instantLockUntilMs === 'number') {
    payload.instantLockUntilMs = Math.max(0, Math.min(9999999999999, Math.round(config.instantLockUntilMs)));
  }
  if (typeof config.uninstallLockRequired === 'boolean') {
    payload.uninstallLockRequired = config.uninstallLockRequired;
  }
  if (typeof config.stopRequestAtMs === 'number') {
    payload.stopRequestAtMs = Math.max(0, Math.round(config.stopRequestAtMs));
  }

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status === 'revoked') return;
    record.session = {
      ...record.session,
      ...payload,
      updatedAtMs: Date.now(),
    } as PairingSession;
    writeLocalStore(store);
    return;
  }

  const path = `pairings/${pairingId}`;
  try {
    await updateDoc(doc(db, 'pairings', pairingId), {
      ...payload,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function requestChildStopCoolingOff(
  mode: SyncMode,
  pairingId: string
): Promise<void> {
  const now = Date.now();
  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status !== 'paired') return;
    record.session = {
      ...record.session,
      stopRequestAtMs: now,
      updatedAtMs: now,
    };
    writeLocalStore(store);
  } else {
    const path = `pairings/${pairingId}`;
    try {
      await updateDoc(doc(db, 'pairings', pairingId), {
        stopRequestAtMs: now,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }

  await sendSafetySignal(mode, pairingId, {
    type: 'tamper',
    senderRole: 'child',
    message:
      'Child requested to stop supervision without Parent PIN. 24-hour cooling-off notice started (Play Protect compliant).',
  });
}

export async function revokeSupervision(mode: SyncMode, pairingId: string): Promise<void> {
  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record) return;
    record.session = {
      ...record.session,
      status: 'revoked',
      allowLocation: false,
      allowContacts: false,
      allowRing: false,
      allowCheckIn: false,
      allowAppUsage: false,
      allowMessages: false,
      allowFolders: false,
      updatedAtMs: Date.now(),
    };
    record.location = null;
    writeLocalStore(store);
    return;
  }

  const path = `pairings/${pairingId}`;
  try {
    await updateDoc(doc(db, 'pairings', pairingId), {
      status: 'revoked',
      allowLocation: false,
      allowContacts: false,
      allowRing: false,
      allowCheckIn: false,
      allowAppUsage: false,
      allowMessages: false,
      allowFolders: false,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteWaitingPairing(mode: SyncMode, pairingId: string): Promise<void> {
  if (mode === 'local') {
    const store = readLocalStore();
    delete store[pairingId];
    writeLocalStore(store);
    return;
  }

  const path = `pairings/${pairingId}`;
  try {
    await deleteDoc(doc(db, 'pairings', pairingId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// Telemetry (Live GPS Location)
// ---------------------------------------------------------------------------
export async function publishChildLocation(
  mode: SyncMode,
  pairingId: string,
  coords: { lat: number; lng: number; accuracyMeters: number; speedMps?: number; source: 'gps' | 'manual' }
): Promise<void> {
  const now = Date.now();
  const safeLat = Number.isFinite(coords.lat) ? Math.max(-90, Math.min(90, coords.lat)) : 0;
  const safeLng = Number.isFinite(coords.lng) ? Math.max(-180, Math.min(180, coords.lng)) : 0;
  const safeAccuracy = Number.isFinite(coords.accuracyMeters)
    ? Math.max(0, Math.min(50000, Math.round(coords.accuracyMeters)))
    : 25;
  const safeSpeed =
    typeof coords.speedMps === 'number' && Number.isFinite(coords.speedMps)
      ? Math.max(-1, Math.min(500, coords.speedMps))
      : -1;

  const candidate: RoutePointCandidate = {
    lat: safeLat,
    lng: safeLng,
    accuracyMeters: safeAccuracy,
    recordedAtMs: now,
  };
  const shouldAppendBreadcrumb = shouldRecordRoutePoint(
    lastRoutePointByPairing.get(pairingId) ?? null,
    candidate
  );

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status !== 'paired' || !record.session.allowLocation) return;
    record.location = {
      lat: safeLat,
      lng: safeLng,
      accuracyMeters: safeAccuracy,
      speedMps: safeSpeed,
      source: coords.source,
      updatedByUid: 'local-child',
      updatedAtMs: now,
    };
    if (shouldAppendBreadcrumb) {
      lastRoutePointByPairing.set(pairingId, candidate);
      const pt: RoutePoint = {
        id: `rp_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        lat: safeLat,
        lng: safeLng,
        accuracyMeters: safeAccuracy,
        speedMps: safeSpeed,
        recordedAtMs: now,
        createdAtMs: now,
      };
      record.routePoints = [...(record.routePoints ?? []), pt].slice(-120);
    }
    writeLocalStore(store);
    return;
  }

  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const path = `pairings/${pairingId}/telemetry/live`;
  try {
    await setDoc(doc(db, 'pairings', pairingId, 'telemetry', 'live'), {
      lat: safeLat,
      lng: safeLng,
      accuracyMeters: safeAccuracy,
      speedMps: safeSpeed,
      source: coords.source,
      updatedByUid: uid,
      updatedAt: serverTimestamp(),
    });
    if (shouldAppendBreadcrumb) {
      lastRoutePointByPairing.set(pairingId, candidate);
      const pointId = `rp_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      await setDoc(doc(db, 'pairings', pairingId, 'routePoints', pointId), {
        lat: safeLat,
        lng: safeLng,
        accuracyMeters: safeAccuracy,
        speedMps: safeSpeed,
        recordedAtMs: now,
        createdAt: serverTimestamp(),
      }).catch(() => {});
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------
export async function addChildContact(
  mode: SyncMode,
  pairingId: string,
  input: { name: string; phone: string; relation: string }
): Promise<ChildContact> {
  const sanitized = sanitizeContactInput(input.name, input.phone, input.relation);
  if (!sanitized.valid) {
    throw new Error(sanitized.error ?? 'Invalid contact details.');
  }

  const contactId = `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const now = Date.now();

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status !== 'paired') {
      throw new Error('Device must be paired before syncing contacts.');
    }
    const contact: ChildContact = {
      id: contactId,
      name: sanitized.name,
      phone: sanitized.phone,
      relation: sanitized.relation,
      addedByUid: 'local-child',
      createdAtMs: now,
      updatedAtMs: now,
    };
    record.contacts = [contact, ...record.contacts];
    writeLocalStore(store);
    return contact;
  }

  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Sign in required to sync contacts.');
  const path = `pairings/${pairingId}/contacts/${contactId}`;
  try {
    await setDoc(doc(db, 'pairings', pairingId, 'contacts', contactId), {
      name: sanitized.name,
      phone: sanitized.phone,
      relation: sanitized.relation,
      addedByUid: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return {
      id: contactId,
      name: sanitized.name,
      phone: sanitized.phone,
      relation: sanitized.relation,
      addedByUid: uid,
      createdAtMs: now,
      updatedAtMs: now,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function batchAddChildContacts(
  mode: SyncMode,
  pairingId: string,
  items: Array<{ name: string; phone: string; relation: string }>,
  onProgress?: (done: number, total: number) => void
): Promise<{ importedCount: number; skippedCount: number }> {
  const capped = items.slice(0, 1000);
  const validItems: Array<{ name: string; phone: string; relation: string }> = [];
  let skippedCount = 0;

  for (const item of capped) {
    const sanitized = sanitizeContactInput(item.name, item.phone, item.relation);
    if (sanitized.valid) {
      validItems.push({
        name: sanitized.name,
        phone: sanitized.phone,
        relation: sanitized.relation,
      });
    } else {
      skippedCount++;
    }
  }

  const total = validItems.length;
  if (total === 0) return { importedCount: 0, skippedCount };
  const now = Date.now();

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status !== 'paired') {
      throw new Error('Device must be paired before syncing contacts.');
    }
    const newDocs: ChildContact[] = validItems.map((item, idx) => ({
      id: `c_${now.toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      name: item.name,
      phone: item.phone,
      relation: item.relation,
      addedByUid: 'local-child',
      createdAtMs: now - idx,
      updatedAtMs: now - idx,
    }));
    record.contacts = [...newDocs, ...record.contacts].slice(0, 1200);
    writeLocalStore(store);
    onProgress?.(total, total);
    return { importedCount: total, skippedCount };
  }

  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Sign in required to sync contacts.');

  const CHUNK_SIZE = 100;
  let importedCount = 0;

  for (let start = 0; start < validItems.length; start += CHUNK_SIZE) {
    const chunk = validItems.slice(start, start + CHUNK_SIZE);
    const batch = writeBatch(db);
    chunk.forEach((item, idx) => {
      const contactId = `c_${now.toString(36)}_${start + idx}_${Math.random().toString(36).slice(2, 6)}`;
      batch.set(doc(db, 'pairings', pairingId, 'contacts', contactId), {
        name: item.name,
        phone: item.phone,
        relation: item.relation,
        addedByUid: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });
    try {
      await batch.commit();
      importedCount += chunk.length;
      onProgress?.(importedCount, total);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `pairings/${pairingId}/contacts`);
    }
  }

  return { importedCount, skippedCount };
}

export async function removeChildContact(
  mode: SyncMode,
  pairingId: string,
  contactId: string
): Promise<void> {
  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record) return;
    record.contacts = record.contacts.filter((c) => c.id !== contactId);
    writeLocalStore(store);
    return;
  }

  const path = `pairings/${pairingId}/contacts/${contactId}`;
  try {
    await deleteDoc(doc(db, 'pairings', pairingId, 'contacts', contactId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// Signals (Ring, Check-In, SOS, New App Installed, Tamper, Flagged Message)
// ---------------------------------------------------------------------------
export async function sendSafetySignal(
  mode: SyncMode,
  pairingId: string,
  params: { type: SignalType; senderRole: DeviceRole; message: string }
): Promise<SafetySignal> {
  const signalId = `sig_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const fallbackMsg =
    params.type === 'ring'
      ? 'Parent is ringing your phone'
      : params.type === 'location_request'
      ? 'Parent requested your instant live GPS location'
      : params.type === 'calls_sync_request'
      ? 'Parent requested latest device call logs sync now'
      : params.type === 'sos'
      ? 'Emergency SOS alert from child device'
      : params.type === 'tamper'
      ? 'Supervision tamper or PIN failure detected on child device'
      : params.type === 'app_installed'
      ? 'New Android app installed on child device'
      : params.type === 'safety_message'
      ? 'Flagged safety message detected on child device'
      : params.type === 'unknown_caller'
      ? 'High-risk unknown caller detected on child phone'
      : params.type === 'stream_request'
      ? 'Parent requested a transparent live safety stream'
      : 'Checked in safely';
  const cleanMsg = sanitizeSignalMessage(params.message, fallbackMsg);
  const now = Date.now();

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status !== 'paired') {
      throw new Error('Devices are not paired.');
    }
    const signal: SafetySignal = {
      id: signalId,
      type: params.type,
      senderRole: params.senderRole,
      senderUid: params.senderRole === 'parent' ? 'local-parent' : 'local-child',
      message: cleanMsg,
      status: 'active',
      createdAtMs: now,
      updatedAtMs: now,
    };
    record.signals = [signal, ...record.signals].slice(0, 50);
    writeLocalStore(store);
    return signal;
  }

  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Sign in required to send signals.');
  const path = `pairings/${pairingId}/signals/${signalId}`;
  try {
    await setDoc(doc(db, 'pairings', pairingId, 'signals', signalId), {
      type: params.type,
      senderRole: params.senderRole,
      senderUid: uid,
      message: cleanMsg,
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return {
      id: signalId,
      type: params.type,
      senderRole: params.senderRole,
      senderUid: uid,
      message: cleanMsg,
      status: 'active',
      createdAtMs: now,
      updatedAtMs: now,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function acknowledgeSignal(
  mode: SyncMode,
  pairingId: string,
  signalId: string
): Promise<void> {
  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record) return;
    record.signals = record.signals.map((sig) =>
      sig.id === signalId ? { ...sig, status: 'acknowledged', updatedAtMs: Date.now() } : sig
    );
    writeLocalStore(store);
    return;
  }

  const path = `pairings/${pairingId}/signals/${signalId}`;
  try {
    await updateDoc(doc(db, 'pairings', pairingId, 'signals', signalId), {
      status: 'acknowledged',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// ---------------------------------------------------------------------------
// Tracked Apps (Usage Analytics, New Install Notification, Hide & Time Limits)
// ---------------------------------------------------------------------------
export async function reportNewChildApp(
  mode: SyncMode,
  pairingId: string,
  input: { name: string; packageName?: string; category: AppCategory; minutesUsedToday?: number }
): Promise<TrackedApp> {
  const cleanName = sanitizeLabel(input.name, 'New Android App', BLUEPRINT_LIMITS.appNameMax);
  const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'app';
  const cleanPackage = sanitizeLabel(
    input.packageName || `com.android.${slug}`,
    `com.android.${slug}`,
    BLUEPRINT_LIMITS.appPackageMax
  );
  const safeMinutes = Math.max(0, Math.min(1440, Math.round(input.minutesUsedToday ?? 2)));
  const appId = `app_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const now = Date.now();

  const newApp: TrackedApp = {
    id: appId,
    packageName: cleanPackage,
    name: cleanName,
    category: input.category,
    minutesUsedToday: safeMinutes,
    dailyLimitMinutes: 0,
    isHidden: false,
    isNewlyInstalled: true,
    installedAtMs: now,
    createdAtMs: now,
    updatedAtMs: now,
  };

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status !== 'paired' || !record.session.allowAppUsage) {
      throw new Error('App usage permission must be enabled on child device.');
    }
    record.apps = [newApp, ...record.apps];
    writeLocalStore(store);
  } else {
    const path = `pairings/${pairingId}/apps/${appId}`;
    try {
      await setDoc(doc(db, 'pairings', pairingId, 'apps', appId), {
        packageName: newApp.packageName,
        name: newApp.name,
        category: newApp.category,
        minutesUsedToday: newApp.minutesUsedToday,
        dailyLimitMinutes: 0,
        isHidden: false,
        isNewlyInstalled: true,
        installedAtMs: now,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  // Immediately notify parent about the newly installed Android app
  await sendSafetySignal(mode, pairingId, {
    type: 'app_installed',
    senderRole: 'child',
    message: `New app installed: ${cleanName} (${input.category}) — tap Apps tab to set a time limit or hide it.`,
  });

  return newApp;
}

export async function logChildAppUsage(
  mode: SyncMode,
  pairingId: string,
  appId: string,
  nextMinutes: number
): Promise<void> {
  const safeMinutes = Math.max(0, Math.min(1440, Math.round(nextMinutes)));
  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record) return;
    record.apps = record.apps.map((a) =>
      a.id === appId ? { ...a, minutesUsedToday: safeMinutes, updatedAtMs: Date.now() } : a
    );
    writeLocalStore(store);
    return;
  }

  const path = `pairings/${pairingId}/apps/${appId}`;
  try {
    await updateDoc(doc(db, 'pairings', pairingId, 'apps', appId), {
      minutesUsedToday: safeMinutes,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateParentAppControl(
  mode: SyncMode,
  pairingId: string,
  appId: string,
  updates: { dailyLimitMinutes?: number; isHidden?: boolean; isNewlyInstalled?: boolean }
): Promise<void> {
  const payload: Record<string, unknown> = {};
  if (typeof updates.dailyLimitMinutes === 'number') {
    payload.dailyLimitMinutes = Math.max(0, Math.min(1440, Math.round(updates.dailyLimitMinutes)));
  }
  if (typeof updates.isHidden === 'boolean') {
    payload.isHidden = updates.isHidden;
  }
  if (typeof updates.isNewlyInstalled === 'boolean') {
    payload.isNewlyInstalled = updates.isNewlyInstalled;
  }

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record) return;
    record.apps = record.apps.map((a) =>
      a.id === appId ? ({ ...a, ...payload, updatedAtMs: Date.now() } as TrackedApp) : a
    );
    writeLocalStore(store);
    return;
  }

  const path = `pairings/${pairingId}/apps/${appId}`;
  try {
    await updateDoc(doc(db, 'pairings', pairingId, 'apps', appId), {
      ...payload,
      updatedAt: serverTimestamp(),
    });
    // Touch pairing updatedAt (allowed by firestore.rules Action 3) so the child APK's
    // 1-doc policy check detects the app block change immediately without polling apps!
    void updateDoc(doc(db, 'pairings', pairingId), {
      updatedAt: serverTimestamp(),
    }).catch(() => {
      // Best-effort wake bump
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// ---------------------------------------------------------------------------
// Incoming Messages (Safety Threat/Scam Classifier + 7-Day Auto-Delete)
// ---------------------------------------------------------------------------
export async function receiveChildMessage(
  mode: SyncMode,
  pairingId: string,
  input: { senderName: string; senderHandle: string; appSource: MessageSource; body: string }
): Promise<MonitoredMessage> {
  const cleanSender = sanitizeLabel(input.senderName, 'Unknown Sender', BLUEPRINT_LIMITS.messageSenderMax);
  const cleanHandle = sanitizeLabel(input.senderHandle, 'Unknown', BLUEPRINT_LIMITS.messageHandleMax);
  const cleanBody = input.body.trim().slice(0, BLUEPRINT_LIMITS.messageBodyMax);
  if (!cleanBody) {
    throw new Error('Message text cannot be empty.');
  }

  const scan = analyzeMessageSafety(cleanBody);
  const now = Date.now();
  const expiresAtMs = computeMessageExpiry(scan.severity, now, false);
  const msgId = `msg_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  const messageDoc: MonitoredMessage = {
    id: msgId,
    senderName: cleanSender,
    senderHandle: cleanHandle,
    appSource: input.appSource,
    body: cleanBody,
    severity: scan.severity,
    flagCategory: scan.flagCategory,
    flagReason: scan.flagReason.slice(0, BLUEPRINT_LIMITS.messageReasonMax),
    reviewedByParent: false,
    receivedAtMs: now,
    expiresAtMs,
    createdAtMs: now,
    updatedAtMs: now,
  };

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status !== 'paired' || !record.session.allowMessages) {
      throw new Error('Message safety monitoring is turned off on child device.');
    }
    record.messages = [messageDoc, ...record.messages];
    writeLocalStore(store);
  } else {
    const path = `pairings/${pairingId}/messages/${msgId}`;
    try {
      await setDoc(doc(db, 'pairings', pairingId, 'messages', msgId), {
        senderName: messageDoc.senderName,
        senderHandle: messageDoc.senderHandle,
        appSource: messageDoc.appSource,
        body: messageDoc.body,
        severity: messageDoc.severity,
        flagCategory: messageDoc.flagCategory,
        flagReason: messageDoc.flagReason,
        reviewedByParent: false,
        receivedAtMs: now,
        expiresAtMs,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  // If flagged as threat/scam/grooming/bullying, immediately notify Parent!
  if (scan.severity !== 'safe') {
    await sendSafetySignal(mode, pairingId, {
      type: 'safety_message',
      senderRole: 'child',
      message: `Flagged ${scan.flagCategory.toUpperCase()} message on ${input.appSource} from ${cleanSender}: ${scan.flagReason}`,
    });
  }

  return messageDoc;
}

export async function batchReceiveChildMessages(
  mode: SyncMode,
  pairingId: string,
  items: Array<{ senderName: string; senderHandle: string; appSource: MessageSource; body: string }>,
  onProgress?: (done: number, total: number) => void
): Promise<{ importedCount: number; flaggedCount: number }> {
  const capped = items.slice(0, 250);
  const now = Date.now();
  const prepared: MonitoredMessage[] = [];

  for (let i = 0; i < capped.length; i++) {
    const item = capped[i];
    const cleanBody = (item.body ?? '').trim().slice(0, BLUEPRINT_LIMITS.messageBodyMax);
    if (!cleanBody) continue;
    const cleanSender = sanitizeLabel(item.senderName, 'Unknown Sender', BLUEPRINT_LIMITS.messageSenderMax);
    const cleanHandle = sanitizeLabel(item.senderHandle, cleanSender, BLUEPRINT_LIMITS.messageHandleMax);
    const scan = analyzeMessageSafety(cleanBody);
    const receivedAtMs = now - i * 1000;
    const expiresAtMs = computeMessageExpiry(scan.severity, receivedAtMs, false);
    const msgId = `msg_${now.toString(36)}_${i}_${Math.random().toString(36).slice(2, 6)}`;

    prepared.push({
      id: msgId,
      senderName: cleanSender,
      senderHandle: cleanHandle,
      appSource: item.appSource,
      body: cleanBody,
      severity: scan.severity,
      flagCategory: scan.flagCategory,
      flagReason: scan.flagReason.slice(0, BLUEPRINT_LIMITS.messageReasonMax),
      reviewedByParent: false,
      receivedAtMs,
      expiresAtMs,
      createdAtMs: receivedAtMs,
      updatedAtMs: receivedAtMs,
    });
  }

  const total = prepared.length;
  if (total === 0) return { importedCount: 0, flaggedCount: 0 };
  const flaggedDocs = prepared.filter((m) => m.severity !== 'safe');

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status !== 'paired' || !record.session.allowMessages) {
      throw new Error('Message safety monitoring is turned off on child device.');
    }
    record.messages = [...prepared, ...record.messages].slice(0, 400);
    writeLocalStore(store);
    onProgress?.(total, total);
  } else {
    const CHUNK_SIZE = 100;
    let done = 0;
    for (let start = 0; start < prepared.length; start += CHUNK_SIZE) {
      const chunk = prepared.slice(start, start + CHUNK_SIZE);
      const batch = writeBatch(db);
      chunk.forEach((m) => {
        batch.set(doc(db, 'pairings', pairingId, 'messages', m.id), {
          senderName: m.senderName,
          senderHandle: m.senderHandle,
          appSource: m.appSource,
          body: m.body,
          severity: m.severity,
          flagCategory: m.flagCategory,
          flagReason: m.flagReason,
          reviewedByParent: false,
          receivedAtMs: m.receivedAtMs,
          expiresAtMs: m.expiresAtMs,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });
      try {
        await batch.commit();
        done += chunk.length;
        onProgress?.(done, total);
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `pairings/${pairingId}/messages`);
      }
    }
  }

  if (flaggedDocs.length > 0) {
    const first = flaggedDocs[0];
    const summary =
      flaggedDocs.length === 1
        ? `Flagged ${first.flagCategory.toUpperCase()} message on ${first.appSource} from ${first.senderName}: ${first.flagReason}`
        : `${flaggedDocs.length} flagged safety messages detected during bulk scan (including ${first.flagCategory.toUpperCase()} from ${first.senderName}).`;
    await sendSafetySignal(mode, pairingId, {
      type: 'safety_message',
      senderRole: 'child',
      message: summary,
    }).catch(() => {});
  }

  return { importedCount: total, flaggedCount: flaggedDocs.length };
}

export async function markMessageReviewed(
  mode: SyncMode,
  pairingId: string,
  messageId: string
): Promise<void> {
  const now = Date.now();
  const nextExpiry = now + SEVEN_DAYS_MS;

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record) return;
    record.messages = record.messages.map((m) =>
      m.id === messageId
        ? { ...m, reviewedByParent: true, expiresAtMs: nextExpiry, updatedAtMs: now }
        : m
    );
    writeLocalStore(store);
    return;
  }

  const path = `pairings/${pairingId}/messages/${messageId}`;
  try {
    await updateDoc(doc(db, 'pairings', pairingId, 'messages', messageId), {
      reviewedByParent: true,
      expiresAtMs: nextExpiry,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteMonitoredMessage(
  mode: SyncMode,
  pairingId: string,
  messageId: string
): Promise<void> {
  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record) return;
    record.messages = record.messages.filter((m) => m.id !== messageId);
    writeLocalStore(store);
    return;
  }

  const path = `pairings/${pairingId}/messages/${messageId}`;
  try {
    await deleteDoc(doc(db, 'pairings', pairingId, 'messages', messageId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function purgeExpiredMessages(
  mode: SyncMode,
  pairingId: string,
  expiredIds: string[]
): Promise<void> {
  if (expiredIds.length === 0) return;

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record) return;
    const set = new Set(expiredIds);
    record.messages = record.messages.filter((m) => !set.has(m.id));
    writeLocalStore(store);
    return;
  }

  await Promise.all(
    expiredIds.slice(0, 10).map((id) =>
      deleteDoc(doc(db, 'pairings', pairingId, 'messages', id)).catch(() => {})
    )
  );
}

// ---------------------------------------------------------------------------
// Shared Folders (Child-Selected Mobile Storage Folders)
// ---------------------------------------------------------------------------
export async function upsertChildFolder(
  mode: SyncMode,
  pairingId: string,
  input: {
    name: string;
    androidPath: string;
    fileCount: number;
    totalSizeMb: number;
    sampleFiles: string[];
    isShared?: boolean;
  }
): Promise<SharedFolder> {
  const cleanName = sanitizeLabel(input.name, 'Shared Folder', BLUEPRINT_LIMITS.folderNameMax);
  const cleanPath = sanitizeLabel(
    input.androidPath,
    `/storage/emulated/0/${cleanName}`,
    BLUEPRINT_LIMITS.folderPathMax
  );
  const safeFiles = Array.isArray(input.sampleFiles)
    ? input.sampleFiles
        .map((f) => (typeof f === 'string' ? f.trim().slice(0, 120) : ''))
        .filter(Boolean)
        .slice(0, BLUEPRINT_LIMITS.folderSampleFilesMax)
    : [];
  const rawCount = Number(input.fileCount);
  const safeCount = Number.isFinite(rawCount)
    ? Math.max(0, Math.min(100000, Math.round(rawCount)))
    : 0;
  const rawSize = Number(input.totalSizeMb);
  const safeSize = Number.isFinite(rawSize)
    ? Math.max(0, Math.min(100000, Number(rawSize.toFixed(1))))
    : 0;
  const now = Date.now();
  const folderId = `fld_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  const folder: SharedFolder = {
    id: folderId,
    name: cleanName,
    androidPath: cleanPath,
    isShared: input.isShared ?? true,
    fileCount: safeCount,
    totalSizeMb: safeSize,
    sampleFiles: safeFiles,
    createdAtMs: now,
    updatedAtMs: now,
  };

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status !== 'paired' || !record.session.allowFolders) {
      throw new Error('Enable Folder Access permission first to share a folder.');
    }
    record.folders = [folder, ...record.folders];
    writeLocalStore(store);
    return folder;
  }

  const path = `pairings/${pairingId}/folders/${folderId}`;
  try {
    await setDoc(doc(db, 'pairings', pairingId, 'folders', folderId), {
      name: folder.name,
      androidPath: folder.androidPath,
      isShared: folder.isShared,
      fileCount: folder.fileCount,
      totalSizeMb: folder.totalSizeMb,
      sampleFiles: folder.sampleFiles,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return folder;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function uploadFolderFiles(
  mode: SyncMode,
  pairingId: string,
  folderId: string,
  files: UploadableFolderFileInput[],
  onProgress?: (done: number, total: number) => void
): Promise<number> {
  const capped = files.slice(0, 500);
  const total = capped.length;
  if (total === 0) return 0;
  const now = Date.now();

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status !== 'paired' || !record.session.allowFolders) {
      throw new Error('Enable Folder Access permission first to upload folder files.');
    }
    if (!record.folderFiles) record.folderFiles = {};
    if (!record.folderFileChunks) record.folderFileChunks = {};
    let mediaKept = 0;
    const docs: SharedFolderFile[] = capped.map((f, idx) => {
      const fileId = `fl_${now.toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
      const chunks = Array.isArray(f.contentChunks) ? f.contentChunks : [];
      const keepInline = f.hasPreview && f.previewDataUrl.length > 0 && mediaKept < 24;
      const keepChunks = chunks.length > 0 && mediaKept < 24;
      if (keepInline || keepChunks) mediaKept++;
      if (keepChunks) {
        record.folderFileChunks![`${folderId}:${fileId}`] = chunks;
      }
      return {
        id: fileId,
        folderId,
        name: f.name.slice(0, 140),
        relativePath: f.relativePath.slice(0, 240),
        mimeType: f.mimeType.slice(0, 80),
        fileKind: f.fileKind,
        sizeBytes: f.sizeBytes,
        previewDataUrl: keepInline ? f.previewDataUrl : '',
        hasPreview: keepInline || keepChunks,
        chunkCount: keepChunks ? chunks.length : 0,
        createdAtMs: now - idx,
      };
    });
    record.folderFiles[folderId] = docs;
    writeLocalStore(store);
    onProgress?.(total, total);
    return total;
  }

  // Separate chunked media/PDF files, inline preview files, and metadata-only files
  const withChunks: Array<{ item: UploadableFolderFileInput; idx: number }> = [];
  const withPreview: Array<{ item: UploadableFolderFileInput; idx: number }> = [];
  const metaOnly: Array<{ item: UploadableFolderFileInput; idx: number }> = [];

  capped.forEach((item, idx) => {
    if (Array.isArray(item.contentChunks) && item.contentChunks.length > 0) {
      withChunks.push({ item, idx });
    } else if (item.hasPreview && item.previewDataUrl.length > 0) {
      withPreview.push({ item, idx });
    } else {
      metaOnly.push({ item, idx });
    }
  });

  let uploaded = 0;

  // 1. Upload playable videos, audio & multi-MB PDFs (file doc + ordered chunks subcollection)
  for (const { item, idx } of withChunks) {
    const fileId = `fl_${now.toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
    const chunks = (item.contentChunks ?? []).slice(0, 35);
    const fileDocRef = doc(db, 'pairings', pairingId, 'folders', folderId, 'files', fileId);
    try {
      await setDoc(fileDocRef, {
        name: item.name.slice(0, 140) || `File_${idx + 1}`,
        relativePath: item.relativePath.slice(0, 240) || item.name.slice(0, 140),
        mimeType: item.mimeType.slice(0, 80) || 'application/octet-stream',
        fileKind: item.fileKind,
        sizeBytes: Math.max(0, Math.min(5_000_000_000, Math.round(item.sizeBytes || 0))),
        previewDataUrl: item.previewDataUrl.slice(0, 740_000),
        hasPreview: true,
        chunkCount: chunks.length,
        createdAt: serverTimestamp(),
      });

      // Commit 2 chunks (~1.1 MB) per batch to stay cleanly below Firestore's 10 MB batch limit
      for (let c = 0; c < chunks.length; c += 2) {
        const batch = writeBatch(db);
        for (let k = c; k < Math.min(c + 2, chunks.length); k++) {
          const chunkId = `ck_${String(k).padStart(3, '0')}`;
          batch.set(
            doc(db, 'pairings', pairingId, 'folders', folderId, 'files', fileId, 'chunks', chunkId),
            {
              chunkIndex: k,
              data: chunks[k].slice(0, 690_000),
              createdAt: serverTimestamp(),
            }
          );
        }
        await batch.commit();
      }
      uploaded += 1;
      onProgress?.(uploaded, total);
    } catch (error) {
      handleFirestoreError(
        error,
        OperationType.WRITE,
        `pairings/${pairingId}/folders/${folderId}/files/${fileId}`
      );
    }
  }

  // 2. Upload inline photos & small PDFs/audio (batches of 4 to stay under 10 MB batch ceiling)
  const writeBatched = async (
    entries: Array<{ item: UploadableFolderFileInput; idx: number }>,
    batchSize: number
  ) => {
    for (let start = 0; start < entries.length; start += batchSize) {
      const slice = entries.slice(start, start + batchSize);
      const batch = writeBatch(db);
      slice.forEach(({ item, idx }) => {
        const fileId = `fl_${now.toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
        batch.set(doc(db, 'pairings', pairingId, 'folders', folderId, 'files', fileId), {
          name: item.name.slice(0, 140) || `File_${idx + 1}`,
          relativePath: item.relativePath.slice(0, 240) || item.name.slice(0, 140),
          mimeType: item.mimeType.slice(0, 80) || 'application/octet-stream',
          fileKind: item.fileKind,
          sizeBytes: Math.max(0, Math.min(5_000_000_000, Math.round(item.sizeBytes || 0))),
          previewDataUrl: item.previewDataUrl.slice(0, 740_000),
          hasPreview: Boolean(item.hasPreview && item.previewDataUrl.length > 0),
          chunkCount: 0,
          createdAt: serverTimestamp(),
        });
      });
      try {
        await batch.commit();
        uploaded += slice.length;
        onProgress?.(uploaded, total);
      } catch (error) {
        handleFirestoreError(
          error,
          OperationType.WRITE,
          `pairings/${pairingId}/folders/${folderId}/files`
        );
      }
    }
  };

  await writeBatched(withPreview, 4);
  await writeBatched(metaOnly, 100);
  return uploaded;
}

export async function loadSharedFolderFileDataUrl(
  mode: SyncMode,
  pairingId: string,
  folderId: string,
  file: SharedFolderFile
): Promise<string> {
  const chunkCount = file.chunkCount ?? 0;
  if (chunkCount <= 0) {
    return file.previewDataUrl || '';
  }

  if (mode === 'local') {
    const store = readLocalStore();
    const rawChunks = store[pairingId]?.folderFileChunks?.[`${folderId}:${file.id}`] ?? [];
    if (rawChunks.length === 0) return file.previewDataUrl || '';
    return rawChunks.join('');
  }

  const chunksPath = `pairings/${pairingId}/folders/${folderId}/files/${file.id}/chunks`;
  try {
    const snap = await getDocs(collection(db, chunksPath));
    const ordered: Array<{ chunkIndex: number; data: string }> = snap.docs.map((d) => {
      const data = d.data();
      return {
        chunkIndex: Number(data.chunkIndex ?? 0),
        data: String(data.data ?? ''),
      };
    });
    const reassembled = reassembleChunksToDataUrl(ordered);
    return reassembled || file.previewDataUrl || '';
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, chunksPath);
  }
}

export function subscribeToFolderFiles(
  mode: SyncMode,
  pairingId: string,
  folderId: string,
  onUpdate: (files: SharedFolderFile[]) => void
): Unsubscribe {
  if (mode === 'local') {
    return subscribeLocal(() => {
      const store = readLocalStore();
      onUpdate(store[pairingId]?.folderFiles?.[folderId] ?? []);
    });
  }

  const path = `pairings/${pairingId}/folders/${folderId}/files`;
  const q = query(collection(db, path), limit(300));
  return onSnapshot(
    q,
    (snap) => {
      const list: SharedFolderFile[] = snap.docs.map((d) => {
        const data = d.data();
        const kindRaw = String(data.fileKind ?? 'other');
        const fileKind: FolderFileKind =
          kindRaw === 'image' ||
          kindRaw === 'pdf' ||
          kindRaw === 'video' ||
          kindRaw === 'audio' ||
          kindRaw === 'document'
            ? kindRaw
            : 'other';
        const chunkCount = Math.max(0, Number(data.chunkCount ?? 0));
        const previewDataUrl = String(data.previewDataUrl ?? '');
        return {
          id: d.id,
          folderId,
          name: String(data.name ?? 'Untitled'),
          relativePath: String(data.relativePath ?? data.name ?? ''),
          mimeType: String(data.mimeType ?? 'application/octet-stream'),
          fileKind,
          sizeBytes: Number(data.sizeBytes ?? 0),
          previewDataUrl,
          hasPreview: Boolean(data.hasPreview && (previewDataUrl || chunkCount > 0)),
          chunkCount,
          createdAtMs: toMs(data.createdAt),
        };
      });
      // Sort viewable/playable media first, then alphabetically by filename
      list.sort((a, b) => {
        if (a.hasPreview !== b.hasPreview) return a.hasPreview ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      onUpdate(list);
    },
    (error) => {
      const msg = error.message.toLowerCase();
      if (msg.includes('permission') || msg.includes('insufficient')) {
        onUpdate([]);
        return;
      }
      console.warn(`Firestore listener notice (${path}):`, error.message);
    }
  );
}

export async function toggleChildFolderAccess(
  mode: SyncMode,
  pairingId: string,
  folderId: string,
  isShared: boolean
): Promise<void> {
  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record) return;
    record.folders = record.folders.map((f) =>
      f.id === folderId ? { ...f, isShared, updatedAtMs: Date.now() } : f
    );
    writeLocalStore(store);
    return;
  }

  const path = `pairings/${pairingId}/folders/${folderId}`;
  try {
    await updateDoc(doc(db, 'pairings', pairingId, 'folders', folderId), {
      isShared,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// ---------------------------------------------------------------------------
// Queries & Real-Time Subscriptions
// ---------------------------------------------------------------------------
export async function loadActivePairingsForRole(
  mode: SyncMode,
  role: DeviceRole
): Promise<PairingSession[]> {
  if (mode === 'local') {
    const store = readLocalStore();
    return Object.values(store)
      .map((r) => r.session)
      .filter((s) => s.status !== 'revoked')
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  const uid = auth.currentUser?.uid;
  if (!uid) return [];
  const field = role === 'parent' ? 'parentUid' : 'childUid';
  const path = 'pairings';
  try {
    const q = query(collection(db, path), where(field, '==', uid), limit(20));
    const snap = await withTimeout(getDocs(q), 4000, 'Load active pairings');
    return snap.docs
      .map((d) => mapPairingDoc(d.id, d.data() as Record<string, unknown>))
      .filter((s) => s.status !== 'revoked')
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch (error) {
    const msg = error instanceof Error ? error.message : '';
    if (msg.includes('timed out')) {
      return [];
    }
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function subscribeToPairing(
  mode: SyncMode,
  pairingId: string,
  onUpdate: (session: PairingSession | null) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  if (mode === 'local') {
    return subscribeLocal(() => {
      const store = readLocalStore();
      onUpdate(store[pairingId]?.session ?? null);
    });
  }

  const path = `pairings/${pairingId}`;
  return onSnapshot(
    doc(db, 'pairings', pairingId),
    (snap) => {
      if (!snap.exists()) onUpdate(null);
      else onUpdate(mapPairingDoc(snap.id, snap.data() as Record<string, unknown>));
    },
    (error) => {
      console.warn(`Firestore listener notice (${path}):`, error.message);
      if (onError) onError(error);
    }
  );
}

export function subscribeToParentPairings(
  mode: SyncMode,
  onUpdate: (sessions: PairingSession[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  if (mode === 'local') {
    return subscribeLocal(() => {
      const store = readLocalStore();
      const paired = Object.values(store)
        .map((r) => r.session)
        .filter((s) => s.status === 'paired')
        .sort((a, b) => a.createdAtMs - b.createdAtMs);
      onUpdate(paired);
    });
  }

  const uid = auth.currentUser?.uid;
  if (!uid) {
    onUpdate([]);
    return () => {};
  }

  const q = query(collection(db, 'pairings'), where('parentUid', '==', uid), limit(25));
  return onSnapshot(
    q,
    (snap) => {
      const paired = snap.docs
        .map((d) => mapPairingDoc(d.id, d.data() as Record<string, unknown>))
        .filter((s) => s.status === 'paired')
        .sort((a, b) => a.createdAtMs - b.createdAtMs);
      onUpdate(paired);
    },
    (error) => {
      console.warn('Firestore parent children listener notice:', error.message);
      if (onError) onError(error);
    }
  );
}

export function subscribeToLocation(
  mode: SyncMode,
  pairingId: string,
  onUpdate: (loc: LiveLocation | null) => void
): Unsubscribe {
  if (mode === 'local') {
    return subscribeLocal(() => {
      const store = readLocalStore();
      onUpdate(store[pairingId]?.location ?? null);
    });
  }

  const path = `pairings/${pairingId}/telemetry/live`;
  return onSnapshot(
    doc(db, 'pairings', pairingId, 'telemetry', 'live'),
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null);
        return;
      }
      const d = snap.data();
      onUpdate({
        lat: Number(d.lat),
        lng: Number(d.lng),
        accuracyMeters: Number(d.accuracyMeters ?? 0),
        speedMps: Number(d.speedMps ?? -1),
        source: d.source === 'manual' ? 'manual' : 'gps',
        updatedByUid: String(d.updatedByUid ?? ''),
        updatedAtMs: toMs(d.updatedAt),
      });
    },
    (error) => {
      const msg = error.message.toLowerCase();
      if (msg.includes('permission') || msg.includes('insufficient')) {
        onUpdate(null);
        return;
      }
      console.warn(`Firestore listener notice (${path}):`, error.message);
    }
  );
}

export function subscribeToContacts(
  mode: SyncMode,
  pairingId: string,
  onUpdate: (contacts: ChildContact[]) => void
): Unsubscribe {
  if (mode === 'local') {
    return subscribeLocal(() => {
      const store = readLocalStore();
      onUpdate(store[pairingId]?.contacts ?? []);
    });
  }

  const path = `pairings/${pairingId}/contacts`;
  const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(250));
  return onSnapshot(
    q,
    (snap) => {
      onUpdate(
        snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            name: String(data.name ?? ''),
            phone: String(data.phone ?? ''),
            relation: String(data.relation ?? 'Family'),
            addedByUid: String(data.addedByUid ?? ''),
            createdAtMs: toMs(data.createdAt),
            updatedAtMs: toMs(data.updatedAt),
          };
        })
      );
    },
    (error) => {
      const msg = error.message.toLowerCase();
      if (msg.includes('permission') || msg.includes('insufficient')) {
        onUpdate([]);
        return;
      }
      console.warn(`Firestore listener notice (${path}):`, error.message);
    }
  );
}

export function subscribeToSignals(
  mode: SyncMode,
  pairingId: string,
  onUpdate: (signals: SafetySignal[]) => void
): Unsubscribe {
  if (mode === 'local') {
    return subscribeLocal(() => {
      const store = readLocalStore();
      onUpdate(store[pairingId]?.signals ?? []);
    });
  }

  const path = `pairings/${pairingId}/signals`;
  const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(25));
  return onSnapshot(
    q,
    (snap) => {
      onUpdate(
        snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            type: (data.type as SignalType) ?? 'checkin',
            senderRole: (data.senderRole as DeviceRole) ?? 'child',
            senderUid: String(data.senderUid ?? ''),
            message: String(data.message ?? ''),
            status: data.status === 'acknowledged' ? 'acknowledged' : 'active',
            createdAtMs: toMs(data.createdAt),
            updatedAtMs: toMs(data.updatedAt),
          };
        })
      );
    },
    (error) => {
      const msg = error.message.toLowerCase();
      if (msg.includes('permission') || msg.includes('insufficient')) {
        onUpdate([]);
        return;
      }
      console.warn(`Firestore listener notice (${path}):`, error.message);
    }
  );
}

export function subscribeToApps(
  mode: SyncMode,
  pairingId: string,
  onUpdate: (apps: TrackedApp[]) => void
): Unsubscribe {
  if (mode === 'local') {
    return subscribeLocal(() => {
      const store = readLocalStore();
      onUpdate(store[pairingId]?.apps ?? []);
    });
  }

  const path = `pairings/${pairingId}/apps`;
  const q = query(collection(db, path), orderBy('updatedAt', 'desc'), limit(60));
  return onSnapshot(
    q,
    (snap) => {
      onUpdate(
        snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            packageName: String(data.packageName ?? ''),
            name: String(data.name ?? ''),
            category: (data.category as AppCategory) ?? 'Other',
            minutesUsedToday: Number(data.minutesUsedToday ?? 0),
            dailyLimitMinutes: Number(data.dailyLimitMinutes ?? 0),
            isHidden: Boolean(data.isHidden),
            isNewlyInstalled: Boolean(data.isNewlyInstalled),
            installedAtMs: Number(data.installedAtMs ?? toMs(data.createdAt)),
            createdAtMs: toMs(data.createdAt),
            updatedAtMs: toMs(data.updatedAt),
          };
        })
      );
    },
    (error) => {
      const msg = error.message.toLowerCase();
      if (msg.includes('permission') || msg.includes('insufficient')) {
        onUpdate([]);
        return;
      }
      console.warn(`Firestore listener notice (${path}):`, error.message);
    }
  );
}

export function subscribeToMessages(
  mode: SyncMode,
  pairingId: string,
  onUpdate: (messages: MonitoredMessage[]) => void
): Unsubscribe {
  if (mode === 'local') {
    return subscribeLocal(() => {
      const store = readLocalStore();
      onUpdate(store[pairingId]?.messages ?? []);
    });
  }

  const path = `pairings/${pairingId}/messages`;
  const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(80));
  return onSnapshot(
    q,
    (snap) => {
      onUpdate(
        snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            senderName: String(data.senderName ?? ''),
            senderHandle: String(data.senderHandle ?? ''),
            appSource: (data.appSource as MessageSource) ?? 'SMS',
            body: String(data.body ?? ''),
            severity: (data.severity as MonitoredMessage['severity']) ?? 'safe',
            flagCategory: (data.flagCategory as MonitoredMessage['flagCategory']) ?? 'none',
            flagReason: String(data.flagReason ?? ''),
            reviewedByParent: Boolean(data.reviewedByParent),
            receivedAtMs: Number(data.receivedAtMs ?? toMs(data.createdAt)),
            expiresAtMs: Number(data.expiresAtMs ?? 0),
            createdAtMs: toMs(data.createdAt),
            updatedAtMs: toMs(data.updatedAt),
          };
        })
      );
    },
    (error) => {
      const msg = error.message.toLowerCase();
      if (msg.includes('permission') || msg.includes('insufficient')) {
        onUpdate([]);
        return;
      }
      console.warn(`Firestore listener notice (${path}):`, error.message);
    }
  );
}

export function subscribeToFolders(
  mode: SyncMode,
  pairingId: string,
  role: DeviceRole,
  onUpdate: (folders: SharedFolder[]) => void
): Unsubscribe {
  if (mode === 'local') {
    return subscribeLocal(() => {
      const store = readLocalStore();
      const all = store[pairingId]?.folders ?? [];
      onUpdate(role === 'parent' ? all.filter((f) => f.isShared) : all);
    });
  }

  const path = `pairings/${pairingId}/folders`;
  // Pillar 8 Secure List Query: Parent queries ONLY isShared == true so Firestore rules validate cleanly
  const q =
    role === 'parent'
      ? query(collection(db, path), where('isShared', '==', true), limit(50))
      : query(collection(db, path), limit(50));

  return onSnapshot(
    q,
    (snap) => {
      onUpdate(
        snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            name: String(data.name ?? ''),
            androidPath: String(data.androidPath ?? ''),
            isShared: Boolean(data.isShared),
            fileCount: Number(data.fileCount ?? 0),
            totalSizeMb: Number(data.totalSizeMb ?? 0),
            sampleFiles: Array.isArray(data.sampleFiles)
              ? data.sampleFiles.map((s) => String(s))
              : [],
            createdAtMs: toMs(data.createdAt),
            updatedAtMs: toMs(data.updatedAt),
          };
        })
      );
    },
    (error) => {
      const msg = error.message.toLowerCase();
      if (msg.includes('permission') || msg.includes('insufficient')) {
        onUpdate([]);
        return;
      }
      console.warn(`Firestore listener notice (${path}):`, error.message);
    }
  );
}

// ---------------------------------------------------------------------------
// Route History (GPS Breadcrumbs & Daily Timeline Playback)
// ---------------------------------------------------------------------------
export function subscribeToRoutePoints(
  mode: SyncMode,
  pairingId: string,
  onUpdate: (points: RoutePoint[]) => void
): Unsubscribe {
  if (mode === 'local') {
    return subscribeLocal(() => {
      const store = readLocalStore();
      onUpdate(store[pairingId]?.routePoints ?? []);
    });
  }

  const path = `pairings/${pairingId}/routePoints`;
  const q = query(collection(db, path), orderBy('recordedAtMs', 'desc'), limit(120));
  return onSnapshot(
    q,
    (snap) => {
      const list: RoutePoint[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          lat: Number(data.lat ?? 0),
          lng: Number(data.lng ?? 0),
          accuracyMeters: Number(data.accuracyMeters ?? 20),
          speedMps: Number(data.speedMps ?? 0),
          recordedAtMs: Number(data.recordedAtMs ?? toMs(data.createdAt)),
          createdAtMs: toMs(data.createdAt),
        };
      });
      onUpdate(list.reverse());
    },
    (error) => {
      const msg = error.message.toLowerCase();
      if (msg.includes('permission') || msg.includes('insufficient')) {
        onUpdate([]);
        return;
      }
      console.warn(`Firestore listener notice (${path}):`, error.message);
    }
  );
}

// ---------------------------------------------------------------------------
// Call Logs & Unknown-Caller Risk Alerts
// ---------------------------------------------------------------------------
export async function batchAddCallLogs(
  mode: SyncMode,
  pairingId: string,
  records: ParsedCallRecord[],
  contacts: ChildContact[]
): Promise<{ importedCount: number; unknownHighRiskCount: number }> {
  const capped = records.slice(0, 120);
  if (capped.length === 0) return { importedCount: 0, unknownHighRiskCount: 0 };

  const contactIndex = buildContactPhoneIndex(contacts);
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;

  // Count unknown calls per normalized phone number within the last 24h
  const recentCounts = new Map<string, number>();
  for (const r of capped) {
    const key = normalizePhoneDigits(r.phoneNumber);
    if (key && !contactIndex.has(key) && now - r.calledAtMs <= DAY) {
      recentCounts.set(key, (recentCounts.get(key) ?? 0) + 1);
    }
  }

  const prepared: CallLogEntry[] = capped.map((item, idx) => {
    const key = normalizePhoneDigits(item.phoneNumber);
    const risk = analyzeCallRisk({
      phoneNumber: item.phoneNumber,
      callerName: item.callerName,
      direction: item.direction,
      durationSec: item.durationSec,
      calledAtMs: item.calledAtMs,
      contactIndex,
      recentUnknownCallsCount: key ? recentCounts.get(key) ?? 1 : 1,
    });
    const callId = `call_${now.toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
    return {
      id: callId,
      phoneNumber: item.phoneNumber.slice(0, 32),
      callerName: risk.resolvedCallerName.slice(0, 80),
      direction: item.direction,
      durationSec: Math.max(0, Math.min(86400, Math.round(item.durationSec))),
      calledAtMs: item.calledAtMs,
      isUnknownCaller: risk.isUnknownCaller,
      riskLevel: risk.riskLevel,
      riskReason: risk.riskReason.slice(0, 200),
      trustedByParent: false,
      createdAtMs: now - idx,
      updatedAtMs: now - idx,
    };
  });

  const highRiskCalls = prepared.filter((c) => c.isUnknownCaller && c.riskLevel === 'high');

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status !== 'paired' || !record.session.allowContacts) {
      throw new Error('Enable Contacts & Call Logs permission on the child device first.');
    }
    record.callLogs = [...prepared, ...(record.callLogs ?? [])]
      .sort((a, b) => b.calledAtMs - a.calledAtMs)
      .slice(0, 200);
    writeLocalStore(store);
  } else {
    const CHUNK = 100;
    for (let start = 0; start < prepared.length; start += CHUNK) {
      const chunk = prepared.slice(start, start + CHUNK);
      const batch = writeBatch(db);
      chunk.forEach((c) => {
        batch.set(doc(db, 'pairings', pairingId, 'callLogs', c.id), {
          phoneNumber: c.phoneNumber,
          callerName: c.callerName,
          direction: c.direction,
          durationSec: c.durationSec,
          calledAtMs: c.calledAtMs,
          isUnknownCaller: c.isUnknownCaller,
          riskLevel: c.riskLevel,
          riskReason: c.riskReason,
          trustedByParent: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });
      try {
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `pairings/${pairingId}/callLogs`);
      }
    }
  }

  if (highRiskCalls.length > 0) {
    const top = highRiskCalls[0];
    await sendSafetySignal(mode, pairingId, {
      type: 'unknown_caller',
      senderRole: 'child',
      message: `Unknown caller alert (${top.phoneNumber}): ${top.riskReason}`,
    }).catch(() => {});
  }

  return { importedCount: prepared.length, unknownHighRiskCount: highRiskCalls.length };
}

export async function logSingleCall(
  mode: SyncMode,
  pairingId: string,
  input: {
    phoneNumber: string;
    callerName?: string;
    direction: CallDirection;
    durationSec: number;
    calledAtMs?: number;
  },
  contacts: ChildContact[]
): Promise<{ importedCount: number; unknownHighRiskCount: number }> {
  return batchAddCallLogs(
    mode,
    pairingId,
    [
      {
        phoneNumber: input.phoneNumber,
        callerName: input.callerName ?? '',
        direction: input.direction,
        durationSec: input.durationSec,
        calledAtMs: input.calledAtMs ?? Date.now(),
      },
    ],
    contacts
  );
}

export async function markCallTrusted(
  mode: SyncMode,
  pairingId: string,
  callId: string
): Promise<void> {
  const now = Date.now();
  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record) return;
    record.callLogs = (record.callLogs ?? []).map((c) =>
      c.id === callId
        ? {
            ...c,
            trustedByParent: true,
            riskLevel: 'safe',
            riskReason: 'Marked trusted by parent',
            updatedAtMs: now,
          }
        : c
    );
    writeLocalStore(store);
    return;
  }

  const path = `pairings/${pairingId}/callLogs/${callId}`;
  try {
    await updateDoc(doc(db, 'pairings', pairingId, 'callLogs', callId), {
      trustedByParent: true,
      riskLevel: 'safe',
      riskReason: 'Marked trusted by parent',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export function subscribeToCallLogs(
  mode: SyncMode,
  pairingId: string,
  onUpdate: (calls: CallLogEntry[]) => void
): Unsubscribe {
  if (mode === 'local') {
    return subscribeLocal(() => {
      const store = readLocalStore();
      onUpdate(store[pairingId]?.callLogs ?? []);
    });
  }

  const path = `pairings/${pairingId}/callLogs`;
  const q = query(collection(db, path), orderBy('calledAtMs', 'desc'), limit(80));
  return onSnapshot(
    q,
    (snap) => {
      onUpdate(
        snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            phoneNumber: String(data.phoneNumber ?? ''),
            callerName: String(data.callerName ?? 'Unknown Caller'),
            direction: (data.direction as CallDirection) ?? 'incoming',
            durationSec: Number(data.durationSec ?? 0),
            calledAtMs: Number(data.calledAtMs ?? toMs(data.createdAt)),
            isUnknownCaller: Boolean(data.isUnknownCaller),
            riskLevel: (data.riskLevel as CallLogEntry['riskLevel']) ?? 'safe',
            riskReason: String(data.riskReason ?? ''),
            trustedByParent: Boolean(data.trustedByParent),
            createdAtMs: toMs(data.createdAt),
            updatedAtMs: toMs(data.updatedAt),
          };
        })
      );
    },
    (error) => {
      const msg = error.message.toLowerCase();
      if (msg.includes('permission') || msg.includes('insufficient')) {
        onUpdate([]);
        return;
      }
      console.warn(`Firestore listener notice (${path}):`, error.message);
    }
  );
}

// ---------------------------------------------------------------------------
// Real-Time App Notifications Auto-Sync (NotificationListenerService)
// ---------------------------------------------------------------------------
export async function syncAppNotification(
  mode: SyncMode,
  pairingId: string,
  input: {
    appName: string;
    packageName?: string;
    title: string;
    body: string;
    postedAtMs?: number;
  }
): Promise<AppNotificationEntry | null> {
  const cleanApp = sanitizeLabel(input.appName, 'Android App', 60);
  const slug = cleanApp.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'app';
  const cleanPkg = sanitizeLabel(input.packageName || `com.android.${slug}`, `com.android.${slug}`, 120);
  const cleanTitle = (input.title ?? '').trim().slice(0, 120);
  const cleanBody = (input.body ?? '').trim().slice(0, 500);
  if (!cleanTitle && !cleanBody) return null;

  const postedAtMs = input.postedAtMs ?? Date.now();
  const fp = `${pairingId}|${computeNotificationFingerprint(cleanApp, cleanTitle, cleanBody, postedAtMs)}`;
  if (seenNotificationFingerprints.has(fp)) {
    return null;
  }
  seenNotificationFingerprints.add(fp);
  if (seenNotificationFingerprints.size > 500) {
    seenNotificationFingerprints.clear();
  }

  const classification = classifyAppNotification(cleanTitle, cleanBody, postedAtMs);
  const notifId = `ntf_${postedAtMs.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const entry: AppNotificationEntry = {
    id: notifId,
    appName: cleanApp,
    packageName: cleanPkg,
    title: cleanTitle,
    body: cleanBody,
    severity: classification.severity,
    flagCategory: classification.flagCategory,
    flagReason: classification.flagReason.slice(0, 200),
    postedAtMs,
    expiresAtMs: classification.expiresAtMs,
    createdAtMs: postedAtMs,
  };

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status !== 'paired' || !record.session.allowMessages) {
      throw new Error('Enable Message & Notification Safety permission on the child device first.');
    }
    record.notifications = [entry, ...(record.notifications ?? [])].slice(0, 150);
    writeLocalStore(store);
  } else {
    const path = `pairings/${pairingId}/notifications/${notifId}`;
    try {
      await setDoc(doc(db, 'pairings', pairingId, 'notifications', notifId), {
        appName: entry.appName,
        packageName: entry.packageName,
        title: entry.title,
        body: entry.body,
        severity: entry.severity,
        flagCategory: entry.flagCategory,
        flagReason: entry.flagReason,
        postedAtMs: entry.postedAtMs,
        expiresAtMs: entry.expiresAtMs,
        createdAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  if (classification.severity !== 'safe') {
    await sendSafetySignal(mode, pairingId, {
      type: 'safety_message',
      senderRole: 'child',
      message: `Live ${cleanApp} notification flagged (${classification.flagCategory.toUpperCase()}): ${cleanTitle || cleanBody.slice(0, 80)}`,
    }).catch(() => {});
  }

  return entry;
}

export function subscribeToNotifications(
  mode: SyncMode,
  pairingId: string,
  onUpdate: (items: AppNotificationEntry[]) => void
): Unsubscribe {
  if (mode === 'local') {
    return subscribeLocal(() => {
      const store = readLocalStore();
      onUpdate(store[pairingId]?.notifications ?? []);
    });
  }

  const path = `pairings/${pairingId}/notifications`;
  const q = query(collection(db, path), orderBy('postedAtMs', 'desc'), limit(60));
  return onSnapshot(
    q,
    (snap) => {
      onUpdate(
        snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            appName: String(data.appName ?? 'App'),
            packageName: String(data.packageName ?? ''),
            title: String(data.title ?? ''),
            body: String(data.body ?? ''),
            severity: (data.severity as AppNotificationEntry['severity']) ?? 'safe',
            flagCategory: (data.flagCategory as AppNotificationEntry['flagCategory']) ?? 'none',
            flagReason: String(data.flagReason ?? ''),
            postedAtMs: Number(data.postedAtMs ?? toMs(data.createdAt)),
            expiresAtMs: Number(data.expiresAtMs ?? 0),
            createdAtMs: toMs(data.createdAt),
          };
        })
      );
    },
    (error) => {
      const msg = error.message.toLowerCase();
      if (msg.includes('permission') || msg.includes('insufficient')) {
        onUpdate([]);
        return;
      }
      console.warn(`Firestore listener notice (${path}):`, error.message);
    }
  );
}

// ---------------------------------------------------------------------------
// WebRTC Live Stream Signaling (Transparent Screen Mirror, Camera & Audio)
// ---------------------------------------------------------------------------
export async function requestLiveStream(
  mode: SyncMode,
  pairingId: string,
  streamMode: StreamMode,
  cameraFacing: CameraFacing = 'environment'
): Promise<LiveStreamSession> {
  const now = Date.now();
  const uid = mode === 'local' ? 'local-parent' : auth.currentUser?.uid ?? '';
  if (mode === 'cloud' && !uid) {
    throw new Error('Sign in required to start a live stream request.');
  }

  const nextStream: LiveStreamSession = {
    id: 'active',
    mode: streamMode,
    status: 'requested',
    requestedByUid: uid,
    offerSdp: '',
    answerSdp: '',
    parentIceCandidates: [],
    childIceCandidates: [],
    cameraFacing,
    updatedAtMs: now,
  };

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record || record.session.status !== 'paired') {
      throw new Error('Devices must be paired first.');
    }
    record.activeStream = nextStream;
    record.streamMedia = {};
    writeLocalStore(store);
  } else {
    const path = `pairings/${pairingId}/streams/active`;
    try {
      await Promise.all([
        deleteDoc(doc(db, 'pairings', pairingId, 'streamMedia', 'video')).catch(() => {}),
        deleteDoc(doc(db, 'pairings', pairingId, 'streamMedia', 'audio')).catch(() => {}),
      ]);
      await setDoc(doc(db, 'pairings', pairingId, 'streams', 'active'), {
        mode: nextStream.mode,
        status: 'requested',
        requestedByUid: uid,
        offerSdp: '',
        answerSdp: '',
        parentIceCandidates: [],
        childIceCandidates: [],
        cameraFacing,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  const label =
    streamMode === 'screen'
      ? 'Live Screen Mirror'
      : streamMode === 'camera'
      ? `Remote Camera (${cameraFacing === 'environment' ? 'Rear' : 'Front'})`
      : 'One-Way Surround Audio';

  await sendSafetySignal(mode, pairingId, {
    type: 'stream_request',
    senderRole: 'parent',
    message:
      streamMode === 'screen'
        ? `Parent requested ${label}. Tap Start Screen Mirror on child phone.`
        : `Parent started ${label} (connecting automatically via one-time permission).`,
  }).catch(() => {});

  return nextStream;
}

export async function updateLiveStreamSignaling(
  mode: SyncMode,
  pairingId: string,
  updates: Partial<{
    mode: StreamMode;
    status: StreamStatus;
    offerSdp: string;
    answerSdp: string;
    parentIceCandidates: string[];
    childIceCandidates: string[];
    cameraFacing: CameraFacing;
  }>
): Promise<void> {
  const now = Date.now();

  if (mode === 'local') {
    const store = readLocalStore();
    const record = store[pairingId];
    if (!record) return;
    const prev: LiveStreamSession = record.activeStream ?? {
      id: 'active',
      mode: 'screen',
      status: 'idle',
      requestedByUid: 'local-parent',
      offerSdp: '',
      answerSdp: '',
      parentIceCandidates: [],
      childIceCandidates: [],
      cameraFacing: 'environment',
      updatedAtMs: now,
    };
    record.activeStream = {
      ...prev,
      ...updates,
      parentIceCandidates: (updates.parentIceCandidates ?? prev.parentIceCandidates).slice(0, 40),
      childIceCandidates: (updates.childIceCandidates ?? prev.childIceCandidates).slice(0, 40),
      offerSdp: (updates.offerSdp ?? prev.offerSdp).slice(0, 16000),
      answerSdp: (updates.answerSdp ?? prev.answerSdp).slice(0, 16000),
      updatedAtMs: now,
    };
    writeLocalStore(store);
    return;
  }

  const docRef = doc(db, 'pairings', pairingId, 'streams', 'active');
  const path = `pairings/${pairingId}/streams/active`;
  try {
    const partial: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.mode !== undefined) partial.mode = updates.mode;
    if (updates.status !== undefined) partial.status = updates.status;
    if (updates.offerSdp !== undefined) partial.offerSdp = updates.offerSdp.slice(0, 16000);
    if (updates.answerSdp !== undefined) partial.answerSdp = updates.answerSdp.slice(0, 16000);
    if (updates.parentIceCandidates !== undefined) {
      partial.parentIceCandidates = updates.parentIceCandidates.map(String).slice(0, 40);
    }
    if (updates.childIceCandidates !== undefined) {
      partial.childIceCandidates = updates.childIceCandidates.map(String).slice(0, 40);
    }
    if (updates.cameraFacing !== undefined) partial.cameraFacing = updates.cameraFacing;

    try {
      await updateDoc(docRef, partial);
      return;
    } catch (updateErr) {
      const code = (updateErr as { code?: string })?.code ?? '';
      const msg = updateErr instanceof Error ? updateErr.message.toLowerCase() : '';
      if (code !== 'not-found' && !msg.includes('no document to update')) {
        throw updateErr;
      }
    }

    const snap = await getDoc(docRef);
    const existing = snap.exists() ? (snap.data() as Record<string, unknown>) : {};
    const nextPayload = {
      mode: updates.mode ?? (existing.mode as StreamMode) ?? 'screen',
      status: updates.status ?? (existing.status as StreamStatus) ?? 'connecting',
      requestedByUid: String(existing.requestedByUid ?? auth.currentUser?.uid ?? ''),
      offerSdp: (updates.offerSdp ?? String(existing.offerSdp ?? '')).slice(0, 16000),
      answerSdp: (updates.answerSdp ?? String(existing.answerSdp ?? '')).slice(0, 16000),
      parentIceCandidates: (
        updates.parentIceCandidates ??
        (Array.isArray(existing.parentIceCandidates)
          ? existing.parentIceCandidates.map(String)
          : [])
      ).slice(0, 40),
      childIceCandidates: (
        updates.childIceCandidates ??
        (Array.isArray(existing.childIceCandidates)
          ? existing.childIceCandidates.map(String)
          : [])
      ).slice(0, 40),
      cameraFacing:
        updates.cameraFacing ?? (existing.cameraFacing as CameraFacing) ?? 'environment',
      updatedAt: serverTimestamp(),
    };
    await setDoc(docRef, nextPayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function endLiveStream(mode: SyncMode, pairingId: string): Promise<void> {
  await updateLiveStreamSignaling(mode, pairingId, {
    status: 'ended',
    offerSdp: '',
    answerSdp: '',
    parentIceCandidates: [],
    childIceCandidates: [],
  });
}

export function subscribeToLiveStream(
  mode: SyncMode,
  pairingId: string,
  onUpdate: (stream: LiveStreamSession | null) => void
): Unsubscribe {
  if (mode === 'local') {
    return subscribeLocal(() => {
      const store = readLocalStore();
      onUpdate(store[pairingId]?.activeStream ?? null);
    });
  }

  const path = `pairings/${pairingId}/streams/active`;
  return onSnapshot(
    doc(db, 'pairings', pairingId, 'streams', 'active'),
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null);
        return;
      }
      const data = snap.data();
      onUpdate({
        id: snap.id,
        mode: (data.mode as StreamMode) ?? 'screen',
        status: (data.status as StreamStatus) ?? 'idle',
        requestedByUid: String(data.requestedByUid ?? ''),
        offerSdp: String(data.offerSdp ?? ''),
        answerSdp: String(data.answerSdp ?? ''),
        parentIceCandidates: Array.isArray(data.parentIceCandidates)
          ? data.parentIceCandidates.map(String)
          : [],
        childIceCandidates: Array.isArray(data.childIceCandidates)
          ? data.childIceCandidates.map(String)
          : [],
        cameraFacing: (data.cameraFacing as CameraFacing) ?? 'environment',
        updatedAtMs: toMs(data.updatedAt),
      });
    },
    (error) => {
      const msg = error.message.toLowerCase();
      if (msg.includes('permission') || msg.includes('insufficient')) {
        onUpdate(null);
        return;
      }
      console.warn(`Firestore listener notice (${path}):`, error.message);
    }
  );
}

export function subscribeToStreamMedia(
  mode: SyncMode,
  pairingId: string,
  onUpdate: (media: Partial<Record<'video' | 'audio', StreamMediaPacket>>) => void
): Unsubscribe {
  if (mode === 'local') {
    return subscribeLocal(() => {
      const store = readLocalStore();
      onUpdate(store[pairingId]?.streamMedia ?? {});
    });
  }

  const path = `pairings/${pairingId}/streamMedia`;
  return onSnapshot(
    collection(db, 'pairings', pairingId, 'streamMedia'),
    (snap) => {
      const next: Partial<Record<'video' | 'audio', StreamMediaPacket>> = {};
      snap.forEach((docSnap) => {
        if (docSnap.id !== 'video' && docSnap.id !== 'audio') return;
        const data = docSnap.data();
        next[docSnap.id] = {
          id: docSnap.id,
          mediaType: (data.mediaType as 'video' | 'audio') ?? docSnap.id,
          mimeType: String(data.mimeType ?? (docSnap.id === 'video' ? 'image/jpeg' : 'audio/wav')),
          dataBase64: String(data.dataBase64 ?? ''),
          cameraFacing: (data.cameraFacing as CameraFacing) ?? 'environment',
          sampleRateHz: Number(data.sampleRateHz ?? 0),
          sequence: Number(data.sequence ?? 0),
          updatedAtMs: toMs(data.updatedAt),
        };
      });
      onUpdate(next);
    },
    (error) => {
      const msg = error.message.toLowerCase();
      if (msg.includes('permission') || msg.includes('insufficient')) {
        onUpdate({});
        return;
      }
      console.warn(`Firestore listener notice (${path}):`, error.message);
    }
  );
}

/**
 * Seeds a deterministic Android paired sandbox record in local mode for instant preview or ?autostart=1.
 * Demo Parent Guardian PIN is "1234".
 */
export function seedLocalDemoPairing(): { pairingId: string; code: string; password: string } {
  const code = '482916';
  const password = 'K7P9M2Q4';
  const pairingId = derivePairingId(code, password);
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  const store = readLocalStore();

  const defaultRoutePoints: RoutePoint[] = [
    {
      id: 'rp_demo_1',
      lat: 28.6095,
      lng: 77.2042,
      accuracyMeters: 12,
      speedMps: 0,
      recordedAtMs: now - 165 * 60_000,
      createdAtMs: now - 165 * 60_000,
    },
    {
      id: 'rp_demo_2',
      lat: 28.6096,
      lng: 77.2043,
      accuracyMeters: 10,
      speedMps: 0.1,
      recordedAtMs: now - 150 * 60_000,
      createdAtMs: now - 150 * 60_000,
    },
    {
      id: 'rp_demo_3',
      lat: 28.6112,
      lng: 77.2064,
      accuracyMeters: 14,
      speedMps: 6.4,
      recordedAtMs: now - 138 * 60_000,
      createdAtMs: now - 138 * 60_000,
    },
    {
      id: 'rp_demo_4',
      lat: 28.6129,
      lng: 77.2081,
      accuracyMeters: 11,
      speedMps: 8.2,
      recordedAtMs: now - 126 * 60_000,
      createdAtMs: now - 126 * 60_000,
    },
    {
      id: 'rp_demo_5',
      lat: 28.6143,
      lng: 77.2095,
      accuracyMeters: 9,
      speedMps: 1.2,
      recordedAtMs: now - 90 * 60_000,
      createdAtMs: now - 90 * 60_000,
    },
    {
      id: 'rp_demo_6',
      lat: 28.6144,
      lng: 77.2096,
      accuracyMeters: 12,
      speedMps: 0.2,
      recordedAtMs: now - 35 * 60_000,
      createdAtMs: now - 35 * 60_000,
    },
    {
      id: 'rp_demo_7',
      lat: 28.6144,
      lng: 77.2096,
      accuracyMeters: 18,
      speedMps: 0.4,
      recordedAtMs: now - 45_000,
      createdAtMs: now - 45_000,
    },
  ];

  const defaultCallLogs: CallLogEntry[] = [
    {
      id: 'call_demo_unknown_1',
      phoneNumber: '+91 70422 88910',
      callerName: 'Unknown Caller',
      direction: 'incoming',
      durationSec: 215,
      calledAtMs: now - 25 * 60_000,
      isUnknownCaller: true,
      riskLevel: 'high',
      riskReason: 'Repeated unknown caller (3 calls in 24h) • Long 3m 35s call with unsaved number',
      trustedByParent: false,
      createdAtMs: now - 25 * 60_000,
      updatedAtMs: now - 25 * 60_000,
    },
    {
      id: 'call_demo_unknown_2',
      phoneNumber: '+91 81301 99204',
      callerName: 'Unknown Caller',
      direction: 'missed',
      durationSec: 0,
      calledAtMs: now - 75 * 60_000,
      isUnknownCaller: true,
      riskLevel: 'medium',
      riskReason: 'Number not found in saved family phonebook.',
      trustedByParent: false,
      createdAtMs: now - 75 * 60_000,
      updatedAtMs: now - 75 * 60_000,
    },
    {
      id: 'call_demo_mom',
      phoneNumber: '+91 98100 11223',
      callerName: 'Mom (Primary)',
      direction: 'outgoing',
      durationSec: 142,
      calledAtMs: now - 110 * 60_000,
      isUnknownCaller: false,
      riskLevel: 'safe',
      riskReason: 'Saved contact (Family)',
      trustedByParent: true,
      createdAtMs: now - 110 * 60_000,
      updatedAtMs: now - 110 * 60_000,
    },
    {
      id: 'call_demo_bus',
      phoneNumber: '+91 98711 77889',
      callerName: 'School Bus Driver (Ramesh)',
      direction: 'incoming',
      durationSec: 38,
      calledAtMs: now - 160 * 60_000,
      isUnknownCaller: false,
      riskLevel: 'safe',
      riskReason: 'Saved contact (Transport)',
      trustedByParent: true,
      createdAtMs: now - 160 * 60_000,
      updatedAtMs: now - 160 * 60_000,
    },
  ];

  const defaultNotifications: AppNotificationEntry[] = [
    {
      id: 'ntf_demo_1',
      appName: 'WhatsApp',
      packageName: 'com.whatsapp',
      title: 'Unknown (+91 70422 88910)',
      body: 'Share the OTP sent to your phone to claim free diamonds reward now!',
      severity: 'high',
      flagCategory: 'scam',
      flagReason: 'Suspected OTP phishing, UPI/bank fraud, or fake prize scam detected.',
      postedAtMs: now - 9 * 60_000,
      expiresAtMs: 0,
      createdAtMs: now - 9 * 60_000,
    },
    {
      id: 'ntf_demo_2',
      appName: 'Instagram',
      packageName: 'com.instagram.android',
      title: 'alex_gamer99 sent a DM',
      body: "Are you home alone? Meet me alone near the mall and don't tell your parents.",
      severity: 'high',
      flagCategory: 'grooming',
      flagReason: 'Possible stranger coercion, secrecy request, or unsafe personal info solicitation.',
      postedAtMs: now - 31 * 60_000,
      expiresAtMs: 0,
      createdAtMs: now - 31 * 60_000,
    },
    {
      id: 'ntf_demo_3',
      appName: 'Google Classroom',
      packageName: 'com.google.android.apps.classroom',
      title: 'Mrs. Sharma posted an assignment',
      body: 'Chapter 7 Science Lab Diagram due Friday 9:00 AM.',
      severity: 'safe',
      flagCategory: 'none',
      flagReason: '',
      postedAtMs: now - 95 * 60_000,
      expiresAtMs: now - 95 * 60_000 + SEVEN_DAYS_MS,
      createdAtMs: now - 95 * 60_000,
    },
    {
      id: 'ntf_demo_4',
      appName: 'YouTube',
      packageName: 'com.google.android.youtube',
      title: 'Khan Academy India',
      body: 'New video: Quadratic Equations Visualized in 6 Minutes',
      severity: 'safe',
      flagCategory: 'none',
      flagReason: '',
      postedAtMs: now - 140 * 60_000,
      expiresAtMs: now - 140 * 60_000 + SEVEN_DAYS_MS,
      createdAtMs: now - 140 * 60_000,
    },
  ];

  // Upgrade existing demo records seamlessly if new collections aren't present yet
  if (store[pairingId] && store[pairingId].session.status !== 'revoked') {
    let dirty = false;
    if (!store[pairingId].routePoints || store[pairingId].routePoints.length === 0) {
      store[pairingId].routePoints = defaultRoutePoints;
      dirty = true;
    }
    if (!store[pairingId].callLogs || store[pairingId].callLogs.length === 0) {
      store[pairingId].callLogs = defaultCallLogs;
      dirty = true;
    }
    if (!store[pairingId].notifications || store[pairingId].notifications.length === 0) {
      store[pairingId].notifications = defaultNotifications;
      dirty = true;
    }
    if (typeof store[pairingId].session.uninstallLockRequired !== 'boolean') {
      store[pairingId].session.uninstallLockRequired = true;
      dirty = true;
    }
    if (dirty) writeLocalStore(store);
    return { pairingId, code, password };
  }

  if (!store[pairingId] || store[pairingId].session.status === 'revoked') {
    const demoPinHash = hashGuardianPin('1234', pairingId);

    store[pairingId] = {
      session: {
        id: pairingId,
        parentUid: 'local-parent',
        parentLabel: "Mom's Phone",
        childUid: 'local-child',
        childLabel: "Aarav's Android",
        codeHint: '16',
        status: 'paired',
        allowLocation: true,
        allowContacts: true,
        allowRing: true,
        allowCheckIn: true,
        allowAppUsage: true,
        allowMessages: true,
        allowFolders: true,
        tamperLockEnabled: true,
        guardianPinHash: demoPinHash,
        dailyScreenLimitMinutes: 210,
        bedtimeStart: '21:30',
        bedtimeEnd: '07:00',
        instantLockUntilMs: 0,
        uninstallLockRequired: true,
        stopRequestAtMs: 0,
        batteryLevel: 84,
        safeZoneName: 'Delhi Public School Campus',
        safeZoneLat: 28.6139,
        safeZoneLng: 77.209,
        safeZoneRadiusMeters: 500,
        createdAtMs: now - 3600_000,
        updatedAtMs: now - 120_000,
      },
      location: {
        lat: 28.6144,
        lng: 77.2096,
        accuracyMeters: 18,
        speedMps: 0.4,
        source: 'gps',
        updatedByUid: 'local-child',
        updatedAtMs: now - 45_000,
      },
      routePoints: defaultRoutePoints,
      callLogs: defaultCallLogs,
      notifications: defaultNotifications,
      activeStream: null,
      contacts: [
        {
          id: 'demo_c1',
          name: 'Mom (Primary)',
          phone: '+91 98100 11223',
          relation: 'Family',
          addedByUid: 'local-child',
          createdAtMs: now - 3500_000,
          updatedAtMs: now - 3500_000,
        },
        {
          id: 'demo_c2',
          name: 'Dad',
          phone: '+91 98100 44556',
          relation: 'Family',
          addedByUid: 'local-child',
          createdAtMs: now - 3400_000,
          updatedAtMs: now - 3400_000,
        },
        {
          id: 'demo_c3',
          name: 'Mrs. Sharma (Class Teacher)',
          phone: '+91 98112 33445',
          relation: 'School',
          addedByUid: 'local-child',
          createdAtMs: now - 3300_000,
          updatedAtMs: now - 3300_000,
        },
        {
          id: 'demo_c4',
          name: 'School Bus Driver (Ramesh)',
          phone: '+91 98711 77889',
          relation: 'Transport',
          addedByUid: 'local-child',
          createdAtMs: now - 3200_000,
          updatedAtMs: now - 3200_000,
        },
        {
          id: 'demo_c5',
          name: 'Rohan (Cricket Club)',
          phone: '+91 99104 55667',
          relation: 'Friend',
          addedByUid: 'local-child',
          createdAtMs: now - 3100_000,
          updatedAtMs: now - 3100_000,
        },
      ],
      apps: [
        {
          id: 'app_yt',
          packageName: 'com.google.android.youtube',
          name: 'YouTube',
          category: 'Video',
          minutesUsedToday: 74,
          dailyLimitMinutes: 90,
          isHidden: false,
          isNewlyInstalled: false,
          installedAtMs: now - 90 * DAY,
          createdAtMs: now - 90 * DAY,
          updatedAtMs: now - 180_000,
        },
        {
          id: 'app_bgmi',
          packageName: 'com.pubg.imobile',
          name: 'Battlegrounds Mobile',
          category: 'Games',
          minutesUsedToday: 60,
          dailyLimitMinutes: 60,
          isHidden: false,
          isNewlyInstalled: false,
          installedAtMs: now - 45 * DAY,
          createdAtMs: now - 45 * DAY,
          updatedAtMs: now - 600_000,
        },
        {
          id: 'app_khan',
          packageName: 'org.khanacademy.android',
          name: 'Khan Academy',
          category: 'Education',
          minutesUsedToday: 38,
          dailyLimitMinutes: 0,
          isHidden: false,
          isNewlyInstalled: false,
          installedAtMs: now - 120 * DAY,
          createdAtMs: now - 120 * DAY,
          updatedAtMs: now - 1200_000,
        },
        {
          id: 'app_wa',
          packageName: 'com.whatsapp',
          name: 'WhatsApp',
          category: 'Messaging',
          minutesUsedToday: 26,
          dailyLimitMinutes: 45,
          isHidden: false,
          isNewlyInstalled: false,
          installedAtMs: now - 180 * DAY,
          createdAtMs: now - 180 * DAY,
          updatedAtMs: now - 900_000,
        },
        {
          id: 'app_insta',
          packageName: 'com.instagram.android',
          name: 'Instagram',
          category: 'Social',
          minutesUsedToday: 18,
          dailyLimitMinutes: 30,
          isHidden: true,
          isNewlyInstalled: false,
          installedAtMs: now - 30 * DAY,
          createdAtMs: now - 30 * DAY,
          updatedAtMs: now - 1800_000,
        },
        {
          id: 'app_new_vpn',
          packageName: 'com.fastproxy.shadowvpn',
          name: 'Shadow Proxy VPN',
          category: 'Browser',
          minutesUsedToday: 4,
          dailyLimitMinutes: 0,
          isHidden: false,
          isNewlyInstalled: true,
          installedAtMs: now - 12 * 60_000,
          createdAtMs: now - 12 * 60_000,
          updatedAtMs: now - 12 * 60_000,
        },
      ],
      messages: [
        {
          id: 'msg_scam_1',
          senderName: 'Prize Alert (+91 70422)',
          senderHandle: '+91 70422 88910',
          appSource: 'SMS',
          body: 'CONGRATS! You won 5,000 Free Diamonds & cash reward. Share the OTP sent to your phone right now at bit.ly/claim-prize.',
          severity: 'high',
          flagCategory: 'scam',
          flagReason: 'Suspected OTP phishing, UPI/bank fraud, or fake prize scam detected.',
          reviewedByParent: false,
          receivedAtMs: now - 18 * 60_000,
          expiresAtMs: 0,
          createdAtMs: now - 18 * 60_000,
          updatedAtMs: now - 18 * 60_000,
        },
        {
          id: 'msg_groom_1',
          senderName: 'alex_gamer99',
          senderHandle: '@alex_gamer99',
          appSource: 'Instagram',
          body: "Hey are you home alone today? Let's meet me alone near the mall gate and don't tell your parents.",
          severity: 'high',
          flagCategory: 'grooming',
          flagReason: 'Possible stranger coercion, secrecy request, or unsafe personal info solicitation.',
          reviewedByParent: false,
          receivedAtMs: now - 52 * 60_000,
          expiresAtMs: 0,
          createdAtMs: now - 52 * 60_000,
          updatedAtMs: now - 52 * 60_000,
        },
        {
          id: 'msg_safe_1',
          senderName: 'Mrs. Sharma (Class Teacher)',
          senderHandle: '+91 98112 33445',
          appSource: 'WhatsApp',
          body: 'Reminder: Science model chart and lab notebook are due this Friday at 9:00 AM.',
          severity: 'safe',
          flagCategory: 'none',
          flagReason: '',
          reviewedByParent: false,
          receivedAtMs: now - 1 * DAY,
          expiresAtMs: now - 1 * DAY + SEVEN_DAYS_MS,
          createdAtMs: now - 1 * DAY,
          updatedAtMs: now - 1 * DAY,
        },
        {
          id: 'msg_safe_2',
          senderName: 'Rohan (Cricket Club)',
          senderHandle: '+91 99104 55667',
          appSource: 'WhatsApp',
          body: 'Net practice starts at 5 PM today on ground 2. Bring your kit bag and water bottle.',
          severity: 'safe',
          flagCategory: 'none',
          flagReason: '',
          reviewedByParent: false,
          receivedAtMs: now - 4 * DAY,
          expiresAtMs: now - 4 * DAY + SEVEN_DAYS_MS,
          createdAtMs: now - 4 * DAY,
          updatedAtMs: now - 4 * DAY,
        },
        {
          id: 'msg_safe_3',
          senderName: 'DPS Transport Desk',
          senderHandle: 'VM-DPSBUS',
          appSource: 'SMS',
          body: 'Route 4 school bus departed main gate at 2:15 PM. Expected drop at Sector 14 by 2:45 PM.',
          severity: 'safe',
          flagCategory: 'none',
          flagReason: '',
          reviewedByParent: false,
          receivedAtMs: now - 6 * DAY,
          expiresAtMs: now - 6 * DAY + SEVEN_DAYS_MS,
          createdAtMs: now - 6 * DAY,
          updatedAtMs: now - 6 * DAY,
        },
      ],
      folders: [
        {
          id: 'fld_school',
          name: 'School Notes & PDFs',
          androidPath: '/storage/emulated/0/Documents/School',
          isShared: true,
          fileCount: 14,
          totalSizeMb: 18.4,
          sampleFiles: [
            'Science_Chapter7_Notes.pdf (2.1 MB)',
            'Maths_Worksheet_Term2.pdf (1.4 MB)',
            'Hindi_Essay_Draft.docx (320 KB)',
            'Exam_Timetable_2026.png (840 KB)',
          ],
          createdAtMs: now - 5 * DAY,
          updatedAtMs: now - 2 * 3600_000,
        },
        {
          id: 'fld_downloads',
          name: 'Downloads',
          androidPath: '/storage/emulated/0/Download',
          isShared: true,
          fileCount: 9,
          totalSizeMb: 42.6,
          sampleFiles: [
            'NCERT_Class8_Science.pdf (14.2 MB)',
            'Cricket_Drill_Schedule.pdf (1.1 MB)',
            'School_Permission_Slip.pdf (480 KB)',
          ],
          createdAtMs: now - 5 * DAY,
          updatedAtMs: now - 3600_000,
        },
        {
          id: 'fld_screenshots',
          name: 'Screenshots',
          androidPath: '/storage/emulated/0/Pictures/Screenshots',
          isShared: true,
          fileCount: 22,
          totalSizeMb: 31.2,
          sampleFiles: [
            'Screenshot_20261213_MathsFormula.png (1.2 MB)',
            'Screenshot_20261212_QuizScore.png (960 KB)',
            'Screenshot_20261210_BusRoute.png (1.1 MB)',
          ],
          createdAtMs: now - 4 * DAY,
          updatedAtMs: now - 1800_000,
        },
        {
          id: 'fld_private',
          name: 'Personal Diary (Not Shared)',
          androidPath: '/storage/emulated/0/Documents/Personal',
          isShared: false,
          fileCount: 6,
          totalSizeMb: 2.1,
          sampleFiles: ['Private_Journal.txt (42 KB)'],
          createdAtMs: now - 4 * DAY,
          updatedAtMs: now - 4 * DAY,
        },
      ],
      folderFiles: {
        fld_school: [
          {
            id: 'demo_f1',
            name: 'Exam_Timetable_2026.png',
            relativePath: 'Documents/School/Exam_Timetable_2026.png',
            mimeType: 'image/svg+xml',
            fileKind: 'image',
            sizeBytes: 860160,
            previewDataUrl:
              'data:image/svg+xml;utf8,' +
              encodeURIComponent(
                '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420" viewBox="0 0 640 420"><rect width="640" height="420" fill="#F2FAFA"/><rect x="24" y="24" width="592" height="372" rx="16" fill="#FFFFFF" stroke="#0D6E6E" stroke-width="2"/><text x="48" y="74" font-family="sans-serif" font-size="24" font-weight="700" fill="#0D6E6E">Class 8 Term-2 Exam Timetable</text><line x1="48" y1="96" x2="592" y2="96" stroke="#E5E9F0" stroke-width="2"/><text x="48" y="142" font-family="monospace" font-size="18" fill="#111827">Mon · 09:00 AM · Mathematics</text><text x="48" y="186" font-family="monospace" font-size="18" fill="#111827">Wed · 09:00 AM · Science &amp; Lab</text><text x="48" y="230" font-family="monospace" font-size="18" fill="#111827">Fri · 09:00 AM · English Literature</text><text x="48" y="274" font-family="monospace" font-size="18" fill="#111827">Mon · 09:00 AM · Social Studies</text><text x="48" y="346" font-family="sans-serif" font-size="14" fill="#6B7280">Shared from Aarav\'s Android · School Notes &amp; PDFs</text></svg>'
              ),
            hasPreview: true,
            createdAtMs: now - 2 * 3600_000,
          },
          {
            id: 'demo_f2',
            name: 'Science_Chapter7_Notes.pdf',
            relativePath: 'Documents/School/Science_Chapter7_Notes.pdf',
            mimeType: 'application/pdf',
            fileKind: 'pdf',
            sizeBytes: 2202009,
            previewDataUrl: '',
            hasPreview: false,
            createdAtMs: now - 3 * 3600_000,
          },
          {
            id: 'demo_f3',
            name: 'Maths_Worksheet_Term2.pdf',
            relativePath: 'Documents/School/Maths_Worksheet_Term2.pdf',
            mimeType: 'application/pdf',
            fileKind: 'pdf',
            sizeBytes: 1468006,
            previewDataUrl: '',
            hasPreview: false,
            createdAtMs: now - 4 * 3600_000,
          },
          {
            id: 'demo_f4',
            name: 'Hindi_Essay_Draft.docx',
            relativePath: 'Documents/School/Hindi_Essay_Draft.docx',
            mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            fileKind: 'document',
            sizeBytes: 327680,
            previewDataUrl: '',
            hasPreview: false,
            createdAtMs: now - 5 * 3600_000,
          },
          {
            id: 'demo_f5',
            name: 'Lab_Project_Checklist.txt',
            relativePath: 'Documents/School/Lab_Project_Checklist.txt',
            mimeType: 'text/plain',
            fileKind: 'document',
            sizeBytes: 1240,
            previewDataUrl:
              'data:text/plain;charset=utf-8,' +
              encodeURIComponent(
                'Science Lab Checklist\n1. Bring copper wire and 9V battery\n2. Draw circuit diagram neatly\n3. Get parent signature on lab sheet'
              ),
            hasPreview: true,
            createdAtMs: now - 6 * 3600_000,
          },
        ],
        fld_downloads: [
          {
            id: 'demo_d1',
            name: 'School_Permission_Slip_Photo.png',
            relativePath: 'Download/School_Permission_Slip_Photo.png',
            mimeType: 'image/svg+xml',
            fileKind: 'image',
            sizeBytes: 491520,
            previewDataUrl:
              'data:image/svg+xml;utf8,' +
              encodeURIComponent(
                '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420" viewBox="0 0 640 420"><rect width="640" height="420" fill="#FAFBFD"/><rect x="28" y="28" width="584" height="364" rx="16" fill="#FFFFFF" stroke="#D1D5DB" stroke-width="2"/><text x="52" y="80" font-family="sans-serif" font-size="22" font-weight="700" fill="#111827">Delhi Public School · Field Trip Slip</text><text x="52" y="132" font-family="sans-serif" font-size="16" fill="#374151">Destination: National Science Centre</text><text x="52" y="168" font-family="sans-serif" font-size="16" fill="#374151">Date: Saturday · 08:30 AM – 03:00 PM</text><text x="52" y="216" font-family="sans-serif" font-size="15" fill="#0D6E6E">Parent Signature Required Before Friday</text></svg>'
              ),
            hasPreview: true,
            createdAtMs: now - 3600_000,
          },
          {
            id: 'demo_d2',
            name: 'NCERT_Class8_Science.pdf',
            relativePath: 'Download/NCERT_Class8_Science.pdf',
            mimeType: 'application/pdf',
            fileKind: 'pdf',
            sizeBytes: 14889779,
            previewDataUrl: '',
            hasPreview: false,
            createdAtMs: now - 2 * 3600_000,
          },
          {
            id: 'demo_d3',
            name: 'Cricket_Drill_Schedule.pdf',
            relativePath: 'Download/Cricket_Drill_Schedule.pdf',
            mimeType: 'application/pdf',
            fileKind: 'pdf',
            sizeBytes: 1153433,
            previewDataUrl: '',
            hasPreview: false,
            createdAtMs: now - 3 * 3600_000,
          },
          {
            id: 'demo_d4',
            name: 'Science_Fair_Demo_Clip.mp4',
            relativePath: 'Download/Science_Fair_Demo_Clip.mp4',
            mimeType: 'video/mp4',
            fileKind: 'video',
            sizeBytes: 24117248,
            previewDataUrl: '',
            hasPreview: false,
            createdAtMs: now - 5 * 3600_000,
          },
        ],
        fld_screenshots: [
          {
            id: 'demo_s1',
            name: 'Screenshot_20261213_MathsFormula.png',
            relativePath: 'Pictures/Screenshots/Screenshot_20261213_MathsFormula.png',
            mimeType: 'image/svg+xml',
            fileKind: 'image',
            sizeBytes: 1258291,
            previewDataUrl:
              'data:image/svg+xml;utf8,' +
              encodeURIComponent(
                '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420" viewBox="0 0 640 420"><rect width="640" height="420" fill="#0F172A"/><text x="48" y="80" font-family="sans-serif" font-size="22" font-weight="700" fill="#5EEAD4">Algebra Identities Revision</text><text x="48" y="146" font-family="monospace" font-size="20" fill="#F8FAFC">(a + b)² = a² + 2ab + b²</text><text x="48" y="196" font-family="monospace" font-size="20" fill="#F8FAFC">(a - b)² = a² - 2ab + b²</text><text x="48" y="246" font-family="monospace" font-size="20" fill="#F8FAFC">a² - b² = (a + b)(a - b)</text><text x="48" y="346" font-family="sans-serif" font-size="14" fill="#94A3B8">Captured on Aarav\'s Android · Screenshots</text></svg>'
              ),
            hasPreview: true,
            createdAtMs: now - 1800_000,
          },
          {
            id: 'demo_s2',
            name: 'Screenshot_20261212_QuizScore.png',
            relativePath: 'Pictures/Screenshots/Screenshot_20261212_QuizScore.png',
            mimeType: 'image/svg+xml',
            fileKind: 'image',
            sizeBytes: 983040,
            previewDataUrl:
              'data:image/svg+xml;utf8,' +
              encodeURIComponent(
                '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420" viewBox="0 0 640 420"><rect width="640" height="420" fill="#ECFDF5"/><rect x="32" y="32" width="576" height="356" rx="18" fill="#FFFFFF" stroke="#10B981" stroke-width="2"/><text x="58" y="96" font-family="sans-serif" font-size="22" font-weight="700" fill="#065F46">Khan Academy · Chapter Quiz</text><text x="58" y="182" font-family="monospace" font-size="56" font-weight="700" fill="#059669">95 / 100</text><text x="58" y="236" font-family="sans-serif" font-size="16" fill="#374151">19 of 20 questions answered correctly</text></svg>'
              ),
            hasPreview: true,
            createdAtMs: now - 24 * 3600_000,
          },
          {
            id: 'demo_s3',
            name: 'Screenshot_20261210_BusRoute.png',
            relativePath: 'Pictures/Screenshots/Screenshot_20261210_BusRoute.png',
            mimeType: 'image/svg+xml',
            fileKind: 'image',
            sizeBytes: 1153433,
            previewDataUrl:
              'data:image/svg+xml;utf8,' +
              encodeURIComponent(
                '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420" viewBox="0 0 640 420"><rect width="640" height="420" fill="#FEF3C7"/><rect x="32" y="32" width="576" height="356" rx="18" fill="#FFFFFF" stroke="#D97706" stroke-width="2"/><text x="58" y="92" font-family="sans-serif" font-size="22" font-weight="700" fill="#92400E">School Bus Route #4 Timings</text><text x="58" y="148" font-family="monospace" font-size="18" fill="#1F2937">07:15 AM · Sector 14 Main Gate</text><text x="58" y="190" font-family="monospace" font-size="18" fill="#1F2937">07:45 AM · DPS Campus Drop</text><text x="58" y="232" font-family="monospace" font-size="18" fill="#1F2937">02:45 PM · Sector 14 Return</text></svg>'
              ),
            hasPreview: true,
            createdAtMs: now - 48 * 3600_000,
          },
        ],
      },
      signals: [
        {
          id: 'demo_sig_newapp',
          type: 'app_installed',
          senderRole: 'child',
          senderUid: 'local-child',
          message:
            'New app installed: Shadow Proxy VPN (Browser) — tap Apps tab to set a time limit or hide it.',
          status: 'active',
          createdAtMs: now - 12 * 60_000,
          updatedAtMs: now - 12 * 60_000,
        },
        {
          id: 'demo_sig1',
          type: 'checkin',
          senderRole: 'child',
          senderUid: 'local-child',
          message: 'Reached school safely!',
          status: 'acknowledged',
          createdAtMs: now - 1800_000,
          updatedAtMs: now - 1700_000,
        },
      ],
    };
    writeLocalStore(store);
  }
  return { pairingId, code, password };
}

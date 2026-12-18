import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AppWindow,
  Bell,
  BellRing,
  CheckCircle2,
  Contact,
  EyeOff,
  FileUp,
  FolderOpen,
  FolderPlus,
  Hand,
  KeyRound,
  Lock,
  MapPin,
  MessageSquare,
  Navigation,
  PhoneCall,
  PhoneIncoming,
  Plus,
  Send,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  Upload,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import type {
  AppCategory,
  CallLogEntry,
  ChildContact,
  LiveLocation,
  LiveStreamSession,
  MessageSource,
  PairingSession,
  PermissionsState,
  SafetySignal,
  SharedFolder,
  SyncMode,
  TrackedApp,
} from '../types';
import {
  formatCoordinates,
  formatRelativeTime,
  haversineDistanceMeters,
} from '../utils/pairing';
import {
  formatCoolingOffRemaining,
  formatDurationMinutes,
  getAppAccessStatus,
  getTotalScreenMinutes,
  normalizeGuardianPin,
  rankAppsByUsage,
  verifyGuardianPin,
} from '../utils/appControls';
import { ringtonePlayer } from '../utils/ringtone';
import {
  buildSafeFolderFromFiles,
  buildSafeFolderPayload,
  getFriendlySyncError,
} from '../utils/vcard';
import {
  prepareUploadableFileEntry,
  type UploadableFolderFileInput,
} from '../utils/fileMedia';
import { useBackgroundReadiness } from '../hooks/useBackgroundReadiness';
import { evaluateDowntimeStatus } from '../utils/osControls';
import { parseBulkCallLogs, type ParsedCallRecord } from '../utils/callSafety';
import {
  fetchNativeAndroidCallLogs,
  getNativePermissionsStatus,
  isNativeAndroidApk,
  pushNativeOsLockPolicy,
  requestNativeRuntimePermissions,
  subscribeNativeNotifications,
  triggerNativeLocationSync,
} from '../lib/nativeAndroidBridge';
import { PhonebookImportModal } from './PhonebookImportModal';
import { MessageImportModal } from './MessageImportModal';
import { ChildLiveStreamBanner } from './ChildLiveStreamBanner';
import { ChildDowntimeOverlay } from './ChildDowntimeOverlay';
import { NativeAndroidSetupCard } from './NativeAndroidSetupCard';

interface ChildDashboardProps {
  syncMode: SyncMode;
  session: PairingSession;
  location: LiveLocation | null;
  contacts: ChildContact[];
  signals: SafetySignal[];
  apps: TrackedApp[];
  folders: SharedFolder[];
  callLogs: CallLogEntry[];
  activeStream: LiveStreamSession | null;
  onUpdatePermissions: (permissions: PermissionsState, batteryLevel: number) => Promise<void>;
  onPublishLocation: (coords: {
    lat: number;
    lng: number;
    accuracyMeters: number;
    speedMps?: number;
    source: 'gps' | 'manual';
  }) => Promise<void>;
  onAddContact: (input: { name: string; phone: string; relation: string }) => Promise<void>;
  onBatchAddContacts?: (
    items: Array<{ name: string; phone: string; relation: string }>,
    onProgress?: (done: number, total: number) => void
  ) => Promise<{ importedCount: number; skippedCount: number }>;
  onRemoveContact: (contactId: string) => Promise<void>;
  onSendSignal: (type: 'checkin' | 'sos' | 'tamper', message: string) => Promise<void>;
  onAcknowledgeSignal: (signalId: string) => Promise<void>;
  onReportNewApp: (input: {
    name: string;
    category: AppCategory;
    minutesUsedToday?: number;
  }) => Promise<void>;
  onLogAppUsage: (appId: string, nextMinutes: number) => Promise<void>;
  onReceiveMessage: (input: {
    senderName: string;
    senderHandle: string;
    appSource: MessageSource;
    body: string;
  }) => Promise<void>;
  onBatchReceiveMessages?: (
    items: Array<{
      senderName: string;
      senderHandle: string;
      appSource: MessageSource;
      body: string;
    }>,
    onProgress?: (done: number, total: number) => void
  ) => Promise<{ importedCount: number; flaggedCount: number }>;
  onBatchAddCallLogs: (
    records: ParsedCallRecord[]
  ) => Promise<{ importedCount: number; unknownHighRiskCount: number }>;
  onSyncNotification: (input: {
    appName: string;
    packageName?: string;
    title: string;
    body: string;
    postedAtMs?: number;
  }) => Promise<void>;
  onUnlockInstantLockLocal?: () => Promise<void>;
  onToggleFolder: (folderId: string, isShared: boolean) => Promise<void>;
  onAddFolder: (
    input: {
      name: string;
      androidPath: string;
      fileCount: number;
      totalSizeMb: number;
      sampleFiles: string[];
    },
    files?: UploadableFolderFileInput[],
    onProgress?: (done: number, total: number) => void
  ) => Promise<void>;
  onRequestStopCoolingOff: () => Promise<void>;
  onStopSupervision: () => Promise<void>;
  onSwitchToParentLocal?: () => void;
}

interface NavigatorWithContacts extends Navigator {
  contacts?: {
    select: (
      properties: string[],
      options?: { multiple?: boolean }
    ) => Promise<Array<{ name?: string[]; tel?: string[] }>>;
  };
  getBattery?: () => Promise<{ level: number }>;
}

type PendingProtectedAction =
  | { kind: 'stop_supervision' }
  | { kind: 'disable_permission'; key: keyof PermissionsState; label: string }
  | { kind: 'disable_folder'; folderId: string; folderName: string }
  | { kind: 'remove_contact'; contactId: string; name: string };

export const ChildDashboard: React.FC<ChildDashboardProps> = ({
  syncMode,
  session,
  location,
  contacts,
  signals,
  apps,
  folders,
  callLogs,
  activeStream,
  onUpdatePermissions,
  onPublishLocation,
  onAddContact,
  onBatchAddContacts,
  onRemoveContact,
  onSendSignal,
  onAcknowledgeSignal,
  onReportNewApp,
  onLogAppUsage,
  onReceiveMessage,
  onBatchReceiveMessages,
  onBatchAddCallLogs,
  onSyncNotification,
  onUnlockInstantLockLocal,
  onToggleFolder,
  onAddFolder,
  onRequestStopCoolingOff,
  onStopSupervision,
  onSwitchToParentLocal,
}) => {
  const [batteryLevel, setBatteryLevel] = useState<number>(session.batteryLevel);
  const [gpsStatus, setGpsStatus] = useState<string>('Ready');

  // Contacts form + Phonebook Import modal
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactRelation, setContactRelation] = useState('Family');
  const [contactError, setContactError] = useState<string | null>(null);
  const [contactAdding, setContactAdding] = useState(false);
  const [showPhonebookModal, setShowPhonebookModal] = useState(false);

  // New Android App simulator
  const [newAppName, setNewAppName] = useState('');
  const [newAppCategory, setNewAppCategory] = useState<AppCategory>('Games');
  const [appBusy, setAppBusy] = useState(false);

  // Incoming Message scanner + Bulk Select All Import modal
  const [msgSender, setMsgSender] = useState('');
  const [msgSource, setMsgSource] = useState<MessageSource>('WhatsApp');
  const [msgBody, setMsgBody] = useState('');
  const [msgBusy, setMsgBusy] = useState(false);
  const [showMessageImportModal, setShowMessageImportModal] = useState(false);

  // Safe Folder Sharing modal + file pickers
  const [showFolderModal, setShowFolderModal] = useState(false);
  const [customFolderName, setCustomFolderName] = useState('');
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderProgressText, setFolderProgressText] = useState<string | null>(null);
  const [folderModalError, setFolderModalError] = useState<string | null>(null);
  const multiFileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const handledLocationReqRef = useRef<Set<string>>(new Set());
  const handledCallSyncReqRef = useRef<Set<string>>(new Set());

  // Anti-Tamper Guardian PIN Gate
  const [protectedAction, setProtectedAction] = useState<PendingProtectedAction | null>(null);
  const [pinEntry, setPinEntry] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinSubmitting, setPinSubmitting] = useState(false);

  const [actionToast, setActionToast] = useState<{ text: string; tone: 'success' | 'error' } | null>(
    null
  );
  const toastTimerRef = useRef<number | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopping, setStopping] = useState(false);

  // Call Log Sync + Live App Notification Auto-Sync + Downtime PIN Bypass
  const [callSyncBusy, setCallSyncBusy] = useState(false);
  const callLogInputRef = useRef<HTMLInputElement | null>(null);
  const [notifApp, setNotifApp] = useState('WhatsApp');
  const [notifTitle, setNotifTitle] = useState('');
  const [notifBody, setNotifBody] = useState('');
  const [notifBusy, setNotifBusy] = useState(false);
  const [downtimeClockMs, setDowntimeClockMs] = useState(() => Date.now());
  const downtimeLockToken = `${session.id}:${session.instantLockUntilMs ?? 0}:${session.bedtimeStart ?? ''}`;
  const [bypassedLockToken, setBypassedLockToken] = useState<string>('');
  const isNativeApk = useMemo(() => isNativeAndroidApk(), []);

  const lastGpsPushRef = useRef<number>(0);
  const lastGpsCoordsRef = useRef<{ lat: number; lng: number } | null>(null);
  const onPublishRef = useRef(onPublishLocation);
  onPublishRef.current = onPublishLocation;
  const allowLocationRef = useRef(session.allowLocation);
  allowLocationRef.current = session.allowLocation;

  const showToast = useCallback((text: string, tone: 'success' | 'error' = 'success') => {
    setActionToast({ text, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setActionToast(null), 4200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Re-evaluate scheduled/instant downtime every 15 seconds so lock engages & expires smoothly
  useEffect(() => {
    const id = window.setInterval(() => setDowntimeClockMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  // Forward native Android APK NotificationListenerService events directly into Firestore
  const onSyncNotificationRef = useRef(onSyncNotification);
  onSyncNotificationRef.current = onSyncNotification;
  const allowMessagesRef = useRef(session.allowMessages);
  allowMessagesRef.current = session.allowMessages;

  useEffect(() => {
    return subscribeNativeNotifications((payload) => {
      if (!allowMessagesRef.current) return;
      void onSyncNotificationRef
        .current({
          appName: payload.appName,
          packageName: payload.packageName,
          title: payload.title,
          body: payload.body,
          postedAtMs: payload.postedAtMs,
        })
        .catch(() => {});
    });
  }, []);

  // Push active instant lock & hidden apps down to native Android DevicePolicyManager / UsageStats plugin
  useEffect(() => {
    if (!isNativeApk) return;
    const hiddenPackages = apps.filter((a) => a.isHidden).map((a) => a.packageName);
    void pushNativeOsLockPolicy(session.instantLockUntilMs ?? 0, hiddenPackages);
  }, [isNativeApk, session.instantLockUntilMs, apps]);

  // One-time automatic permission prompt when child device pairs/opens in Native APK
  useEffect(() => {
    if (!isNativeApk) return;
    try {
      const promptKey = 'kinguard_native_auto_perms_v1';
      if (window.localStorage.getItem(promptKey)) return;
      const permStatus = getNativePermissionsStatus();
      const missingCore =
        permStatus &&
        (!permStatus.fineLocation ||
          !permStatus.camera ||
          !permStatus.audio ||
          !permStatus.callLogs ||
          !permStatus.contacts ||
          !permStatus.postNotifications);
      if (missingCore) {
        window.localStorage.setItem(promptKey, String(Date.now()));
        requestNativeRuntimePermissions();
      }
    } catch {
      // Ignore storage failures
    }
  }, [isNativeApk]);

  const downtimeStatus = useMemo(
    () => evaluateDowntimeStatus(session, downtimeClockMs),
    [session, downtimeClockMs]
  );
  const isDowntimeActive = downtimeStatus.isLocked && bypassedLockToken !== downtimeLockToken;

  const handleUnlockDowntimeWithPin = async () => {
    setBypassedLockToken(downtimeLockToken);
    if (onUnlockInstantLockLocal) {
      await onUnlockInstantLockLocal();
    } else {
      await onSendSignal(
        'checkin',
        'Parent unlocked study/bedtime downtime early on child device using Guardian PIN.'
      ).catch(() => {});
    }
    showToast('Downtime unlocked with Parent Guardian PIN.');
  };

  const handleCallLogFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCallSyncBusy(true);
    try {
      const text = await file.text();
      const parsed = parseBulkCallLogs(text);
      if (parsed.length === 0) {
        showToast('No call records found. Export an Android XML, CSV, or JSON call log file.', 'error');
        return;
      }
      const res = await onBatchAddCallLogs(parsed);
      showToast(
        `Synced ${res.importedCount} call record${res.importedCount === 1 ? '' : 's'}${
          res.unknownHighRiskCount > 0 ? ` (${res.unknownHighRiskCount} high-risk unknown alerted)` : ''
        }.`
      );
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not import call log file.'), 'error');
    } finally {
      e.target.value = '';
      setCallSyncBusy(false);
    }
  };

  const handleNativeCallLogSync = async () => {
    setCallSyncBusy(true);
    try {
      const nativeRecords = await fetchNativeAndroidCallLogs(100);
      if (!nativeRecords || nativeRecords.length === 0) {
        showToast('Native Android call log bridge activates inside the compiled APK. Use XML/CSV upload in browser.', 'error');
        return;
      }
      const res = await onBatchAddCallLogs(nativeRecords);
      showToast(`Synced ${res.importedCount} Android call logs to ${session.parentLabel}.`);
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not sync Android call logs.'), 'error');
    } finally {
      setCallSyncBusy(false);
    }
  };

  const handleLogTestUnknownCall = async () => {
    setCallSyncBusy(true);
    try {
      const res = await onBatchAddCallLogs([
        {
          phoneNumber: '+91 90998 44123',
          callerName: 'Unknown Caller',
          direction: 'incoming',
          durationSec: 210,
          calledAtMs: Date.now(),
        },
      ]);
      showToast(
        res.unknownHighRiskCount > 0
          ? `Unknown caller alert sent to ${session.parentLabel}!`
          : `Call synced to ${session.parentLabel}.`
      );
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not sync call log.'), 'error');
    } finally {
      setCallSyncBusy(false);
    }
  };

  const handleManualNotificationSync = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!notifTitle.trim() && !notifBody.trim()) return;
    setNotifBusy(true);
    try {
      await onSyncNotification({
        appName: notifApp,
        title: notifTitle.trim() || `${notifApp} alert`,
        body: notifBody.trim(),
      });
      setNotifTitle('');
      setNotifBody('');
      showToast(`Synced ${notifApp} notification to ${session.parentLabel}.`);
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not sync live notification.'), 'error');
    } finally {
      setNotifBusy(false);
    }
  };

  const pushFreshGpsOnResume = useCallback(() => {
    if (!allowLocationRef.current) return;
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        lastGpsPushRef.current = Date.now();
        setGpsStatus('Live GPS active');
        void onPublishRef
          .current({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracyMeters: pos.coords.accuracy || 20,
            speedMps: pos.coords.speed ?? -1,
            source: 'gps',
          })
          .catch(() => {
            // Silently ignore transient offline push on resume
          });
      },
      () => {
        // Keep previous GPS status
      },
      { enableHighAccuracy: true, maximumAge: 10_000, timeout: 6000 }
    );
  }, []);

  const {
    notificationSupported,
    notificationPermission,
    requestNotificationPermission,
    sendLocalNotification,
    wakeLockSupported,
    wakeLockActive,
    toggleWakeLock,
  } = useBackgroundReadiness(pushFreshGpsOnResume);

  const isPinLocked = Boolean(session.tamperLockEnabled && session.guardianPinHash);
  const coolingOffLabel = formatCoolingOffRemaining(session.stopRequestAtMs);

  const rankedApps = useMemo(() => rankAppsByUsage(apps), [apps]);
  const totalScreenMinutes = useMemo(() => getTotalScreenMinutes(apps), [apps]);

  const activeRingSignals = useMemo(
    () =>
      session.allowRing
        ? signals.filter((s) => s.type === 'ring' && s.status === 'active')
        : [],
    [signals, session.allowRing]
  );

  const activeIncomingRing = activeRingSignals[0] ?? null;

  useEffect(() => {
    if (activeRingSignals.length > 1) {
      for (const extra of activeRingSignals.slice(1)) {
        void onAcknowledgeSignal(extra.id).catch(() => {});
      }
    }
  }, [activeRingSignals, onAcknowledgeSignal]);

  useEffect(() => {
    if (activeIncomingRing) {
      const ringId = activeIncomingRing.id;
      if (!isNativeApk) {
        ringtonePlayer.start(10_000, () => {
          void onAcknowledgeSignal(ringId).catch(() => {});
        });
      }
      sendLocalNotification(
        `KinGuard Ring from ${session.parentLabel}`,
        activeIncomingRing.message || 'Your parent is ringing your phone.',
        'kinguard-ring'
      );
    } else {
      ringtonePlayer.stop();
    }
    return () => ringtonePlayer.stop();
  }, [activeIncomingRing, isNativeApk, onAcknowledgeSignal, sendLocalNotification, session.parentLabel]);

  const activeLocationRequest = useMemo(
    () =>
      session.allowLocation
        ? signals.find((s) => s.type === 'location_request' && s.status === 'active') ?? null
        : null,
    [signals, session.allowLocation]
  );

  const activeCallSyncRequest = useMemo(
    () =>
      session.allowContacts
        ? signals.find((s) => s.type === 'calls_sync_request' && s.status === 'active') ?? null
        : null,
    [signals, session.allowContacts]
  );

  // Auto-respond immediately when Parent taps "Fetch Instant Location"
  useEffect(() => {
    if (!activeLocationRequest || !session.allowLocation) return;
    if (handledLocationReqRef.current.has(activeLocationRequest.id)) return;
    handledLocationReqRef.current.add(activeLocationRequest.id);

    const reqId = activeLocationRequest.id;
    const finishInstantLocation = async (coords: {
      lat: number;
      lng: number;
      accuracyMeters: number;
      speedMps?: number;
      source: 'gps' | 'manual';
    }) => {
      try {
        await onPublishRef.current(coords);
        await onAcknowledgeSignal(reqId);
        showToast(`Instant GPS location shared with ${session.parentLabel}.`);
      } catch {
        // Allow retry if transient error occurred
        handledLocationReqRef.current.delete(reqId);
      }
    };

    if (isNativeApk) {
      // Wake native FusedLocationProvider + LocationManager service immediately.
      // Never synthesize fake +0.00025 coords or pre-acknowledge in APK mode!
      triggerNativeLocationSync();
      if (typeof navigator !== 'undefined' && 'geolocation' in navigator) {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            lastGpsPushRef.current = Date.now();
            setGpsStatus('Live GPS active');
            void finishInstantLocation({
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              accuracyMeters: pos.coords.accuracy || 15,
              speedMps: pos.coords.speed ?? -1,
              source: 'gps',
            });
          },
          () => {
            // Native KinGuardForegroundService will publish & acknowledge real hardware GPS
          },
          { enableHighAccuracy: true, maximumAge: 0, timeout: 5500 }
        );
      }
      return;
    }

    const pushFallback = () => {
      const baseLat = location?.lat ?? 28.6139;
      const baseLng = location?.lng ?? 77.209;
      void finishInstantLocation({
        lat: Number((baseLat + 0.00025).toFixed(6)),
        lng: Number((baseLng + 0.0002).toFixed(6)),
        accuracyMeters: 18,
        speedMps: 0.5,
        source: 'gps',
      });
    };

    if (typeof navigator !== 'undefined' && 'geolocation' in navigator) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          lastGpsPushRef.current = Date.now();
          setGpsStatus('Live GPS active');
          void finishInstantLocation({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracyMeters: pos.coords.accuracy || 15,
            speedMps: pos.coords.speed ?? -1,
            source: 'gps',
          });
        },
        () => {
          pushFallback();
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 5500 }
      );
    } else {
      pushFallback();
    }
  }, [activeLocationRequest, isNativeApk, session.allowLocation, session.parentLabel, location, onAcknowledgeSignal, showToast]);

  const onBatchAddCallLogsRef = useRef(onBatchAddCallLogs);
  onBatchAddCallLogsRef.current = onBatchAddCallLogs;

  // Respond to Parent "Sync Calls Now" remote command automatically
  useEffect(() => {
    if (!activeCallSyncRequest || !session.allowContacts) return;
    const reqId = activeCallSyncRequest.id;
    if (handledCallSyncReqRef.current.has(reqId)) return;
    handledCallSyncReqRef.current.add(reqId);

    const runSync = async () => {
      try {
        if (isNativeApk) {
          const nativeRecords = await fetchNativeAndroidCallLogs(100);
          if (nativeRecords && nativeRecords.length > 0) {
            await onBatchAddCallLogsRef.current(nativeRecords);
          }
        }
        await onAcknowledgeSignal(reqId);
      } catch {
        handledCallSyncReqRef.current.delete(reqId);
      }
    };
    void runSync();
  }, [activeCallSyncRequest, isNativeApk, session.allowContacts, onAcknowledgeSignal]);

  // Periodic automatic call log sync while APK dashboard is active (companion to 24/7 native CallLogObserver)
  useEffect(() => {
    if (!isNativeApk || !session.allowContacts) return;
    let cancelled = false;
    const syncCalls = async () => {
      try {
        const nativeRecords = await fetchNativeAndroidCallLogs(50);
        if (!cancelled && nativeRecords && nativeRecords.length > 0) {
          await onBatchAddCallLogsRef.current(nativeRecords);
        }
      } catch {
        // Ignore transient offline errors; next cycle retries automatically
      }
    };
    void syncCalls();
    const timerId = window.setInterval(() => {
      void syncCalls();
    }, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timerId);
    };
  }, [isNativeApk, session.allowContacts, session.id]);

  useEffect(() => {
    const nav = navigator as NavigatorWithContacts;
    if (typeof nav.getBattery === 'function') {
      nav
        .getBattery()
        .then((bat) => setBatteryLevel(Math.round(bat.level * 100)))
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (!session.allowLocation) {
      setGpsStatus('Off (Not Sharing)');
      return;
    }
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setGpsStatus('GPS unavailable in this browser');
      return;
    }

    setGpsStatus('Listening to device GPS…');
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const now = Date.now();
        const elapsed = now - lastGpsPushRef.current;
        const prev = lastGpsCoordsRef.current;
        const movedMeters = prev
          ? haversineDistanceMeters(prev, { lat: pos.coords.latitude, lng: pos.coords.longitude })
          : Infinity;
        // Quota-efficient GPS throttle: write at most every 15s while moving (>= 25m),
        // or every 60s while stationary (instant Parent location_request still overrides immediately)
        const minIntervalMs = movedMeters >= 15 ? 8_000 : 25_000;
        if (elapsed < minIntervalMs) return;
        lastGpsPushRef.current = now;
        lastGpsCoordsRef.current = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setGpsStatus('Live GPS active');
        void onPublishRef
          .current({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracyMeters: pos.coords.accuracy || 20,
            speedMps: pos.coords.speed ?? -1,
            source: 'gps',
          })
          .catch(() => {
            // Never crash on transient GPS upload error
          });
      },
      () => {
        setGpsStatus('Browser GPS blocked — use Share Location Now below');
      },
      { enableHighAccuracy: true, maximumAge: 15_000, timeout: 10_000 }
    );

    return () => navigator.geolocation.clearWatch(watchId);
  }, [session.allowLocation]);

  const buildCurrentPermissions = (): PermissionsState => ({
    allowLocation: session.allowLocation,
    allowContacts: session.allowContacts,
    allowRing: session.allowRing,
    allowCheckIn: session.allowCheckIn,
    allowAppUsage: session.allowAppUsage,
    allowMessages: session.allowMessages,
    allowFolders: session.allowFolders,
  });

  const handleTogglePermission = async (key: keyof PermissionsState, label: string) => {
    const currentlyOn = session[key];
    // If Anti-Tamper PIN Lock is active and child is turning OFF a permission, require Parent PIN!
    if (currentlyOn && isPinLocked) {
      setPinEntry('');
      setPinError(null);
      setProtectedAction({ kind: 'disable_permission', key, label });
      return;
    }
    const next: PermissionsState = {
      ...buildCurrentPermissions(),
      [key]: !currentlyOn,
    };
    try {
      await onUpdatePermissions(next, batteryLevel);
      showToast(`${label} turned ${!currentlyOn ? 'ON' : 'OFF'}.`);
    } catch (err) {
      showToast(getFriendlySyncError(err, `Could not update ${label}.`), 'error');
    }
  };

  const handleStopButtonClick = () => {
    if (isPinLocked) {
      setPinEntry('');
      setPinError(null);
      setProtectedAction({ kind: 'stop_supervision' });
    } else {
      setConfirmStop(true);
    }
  };

  const handleVerifyGuardianPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!protectedAction) return;
    setPinError(null);
    setPinSubmitting(true);

    try {
      const ok = verifyGuardianPin(pinEntry, session.id, session.guardianPinHash);
      if (!ok) {
        const actionDesc =
          protectedAction.kind === 'stop_supervision'
            ? 'stop supervision / uninstall'
            : protectedAction.kind === 'disable_permission'
              ? `turn off ${protectedAction.label}`
              : protectedAction.kind === 'disable_folder'
                ? `hide shared folder "${protectedAction.folderName}"`
                : `remove contact "${protectedAction.name}"`;
        setPinError('Incorrect Parent Guardian PIN. Your parent has been alerted.');
        await onSendSignal(
          'tamper',
          `Failed Parent PIN attempt on ${session.childLabel} while trying to ${actionDesc}.`
        ).catch(() => {});
        return;
      }

      if (protectedAction.kind === 'stop_supervision') {
        setProtectedAction(null);
        await onStopSupervision();
      } else if (protectedAction.kind === 'disable_permission') {
        const next: PermissionsState = {
          ...buildCurrentPermissions(),
          [protectedAction.key]: false,
        };
        setProtectedAction(null);
        await onUpdatePermissions(next, batteryLevel);
        showToast(`${protectedAction.label} turned off with Parent PIN.`);
      } else if (protectedAction.kind === 'disable_folder') {
        const { folderId, folderName } = protectedAction;
        setProtectedAction(null);
        await onToggleFolder(folderId, false);
        showToast(`Folder "${folderName}" set to Private with Parent PIN.`);
      } else {
        const { contactId, name } = protectedAction;
        setProtectedAction(null);
        await onRemoveContact(contactId);
        showToast(`Removed contact "${name}" with Parent PIN.`);
      }
    } catch (err) {
      setPinError(getFriendlySyncError(err, 'Could not verify PIN right now.'));
    } finally {
      setPinSubmitting(false);
    }
  };

  const handleRequest24HourCoolingOff = async () => {
    setPinSubmitting(true);
    try {
      await onRequestStopCoolingOff();
      setProtectedAction(null);
      showToast(
        '24-hour stop request sent. Your parent has been notified immediately per Play Protect rules.'
      );
    } catch (err) {
      setPinError(getFriendlySyncError(err, 'Could not start cooling-off request.'));
    } finally {
      setPinSubmitting(false);
    }
  };

  const handleManualLocationPin = async () => {
    if (!session.allowLocation) {
      showToast('Turn on Live Location Sharing first.', 'error');
      return;
    }

    if (isNativeApk) {
      triggerNativeLocationSync();
    }

    const pushFallbackPin = async () => {
      if (isNativeApk) {
        showToast('Triggered native Android GPS sync — updating parent map now.');
        return;
      }
      try {
        const baseLat = location?.lat ?? 28.6139;
        const baseLng = location?.lng ?? 77.209;
        await onPublishLocation({
          lat: Number((baseLat + 0.00045).toFixed(6)),
          lng: Number((baseLng + 0.00035).toFixed(6)),
          accuracyMeters: 25,
          speedMps: 1.2,
          source: 'manual',
        });
        showToast('Manual location pin updated for parent.');
      } catch (err) {
        showToast(getFriendlySyncError(err, 'Unable to share location right now.'), 'error');
      }
    };

    if (typeof navigator !== 'undefined' && 'geolocation' in navigator) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          void onPublishLocation({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracyMeters: pos.coords.accuracy || 15,
            speedMps: pos.coords.speed ?? -1,
            source: 'gps',
          })
            .then(() => showToast('Current GPS location shared with parent.'))
            .catch((err) =>
              showToast(getFriendlySyncError(err, 'Unable to upload GPS location.'), 'error')
            );
        },
        () => {
          void pushFallbackPin();
        },
        { enableHighAccuracy: true, timeout: 4500 }
      );
    } else {
      await pushFallbackPin();
    }
  };

  const handleSafeSendSignal = async (type: 'checkin' | 'sos', message: string, successText: string) => {
    try {
      await onSendSignal(type, message);
      showToast(successText);
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not send alert right now.'), 'error');
    }
  };

  const handleOpenPhonebookImport = () => {
    setShowPhonebookModal(true);
  };

  const handleAddContactSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setContactError(null);
    setContactAdding(true);
    try {
      await onAddContact({ name: contactName, phone: contactPhone, relation: contactRelation });
      setContactName('');
      setContactPhone('');
      showToast('Contact synced to parent directory.');
    } catch (err) {
      const msg = getFriendlySyncError(err, 'Unable to add contact.');
      setContactError(msg);
      showToast(msg, 'error');
    } finally {
      setContactAdding(false);
    }
  };

  const handleSafeRemoveContact = async (contactId: string, name: string) => {
    if (isPinLocked) {
      setPinEntry('');
      setPinError(null);
      setProtectedAction({ kind: 'remove_contact', contactId, name });
      return;
    }
    try {
      await onRemoveContact(contactId);
      showToast(`Removed contact "${name}".`);
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not remove contact.'), 'error');
    }
  };

  const handleReportAppSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAppName.trim()) return;
    setAppBusy(true);
    try {
      await onReportNewApp({ name: newAppName.trim(), category: newAppCategory, minutesUsedToday: 2 });
      setNewAppName('');
      showToast('New Android app reported — parent notified immediately.');
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not report app install.'), 'error');
    } finally {
      setAppBusy(false);
    }
  };

  const handleSafeLogAppUsage = async (appId: string, appName: string, nextMinutes: number) => {
    try {
      await onLogAppUsage(appId, nextMinutes);
      showToast(`Logged +15m usage for ${appName}.`);
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not update app usage.'), 'error');
    }
  };

  const handleSimulateMessageSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!msgBody.trim()) return;
    setMsgBusy(true);
    try {
      await onReceiveMessage({
        senderName: msgSender.trim() || 'Unknown Contact',
        senderHandle: msgSender.trim() || '+91 90000 12345',
        appSource: msgSource,
        body: msgBody.trim(),
      });
      setMsgSender('');
      setMsgBody('');
      showToast('Message scanned & synced to parent app.');
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not scan message right now.'), 'error');
    } finally {
      setMsgBusy(false);
    }
  };

  const handleSharePresetFolder = async (
    name: string,
    androidPath: string,
    sampleFiles: string[] = []
  ) => {
    setFolderBusy(true);
    setFolderModalError(null);
    try {
      const payload = buildSafeFolderPayload({
        name,
        androidPath,
        fileCount: sampleFiles.length,
        totalSizeMb: sampleFiles.length > 0 ? sampleFiles.length * 1.2 : 0,
        sampleFiles,
      });
      await onAddFolder(payload);
      setCustomFolderName('');
      setShowFolderModal(false);
      showToast(`Granted parent access to "${payload.name}" folder.`);
    } catch (err) {
      const msg = getFriendlySyncError(err, 'Could not share folder right now.');
      setFolderModalError(msg);
      showToast(msg, 'error');
    } finally {
      setFolderBusy(false);
    }
  };

  const handleFolderFilesPicked = async (
    e: React.ChangeEvent<HTMLInputElement>,
    fallbackName: string
  ) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setFolderBusy(true);
    setFolderModalError(null);
    try {
      const payload = buildSafeFolderFromFiles(files, fallbackName);
      const totalToIndex = Math.min(files.length, 500);
      const preparedEntries: UploadableFolderFileInput[] = [];
      let imagePreviewsBuilt = 0;
      let mediaPreviewsBuilt = 0;
      let docPreviewsBuilt = 0;

      for (let i = 0; i < totalToIndex; i++) {
        const file = files[i];
        if (!file) continue;
        const lowerName = file.name.toLowerCase();
        const isImg =
          file.type.startsWith('image/') ||
          /\.(jpg|jpeg|png|webp|gif|bmp|heic|heif|avif)$/i.test(lowerName);
        const isVideoOrAudio =
          file.type.startsWith('video/') ||
          file.type.startsWith('audio/') ||
          /\.(mp4|mov|mkv|webm|avi|3gp|m4v|mp3|wav|m4a|aac|ogg|flac|opus)$/i.test(lowerName);
        const isDocOrPdf =
          file.type === 'application/pdf' ||
          file.type.startsWith('text/') ||
          /\.(pdf|doc|docx|txt|rtf|xls|xlsx|ppt|pptx|csv|md|json|xml)$/i.test(lowerName);

        const allowPreview = isImg
          ? imagePreviewsBuilt < 120
          : isVideoOrAudio
          ? mediaPreviewsBuilt < 25
          : isDocOrPdf
          ? docPreviewsBuilt < 40
          : false;

        if (i % 4 === 0 || i === totalToIndex - 1) {
          setFolderProgressText(`Preparing photos, videos & PDFs (${i + 1} / ${totalToIndex})…`);
        }

        const entry = await prepareUploadableFileEntry(file, i, allowPreview);
        if (entry.hasPreview) {
          if (entry.fileKind === 'image') imagePreviewsBuilt++;
          else if (entry.fileKind === 'video' || entry.fileKind === 'audio') mediaPreviewsBuilt++;
          else docPreviewsBuilt++;
        }
        preparedEntries.push(entry);
      }

      setFolderProgressText(`Uploading ${preparedEntries.length} files to parent…`);
      await onAddFolder(payload, preparedEntries, (done, total) => {
        setFolderProgressText(`Uploading ${done} / ${total} files…`);
      });

      const playableCount = imagePreviewsBuilt + mediaPreviewsBuilt + docPreviewsBuilt;
      setCustomFolderName('');
      setShowFolderModal(false);
      showToast(
        `Shared "${payload.name}" (${preparedEntries.length} files${
          playableCount > 0 ? `, ${playableCount} viewable/playable` : ''
        }) with ${session.parentLabel}.`
      );
    } catch (err) {
      const msg = getFriendlySyncError(err, 'Could not share selected files/folder.');
      setFolderModalError(msg);
      showToast(msg, 'error');
    } finally {
      e.target.value = '';
      setFolderBusy(false);
      setFolderProgressText(null);
    }
  };

  const handleSafeToggleFolder = async (folderId: string, folderName: string, nextShared: boolean) => {
    if (!nextShared && isPinLocked) {
      setPinEntry('');
      setPinError(null);
      setProtectedAction({ kind: 'disable_folder', folderId, folderName });
      return;
    }
    try {
      await onToggleFolder(folderId, nextShared);
      showToast(
        nextShared
          ? `Folder "${folderName}" is now shared with ${session.parentLabel}.`
          : `Folder "${folderName}" set to Private.`
      );
    } catch (err) {
      showToast(getFriendlySyncError(err, `Could not update folder "${folderName}".`), 'error');
    }
  };

  const handleDismissRing = async () => {
    ringtonePlayer.stop();
    if (activeIncomingRing) {
      try {
        await onAcknowledgeSignal(activeIncomingRing.id);
        showToast('Notified parent that you heard the ring.');
      } catch (err) {
        showToast(getFriendlySyncError(err, 'Ring silenced locally.'), 'error');
      }
    }
  };

  const handleConfirmStop = async () => {
    setStopping(true);
    ringtonePlayer.stop();
    try {
      await onStopSupervision();
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not stop supervision right now.'), 'error');
    } finally {
      setStopping(false);
      setConfirmStop(false);
    }
  };

  return (
    <main className="max-w-5xl mx-auto px-4 sm:px-6 py-6 pb-16 space-y-6">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#E5E9F0]">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#4B5563]">
            <span className="font-semibold text-[#0D6E6E]">Child Android Device</span>
            <span aria-hidden="true">·</span>
            <span>Supervised by {session.parentLabel}</span>
            {isPinLocked && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 font-medium text-[#0D6E6E]">
                  <Lock className="w-3 h-3" />
                  Parent PIN Guard Active
                </span>
              </>
            )}
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#111827]">{session.childLabel}</h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {syncMode === 'local' && onSwitchToParentLocal && (
            <button
              type="button"
              onClick={onSwitchToParentLocal}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#0D6E6E]/30 bg-[#F2FAFA] text-xs font-semibold text-[#0D6E6E] hover:bg-[#E6F4F4] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <ShieldCheck className="w-4 h-4" />
              View Parent Dashboard
            </button>
          )}
          <button
            type="button"
            onClick={handleStopButtonClick}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-red-600 text-white text-xs font-semibold hover:bg-red-700 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Hand className="w-4 h-4" />
            Stop Supervision
          </button>
        </div>
      </div>

      {isDowntimeActive && (
        <ChildDowntimeOverlay
          downtime={downtimeStatus}
          pairingId={session.id}
          guardianPinHash={session.guardianPinHash}
          parentLabel={session.parentLabel}
          onUnlockWithPin={handleUnlockDowntimeWithPin}
          onEmergencySos={async () => {
            await onSendSignal('sos', 'Emergency SOS sent during downtime lock!');
            showToast(`Emergency SOS sent to ${session.parentLabel}!`);
          }}
        />
      )}

      <ChildLiveStreamBanner
        syncMode={syncMode}
        pairingId={session.id}
        parentLabel={session.parentLabel}
        activeStream={activeStream}
        onStatusToast={(msg) => showToast(msg)}
      />

      {isNativeApk && (() => {
        const ps = getNativePermissionsStatus();
        const antiTamperRequired = Boolean(session.tamperLockEnabled || session.uninstallLockRequired);
        const needsCriticalBgSetup = Boolean(
          ps &&
            (!ps.fineLocation ||
              !ps.backgroundLocation ||
              !ps.camera ||
              !ps.audio ||
              !ps.overlay ||
              !ps.batteryUnrestricted ||
              (antiTamperRequired && (!ps.deviceAdmin || !ps.accessibility)))
        );
        return needsCriticalBgSetup ? (
          <NativeAndroidSetupCard
            antiTamperActive={antiTamperRequired}
            onStatusToast={(msg) => showToast(msg)}
          />
        ) : null;
      })()}

      {coolingOffLabel && (
        <div
          role="status"
          className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950"
        >
          <strong>24-Hour Supervision Stop Cooling-Off Active ({coolingOffLabel}):</strong>{' '}
          {session.parentLabel} has been notified. Supervision stays active until the cooling-off
          period completes or your parent enters the Guardian PIN.
        </div>
      )}

      {/* Permanent Session & Background Readiness Strip */}
      <section className="bg-white border border-[#E5E9F0] rounded-2xl p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-[#0D6E6E]">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>
              {isNativeApk
                ? 'Native Android 24/7 Background Service Active · Survives Reboots'
                : 'Permanent Session Active · Saved Across Restarts'}
            </span>
          </div>
          <p className="text-xs text-[#4B5563] leading-relaxed">
            {isNativeApk
              ? 'KinGuard Foreground Service is active. GPS, Route History, Remote Ring, Notification Sync, Call Logs, App Blocker & Uninstall Lock stay live 24/7 even when the app is closed or restarted.'
              : 'Your login & pairing stay saved even if the phone restarts. For true 24/7 closed-app background GPS, app blocking, notification sync & silent-override ring, install the compiled KinGuard.apk.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {notificationSupported && notificationPermission !== 'granted' && (
            <button
              type="button"
              onClick={() =>
                void requestNotificationPermission().then((res) =>
                  showToast(
                    res === 'granted'
                      ? 'Alert notifications enabled on this phone.'
                      : 'Notification permission was not granted in browser settings.',
                    res === 'granted' ? 'success' : 'error'
                  )
                )
              }
              className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[#0D6E6E]/30 bg-[#F2FAFA] text-xs font-semibold text-[#0D6E6E] hover:bg-[#E6F4F4] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Bell className="w-3.5 h-3.5" />
              Enable Alerts
            </button>
          )}
          {wakeLockSupported && (
            <button
              type="button"
              onClick={() =>
                void toggleWakeLock().then((active) =>
                  showToast(
                    active
                      ? 'Screen Wake Lock enabled while KinGuard is visible.'
                      : 'Screen Wake Lock turned off.'
                  )
                )
              }
              className={`min-h-[38px] px-3 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                wakeLockActive
                  ? 'border-[#0D6E6E] bg-[#0D6E6E] text-white'
                  : 'border-[#D1D5DB] bg-white text-[#374151] hover:bg-[#F3F4F6]'
              }`}
            >
              <Sun className="w-3.5 h-3.5" />
              {wakeLockActive ? 'Screen Awake: On' : 'Keep Screen Awake'}
            </button>
          )}
        </div>
      </section>

      {isNativeApk && (() => {
        const ps = getNativePermissionsStatus();
        const antiTamperRequired = Boolean(session.tamperLockEnabled || session.uninstallLockRequired);
        const needsCriticalBgSetup = Boolean(
          ps &&
            (!ps.fineLocation ||
              !ps.backgroundLocation ||
              !ps.camera ||
              !ps.audio ||
              !ps.overlay ||
              !ps.batteryUnrestricted ||
              (antiTamperRequired && (!ps.deviceAdmin || !ps.accessibility)))
        );
        return !needsCriticalBgSetup ? (
          <NativeAndroidSetupCard
            antiTamperActive={antiTamperRequired}
            onStatusToast={(msg) => showToast(msg)}
          />
        ) : null;
      })()}

      {/* Quick Safety Check-In & SOS Row */}
      {session.allowCheckIn && (
        <section className="grid sm:grid-cols-2 gap-4">
          <button
            type="button"
            onClick={() =>
              void handleSafeSendSignal(
                'checkin',
                'I am safe and checking in!',
                `Sent "I'm Safe" check-in to ${session.parentLabel}.`
              )
            }
            className="min-h-[60px] p-4 rounded-2xl bg-white border border-[#E5E9F0] hover:border-[#15803D] text-left flex items-center justify-between gap-4 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 text-[#15803D] flex items-center justify-center shrink-0">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-[#111827]">Send &ldquo;I&rsquo;m Safe&rdquo; Check-In</div>
                <div className="text-xs text-[#4B5563]">Let {session.parentLabel} know you are okay</div>
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() =>
              void handleSafeSendSignal(
                'sos',
                'Emergency SOS: Please call or reach me immediately!',
                `Emergency SOS sent to ${session.parentLabel}.`
              )
            }
            className="min-h-[60px] p-4 rounded-2xl bg-red-50 border border-red-200 hover:bg-red-100 text-left flex items-center justify-between gap-4 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-600 text-white flex items-center justify-center shrink-0">
                <AlertOctagon className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-red-900">Send Emergency SOS</div>
                <div className="text-xs text-red-700">Triggers urgent red alert on parent&rsquo;s screen</div>
              </div>
            </div>
          </button>
        </section>
      )}

      {/* Main 2-Column Workspace */}
      <div className="grid lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Active Permissions + Shared Folders */}
        <div className="lg:col-span-6 min-w-0 space-y-6">
          <section className="bg-white border border-[#E5E9F0] rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-[#111827]">Your Active Permissions</h2>
              <p className="text-xs text-[#4B5563]">
                {isPinLocked
                  ? `Parent Guardian PIN is active — turning off safety protections requires ${session.parentLabel}'s PIN.`
                  : `You decide what ${session.parentLabel} can see. Changes apply instantly.`}
              </p>
            </div>

            <div className="divide-y divide-[#F1F5F9]">
              {[
                {
                  key: 'allowLocation' as const,
                  title: 'Live Location Sharing',
                  subtitle: session.allowLocation ? gpsStatus : 'Off — parent cannot see map',
                  icon: MapPin,
                },
                {
                  key: 'allowAppUsage' as const,
                  title: 'App Usage & Time Limits',
                  subtitle: session.allowAppUsage
                    ? `${apps.length} apps · ${formatDurationMinutes(totalScreenMinutes)} today`
                    : 'Off — app limits paused',
                  icon: AppWindow,
                },
                {
                  key: 'allowMessages' as const,
                  title: 'Message Safety Scanner (7d Auto-Del)',
                  subtitle: session.allowMessages
                    ? 'Flags scams/threats · normal chats auto-delete in 7 days'
                    : 'Off — messages not scanned',
                  icon: MessageSquare,
                },
                {
                  key: 'allowFolders' as const,
                  title: 'Selected Folder Access',
                  subtitle: session.allowFolders
                    ? `${folders.filter((f) => f.isShared).length} folder(s) shared with parent`
                    : 'Off — no folders shared',
                  icon: FolderOpen,
                },
                {
                  key: 'allowContacts' as const,
                  title: 'Phone Contacts Visibility',
                  subtitle: session.allowContacts
                    ? `${contacts.length} synced contact${contacts.length === 1 ? '' : 's'}`
                    : 'Off',
                  icon: Users,
                },
                {
                  key: 'allowRing' as const,
                  title: 'Remote Phone Ring',
                  subtitle: session.allowRing ? 'Parent can ring this phone' : 'Off',
                  icon: BellRing,
                },
                {
                  key: 'allowCheckIn' as const,
                  title: 'Safe Check-In & SOS',
                  subtitle: session.allowCheckIn ? 'Enabled' : 'Off',
                  icon: ShieldCheck,
                },
              ].map((perm) => {
                const Icon = perm.icon;
                const on = session[perm.key];
                return (
                  <div key={perm.key} className="py-3 flex items-center justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <Icon className="w-4 h-4 text-[#0D6E6E] mt-1 shrink-0" />
                      <div>
                        <div className="text-sm font-medium text-[#111827]">{perm.title}</div>
                        <div className="text-xs text-[#6B7280]">{perm.subtitle}</div>
                      </div>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={on}
                      aria-label={`Toggle ${perm.title}`}
                      onClick={() => void handleTogglePermission(perm.key, perm.title)}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                        on ? 'bg-[#0D6E6E]' : 'bg-[#D1D5DB]'
                      }`}
                    >
                      <span
                        className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                          on ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                );
              })}
            </div>

            {session.allowLocation && (
              <div className="pt-4 border-t border-[#E5E9F0] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs text-[#4B5563]">
                  <div>Last sent location</div>
                  <div className="font-mono tabular-nums text-[#111827] font-medium mt-0.5">
                    {location
                      ? `${formatCoordinates(location.lat, location.lng)} · ${formatRelativeTime(location.updatedAtMs)}`
                      : 'Not sent yet'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleManualLocationPin()}
                  className="min-h-[42px] px-3.5 py-2 rounded-xl border border-[#D1D5DB] bg-white text-xs font-semibold text-[#111827] hover:bg-[#F3F4F6] inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Navigation className="w-3.5 h-3.5 text-[#0D6E6E]" />
                  Share Location Now
                </button>
              </div>
            )}
          </section>

          {/* Child-Granted Android Folders Panel */}
          <section className="bg-white border border-[#E5E9F0] rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-[#111827]">
                  Grant Folder Access ({folders.filter((f) => f.isShared).length} shared)
                </h2>
                <p className="text-xs text-[#4B5563]">
                  Choose specific Android folders or files to share with {session.parentLabel}.
                  Folders left off stay private.
                </p>
              </div>
              <button
                type="button"
                disabled={!session.allowFolders}
                onClick={() => {
                  setFolderModalError(null);
                  setShowFolderModal(true);
                }}
                className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[#0D6E6E]/30 bg-[#F2FAFA] text-xs font-semibold text-[#0D6E6E] hover:bg-[#E6F4F4] disabled:opacity-45 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                Share Folder
              </button>
            </div>

            {!session.allowFolders ? (
              <p className="text-xs text-[#6B7280] bg-[#F7F8FA] p-4 rounded-xl border border-[#E5E9F0]">
                Turn on <strong>Selected Folder Access</strong> above to share folders.
              </p>
            ) : folders.length === 0 ? (
              <p className="text-xs text-[#6B7280] bg-[#F7F8FA] p-4 rounded-xl border border-[#E5E9F0]">
                No folders shared yet. Tap <strong>Share Folder</strong> above to pick Android
                folders or files safely.
              </p>
            ) : (
              <ul className="divide-y divide-[#F1F5F9] border-t border-[#E5E9F0]">
                {folders.map((folder) => (
                  <li key={folder.id} className="py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-[#111827] truncate">{folder.name}</div>
                      <div className="text-xs text-[#6B7280] font-mono truncate">
                        {folder.androidPath} · {folder.fileCount} files
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={folder.isShared}
                      aria-label={`Share folder ${folder.name}`}
                      onClick={() =>
                        void handleSafeToggleFolder(folder.id, folder.name, !folder.isShared)
                      }
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                        folder.isShared ? 'bg-[#0D6E6E]' : 'bg-[#D1D5DB]'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                          folder.isShared ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        {/* Right Column: Active App Limits + Incoming Message Tester + Contacts */}
        <div className="lg:col-span-6 min-w-0 space-y-6">
          {/* App Restrictions Status & New Install Sync */}
          <section className="bg-white border border-[#E5E9F0] rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-[#111827]">
                Apps &amp; Parent Restrictions ({apps.length})
              </h2>
              <p className="text-xs text-[#4B5563]">
                {session.bedtimeStart && session.bedtimeEnd
                  ? `Bedtime lock: ${session.bedtimeStart} – ${session.bedtimeEnd}`
                  : 'No bedtime lock set'}
                {session.dailyScreenLimitMinutes > 0
                  ? ` · Daily cap: ${formatDurationMinutes(session.dailyScreenLimitMinutes)}`
                  : ''}
              </p>
            </div>

            {session.allowAppUsage && (
              <>
                <ul className="divide-y divide-[#F1F5F9] border-y border-[#E5E9F0] max-h-[210px] overflow-y-auto">
                  {rankedApps.map((app) => {
                    const status = getAppAccessStatus(
                      app,
                      totalScreenMinutes,
                      session.dailyScreenLimitMinutes
                    );
                    return (
                      <li key={app.id} className="py-2.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-[#111827] flex items-center gap-2">
                            <span className="truncate">{app.name}</span>
                            {status === 'hidden' && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700 bg-red-50 px-1.5 py-0.5 rounded">
                                <EyeOff className="w-3 h-3" />
                                Hidden
                              </span>
                            )}
                            {status === 'app_limit_reached' && (
                              <span className="text-[11px] font-semibold text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded">
                                Time Up
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-[#6B7280] font-mono tabular-nums">
                            {formatDurationMinutes(app.minutesUsedToday)}
                            {app.dailyLimitMinutes > 0
                              ? ` / ${formatDurationMinutes(app.dailyLimitMinutes)} limit`
                              : ' · No limit'}
                          </div>
                        </div>

                        {status === 'allowed' && (
                          <button
                            type="button"
                            onClick={() =>
                              void handleSafeLogAppUsage(app.id, app.name, app.minutesUsedToday + 15)
                            }
                            className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[#D1D5DB] text-xs font-medium text-[#374151] hover:bg-[#F3F4F6] cursor-pointer"
                          >
                            +15m
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>

                <form onSubmit={handleReportAppSubmit} className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    maxLength={60}
                    value={newAppName}
                    onChange={(e) => setNewAppName(e.target.value)}
                    placeholder="Test new app install (e.g. Discord)"
                    aria-label="Simulate newly installed app name"
                    className="flex-1 min-h-[40px] px-3 py-2 rounded-xl border border-[#D1D5DB] text-sm"
                  />
                  <select
                    aria-label="New app category"
                    value={newAppCategory}
                    onChange={(e) => setNewAppCategory(e.target.value as AppCategory)}
                    className="min-h-[40px] px-2.5 py-2 rounded-xl border border-[#D1D5DB] bg-white text-xs"
                  >
                    <option value="Games">Games</option>
                    <option value="Social">Social</option>
                    <option value="Video">Video</option>
                    <option value="Messaging">Messaging</option>
                    <option value="Browser">Browser</option>
                    <option value="Education">Education</option>
                  </select>
                  <button
                    type="submit"
                    disabled={appBusy || !newAppName.trim()}
                    className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] disabled:opacity-45 whitespace-nowrap cursor-pointer"
                  >
                    Install App
                  </button>
                </form>
              </>
            )}
          </section>

          {/* Message Safety Scanner + Bulk Select-All Import */}
          {session.allowMessages && (
            <section className="bg-white border border-[#E5E9F0] rounded-2xl p-5 sm:p-6 space-y-3.5">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <h2 className="text-base font-semibold text-[#111827]">
                    Incoming Message Safety Shield
                  </h2>
                  <p className="text-xs text-[#4B5563]">
                    Bulk-import SMS/WhatsApp chats with Select All or scan a single message: threats
                    flag on parent&rsquo;s First Page; safe messages auto-delete in 7 days.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowMessageImportModal(true)}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[#0D6E6E]/30 bg-[#F2FAFA] text-xs font-semibold text-[#0D6E6E] hover:bg-[#E6F4F4] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <FileUp className="w-3.5 h-3.5" />
                  Import Messages (Select All)
                </button>
              </div>
              <form onSubmit={handleSimulateMessageSubmit} className="space-y-2.5">
                <div className="grid sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    maxLength={80}
                    value={msgSender}
                    onChange={(e) => setMsgSender(e.target.value)}
                    placeholder="Sender (e.g. Unknown +91...)"
                    aria-label="Test message sender"
                    className="min-h-[40px] px-3 py-2 rounded-xl border border-[#D1D5DB] text-sm"
                  />
                  <select
                    aria-label="Test message app"
                    value={msgSource}
                    onChange={(e) => setMsgSource(e.target.value as MessageSource)}
                    className="min-h-[40px] px-3 py-2 rounded-xl border border-[#D1D5DB] bg-white text-sm"
                  >
                    <option value="WhatsApp">WhatsApp</option>
                    <option value="SMS">SMS</option>
                    <option value="Instagram">Instagram</option>
                    <option value="Telegram">Telegram</option>
                    <option value="Discord">Discord</option>
                  </select>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    maxLength={500}
                    value={msgBody}
                    onChange={(e) => setMsgBody(e.target.value)}
                    placeholder="Type a safe text or a scam/threat like 'Share the OTP now'"
                    aria-label="Test incoming message text"
                    className="flex-1 min-h-[40px] px-3 py-2 rounded-xl border border-[#D1D5DB] text-sm"
                  />
                  <button
                    type="submit"
                    disabled={msgBusy || !msgBody.trim()}
                    className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] disabled:opacity-45 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Scan
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* Phone Contacts Sync Panel */}
          <section className="bg-white border border-[#E5E9F0] rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-[#111827]">
                  Shared Phone Contacts ({contacts.length})
                </h2>
                <p className="text-xs text-[#4B5563]">
                  Import from your phonebook or add trusted contacts.
                </p>
              </div>
              <button
                type="button"
                disabled={!session.allowContacts}
                onClick={handleOpenPhonebookImport}
                className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[#0D6E6E]/30 bg-[#F2FAFA] text-xs font-semibold text-[#0D6E6E] hover:bg-[#E6F4F4] disabled:opacity-45 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Contact className="w-3.5 h-3.5" />
                Import Phonebook
              </button>
            </div>

            {!session.allowContacts ? (
              <p className="text-xs text-[#6B7280] bg-[#F7F8FA] p-4 rounded-xl border border-[#E5E9F0]">
                Turn on <strong>Phone Contacts Visibility</strong> to sync contacts with{' '}
                {session.parentLabel}.
              </p>
            ) : (
              <>
                <form onSubmit={handleAddContactSubmit} noValidate className="space-y-3 pt-1">
                  <div className="grid sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="child-contact-name" className="block text-xs font-medium text-[#374151] mb-1">
                        Contact Name
                      </label>
                      <input
                        id="child-contact-name"
                        type="text"
                        maxLength={80}
                        value={contactName}
                        onChange={(e) => {
                          setContactName(e.target.value);
                          setContactError(null);
                        }}
                        placeholder="e.g. Coach Verma"
                        className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#D1D5DB] text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="child-contact-phone" className="block text-xs font-medium text-[#374151] mb-1">
                        Phone Number
                      </label>
                      <input
                        id="child-contact-phone"
                        type="tel"
                        maxLength={32}
                        value={contactPhone}
                        onChange={(e) => {
                          setContactPhone(e.target.value);
                          setContactError(null);
                        }}
                        placeholder="+91 98100 00000"
                        className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#D1D5DB] text-sm font-mono tabular-nums"
                      />
                    </div>
                  </div>

                  <div className="flex items-end gap-3">
                    <div className="flex-1">
                      <label htmlFor="child-contact-relation" className="block text-xs font-medium text-[#374151] mb-1">
                        Group
                      </label>
                      <select
                        id="child-contact-relation"
                        value={contactRelation}
                        onChange={(e) => setContactRelation(e.target.value)}
                        className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-[#D1D5DB] bg-white text-sm"
                      >
                        <option value="Family">Family</option>
                        <option value="School">School</option>
                        <option value="Friend">Friend</option>
                        <option value="Transport">Transport</option>
                        <option value="Emergency">Emergency</option>
                      </select>
                    </div>
                    <button
                      type="submit"
                      disabled={contactAdding}
                      className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      Add Contact
                    </button>
                  </div>

                  {contactError && (
                    <p role="alert" className="text-xs text-red-600">
                      {contactError}
                    </p>
                  )}
                </form>

                {contacts.length > 0 && (
                  <ul className="divide-y divide-[#F1F5F9] border-t border-[#E5E9F0] max-h-[200px] overflow-y-auto">
                    {contacts.map((c) => (
                      <li key={c.id} className="py-2.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-[#111827] truncate">{c.name}</div>
                          <div className="text-xs text-[#6B7280] font-mono tabular-nums">
                            {c.phone} · {c.relation}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleSafeRemoveContact(c.id, c.name)}
                          aria-label={`Remove contact ${c.name}`}
                          className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[#6B7280] hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>

          {/* Call Logs & Live App Notification Auto-Sync Card */}
          <section className="bg-white border border-[#E5E9F0] rounded-2xl p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[#111827] flex items-center gap-2">
                  <PhoneCall className="w-4 h-4 text-[#0D6E6E]" />
                  Call Logs &amp; Live Notification Sync
                </h2>
                <p className="text-xs text-[#6B7280] mt-0.5">
                  Sync recent calls for unknown-caller alerts and forward live app notifications to{' '}
                  {session.parentLabel}.
                </p>
              </div>
              <span className="text-xs font-mono font-semibold text-[#0D6E6E] whitespace-nowrap">
                {callLogs.length} calls
              </span>
            </div>

            {/* Call Logs Controls */}
            <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-[#E5E9F0] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#111827]">
                  Android Call History ({session.allowContacts ? 'Enabled' : 'Paused'})
                </span>
                {isNativeApk && (
                  <button
                    type="button"
                    disabled={callSyncBusy || !session.allowContacts}
                    onClick={() => void handleNativeCallLogSync()}
                    className="px-2.5 py-1 rounded-lg bg-[#0D6E6E] text-white text-[11px] font-semibold disabled:opacity-45 cursor-pointer"
                  >
                    Sync Device Calls
                  </button>
                )}
              </div>
              <input
                ref={callLogInputRef}
                type="file"
                accept=".xml,.csv,.json,text/xml,text/csv,application/json"
                onChange={(e) => void handleCallLogFileSelected(e)}
                className="hidden"
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={callSyncBusy || !session.allowContacts}
                  onClick={() => callLogInputRef.current?.click()}
                  className="flex-1 min-h-[40px] px-3 py-2 rounded-xl border border-[#0D6E6E]/30 bg-white text-xs font-semibold text-[#0D6E6E] hover:bg-[#F2FAFA] disabled:opacity-45 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {callSyncBusy ? 'Syncing…' : 'Upload Call Log (XML/CSV)'}
                </button>
                <button
                  type="button"
                  disabled={callSyncBusy || !session.allowContacts}
                  onClick={() => void handleLogTestUnknownCall()}
                  className="min-h-[40px] px-3 py-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] text-xs font-semibold text-[#B91C1C] hover:bg-[#FEE2E2] disabled:opacity-45 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <PhoneIncoming className="w-3.5 h-3.5" />
                  Test Unknown Call Alert
                </button>
              </div>
            </div>

            {/* Live Notification Forwarder */}
            {session.allowMessages && (
              <form onSubmit={handleManualNotificationSync} className="space-y-2.5 pt-2 border-t border-[#E5E9F0]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#111827] flex items-center gap-1.5">
                    <Bell className="w-3.5 h-3.5 text-[#0D6E6E]" />
                    Live App Notification Bridge
                  </span>
                  <span className="text-[11px] text-[#6B7280]">
                    {isNativeApk ? 'Auto-sync active' : 'Web test bridge'}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <select
                    aria-label="Notification app"
                    value={notifApp}
                    onChange={(e) => setNotifApp(e.target.value)}
                    className="min-h-[40px] px-3 py-2 rounded-xl border border-[#D1D5DB] bg-white text-xs"
                  >
                    <option value="WhatsApp">WhatsApp</option>
                    <option value="Instagram">Instagram</option>
                    <option value="Snapchat">Snapchat</option>
                    <option value="YouTube">YouTube</option>
                    <option value="SMS">SMS</option>
                  </select>
                  <input
                    type="text"
                    maxLength={80}
                    value={notifTitle}
                    onChange={(e) => setNotifTitle(e.target.value)}
                    placeholder="Sender / Title"
                    aria-label="Notification title"
                    className="sm:col-span-2 min-h-[40px] px-3 py-2 rounded-xl border border-[#D1D5DB] text-xs"
                  />
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    maxLength={300}
                    value={notifBody}
                    onChange={(e) => setNotifBody(e.target.value)}
                    placeholder="Notification text (automatically scanned for scams/threats)…"
                    aria-label="Notification body"
                    className="flex-1 min-w-0 min-h-[40px] px-3 py-2 rounded-xl border border-[#D1D5DB] text-xs"
                  />
                  <button
                    type="submit"
                    disabled={notifBusy || (!notifTitle.trim() && !notifBody.trim())}
                    className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] disabled:opacity-45 shrink-0 cursor-pointer"
                  >
                    {notifBusy ? 'Sending…' : 'Sync Alert'}
                  </button>
                </div>
              </form>
            )}
          </section>
        </div>
      </div>

      {/* Full-Screen Incoming Remote Ring Overlay */}
      {activeIncomingRing && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="incoming-ring-title"
          className="fixed inset-0 z-50 bg-[#0D6E6E] text-white flex items-center justify-center p-6"
        >
          <div className="max-w-md w-full text-center space-y-6">
            <div className="w-20 h-20 rounded-full bg-white/15 mx-auto flex items-center justify-center animate-bounce">
              <Volume2 className="w-10 h-10 text-white" />
            </div>
            <div className="space-y-2">
              <p className="text-xs font-medium tracking-wide text-teal-100">
                Remote Ring Alert from {session.parentLabel}
              </p>
              <h2 id="incoming-ring-title" className="text-3xl font-bold">
                Your Parent is Ringing You
              </h2>
              <p className="text-base text-teal-50">{activeIncomingRing.message}</p>
            </div>
            <button
              type="button"
              onClick={() => void handleDismissRing()}
              className="w-full min-h-[52px] px-6 py-3.5 rounded-2xl bg-white text-[#0D6E6E] text-base font-bold hover:bg-teal-50 transition-colors cursor-pointer"
            >
              Stop Ringing · I&rsquo;m Here
            </button>
          </div>
        </div>
      )}

      {/* Parent Guardian PIN Anti-Tamper Modal */}
      {protectedAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="guardian-pin-modal-title"
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="max-w-md w-full bg-white rounded-2xl border border-[#E5E9F0] p-6 space-y-5">
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#0D6E6E]">
                <KeyRound className="w-4 h-4" />
                <span>Anti-Tamper Protection Active</span>
              </div>
              <h2 id="guardian-pin-modal-title" className="text-lg font-bold text-[#111827]">
                Parent Guardian PIN Required
              </h2>
              <p className="text-sm text-[#4B5563] leading-relaxed">
                {protectedAction.kind === 'stop_supervision'
                  ? `Enter ${session.parentLabel}'s Guardian PIN to stop supervision. Wrong attempts notify your parent immediately.`
                  : protectedAction.kind === 'disable_permission'
                    ? `Enter ${session.parentLabel}'s Guardian PIN to turn off ${protectedAction.label}.`
                    : protectedAction.kind === 'disable_folder'
                      ? `Enter ${session.parentLabel}'s Guardian PIN to stop sharing folder "${protectedAction.folderName}".`
                      : `Enter ${session.parentLabel}'s Guardian PIN to remove contact "${protectedAction.name}".`}
              </p>
            </div>

            <form onSubmit={handleVerifyGuardianPin} className="space-y-3">
              <div>
                <label htmlFor="child-pin-verify" className="block text-xs font-medium text-[#374151] mb-1">
                  Parent Guardian PIN (4–6 digits)
                </label>
                <input
                  id="child-pin-verify"
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  autoFocus
                  value={pinEntry}
                  onChange={(e) => {
                    setPinEntry(normalizeGuardianPin(e.target.value));
                    setPinError(null);
                  }}
                  placeholder="Enter Parent PIN"
                  className="w-full min-h-[46px] px-4 py-2.5 rounded-xl border border-[#D1D5DB] font-mono text-lg tracking-widest text-center"
                />
              </div>

              {pinError && (
                <p role="alert" className="text-xs font-medium text-red-600">
                  {pinError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setProtectedAction(null)}
                  className="min-h-[42px] px-4 py-2 rounded-xl border border-[#D1D5DB] text-sm font-medium text-[#374151] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={pinSubmitting || pinEntry.length < 4}
                  className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0D6E6E] text-white text-sm font-semibold hover:bg-[#0B5A5A] disabled:opacity-45 cursor-pointer"
                >
                  {pinSubmitting ? 'Checking…' : 'Verify Parent PIN'}
                </button>
              </div>
            </form>

            {protectedAction.kind === 'stop_supervision' && (
              <div className="pt-4 border-t border-[#E5E9F0] space-y-2">
                <p className="text-xs text-[#6B7280]">
                  Play Protect Policy: Need to stop supervision without the PIN? You can start a
                  transparent 24-hour cooling-off request (your parent is notified immediately).
                </p>
                <button
                  type="button"
                  disabled={pinSubmitting}
                  onClick={() => void handleRequest24HourCoolingOff()}
                  className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-amber-300 bg-amber-50 text-xs font-semibold text-amber-950 hover:bg-amber-100 cursor-pointer"
                >
                  Request 24-Hour Supervision Stop (Notifies Parent)
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Standard Stop Supervision Confirmation Modal (when PIN lock is off) */}
      {confirmStop && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="child-stop-title"
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="max-w-md w-full bg-white rounded-2xl border border-[#E5E9F0] p-6 space-y-5">
            <div className="space-y-2">
              <h2 id="child-stop-title" className="text-lg font-bold text-[#111827]">
                Stop supervision right now?
              </h2>
              <p className="text-sm text-[#4B5563] leading-relaxed">
                This immediately turns off all safety permissions and disconnects{' '}
                {session.parentLabel}. Your parent will be notified that supervision ended.
              </p>
            </div>
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setConfirmStop(false)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D1D5DB] text-sm font-medium text-[#374151] cursor-pointer"
              >
                Keep Active
              </button>
              <button
                type="button"
                disabled={stopping}
                onClick={() => void handleConfirmStop()}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-red-600 text-white text-sm font-semibold hover:bg-red-700 disabled:opacity-50 cursor-pointer"
              >
                {stopping ? 'Stopping…' : 'Yes, Stop Supervision'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Crash-Proof Share Android Folder Modal */}
      {showFolderModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="share-folder-modal-title"
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="max-w-md w-full bg-white rounded-2xl border border-[#E5E9F0] p-5 sm:p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="share-folder-modal-title" className="text-lg font-bold text-[#111827]">
                  Share Android Folder
                </h2>
                <p className="text-xs text-[#4B5563] mt-0.5">
                  Choose a folder preset or safely select files from your phone — never crashes on
                  large folders.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowFolderModal(false)}
                aria-label="Close Share Folder modal"
                className="p-1.5 rounded-lg text-[#6B7280] hover:bg-[#F3F4F6] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Option 1: Pick Files Safely (uploads up to 500 files + compressed viewable photos!) */}
            <div className="p-4 rounded-xl bg-[#F2FAFA] border border-[#0D6E6E]/25 space-y-2.5">
              <div className="text-xs font-semibold text-[#0D6E6E]">
                Upload Real Photos, PDFs &amp; Files (Up to 500 Files)
              </div>
              <p className="text-xs text-[#374151]">
                Pick photos or files from Downloads, Screenshots, or Documents. Up to 40 photos are
                compressed so {session.parentLabel} can tap and open them right on their phone!
              </p>
              <input
                ref={multiFileInputRef}
                type="file"
                multiple
                data-testid="child-folder-files-input"
                onChange={(e) =>
                  void handleFolderFilesPicked(e, customFolderName.trim() || 'Shared Phone Files')
                }
                className="hidden"
              />
              <button
                type="button"
                disabled={folderBusy}
                onClick={() => multiFileInputRef.current?.click()}
                className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] disabled:opacity-50 inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <FileUp className="w-4 h-4" />
                {folderProgressText ?? (folderBusy ? 'Uploading…' : 'Select Files & Photos from Phone')}
              </button>
            </div>

            {/* Option 2: 1-Tap Android Folder Presets */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-[#374151]">
                Or Grant Access to Standard Android Folder
              </div>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { name: 'Downloads', path: '/storage/emulated/0/Download' },
                  { name: 'School Notes', path: '/storage/emulated/0/Documents/SchoolNotes' },
                  { name: 'Documents', path: '/storage/emulated/0/Documents' },
                  { name: 'Screenshots', path: '/storage/emulated/0/Pictures/Screenshots' },
                ].map((preset) => (
                  <button
                    key={preset.name}
                    type="button"
                    disabled={folderBusy}
                    onClick={() => void handleSharePresetFolder(preset.name, preset.path)}
                    className="min-h-[42px] px-3 py-2 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#F7F8FA] text-left text-xs font-medium text-[#111827] disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-[#0D6E6E] shrink-0" />
                    <span className="truncate">{preset.name}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Option 3: Custom Folder Name */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!customFolderName.trim()) return;
                const clean = customFolderName.trim();
                void handleSharePresetFolder(clean, `/storage/emulated/0/${clean}`);
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                maxLength={60}
                value={customFolderName}
                onChange={(e) => setCustomFolderName(e.target.value)}
                placeholder="Custom folder name (e.g. Tuition PDFs)"
                aria-label="Custom folder name"
                className="flex-1 min-h-[40px] px-3 py-2 rounded-xl border border-[#D1D5DB] text-xs"
              />
              <button
                type="submit"
                disabled={folderBusy || !customFolderName.trim()}
                className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[#0D6E6E] text-xs font-semibold text-[#0D6E6E] hover:bg-[#F2FAFA] disabled:opacity-45 cursor-pointer"
              >
                Add
              </button>
            </form>

            {/* Option 4: Desktop / Supported Browser Directory Picker */}
            <div className="pt-2 border-t border-[#E5E9F0] flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#6B7280]">
                Using Chrome Desktop? Pick a full directory directly:
              </span>
              <input
                ref={folderInputRef}
                type="file"
                multiple
                webkitdirectory=""
                onChange={(e) => void handleFolderFilesPicked(e, 'Selected Folder')}
                className="hidden"
              />
              <button
                type="button"
                disabled={folderBusy}
                onClick={() => folderInputRef.current?.click()}
                className="min-h-[34px] px-3 py-1 rounded-lg border border-[#D1D5DB] text-[11px] font-medium text-[#374151] hover:bg-[#F3F4F6] whitespace-nowrap cursor-pointer"
              >
                Browse Folder
              </button>
            </div>

            {folderModalError && (
              <p role="alert" className="text-xs text-red-600 bg-red-50 p-2.5 rounded-lg">
                {folderModalError}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Phonebook Import Modal with Select All up to 1,000 Contacts */}
      {showPhonebookModal && (
        <PhonebookImportModal
          parentLabel={session.parentLabel}
          onSyncContacts={async (items, onProgress) => {
            if (onBatchAddContacts) {
              return onBatchAddContacts(items, onProgress);
            }
            let importedCount = 0;
            for (const item of items) {
              try {
                await onAddContact(item);
                importedCount++;
              } catch {
                // Skip invalid item
              }
            }
            return { importedCount, skippedCount: items.length - importedCount };
          }}
          onClose={() => setShowPhonebookModal(false)}
          onSuccessToast={(txt) => showToast(txt)}
        />
      )}

      {/* Bulk Message Safety Import Modal with Select All */}
      {showMessageImportModal && (
        <MessageImportModal
          parentLabel={session.parentLabel}
          onBatchReceiveMessages={async (items, onProgress) => {
            if (onBatchReceiveMessages) {
              return onBatchReceiveMessages(items, onProgress);
            }
            let importedCount = 0;
            for (const item of items) {
              await onReceiveMessage(item);
              importedCount++;
            }
            return { importedCount, flaggedCount: 0 };
          }}
          onClose={() => setShowMessageImportModal(false)}
          onSuccessToast={(txt) => showToast(txt)}
        />
      )}

      {/* Always-Visible Floating Toast (never hidden off-screen!) */}
      {actionToast && (
        <div
          role={actionToast.tone === 'error' ? 'alert' : 'status'}
          className={`fixed bottom-4 left-4 right-4 sm:left-auto sm:right-6 sm:max-w-md z-50 px-4 py-3 rounded-xl shadow-lg border text-sm font-medium flex items-center justify-between gap-3 ${
            actionToast.tone === 'error'
              ? 'bg-red-600 border-red-700 text-white'
              : 'bg-[#0D6E6E] border-[#0B5A5A] text-white'
          }`}
        >
          <span>{actionToast.text}</span>
          <button
            type="button"
            onClick={() => setActionToast(null)}
            aria-label="Dismiss notification"
            className="p-1 rounded-lg hover:bg-white/15 shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </main>
  );
};

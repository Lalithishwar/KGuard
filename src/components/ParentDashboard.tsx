import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AppWindow,
  Battery,
  Bell,
  BellRing,
  CheckCircle2,
  FolderOpen,
  LocateFixed,
  Lock,
  MapPin,
  MapPinOff,
  MessageSquare,
  Phone,
  PhoneCall,
  Radio,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Smartphone,
  Sparkles,
  Unlink,
  Users,
  X,
} from 'lucide-react';
import type {
  AppNotificationEntry,
  CallLogEntry,
  ChildContact,
  LiveLocation,
  LiveStreamSession,
  MonitoredMessage,
  PairingSession,
  ProtectionConfig,
  PushAlertPrefs,
  RoutePoint,
  SafeZoneConfig,
  SafetySignal,
  SharedFolder,
  SharedFolderFile,
  SyncMode,
  TrackedApp,
} from '../types';
import { evaluateSafeZone, formatCoordinates, formatRelativeTime } from '../utils/pairing';
import { getFlagCategoryLabel, partitionMessages } from '../utils/messageSafety';
import {
  formatCoolingOffRemaining,
  formatDurationMinutes,
  getTotalScreenMinutes,
  rankAppsByUsage,
} from '../utils/appControls';
import { evaluateDowntimeStatus } from '../utils/osControls';
import {
  dispatchParentPushNotification,
  loadPushAlertPrefs,
  savePushAlertPrefs,
  shouldNotifyForSignal,
} from '../lib/pushNotifications';
import { getFriendlySyncError } from '../utils/vcard';
import { useBackgroundReadiness } from '../hooks/useBackgroundReadiness';
import { LiveLocationMap } from './LiveLocationMap';
import { ParentAppsPanel } from './ParentAppsPanel';
import { ParentMessagesPanel } from './ParentMessagesPanel';
import { ParentFoldersPanel } from './ParentFoldersPanel';
import { ParentProtectionPanel } from './ParentProtectionPanel';
import { ParentRouteHistoryPanel } from './ParentRouteHistoryPanel';
import { ParentLiveMonitorPanel } from './ParentLiveMonitorPanel';
import { ParentCallsPanel } from './ParentCallsPanel';
import { ParentNotificationsPanel } from './ParentNotificationsPanel';
import { PushAlertSettingsCard } from './PushAlertSettingsCard';

interface ParentDashboardProps {
  syncMode: SyncMode;
  session: PairingSession;
  location: LiveLocation | null;
  routePoints: RoutePoint[];
  contacts: ChildContact[];
  callLogs: CallLogEntry[];
  notifications: AppNotificationEntry[];
  activeStream: LiveStreamSession | null;
  signals: SafetySignal[];
  apps: TrackedApp[];
  messages: MonitoredMessage[];
  folders: SharedFolder[];
  quotaExceeded: boolean;
  onRingChild: (message: string) => Promise<void>;
  onFetchInstantLocation: () => Promise<void>;
  onAcknowledgeSignal: (signalId: string) => Promise<void>;
  onSaveSafeZone: (zone: SafeZoneConfig) => Promise<void>;
  onUpdateAppControl: (
    appId: string,
    updates: { dailyLimitMinutes?: number; isHidden?: boolean; isNewlyInstalled?: boolean }
  ) => Promise<void>;
  onUpdateProtection: (
    config: Partial<ProtectionConfig> & { stopRequestAtMs?: number }
  ) => Promise<void>;
  onMarkMessageReviewed: (messageId: string) => Promise<void>;
  onDeleteMessage: (messageId: string) => Promise<void>;
  onPurgeExpiredMessages: (expiredIds: string[]) => Promise<void>;
  onMarkCallTrusted: (callId: string) => Promise<void>;
  onRequestCallSync: () => Promise<void>;
  subscribeFolderFiles?: (
    folderId: string,
    onUpdate: (files: SharedFolderFile[]) => void
  ) => () => void;
  loadFolderFileContent?: (folderId: string, file: SharedFolderFile) => Promise<string>;
  onStopSupervision: () => Promise<void>;
  onSwitchToChildLocal?: () => void;
}

type ParentTab =
  | 'overview'
  | 'live'
  | 'apps'
  | 'calls'
  | 'messages'
  | 'folders'
  | 'contacts'
  | 'guard'
  | 'alerts';

export const ParentDashboard: React.FC<ParentDashboardProps> = ({
  syncMode,
  session,
  location,
  routePoints,
  contacts,
  callLogs,
  notifications,
  activeStream,
  signals,
  apps,
  messages,
  folders,
  quotaExceeded,
  onRingChild,
  onFetchInstantLocation,
  onAcknowledgeSignal,
  onSaveSafeZone,
  onUpdateAppControl,
  onUpdateProtection,
  onMarkMessageReviewed,
  onDeleteMessage,
  onPurgeExpiredMessages,
  onMarkCallTrusted,
  onRequestCallSync,
  subscribeFolderFiles,
  loadFolderFileContent,
  onStopSupervision,
  onSwitchToChildLocal,
}) => {
  const [activeTab, setActiveTab] = useState<ParentTab>('overview');
  const [messagesSubTab, setMessagesSubTab] = useState<'messages' | 'notifications'>('messages');
  const [routePlaybackIndex, setRoutePlaybackIndex] = useState<number | null>(null);
  const [pushPrefs, setPushPrefs] = useState<PushAlertPrefs>(() => loadPushAlertPrefs());

  const [ringMessage, setRingMessage] = useState('Please call home or check your phone');
  const [ringSending, setRingSending] = useState(false);
  const [ringFeedback, setRingFeedback] = useState<string | null>(null);
  const [ringCooldownUntilMap, setRingCooldownUntilMap] = useState<Record<string, number>>({});
  const [ringClockMs, setRingClockMs] = useState<number>(() => Date.now());
  const [locationFetching, setLocationFetching] = useState(false);

  const [contactSearch, setContactSearch] = useState('');
  const [relationFilter, setRelationFilter] = useState<string>('All');

  const [editingZone, setEditingZone] = useState(false);
  const [zoneName, setZoneName] = useState(session.safeZoneName ?? 'School Campus');
  const [zoneRadius, setZoneRadius] = useState(session.safeZoneRadiusMeters ?? 500);
  const [zoneSaving, setZoneSaving] = useState(false);

  const [confirmUnpair, setConfirmUnpair] = useState(false);
  const [parentToast, setParentToast] = useState<{ text: string; tone: 'success' | 'error' } | null>(
    null
  );
  const toastTimerRef = useRef<number | null>(null);
  const purgedSetRef = useRef<Set<string>>(new Set());
  const notifiedSignalsRef = useRef<Set<string>>(new Set());
  const initialSignalsLoadedRef = useRef(false);

  const handleUpdatePushPrefs = useCallback((next: PushAlertPrefs) => {
    setPushPrefs(next);
    savePushAlertPrefs(next);
  }, []);

  const showToast = useCallback((text: string, tone: 'success' | 'error' = 'success') => {
    setParentToast({ text, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setParentToast(null), 4000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const {
    notificationSupported,
    notificationPermission,
    requestNotificationPermission,
    sendLocalNotification,
  } = useBackgroundReadiness();

  const safeZone: SafeZoneConfig | null =
    typeof session.safeZoneLat === 'number' &&
    typeof session.safeZoneLng === 'number' &&
    typeof session.safeZoneRadiusMeters === 'number' &&
    session.safeZoneName
      ? {
          safeZoneName: session.safeZoneName,
          safeZoneLat: session.safeZoneLat,
          safeZoneLng: session.safeZoneLng,
          safeZoneRadiusMeters: session.safeZoneRadiusMeters,
        }
      : null;

  const zoneStatus = useMemo(
    () => (session.allowLocation ? evaluateSafeZone(location, safeZone) : null),
    [session.allowLocation, location, safeZone]
  );

  // Partition incoming messages: flagged threats for First Page + 7-day auto-delete inbox
  const { flaggedFirstPage, inboxMessages, expiredIds } = useMemo(
    () => (session.allowMessages ? partitionMessages(messages) : { flaggedFirstPage: [], inboxMessages: [], expiredIds: [] }),
    [session.allowMessages, messages]
  );

  // Automatically purge messages older than 7 days once detected
  useEffect(() => {
    const freshExpired = expiredIds.filter((id) => !purgedSetRef.current.has(id));
    if (freshExpired.length === 0) return;
    freshExpired.forEach((id) => purgedSetRef.current.add(id));
    void onPurgeExpiredMessages(freshExpired).catch(() => {
      // Ignore transient purge errors
    });
  }, [expiredIds, onPurgeExpiredMessages]);

  // Fire instant OS push notification + priority chime for newly arriving child signals
  useEffect(() => {
    if (!initialSignalsLoadedRef.current) {
      signals.forEach((s) => notifiedSignalsRef.current.add(s.id));
      initialSignalsLoadedRef.current = true;
      return;
    }

    for (const sig of signals) {
      if (notifiedSignalsRef.current.has(sig.id)) continue;
      notifiedSignalsRef.current.add(sig.id);
      if (sig.senderRole === 'child' && sig.status === 'active') {
        if (!shouldNotifyForSignal(sig.type, pushPrefs)) continue;
        const title =
          sig.type === 'sos'
            ? `URGENT SOS from ${session.childLabel}`
            : sig.type === 'safety_message'
            ? `Flagged Safety Alert (${session.childLabel})`
            : sig.type === 'unknown_caller'
            ? `Unknown Caller Alert (${session.childLabel})`
            : sig.type === 'tamper'
            ? `Tamper Alert (${session.childLabel})`
            : sig.type === 'app_installed'
            ? `New App Installed (${session.childLabel})`
            : `Check-In from ${session.childLabel}`;
        void dispatchParentPushNotification(title, sig.message, {
          urgent: sig.type === 'sos' || sig.type === 'safety_message' || sig.type === 'unknown_caller',
          soundEnabled: pushPrefs.soundEnabled,
          tag: `kinguard-sig-${sig.id}`,
        });
        sendLocalNotification(title, sig.message, `kinguard-sig-${sig.id}`);
      }
    }
  }, [signals, sendLocalNotification, session.childLabel, pushPrefs]);

  const rankedApps = useMemo(() => rankAppsByUsage(apps), [apps]);
  const topApp = rankedApps[0] ?? null;
  const totalScreenMinutes = useMemo(() => getTotalScreenMinutes(apps), [apps]);
  const newlyInstalledApps = useMemo(
    () => (session.allowAppUsage ? rankedApps.filter((a) => a.isNewlyInstalled) : []),
    [session.allowAppUsage, rankedApps]
  );

  const activeRingSignal = useMemo(
    () => signals.find((s) => s.type === 'ring' && s.status === 'active') ?? null,
    [signals]
  );

  const activeLocationRequest = useMemo(
    () => signals.find((s) => s.type === 'location_request' && s.status === 'active') ?? null,
    [signals]
  );

  const activeSosSignals = useMemo(
    () => signals.filter((s) => s.type === 'sos' && s.status === 'active'),
    [signals]
  );

  const activeTamperSignals = useMemo(
    () => signals.filter((s) => s.type === 'tamper' && s.status === 'active'),
    [signals]
  );

  const coolingOffLabel = formatCoolingOffRemaining(session.stopRequestAtMs);
  const downtimeStatus = evaluateDowntimeStatus(session);
  const highRiskCallsCount = useMemo(
    () => callLogs.filter((c) => c.isUnknownCaller && !c.trustedByParent && c.riskLevel === 'high').length,
    [callLogs]
  );
  const flaggedNotifsCount = useMemo(
    () => notifications.filter((n) => n.severity !== 'safe').length,
    [notifications]
  );

  const availableRelations = useMemo(() => {
    const set = new Set<string>(['All']);
    contacts.forEach((c) => {
      if (c.relation) set.add(c.relation);
    });
    return Array.from(set);
  }, [contacts]);

  const filteredContacts = useMemo(() => {
    const q = contactSearch.trim().toLowerCase();
    return contacts.filter((c) => {
      const matchRelation = relationFilter === 'All' || c.relation === relationFilter;
      const matchQuery =
        !q ||
        c.name.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        c.relation.toLowerCase().includes(q);
      return matchRelation && matchQuery;
    });
  }, [contacts, contactSearch, relationFilter]);

  const activeChildRingCooldownUntil = ringCooldownUntilMap[session.id] ?? 0;
  const ringCooldownRemainingSec = Math.max(
    0,
    Math.ceil((activeChildRingCooldownUntil - ringClockMs) / 1000)
  );

  useEffect(() => {
    if (activeChildRingCooldownUntil <= Date.now()) return;
    setRingClockMs(Date.now());
    const id = window.setInterval(() => {
      const now = Date.now();
      setRingClockMs(now);
      if (now >= activeChildRingCooldownUntil) {
        window.clearInterval(id);
      }
    }, 500);
    return () => window.clearInterval(id);
  }, [activeChildRingCooldownUntil]);

  const handleRingClick = async () => {
    if (!session.allowRing || ringSending || Boolean(activeRingSignal) || ringCooldownRemainingSec > 0) {
      return;
    }
    setRingSending(true);
    setRingFeedback(null);
    try {
      await onRingChild(ringMessage);
      // 10s ring duration + 10s mandatory gap = 20s between ring commands
      const until = Date.now() + 20_000;
      setRingCooldownUntilMap((prev) => ({ ...prev, [session.id]: until }));
      setRingClockMs(Date.now());
      const okMsg = `10-second ring sent to ${session.childLabel}. Next ring unlocks after 10s gap.`;
      setRingFeedback(okMsg);
      showToast(okMsg);
    } catch (err) {
      const errMsg = getFriendlySyncError(err, 'Unable to send ring alert.');
      setRingFeedback(errMsg);
      showToast(errMsg, 'error');
    } finally {
      setRingSending(false);
    }
  };

  const handleFetchInstantLocation = async () => {
    if (!session.allowLocation) {
      showToast('Location sharing is currently turned off on the child device.', 'error');
      return;
    }
    setLocationFetching(true);
    try {
      await onFetchInstantLocation();
      showToast(
        `Instant GPS request sent to ${session.childLabel}. Coordinates will update as soon as the device responds.`
      );
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Unable to request instant location right now.'), 'error');
    } finally {
      setLocationFetching(false);
    }
  };

  const handleSetZoneHere = async (e: React.FormEvent) => {
    e.preventDefault();
    const anchor = location ?? { lat: 28.6139, lng: 77.209 };
    setZoneSaving(true);
    try {
      await onSaveSafeZone({
        safeZoneName: zoneName,
        safeZoneLat: anchor.lat,
        safeZoneLng: anchor.lng,
        safeZoneRadiusMeters: zoneRadius,
      });
      setEditingZone(false);
      showToast(`Safe Zone "${zoneName}" updated.`);
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not save Safe Zone.'), 'error');
    } finally {
      setZoneSaving(false);
    }
  };

  const safeAcknowledgeSignal = async (sigId: string) => {
    try {
      await onAcknowledgeSignal(sigId);
      showToast('Alert acknowledged.');
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not acknowledge alert.'), 'error');
    }
  };

  const safeUpdateAppControl = async (
    appId: string,
    updates: { dailyLimitMinutes?: number; isHidden?: boolean; isNewlyInstalled?: boolean }
  ) => {
    try {
      await onUpdateAppControl(appId, updates);
      showToast('App control updated on child device.');
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not update app control.'), 'error');
    }
  };

  const safeUpdateProtection = async (
    config: Partial<ProtectionConfig> & { stopRequestAtMs?: number }
  ) => {
    try {
      await onUpdateProtection(config);
      showToast('Protection settings saved.');
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not save protection settings.'), 'error');
    }
  };

  const safeMarkMessageReviewed = async (msgId: string) => {
    try {
      await onMarkMessageReviewed(msgId);
      showToast('Message marked reviewed (moves to 7-day auto-delete box).');
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not update message.'), 'error');
    }
  };

  const safeDeleteMessage = async (msgId: string) => {
    try {
      await onDeleteMessage(msgId);
      showToast('Message deleted.');
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not delete message.'), 'error');
    }
  };

  const safeStopSupervision = async () => {
    setConfirmUnpair(false);
    try {
      await onStopSupervision();
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not end supervision right now.'), 'error');
    }
  };

  const safeMarkCallTrusted = async (callId: string) => {
    try {
      await onMarkCallTrusted(callId);
      showToast('Caller marked trusted.');
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not update call log.'), 'error');
    }
  };

  const safeRequestCallSync = async () => {
    try {
      await onRequestCallSync();
      showToast(`Sync command sent to ${session.childLabel}. Recent calls will appear shortly.`);
    } catch (err) {
      showToast(getFriendlySyncError(err, 'Could not request call sync.'), 'error');
    }
  };

  const desktopTabs: Array<{ id: ParentTab; label: string; alertCount?: number }> = [
    { id: 'overview', label: 'Overview & Map' },
    {
      id: 'live',
      label: 'Live Monitor',
      alertCount: activeStream?.status === 'live' ? 1 : 0,
    },
    {
      id: 'apps',
      label: `Apps (${session.allowAppUsage ? apps.length : 'Off'})`,
      alertCount: newlyInstalledApps.length,
    },
    {
      id: 'calls',
      label: `Calls (${session.allowContacts ? callLogs.length : 'Off'})`,
      alertCount: highRiskCallsCount,
    },
    {
      id: 'messages',
      label: `Messages (${session.allowMessages ? flaggedFirstPage.length + inboxMessages.length + notifications.length : 'Off'})`,
      alertCount: flaggedFirstPage.length + flaggedNotifsCount,
    },
    {
      id: 'folders',
      label: `Folders (${session.allowFolders ? folders.length : 'Off'})`,
    },
    {
      id: 'contacts',
      label: `Contacts (${session.allowContacts ? contacts.length : 'Off'})`,
    },
    {
      id: 'guard',
      label: 'Anti-Tamper',
      alertCount: activeTamperSignals.length + (coolingOffLabel ? 1 : 0),
    },
    { id: 'alerts', label: `Alerts (${signals.length})` },
  ];

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 pb-24 lg:pb-10 space-y-6">
      {/* Urgent Child SOS Banner if active */}
      {activeSosSignals.map((sos) => (
        <div
          key={sos.id}
          role="alert"
          className="bg-red-600 text-white rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="text-sm font-bold">Emergency SOS from {session.childLabel}</div>
              <p className="text-sm text-red-50">
                {sos.message} · {formatRelativeTime(sos.createdAtMs)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void safeAcknowledgeSignal(sos.id)}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-white text-red-700 text-sm font-semibold hover:bg-red-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Mark SOS Seen
          </button>
        </div>
      ))}

      {/* Urgent Anti-Tamper / Failed PIN Alert Banner */}
      {activeTamperSignals.map((tamper) => (
        <div
          key={tamper.id}
          role="alert"
          className="bg-amber-50 border border-amber-300 text-amber-950 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-3">
            <Lock className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="text-sm font-bold">Tamper / Supervision Bypass Alert</div>
              <p className="text-xs text-amber-900">
                {tamper.message} · {formatRelativeTime(tamper.createdAtMs)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('guard')}
              className="min-h-[38px] px-3 py-1.5 rounded-lg bg-amber-900 text-white text-xs font-semibold hover:bg-amber-950 cursor-pointer"
            >
              Open Anti-Tamper
            </button>
            <button
              type="button"
              onClick={() => void safeAcknowledgeSignal(tamper.id)}
              className="min-h-[38px] px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-xs font-medium text-amber-950 hover:bg-amber-100 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      ))}

      {/* Overview Header Row */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-5 border-b border-[#E5E9F0]">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#4B5563]">
            <span className="font-semibold text-[#0D6E6E]">Parent Dashboard · Android Safety</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">Code ····{session.codeHint}</span>
            {session.batteryLevel >= 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                  <Battery className="w-3.5 h-3.5 text-[#4B5563]" />
                  {session.batteryLevel}%
                </span>
              </>
            )}
            {session.tamperLockEnabled && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 text-[#0D6E6E] font-medium">
                  <Lock className="w-3 h-3" />
                  PIN Guard On
                </span>
              </>
            )}
            {downtimeStatus.isLocked && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 text-red-700 font-semibold">
                  <Lock className="w-3 h-3" />
                  {downtimeStatus.label}
                </span>
              </>
            )}
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#111827]">{session.childLabel}</h1>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2.5">
          {syncMode === 'local' && onSwitchToChildLocal && (
            <button
              type="button"
              onClick={onSwitchToChildLocal}
              className="min-h-[44px] px-3 sm:px-4 py-2 rounded-xl border border-[#0D6E6E]/30 bg-[#F2FAFA] text-xs font-semibold text-[#0D6E6E] hover:bg-[#E6F4F4] transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Smartphone className="w-4 h-4 shrink-0" />
              <span className="truncate">Child View</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setConfirmUnpair(true)}
            className="min-h-[44px] px-3 sm:px-4 py-2 rounded-xl border border-[#D1D5DB] bg-white text-xs font-medium text-[#374151] hover:bg-[#F3F4F6] transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Unlink className="w-4 h-4 shrink-0" />
            <span className="truncate">End Supervision</span>
          </button>
        </div>
      </div>

      {/* Desktop / Tablet Segmented Navigation */}
      <div
        role="tablist"
        aria-label="Parent supervision sections"
        className="flex items-center gap-1 p-1 bg-[#EAEFF5] rounded-xl overflow-x-auto"
      >
        {desktopTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`min-h-[40px] px-3.5 py-2 rounded-lg text-xs sm:text-sm font-medium transition-colors whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer ${
              activeTab === tab.id
                ? 'bg-white text-[#111827] shadow-xs'
                : 'text-[#4B5563] hover:text-[#111827]'
            }`}
          >
            <span>{tab.label}</span>
            {tab.alertCount && tab.alertCount > 0 ? (
              <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-bold inline-flex items-center justify-center font-mono tabular-nums">
                {tab.alertCount}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      {/* Desktop 12-Col Layout: Left Primary Content (8 cols) + Right Control Rail (4 cols) */}
      <div className="grid lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 min-w-0 space-y-6">
          {/* TAB 1: FIRST PAGE (OVERVIEW: FLAGGED SAFETY MESSAGES + NEW APPS + LIVE GPS MAP) */}
          {activeTab === 'overview' && (
            <>
              {/* First-Page Priority Safety Messages (Scam / Threat / Stranger Danger) */}
              {session.allowMessages && flaggedFirstPage.length > 0 && (
                <section
                  data-testid="first-page-flagged-messages"
                  className="bg-white border-2 border-red-200 rounded-2xl p-5 sm:p-6 space-y-4"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                        <ShieldAlert className="w-5 h-5" />
                      </div>
                      <div>
                        <h2 className="text-base font-bold text-[#111827]">
                          Flagged Safety Messages ({flaggedFirstPage.length})
                        </h2>
                        <p className="text-xs text-[#4B5563]">
                          Automatic threat &amp; scam detection · Pinned to your First Page until
                          reviewed.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('messages')}
                      className="text-xs font-semibold text-[#0D6E6E] hover:underline self-start sm:self-auto cursor-pointer"
                    >
                      Open Messages Box →
                    </button>
                  </div>

                  <div className="space-y-3">
                    {flaggedFirstPage.map((msg) => (
                      <div
                        key={msg.id}
                        className="p-4 rounded-xl bg-red-50/70 border border-red-200 space-y-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-bold text-red-700">
                              {getFlagCategoryLabel(msg.flagCategory)}
                            </span>
                            <span aria-hidden="true" className="text-red-300">
                              ·
                            </span>
                            <span className="font-semibold text-[#111827]">{msg.senderName}</span>
                            <span className="font-mono text-[#4B5563]">({msg.appSource})</span>
                            <span className="text-[#6B7280]">
                              {formatRelativeTime(msg.receivedAtMs)}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void safeMarkMessageReviewed(msg.id)}
                            className="min-h-[34px] px-3 py-1 rounded-lg bg-white border border-red-300 text-xs font-semibold text-red-800 hover:bg-red-100 cursor-pointer"
                          >
                            Mark Reviewed
                          </button>
                        </div>
                        <p className="text-sm text-[#111827] leading-relaxed">
                          &ldquo;{msg.body}&rdquo;
                        </p>
                        <p className="text-xs text-red-800">{msg.flagReason}</p>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* First-Page Newly Installed App Notification */}
              {newlyInstalledApps.length > 0 && (
                <section
                  data-testid="first-page-new-apps"
                  className="bg-amber-50/80 border border-amber-200 rounded-2xl p-4 sm:p-5 space-y-3"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-sm font-semibold text-amber-950">
                      <Sparkles className="w-4 h-4 text-amber-700 shrink-0" />
                      <span>
                        New Android App Installed on {session.childLabel}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('apps')}
                      className="text-xs font-semibold text-amber-900 underline cursor-pointer"
                    >
                      Manage Apps
                    </button>
                  </div>
                  {newlyInstalledApps.map((app) => (
                    <div
                      key={app.id}
                      className="bg-white rounded-xl border border-amber-200 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div>
                        <div className="text-sm font-semibold text-[#111827]">
                          {app.name}{' '}
                          <span className="text-xs font-normal text-[#6B7280]">
                            ({app.category})
                          </span>
                        </div>
                        <div className="text-xs text-[#6B7280] font-mono">
                          {app.packageName} · Installed {formatRelativeTime(app.installedAtMs)}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            void safeUpdateAppControl(app.id, {
                              isHidden: true,
                              isNewlyInstalled: false,
                            })
                          }
                          className="min-h-[36px] px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 cursor-pointer"
                        >
                          Hide App
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void safeUpdateAppControl(app.id, { isNewlyInstalled: false })
                          }
                          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#D1D5DB] bg-white text-xs font-medium text-[#374151] hover:bg-[#F3F4F6] cursor-pointer"
                        >
                          Allow
                        </button>
                      </div>
                    </div>
                  ))}
                </section>
              )}

              {/* Compact 4-Metric Daily Snapshot Strip */}
              <section className="bg-white border border-[#E5E9F0] rounded-2xl p-4 sm:p-5 grid grid-cols-2 sm:grid-cols-4 gap-4 divide-y sm:divide-y-0 sm:divide-x divide-[#E5E9F0]">
                <div className="pt-2 sm:pt-0 sm:pr-3">
                  <div className="text-xs text-[#6B7280]">Screen Time Today</div>
                  <div className="font-mono tabular-nums text-lg font-bold text-[#111827] mt-0.5">
                    {session.allowAppUsage ? formatDurationMinutes(totalScreenMinutes) : 'Off'}
                  </div>
                </div>
                <div className="pt-2 sm:pt-0 sm:px-3">
                  <div className="text-xs text-[#6B7280]">Most Used App</div>
                  <div className="text-sm font-semibold text-[#111827] mt-1 truncate">
                    {session.allowAppUsage && topApp
                      ? `${topApp.name} (${formatDurationMinutes(topApp.minutesUsedToday)})`
                      : '—'}
                  </div>
                </div>
                <div className="pt-2 sm:pt-0 sm:px-3">
                  <div className="text-xs text-[#6B7280]">Safety Flags</div>
                  <div
                    className={`font-mono tabular-nums text-lg font-bold mt-0.5 ${
                      flaggedFirstPage.length > 0 ? 'text-red-600' : 'text-[#15803D]'
                    }`}
                  >
                    {session.allowMessages ? flaggedFirstPage.length : 'Off'}
                  </div>
                </div>
                <div className="pt-2 sm:pt-0 sm:pl-3">
                  <div className="text-xs text-[#6B7280]">Shared Folders</div>
                  <div className="font-mono tabular-nums text-lg font-bold text-[#111827] mt-0.5">
                    {session.allowFolders ? folders.length : 'Off'}
                  </div>
                </div>
              </section>

              {/* Live GPS Map Card */}
              <section className="bg-white border border-[#E5E9F0] rounded-2xl p-5 sm:p-6 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <h2 className="text-lg font-semibold text-[#111827]">Live GPS Location</h2>
                    <div className="text-xs text-[#4B5563] flex flex-wrap items-center gap-2">
                      <span>
                        Permission:{' '}
                        <strong className={session.allowLocation ? 'text-[#15803D]' : 'text-[#6B7280]'}>
                          {session.allowLocation ? 'Allowed by Child' : 'Disabled by Child'}
                        </strong>
                      </span>
                      {session.allowLocation && location && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            Updated {formatRelativeTime(location.updatedAtMs)}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  {session.allowLocation && (
                    <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
                      <button
                        type="button"
                        disabled={locationFetching}
                        onClick={() => void handleFetchInstantLocation()}
                        className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] disabled:opacity-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                      >
                        <LocateFixed
                          className={`w-3.5 h-3.5 ${locationFetching || activeLocationRequest ? 'animate-spin' : ''}`}
                        />
                        {locationFetching
                          ? 'Requesting…'
                          : activeLocationRequest
                          ? 'Fetching Live GPS…'
                          : 'Fetch Instant Location'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingZone((prev) => !prev)}
                        className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[#D1D5DB] text-xs font-medium text-[#1F2937] hover:bg-[#F3F4F6] transition-colors whitespace-nowrap cursor-pointer"
                      >
                        {safeZone ? 'Edit Safe Zone' : 'Set Safe Zone Here'}
                      </button>
                    </div>
                  )}
                </div>

                {session.allowLocation && activeLocationRequest && (
                  <div
                    role="status"
                    className="px-3.5 py-2.5 rounded-xl bg-[#F2FAFA] border border-[#0D6E6E]/25 text-xs text-[#0D6E6E] flex items-center justify-between gap-2"
                  >
                    <span>
                      Instant GPS ping sent ({formatRelativeTime(activeLocationRequest.createdAtMs)}) —
                      waiting for {session.childLabel} to publish fresh coordinates.
                    </span>
                  </div>
                )}

                {!session.allowLocation ? (
                  <div className="rounded-xl bg-[#F7F8FA] border border-[#E5E9F0] p-8 text-center space-y-3">
                    <div className="w-12 h-12 rounded-xl bg-white border border-[#E5E9F0] text-[#6B7280] mx-auto flex items-center justify-center">
                      <MapPinOff className="w-6 h-6" />
                    </div>
                    <h3 className="text-base font-semibold text-[#111827]">
                      Location sharing is turned off by {session.childLabel}
                    </h3>
                    <p className="text-sm text-[#4B5563] max-w-md mx-auto">
                      Location access is always decided on the child&rsquo;s phone. When enabled in
                      their KinGuard dashboard, the live map appears here immediately.
                    </p>
                  </div>
                ) : (
                  <>
                    {editingZone && (
                      <form
                        onSubmit={handleSetZoneHere}
                        className="p-4 rounded-xl bg-[#F7F8FA] border border-[#E5E9F0] grid sm:grid-cols-3 gap-3 items-end"
                      >
                        <div className="space-y-1">
                          <label htmlFor="safe-zone-name" className="block text-xs font-medium text-[#374151]">
                            Safe Zone Label
                          </label>
                          <input
                            id="safe-zone-name"
                            type="text"
                            maxLength={60}
                            required
                            value={zoneName}
                            onChange={(e) => setZoneName(e.target.value)}
                            className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-[#D1D5DB] bg-white text-sm"
                          />
                        </div>
                        <div className="space-y-1">
                          <label htmlFor="safe-zone-radius" className="block text-xs font-medium text-[#374151]">
                            Radius (meters)
                          </label>
                          <select
                            id="safe-zone-radius"
                            value={zoneRadius}
                            onChange={(e) => setZoneRadius(Number(e.target.value))}
                            className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-[#D1D5DB] bg-white text-sm font-mono tabular-nums"
                          >
                            <option value={150}>150 m</option>
                            <option value={300}>300 m</option>
                            <option value={500}>500 m</option>
                            <option value={1000}>1,000 m</option>
                            <option value={2000}>2,000 m</option>
                          </select>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="submit"
                            disabled={zoneSaving}
                            className="flex-1 min-h-[40px] px-4 py-2 rounded-lg bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] cursor-pointer"
                          >
                            {zoneSaving ? 'Saving…' : 'Pin Current Area'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingZone(false)}
                            className="min-h-[40px] px-3 py-2 rounded-lg border border-[#D1D5DB] bg-white text-xs font-medium text-[#4B5563] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    )}

                    <LiveLocationMap
                      location={location}
                      childLabel={session.childLabel}
                      safeZone={safeZone}
                      quotaExceeded={quotaExceeded}
                      routePoints={routePoints}
                      activeRoutePointIndex={routePlaybackIndex}
                    />

                    <div className="grid sm:grid-cols-3 gap-4 pt-2 border-t border-[#E5E9F0]">
                      <div>
                        <div className="text-xs text-[#6B7280]">Coordinates</div>
                        <div className="font-mono tabular-nums text-sm font-medium text-[#111827] mt-0.5">
                          {location ? formatCoordinates(location.lat, location.lng) : 'Awaiting GPS'}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-[#6B7280]">GPS Accuracy</div>
                        <div className="font-mono tabular-nums text-sm font-medium text-[#111827] mt-0.5">
                          {location ? `±${location.accuracyMeters} m (${location.source.toUpperCase()})` : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-[#6B7280]">Safe Zone Status</div>
                        <div className="text-sm font-medium mt-0.5">
                          {zoneStatus && safeZone ? (
                            <span className={zoneStatus.inside ? 'text-[#15803D]' : 'text-[#B45309]'}>
                              {zoneStatus.inside ? 'Inside' : 'Outside'} {safeZone.safeZoneName} (
                              <span className="font-mono tabular-nums">{zoneStatus.distanceMeters}m</span>)
                            </span>
                          ) : (
                            <span className="text-[#6B7280]">No zone set</span>
                          )}
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </section>

              {/* Daily Location Route History & Playback */}
              {session.allowLocation && (
                <ParentRouteHistoryPanel
                  routePoints={routePoints}
                  selectedIndex={routePlaybackIndex}
                  onSelectIndex={setRoutePlaybackIndex}
                />
              )}
            </>
          )}

          {/* TAB: LIVE SCREEN MIRROR, REMOTE CAMERA & ONE-WAY AUDIO */}
          {activeTab === 'live' && (
            <ParentLiveMonitorPanel
              syncMode={syncMode}
              pairingId={session.id}
              childLabel={session.childLabel}
              activeStream={activeStream}
              onStatusToast={(msg) => showToast(msg)}
            />
          )}

          {/* TAB 2: APP USAGE, INSTANT LOCK & FAMILY LINK RESTRICTIONS */}
          {activeTab === 'apps' && (
            <ParentAppsPanel
              session={session}
              apps={apps}
              onUpdateAppControl={safeUpdateAppControl}
              onUpdateSchedule={safeUpdateProtection}
            />
          )}

          {/* TAB: CALL LOGS & UNKNOWN CALLER ALERTS */}
          {activeTab === 'calls' && (
            <ParentCallsPanel
              callLogs={callLogs}
              allowContacts={session.allowContacts}
              onMarkTrusted={safeMarkCallTrusted}
              onRequestCallSync={safeRequestCallSync}
            />
          )}

          {/* TAB 3: MESSAGE SAFETY SCANNER + REAL-TIME APP NOTIFICATIONS */}
          {activeTab === 'messages' && (
            <div className="space-y-4">
              <div className="inline-flex items-center gap-1 p-1 bg-[#EAEFF5] rounded-xl">
                <button
                  type="button"
                  onClick={() => setMessagesSubTab('messages')}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    messagesSubTab === 'messages'
                      ? 'bg-white text-[#111827] shadow-xs'
                      : 'text-[#4B5563] hover:text-[#111827]'
                  }`}
                >
                  Scanned Messages ({flaggedFirstPage.length + inboxMessages.length})
                </button>
                <button
                  type="button"
                  onClick={() => setMessagesSubTab('notifications')}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                    messagesSubTab === 'notifications'
                      ? 'bg-white text-[#111827] shadow-xs'
                      : 'text-[#4B5563] hover:text-[#111827]'
                  }`}
                >
                  Live App Notifications ({notifications.length})
                  {flaggedNotifsCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full bg-red-600 text-white text-[10px] font-bold">
                      {flaggedNotifsCount}
                    </span>
                  )}
                </button>
              </div>

              {messagesSubTab === 'messages' ? (
                <ParentMessagesPanel
                  session={session}
                  messages={messages}
                  onMarkReviewed={safeMarkMessageReviewed}
                  onDeleteMessage={safeDeleteMessage}
                />
              ) : (
                <ParentNotificationsPanel
                  notifications={notifications}
                  allowMessages={session.allowMessages}
                />
              )}
            </div>
          )}

          {/* TAB 4: CHILD-SHARED ANDROID FOLDERS */}
          {activeTab === 'folders' && (
            <ParentFoldersPanel
              session={session}
              folders={folders}
              subscribeFolderFiles={subscribeFolderFiles}
              loadFolderFileContent={loadFolderFileContent}
            />
          )}

          {/* TAB 5: CONTACTS DIRECTORY */}
          {activeTab === 'contacts' && (
            <section className="bg-white border border-[#E5E9F0] rounded-2xl p-5 sm:p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                <div className="space-y-1">
                  <h2 className="text-lg font-semibold text-[#111827]">Child&rsquo;s Phone Contacts</h2>
                  <p className="text-xs text-[#4B5563]">
                    Contacts explicitly synced by {session.childLabel}.
                  </p>
                </div>
                {session.allowContacts && (
                  <div className="text-right">
                    <div className="text-xs text-[#6B7280]">Total Contacts</div>
                    <div
                      data-testid="parent-contacts-count"
                      className="font-mono tabular-nums text-2xl font-bold text-[#111827]"
                    >
                      {contacts.length}
                    </div>
                  </div>
                )}
              </div>

              {!session.allowContacts ? (
                <div className="rounded-xl bg-[#F7F8FA] border border-[#E5E9F0] p-8 text-center space-y-3">
                  <div className="w-12 h-12 rounded-xl bg-white border border-[#E5E9F0] text-[#6B7280] mx-auto flex items-center justify-center">
                    <ShieldOff className="w-6 h-6" />
                  </div>
                  <h3 className="text-base font-semibold text-[#111827]">
                    Contacts visibility is turned off by {session.childLabel}
                  </h3>
                  <p className="text-sm text-[#4B5563] max-w-md mx-auto">
                    Your child chose not to share their phone contacts right now.
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex flex-col sm:flex-row gap-3">
                    <div className="relative flex-1">
                      <Search className="w-4 h-4 text-[#6B7280] absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="search"
                        value={contactSearch}
                        onChange={(e) => setContactSearch(e.target.value)}
                        aria-label="Search child contacts"
                        placeholder="Search by name, number, or group…"
                        className="w-full min-h-[44px] pl-10 pr-4 py-2 rounded-xl border border-[#D1D5DB] text-sm text-[#111827]"
                      />
                    </div>
                    <div className="flex items-center gap-1 p-1 bg-[#F3F4F6] rounded-xl overflow-x-auto">
                      {availableRelations.map((rel) => (
                        <button
                          key={rel}
                          type="button"
                          onClick={() => setRelationFilter(rel)}
                          className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                            relationFilter === rel
                              ? 'bg-white text-[#111827] shadow-xs'
                              : 'text-[#4B5563] hover:text-[#111827]'
                          }`}
                        >
                          {rel}
                        </button>
                      ))}
                    </div>
                  </div>

                  {filteredContacts.length === 0 ? (
                    <div className="py-10 text-center space-y-2 border-t border-[#E5E9F0]">
                      <Users className="w-6 h-6 text-[#9CA3AF] mx-auto" />
                      <p className="text-sm font-medium text-[#111827]">
                        {contacts.length === 0
                          ? `No contacts synced from ${session.childLabel} yet`
                          : 'No contacts match your search'}
                      </p>
                    </div>
                  ) : (
                    <div className="overflow-x-auto border-t border-[#E5E9F0]">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-[#E5E9F0] text-xs font-medium text-[#6B7280]">
                            <th className="py-3 pr-4">Name</th>
                            <th className="py-3 px-4">Phone Number</th>
                            <th className="py-3 pl-4 text-right">Group</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#F1F5F9] text-sm">
                          {filteredContacts.map((contact) => (
                            <tr key={contact.id} className="hover:bg-[#F9FAFB]">
                              <td className="py-3.5 pr-4 font-medium text-[#111827]">
                                {contact.name}
                              </td>
                              <td className="py-3.5 px-4 font-mono tabular-nums text-[#374151]">
                                <a
                                  href={`tel:${contact.phone.replace(/\s+/g, '')}`}
                                  className="inline-flex items-center gap-1.5 hover:text-[#0D6E6E]"
                                >
                                  <Phone className="w-3.5 h-3.5 text-[#6B7280]" />
                                  {contact.phone}
                                </a>
                              </td>
                              <td className="py-3.5 pl-4 text-right text-xs text-[#4B5563]">
                                {contact.relation}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </section>
          )}

          {/* TAB 6: ANTI-TAMPER & GUARDIAN PIN PROTECTION */}
          {activeTab === 'guard' && (
            <ParentProtectionPanel
              session={session}
              onUpdateProtection={safeUpdateProtection}
            />
          )}

          {/* TAB 7: INSTANT PUSH SETTINGS & ACTIVITY ALERTS */}
          {activeTab === 'alerts' && (
            <div className="space-y-4">
              <PushAlertSettingsCard
                prefs={pushPrefs}
                onUpdatePrefs={handleUpdatePushPrefs}
                onStatusToast={(msg) => showToast(msg)}
              />

              <section className="bg-white border border-[#E5E9F0] rounded-2xl p-5 sm:p-6 space-y-5">
                <div className="space-y-1">
                  <h2 className="text-lg font-semibold text-[#111827]">Activity &amp; Safety Alerts</h2>
                  <p className="text-xs text-[#4B5563]">
                    History of remote rings, unknown callers, live stream requests, new app installs,
                    flagged messages, tamper alerts, and safe check-ins.
                  </p>
                </div>

                {signals.length === 0 ? (
                  <div className="py-10 text-center space-y-2 border-t border-[#E5E9F0]">
                    <CheckCircle2 className="w-6 h-6 text-[#9CA3AF] mx-auto" />
                    <p className="text-sm font-medium text-[#111827]">No alerts sent yet</p>
                  </div>
                ) : (
                  <ul className="divide-y divide-[#E5E9F0] border-t border-[#E5E9F0]">
                    {signals.map((sig) => (
                      <li key={sig.id} className="py-4 flex items-start justify-between gap-4">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span
                              className={`font-semibold ${
                                sig.type === 'sos' ||
                                sig.type === 'safety_message' ||
                                sig.type === 'unknown_caller'
                                  ? 'text-red-600'
                                  : sig.type === 'tamper' ||
                                    sig.type === 'app_installed' ||
                                    sig.type === 'ring' ||
                                    sig.type === 'stream_request'
                                  ? 'text-[#B45309]'
                                  : 'text-[#15803D]'
                              }`}
                            >
                              {sig.type === 'sos'
                                ? 'Emergency SOS'
                                : sig.type === 'safety_message'
                                ? 'Flagged Safety Message'
                                : sig.type === 'unknown_caller'
                                ? 'Unknown Caller Alert'
                                : sig.type === 'stream_request'
                                ? 'Live Stream Request'
                                : sig.type === 'tamper'
                                ? 'Tamper Alert'
                                : sig.type === 'app_installed'
                                ? 'New App Installed'
                                : sig.type === 'location_request'
                                ? 'Instant Location Request'
                                : sig.type === 'ring'
                                ? 'Remote Ring'
                                : 'Safe Check-In'}
                            </span>
                            <span aria-hidden="true" className="text-[#9CA3AF]">
                              ·
                            </span>
                            <span className="font-mono tabular-nums text-[#6B7280]">
                              {formatRelativeTime(sig.createdAtMs)}
                            </span>
                          </div>
                          <p className="text-sm text-[#111827]">{sig.message}</p>
                        </div>

                        <div className="shrink-0">
                          {sig.status === 'acknowledged' ? (
                            <span className="text-xs font-medium text-[#15803D]">
                              {sig.type === 'location_request' ? 'Updated' : 'Seen'}
                            </span>
                          ) : sig.senderRole === 'child' ? (
                            <button
                              type="button"
                              onClick={() => void safeAcknowledgeSignal(sig.id)}
                              className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#D1D5DB] text-xs font-medium text-[#111827] hover:bg-[#F3F4F6] cursor-pointer"
                            >
                              Acknowledge
                            </button>
                          ) : (
                            <span className="text-xs font-medium text-[#B45309]">
                              {sig.type === 'location_request'
                                ? 'Fetching…'
                                : sig.type === 'stream_request'
                                ? 'Requested'
                                : 'Ringing…'}
                            </span>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          )}
        </div>

        {/* Right Column: Remote Ring Control & Active Permissions */}
        <aside className="lg:col-span-4 min-w-0 space-y-6">
          {/* Remote Ring Card */}
          <section className="bg-white border border-[#E5E9F0] rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#FEF3C7] text-[#B45309] flex items-center justify-center shrink-0">
                <BellRing className="w-5 h-5" />
              </div>
              <div className="space-y-0.5">
                <h2 className="text-base font-semibold text-[#111827]">Ring Child&rsquo;s Phone</h2>
                <p className="text-xs text-[#4B5563]">
                  Plays a 10-second loud ring on {session.childLabel} (10s gap between rings).
                </p>
              </div>
            </div>

            {!session.allowRing ? (
              <p className="text-xs text-[#6B7280] bg-[#F7F8FA] p-3.5 rounded-xl border border-[#E5E9F0]">
                Remote Ring permission is currently turned off on {session.childLabel}.
              </p>
            ) : (
              <div className="space-y-3">
                <div className="space-y-1">
                  <label htmlFor="ring-message-input" className="block text-xs font-medium text-[#374151]">
                    Alert message shown on child&rsquo;s screen
                  </label>
                  <input
                    id="ring-message-input"
                    type="text"
                    maxLength={160}
                    value={ringMessage}
                    onChange={(e) => setRingMessage(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D1D5DB] text-sm text-[#111827]"
                  />
                </div>

                <button
                  type="button"
                  data-testid="ring-child-btn"
                  disabled={ringSending || Boolean(activeRingSignal) || ringCooldownRemainingSec > 0}
                  onClick={() => void handleRingClick()}
                  className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#0D6E6E] text-white text-sm font-semibold hover:bg-[#0B5A5A] disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <BellRing className="w-4 h-4" />
                  {ringSending
                    ? 'Sending 10s Ring…'
                    : activeRingSignal
                    ? ringCooldownRemainingSec > 0
                      ? `Ringing (10s) · Wait ${ringCooldownRemainingSec}s`
                      : 'Ringing Child (10s)…'
                    : ringCooldownRemainingSec > 0
                    ? `Cooldown · Ring again in ${ringCooldownRemainingSec}s`
                    : `Ring ${session.childLabel}`}
                </button>

                {activeRingSignal && (
                  <p className="text-xs font-medium text-[#B45309]" role="status">
                    Phone is ringing for 10 seconds · Tap &ldquo;I&rsquo;m Here&rdquo; on child phone or wait to auto-stop.
                  </p>
                )}

                {ringFeedback && !activeRingSignal && (
                  <p className="text-xs text-[#15803D]" role="status">
                    {ringFeedback}
                  </p>
                )}
              </div>
            )}
          </section>

          {/* Granted Permissions & Anti-Tamper Transparency Summary */}
          <section className="bg-white border border-[#E5E9F0] rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#0D6E6E]" />
                <h2 className="text-sm font-semibold text-[#111827]">Android Safety Status</h2>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('guard')}
                className="text-xs font-semibold text-[#0D6E6E] hover:underline cursor-pointer"
              >
                PIN Guard
              </button>
            </div>

            <dl className="divide-y divide-[#F1F5F9] text-sm">
              {[
                { label: 'Live GPS Location', granted: session.allowLocation },
                {
                  label: 'App Usage & Limits',
                  granted: session.allowAppUsage,
                  extra: session.allowAppUsage ? `${apps.length} apps` : undefined,
                },
                {
                  label: 'Message Safety (7d Auto-Del)',
                  granted: session.allowMessages,
                  extra:
                    session.allowMessages && flaggedFirstPage.length > 0
                      ? `${flaggedFirstPage.length} flagged`
                      : undefined,
                },
                {
                  label: 'Shared Folders',
                  granted: session.allowFolders,
                  extra: session.allowFolders ? `${folders.length} shared` : undefined,
                },
                {
                  label: 'Phone Contacts',
                  granted: session.allowContacts,
                  extra: session.allowContacts ? `${contacts.length} synced` : undefined,
                },
                { label: 'Remote Phone Ring', granted: session.allowRing },
                {
                  label: 'Anti-Tamper PIN Lock',
                  granted: session.tamperLockEnabled,
                },
              ].map((row) => (
                <div key={row.label} className="py-2.5 flex items-center justify-between gap-2">
                  <dt className="text-[#4B5563] text-xs">{row.label}</dt>
                  <dd
                    className={`text-xs font-semibold ${
                      row.granted ? 'text-[#15803D]' : 'text-[#6B7280]'
                    }`}
                  >
                    {row.granted ? (row.extra ? `On · ${row.extra}` : 'On') : 'Off'}
                  </dd>
                </div>
              ))}
            </dl>

            <div className="pt-3 border-t border-[#E5E9F0] space-y-2">
              <div className="text-[11px] font-medium text-[#0D6E6E]">
                Permanent Session Active · Saved across phone restarts
              </div>
              {notificationSupported && notificationPermission !== 'granted' && (
                <button
                  type="button"
                  onClick={() =>
                    void requestNotificationPermission().then((res) =>
                      showToast(
                        res === 'granted'
                          ? 'Parent safety alert notifications enabled.'
                          : 'Notification permission was blocked by browser settings.',
                        res === 'granted' ? 'success' : 'error'
                      )
                    )
                  }
                  className="w-full min-h-[38px] px-3 py-2 rounded-xl border border-[#0D6E6E]/30 bg-[#F2FAFA] text-xs font-semibold text-[#0D6E6E] hover:bg-[#E6F4F4] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Bell className="w-3.5 h-3.5" />
                  Enable Safety Alert Notifications
                </button>
              )}
            </div>
          </section>
        </aside>
      </div>

      {/* Mobile Bottom Tab Bar (5 core destinations, h-14 = 56px, <= 15% sticky cap) */}
      <nav
        aria-label="Parent mobile navigation"
        className="sm:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-[#E5E9F0] grid grid-cols-5 h-14"
      >
        {[
          { id: 'overview' as const, label: 'Home', icon: MapPin },
          { id: 'live' as const, label: 'Live', icon: Radio },
          { id: 'calls' as const, label: 'Calls', icon: PhoneCall },
          { id: 'apps' as const, label: 'Apps', icon: AppWindow },
          { id: 'messages' as const, label: 'Msgs', icon: MessageSquare },
        ].map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`flex flex-col items-center justify-center gap-0.5 min-h-[44px] ${
                active ? 'text-[#0D6E6E] font-semibold' : 'text-[#6B7280]'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span className="text-[10px]">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* End Supervision Confirmation Dialog */}
      {confirmUnpair && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="parent-unpair-title"
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="max-w-md w-full bg-white rounded-2xl border border-[#E5E9F0] p-6 space-y-5">
            <div className="space-y-2">
              <h2 id="parent-unpair-title" className="text-lg font-bold text-[#111827]">
                End supervision with {session.childLabel}?
              </h2>
              <p className="text-sm text-[#4B5563]">
                This permanently disconnects both devices. You can generate a new 6-digit code
                anytime to pair again.
              </p>
            </div>
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setConfirmUnpair(false)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D1D5DB] text-sm font-medium text-[#374151] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void safeStopSupervision()}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-red-600 text-white text-sm font-semibold hover:bg-red-700 cursor-pointer"
              >
                Yes, End Supervision
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Always-Visible Floating Toast for Parent Commands */}
      {parentToast && (
        <div
          role={parentToast.tone === 'error' ? 'alert' : 'status'}
          className={`fixed bottom-16 sm:bottom-5 left-4 right-4 sm:left-auto sm:right-6 sm:max-w-md z-50 px-4 py-3 rounded-xl shadow-lg border text-sm font-medium flex items-center justify-between gap-3 ${
            parentToast.tone === 'error'
              ? 'bg-red-600 border-red-700 text-white'
              : 'bg-[#0D6E6E] border-[#0B5A5A] text-white'
          }`}
        >
          <span>{parentToast.text}</span>
          <button
            type="button"
            onClick={() => setParentToast(null)}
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

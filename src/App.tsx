import React, { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { LogIn, LogOut, ShieldCheck, Unlink } from 'lucide-react';
import {
  auth,
  completeNativeGoogleCredential,
  signInWithGoogle,
  signOutUser,
} from './lib/firebase';
import {
  acknowledgeSignal,
  addChildContact,
  batchAddCallLogs,
  batchAddChildContacts,
  batchReceiveChildMessages,
  completeChildPairing,
  createPairingSession,
  deleteMonitoredMessage,
  deleteWaitingPairing,
  loadActivePairingsForRole,
  loadSharedFolderFileDataUrl,
  logChildAppUsage,
  lookupWaitingPairing,
  markCallTrusted,
  markMessageReviewed,
  publishChildLocation,
  purgeExpiredMessages,
  receiveChildMessage,
  removeChildContact,
  reportNewChildApp,
  requestChildStopCoolingOff,
  revokeSupervision,
  seedLocalDemoPairing,
  sendSafetySignal,
  subscribeToApps,
  subscribeToCallLogs,
  subscribeToContacts,
  subscribeToFolderFiles,
  subscribeToFolders,
  subscribeToLiveStream,
  subscribeToLocation,
  subscribeToMessages,
  subscribeToNotifications,
  subscribeToPairing,
  subscribeToParentPairings,
  subscribeToRoutePoints,
  subscribeToSignals,
  syncAppNotification,
  toggleChildFolderAccess,
  updateChildPermissions,
  updateParentAppControl,
  updateParentProtectionConfig,
  updateParentSafeZone,
  uploadFolderFiles,
  upsertChildFolder,
} from './lib/syncService';
import { hashGuardianPin } from './utils/appControls';
import {
  mergeParentChildSessions,
  resolveNextActiveChildId,
  type SavedChildSummary,
} from './utils/multiChild';
import type {
  AppNotificationEntry,
  CallLogEntry,
  ChildContact,
  DeviceRole,
  GeneratedCredentials,
  LiveLocation,
  LiveStreamSession,
  MonitoredMessage,
  PairingSession,
  PermissionsState,
  RoutePoint,
  SafeZoneConfig,
  SafetySignal,
  SharedFolder,
  SyncMode,
  TrackedApp,
} from './types';
import { ErrorBoundary } from './components/ErrorBoundary';
import { RoleSelector } from './components/RoleSelector';
import { ParentPairing } from './components/ParentPairing';
import { ChildPairing } from './components/ChildPairing';
import { ParentDashboard } from './components/ParentDashboard';
import { ChildDashboard } from './components/ChildDashboard';
import { ChildSwitcherMenu } from './components/ChildSwitcherMenu';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';
import { ApkAuthBridgeScreen } from './components/ApkAuthBridgeScreen';
import { LogoutGuardModal } from './components/LogoutGuardModal';
import {
  clearLogoutPinGuard,
  readLogoutPinGuard,
  resolveLogoutRequirement,
  saveLogoutPinGuard,
  type LogoutRequirement,
} from './utils/logoutGuard';
import { parsePairingQrPayload, type ParsedQrPairing } from './utils/qrPairing';
import { getFriendlySyncError } from './utils/vcard';
import {
  clearNativeAuthSession,
  consumePendingNativeAuth,
  isNativeAndroidApk,
  syncNativeAuthSession,
} from './lib/nativeAndroidBridge';

const LAST_SESSION_KEY = 'kinguard_permanent_session_v3';
const PARENT_CHILDREN_CACHE_KEY = 'kinguard_parent_children_v1';
const PENDING_QR_KEY = 'kinguard_pending_qr_v1';

interface SavedSessionPointer {
  role: DeviceRole;
  pairingId: string;
  mode: SyncMode;
  savedAtMs?: number;
}

function readCachedParentChildren(): SavedChildSummary[] {
  try {
    const raw = window.localStorage.getItem(PARENT_CHILDREN_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedChildSummary[]) : [];
  } catch {
    return [];
  }
}

function writeCachedParentChildren(items: SavedChildSummary[]): void {
  try {
    window.localStorage.setItem(PARENT_CHILDREN_CACHE_KEY, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

function readPermanentSession(): SavedSessionPointer | null {
  try {
    const raw = window.localStorage.getItem(LAST_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedSessionPointer;
    if (
      parsed &&
      (parsed.role === 'parent' || parsed.role === 'child') &&
      typeof parsed.pairingId === 'string' &&
      parsed.pairingId.length > 0 &&
      (parsed.mode === 'cloud' || parsed.mode === 'local')
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writePermanentSession(ptr: SavedSessionPointer): void {
  try {
    window.localStorage.setItem(LAST_SESSION_KEY, JSON.stringify({ ...ptr, savedAtMs: Date.now() }));
  } catch {
    // ignore storage quota errors
  }
}

function clearPermanentSession(): void {
  try {
    window.localStorage.removeItem(LAST_SESSION_KEY);
  } catch {
    // ignore
  }
}

function KinGuardApp() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  const [role, setRole] = useState<DeviceRole | null>(null);
  const [activePairingId, setActivePairingId] = useState<string | null>(null);
  const [session, setSession] = useState<PairingSession | null>(null);
  const [location, setLocation] = useState<LiveLocation | null>(null);
  const [contacts, setContacts] = useState<ChildContact[]>([]);
  const [signals, setSignals] = useState<SafetySignal[]>([]);
  const [apps, setApps] = useState<TrackedApp[]>([]);
  const [messages, setMessages] = useState<MonitoredMessage[]>([]);
  const [folders, setFolders] = useState<SharedFolder[]>([]);
  const [routePoints, setRoutePoints] = useState<RoutePoint[]>([]);
  const [callLogs, setCallLogs] = useState<CallLogEntry[]>([]);
  const [notifications, setNotifications] = useState<AppNotificationEntry[]>([]);
  const [activeStream, setActiveStream] = useState<LiveStreamSession | null>(null);

  const [parentLabel, setParentLabel] = useState("Mom's Phone");
  const [setupGuardianPin, setSetupGuardianPin] = useState('');
  const [setupPinSaved, setSetupPinSaved] = useState(false);
  const [setupPinSaving, setSetupPinSaving] = useState(false);
  const [credentials, setCredentials] = useState<GeneratedCredentials | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [revokedNotice, setRevokedNotice] = useState<string | null>(null);
  const [pendingQrPayload, setPendingQrPayload] = useState<ParsedQrPairing | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [parentChildren, setParentChildren] = useState<SavedChildSummary[]>(() =>
    readCachedParentChildren()
  );
  const parentChildrenRef = useRef<SavedChildSummary[]>(parentChildren);
  parentChildrenRef.current = parentChildren;
  const [isAddingChild, setIsAddingChild] = useState(false);
  const previousPairingIdRef = useRef<string | null>(null);
  const revokedIdsRef = useRef<Set<string>>(new Set());
  const sessionHydratedRef = useRef(false);
  const [logoutPromptReq, setLogoutPromptReq] = useState<LogoutRequirement | null>(null);

  const syncMode: SyncMode = user ? 'cloud' : 'local';
  const visibleParentChildren = parentChildren.filter((c) => c.mode === syncMode);

  // Listen to Google Maps demo quota events
  useEffect(() => {
    const onQuota = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuota);
  }, []);

  // Auth Readiness Gate (with offline-safe fallback so cold starts & local demo never hang)
  useEffect(() => {
    let settled = false;
    const fallbackTimer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        setAuthReady(true);
      }
    }, 1200);
    const unsub = onAuthStateChanged(auth, (firebaseUser) => {
      settled = true;
      window.clearTimeout(fallbackTimer);
      setUser(firebaseUser);
      setAuthReady(true);
    });
    return () => {
      window.clearTimeout(fallbackTimer);
      unsub();
    };
  }, []);

  const roleRef = useRef<DeviceRole | null>(role);
  roleRef.current = role;
  const parentLabelRef = useRef<string>(parentLabel);
  parentLabelRef.current = parentLabel;

  // Receive Google Sign-In credentials returned from Chrome via kinguard://auth deep link inside KinGuard.apk
  useEffect(() => {
    if (!isNativeAndroidApk()) return;
    let inFlight = false;
    const processPendingAuth = async () => {
      if (inFlight) return;
      const pending = consumePendingNativeAuth();
      if (!pending) return;
      inFlight = true;
      setAuthLoading(true);
      setAuthError(null);
      try {
        await completeNativeGoogleCredential(pending.idToken, pending.accessToken);
        setRevokedNotice(null);
        const currentRole = roleRef.current;
        if (currentRole === 'parent') {
          setPairingBusy(true);
          setPairingError(null);
          try {
            const existing = await loadActivePairingsForRole('cloud', 'parent').catch(() => []);
            const pairedList = existing.filter((s) => s.status === 'paired');
            if (pairedList[0]) {
              setActivePairingId(pairedList[0].id);
              setCredentials(null);
              setIsAddingChild(false);
              writePermanentSession({ role: 'parent', pairingId: pairedList[0].id, mode: 'cloud' });
            } else {
              const created = await createPairingSession('cloud', parentLabelRef.current);
              setCredentials({
                code: created.code,
                password: created.password,
                pairingId: created.pairingId,
                codeHint: created.session.codeHint,
              });
              setActivePairingId(created.pairingId);
            }
          } catch (pairErr) {
            setPairingError(getFriendlySyncError(pairErr));
          } finally {
            setPairingBusy(false);
          }
        } else if (currentRole === 'child') {
          const existing = await loadActivePairingsForRole('cloud', 'child').catch(() => []);
          const pairedChild = existing.find((s) => s.status === 'paired');
          if (pairedChild) {
            setActivePairingId(pairedChild.id);
            writePermanentSession({ role: 'child', pairingId: pairedChild.id, mode: 'cloud' });
          } else {
            setActivePairingId(null);
          }
        }
      } catch (err) {
        setAuthError(
          err instanceof Error
            ? `Native Android Sign-In failed: ${err.message}`
            : 'Unable to complete native Android Google Sign-In. Please try again.'
        );
      } finally {
        setAuthLoading(false);
        inFlight = false;
      }
    };

    void processPendingAuth();
    const onNativeAuth = () => {
      void processPendingAuth();
    };
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'hidden') return;
      void processPendingAuth();
      // If user pressed Back from the Custom Tab without signing in, release loading spinner
      window.setTimeout(() => {
        if (!inFlight) setAuthLoading(false);
      }, 650);
    };
    const onNativeAuthCancelled = () => {
      setAuthLoading(false);
      inFlight = false;
    };
    window.addEventListener('kinguard-native-auth', onNativeAuth);
    window.addEventListener('kinguard-native-auth-cancelled', onNativeAuthCancelled);
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.removeEventListener('kinguard-native-auth', onNativeAuth);
      window.removeEventListener('kinguard-native-auth-cancelled', onNativeAuthCancelled);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, []);

  // Support ?autostart=1, QR deep-links, ?role=..., and permanent localStorage session restore across app closes & phone restarts
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      const demo = seedLocalDemoPairing();
      const targetRole: DeviceRole = params.get('role') === 'child' ? 'child' : 'parent';
      setAuthReady(true);
      setRole(targetRole);
      setActivePairingId(demo.pairingId);
      sessionHydratedRef.current = true;
      return;
    }

    if (!authReady) return;
    let cancelled = false;

    const hydrate = async () => {

      // Check QR code URL parameters first (?role=child&code=...&pass=...&mode=...)
      const parsedFromUrl = parsePairingQrPayload(window.location.search);
      if (parsedFromUrl) {
        setRole('child');
        setPendingQrPayload(parsedFromUrl);
        try {
          window.sessionStorage.setItem(PENDING_QR_KEY, JSON.stringify(parsedFromUrl));
        } catch {
          // ignore
        }
        window.history.replaceState({}, '', window.location.pathname);
        sessionHydratedRef.current = true;
        return;
      }

      // Restore pending QR payload preserved across Google Sign-In redirect/popup
      try {
        const rawPending = window.sessionStorage.getItem(PENDING_QR_KEY);
        if (rawPending) {
          const savedQr = JSON.parse(rawPending) as ParsedQrPairing;
          if (savedQr?.code && savedQr?.password) {
            setRole('child');
            setPendingQrPayload(savedQr);
            sessionHydratedRef.current = true;
            return;
          }
        }
      } catch {
        // ignore
      }

      const urlRole = params.get('role');
      if (urlRole === 'child' || urlRole === 'parent') {
        setRole(urlRole);
        if (urlRole === 'parent') {
          try {
            const created = await createPairingSession(syncMode, parentLabel);
            if (!cancelled) {
              setCredentials({
                code: created.code,
                password: created.password,
                pairingId: created.pairingId,
                codeHint: created.session.codeHint,
              });
              setActivePairingId(created.pairingId);
            }
          } catch {
            // User can click Regenerate
          }
        }
        sessionHydratedRef.current = true;
        return;
      }

      // Restore permanent session from localStorage (survives app close & phone restart!)
      const saved = readPermanentSession();
      if (saved && saved.mode === syncMode) {
        setRole(saved.role);
        setActivePairingId(saved.pairingId);
        sessionHydratedRef.current = true;
        return;
      }

      // Fallback recovery: if user is permanently signed into Firebase Cloud but localStorage was cleared,
      // auto-find their paired Child or Parent session so they don't have to re-pair
      if (syncMode === 'cloud' && !role && !activePairingId) {
        try {
          const [childSessions, parentSessions] = await Promise.all([
            loadActivePairingsForRole('cloud', 'child').catch(() => []),
            loadActivePairingsForRole('cloud', 'parent').catch(() => []),
          ]);
          if (cancelled) return;
          const activeChild = childSessions.find((s) => s.status === 'paired');
          const activeParent = parentSessions.find((s) => s.status === 'paired');
          if (activeParent && (!activeChild || saved?.role === 'parent')) {
            setRole('parent');
            setActivePairingId(activeParent.id);
          } else if (activeChild) {
            setRole('child');
            setActivePairingId(activeChild.id);
          }
        } catch {
          // Let user choose role manually
        }
      }

      sessionHydratedRef.current = true;
    };

    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [authReady, syncMode]);

  // Save permanent session pointer ONLY for real active sessions (never overwrite with temporary waiting/add-child IDs)
  useEffect(() => {
    if (!sessionHydratedRef.current) return;
    if (isAddingChild) return;
    if (role && activePairingId && (!session || session.status === 'paired')) {
      writePermanentSession({ role, pairingId: activePairingId, mode: syncMode });
    }
  }, [role, activePairingId, syncMode, isAddingChild, session]);

  // Real-time multi-child subscription for Parent Mode (keeps every paired child saved & switchable)
  useEffect(() => {
    if (!authReady || role !== 'parent') return;
    return subscribeToParentPairings(syncMode, (livePaired) => {
      setParentChildren((prev) => {
        const merged = mergeParentChildSessions(
          livePaired,
          prev,
          syncMode,
          revokedIdsRef.current
        );
        const otherModeItems = prev.filter((c) => c.mode !== syncMode);
        const combined = [...otherModeItems, ...merged];
        writeCachedParentChildren(combined);
        return combined;
      });
    });
  }, [authReady, role, syncMode]);

  // Keep active paired child synced into cache and exit Add-Child screen automatically once the NEW child approves
  useEffect(() => {
    if (role !== 'parent' || !session || session.status !== 'paired') return;
    if (isAddingChild && credentials?.pairingId && session.id === credentials.pairingId) {
      setIsAddingChild(false);
      setCredentials(null);
      previousPairingIdRef.current = null;
    }
    setParentChildren((prev) => {
      const merged = mergeParentChildSessions(
        [session],
        prev,
        syncMode,
        revokedIdsRef.current
      );
      const otherModeItems = prev.filter((c) => c.mode !== syncMode);
      const combined = [...otherModeItems, ...merged];
      writeCachedParentChildren(combined);
      return combined;
    });
  }, [role, session, syncMode, isAddingChild, credentials?.pairingId]);

  // Subscribe to root pairing session
  useEffect(() => {
    if (!authReady || !activePairingId) {
      setSession(null);
      return;
    }
    const unsub = subscribeToPairing(
      syncMode,
      activePairingId,
      (nextSession) => {
        setSyncNotice(null);
        if (!nextSession) {
          setSession(null);
          return;
        }
        if (nextSession.status === 'revoked') {
          revokedIdsRef.current.add(nextSession.id);
          const currentChildren = parentChildrenRef.current;
          const remainingForMode = currentChildren.filter(
            (c) => c.mode === syncMode && c.id !== nextSession.id
          );
          const updatedCache = currentChildren.filter((c) => c.id !== nextSession.id);
          setParentChildren(updatedCache);
          writeCachedParentChildren(updatedCache);

          const fallbackChildId =
            role === 'parent'
              ? resolveNextActiveChildId(remainingForMode, null, nextSession.id)
              : null;

          if (role === 'parent' && fallbackChildId) {
            setActivePairingId(fallbackChildId);
            setCredentials(null);
            setIsAddingChild(false);
            writePermanentSession({
              role: 'parent',
              pairingId: fallbackChildId,
              mode: syncMode,
            });
            setSyncNotice(
              `Supervision stopped for ${nextSession.childLabel || 'child device'}. Switched to your next connected child.`
            );
            return;
          }

          setRevokedNotice(
            role === 'parent'
              ? `Supervision was stopped for ${nextSession.childLabel || 'the child device'}. All live location, app, message, folder, and remote ring permissions have been revoked.`
              : 'Supervision has been stopped. All monitoring and remote ring permissions are now turned off.'
          );
          clearPermanentSession();
          clearNativeAuthSession();
          clearLogoutPinGuard();
          setSession(null);
          setActivePairingId(null);
          setCredentials(null);
          return;
        }
        if (nextSession.status === 'paired') {
          saveLogoutPinGuard(
            nextSession.id,
            Boolean(nextSession.tamperLockEnabled),
            nextSession.guardianPinHash
          );
        }
        setSession(nextSession);
      },
      () => {
        setSyncNotice('Reconnecting to cloud sync… Your permanent session is saved locally.');
      }
    );
    return unsub;
  }, [authReady, activePairingId, syncMode, role]);

  // Subscribe to subcollections ONLY when paired and permitted
  const isPaired = session?.status === 'paired';
  const canReadLocation =
    Boolean(isPaired) && (role === 'child' || Boolean(session?.allowLocation));
  const canReadContacts =
    Boolean(isPaired) && (role === 'child' || Boolean(session?.allowContacts));
  const canReadApps =
    Boolean(isPaired) && (role === 'child' || Boolean(session?.allowAppUsage));
  const canReadMessages =
    Boolean(isPaired) && (role === 'child' || Boolean(session?.allowMessages));
  const canReadFolders =
    Boolean(isPaired) && (role === 'child' || Boolean(session?.allowFolders));

  useEffect(() => {
    if (!authReady || !activePairingId || !canReadLocation) {
      setLocation(null);
      return;
    }
    return subscribeToLocation(syncMode, activePairingId, setLocation);
  }, [authReady, activePairingId, syncMode, canReadLocation]);

  useEffect(() => {
    if (!authReady || !activePairingId || !canReadContacts) {
      setContacts([]);
      return;
    }
    return subscribeToContacts(syncMode, activePairingId, setContacts);
  }, [authReady, activePairingId, syncMode, canReadContacts]);

  useEffect(() => {
    if (!authReady || !activePairingId || !isPaired) {
      setSignals([]);
      return;
    }
    return subscribeToSignals(syncMode, activePairingId, setSignals);
  }, [authReady, activePairingId, syncMode, isPaired]);

  useEffect(() => {
    if (!authReady || !activePairingId || !canReadApps) {
      setApps([]);
      return;
    }
    return subscribeToApps(syncMode, activePairingId, setApps);
  }, [authReady, activePairingId, syncMode, canReadApps]);

  useEffect(() => {
    if (!authReady || !activePairingId || !canReadMessages) {
      setMessages([]);
      return;
    }
    return subscribeToMessages(syncMode, activePairingId, setMessages);
  }, [authReady, activePairingId, syncMode, canReadMessages]);

  useEffect(() => {
    if (!authReady || !activePairingId || !canReadFolders || !role) {
      setFolders([]);
      return;
    }
    return subscribeToFolders(syncMode, activePairingId, role, setFolders);
  }, [authReady, activePairingId, syncMode, canReadFolders, role]);

  useEffect(() => {
    if (!authReady || !activePairingId || !canReadLocation) {
      setRoutePoints([]);
      return;
    }
    return subscribeToRoutePoints(syncMode, activePairingId, setRoutePoints);
  }, [authReady, activePairingId, syncMode, canReadLocation]);

  useEffect(() => {
    if (!authReady || !activePairingId || !canReadContacts) {
      setCallLogs([]);
      return;
    }
    return subscribeToCallLogs(syncMode, activePairingId, setCallLogs);
  }, [authReady, activePairingId, syncMode, canReadContacts]);

  useEffect(() => {
    if (!authReady || !activePairingId || !canReadMessages) {
      setNotifications([]);
      return;
    }
    return subscribeToNotifications(syncMode, activePairingId, setNotifications);
  }, [authReady, activePairingId, syncMode, canReadMessages]);

  useEffect(() => {
    if (!authReady || !activePairingId || !isPaired) {
      setActiveStream(null);
      return;
    }
    return subscribeToLiveStream(syncMode, activePairingId, setActiveStream);
  }, [authReady, activePairingId, syncMode, isPaired]);

  // Keep Native Android 24/7 Kotlin Foreground Service synced with Firebase tokens, policies & known contacts
  useEffect(() => {
    if (!isNativeAndroidApk()) return;
    if (role !== 'child' || syncMode !== 'cloud' || !user || !session || session.status !== 'paired') {
      return;
    }
    let cancelled = false;
    const pushSessionToNative = async () => {
      try {
        const idToken = await user.getIdToken();
        if (cancelled) return;
        const blockedPackages = apps
          .filter((a) => a.isHidden || (a.dailyLimitMinutes > 0 && a.minutesUsedToday >= a.dailyLimitMinutes))
          .map((a) => a.packageName);
        const knownPhoneDigits = contacts.map((c) => c.phone).filter(Boolean);

        syncNativeAuthSession({
          pairingId: session.id,
          childUid: user.uid,
          parentLabel: session.parentLabel,
          childLabel: session.childLabel,
          idToken,
          refreshToken: user.refreshToken || '',
          allowLocation: session.allowLocation,
          allowRing: session.allowRing,
          allowContacts: session.allowContacts,
          allowMessages: session.allowMessages,
          allowAppUsage: session.allowAppUsage,
          tamperLockEnabled: session.tamperLockEnabled,
          uninstallLockRequired: Boolean(session.uninstallLockRequired),
          guardianPinHash: session.guardianPinHash,
          instantLockUntilMs: session.instantLockUntilMs ?? 0,
          bedtimeStart: session.bedtimeStart ?? '',
          bedtimeEnd: session.bedtimeEnd ?? '',
          dailyScreenLimitMinutes: session.dailyScreenLimitMinutes ?? 0,
          blockedPackages,
          knownPhoneDigits,
        });
      } catch {
        // Ignore transient token fetch errors; Kotlin service retries using stored refreshToken
      }
    };
    void pushSessionToNative();
    return () => {
      cancelled = true;
    };
  }, [role, syncMode, user, session, apps, contacts]);

  const startParentPairing = useCallback(
    async (labelOverride?: string) => {
      setPairingBusy(true);
      setPairingError(null);
      try {
        if (credentials?.pairingId && session?.status === 'waiting') {
          await deleteWaitingPairing(syncMode, credentials.pairingId).catch(() => {});
        }
        const created = await createPairingSession(
          syncMode,
          labelOverride ?? parentLabel,
          setupGuardianPin.length >= 4 ? setupGuardianPin : undefined
        );
        setCredentials({
          code: created.code,
          password: created.password,
          pairingId: created.pairingId,
          codeHint: created.session.codeHint,
        });
        setSetupPinSaved(Boolean(created.session.tamperLockEnabled));
        setActivePairingId(created.pairingId);
      } catch (err) {
        setPairingError(getFriendlySyncError(err));
      } finally {
        setPairingBusy(false);
      }
    },
    [credentials, session?.status, syncMode, parentLabel, setupGuardianPin]
  );

  const handleSaveSetupPin = useCallback(async () => {
    if (!credentials?.pairingId || setupGuardianPin.length < 4) return;
    setSetupPinSaving(true);
    setPairingError(null);
    try {
      const pinHash = hashGuardianPin(setupGuardianPin, credentials.pairingId);
      await updateParentProtectionConfig(syncMode, credentials.pairingId, {
        tamperLockEnabled: true,
        guardianPinHash: pinHash,
      });
      setSetupPinSaved(true);
    } catch (err) {
      setPairingError(getFriendlySyncError(err));
    } finally {
      setSetupPinSaving(false);
    }
  }, [credentials?.pairingId, setupGuardianPin, syncMode]);

  const handleSelectRole = async (selected: DeviceRole) => {
    setRevokedNotice(null);
    setPairingError(null);
    setRole(selected);

    if (selected === 'parent') {
      try {
        const existing = await loadActivePairingsForRole(syncMode, 'parent');
        const paired = existing.find((s) => s.status === 'paired');
        if (paired) {
          setActivePairingId(paired.id);
          return;
        }
      } catch {
        // Proceed to create a fresh pairing code
      }
      await startParentPairing();
    } else {
      if (syncMode === 'cloud') {
        try {
          const existing = await loadActivePairingsForRole(syncMode, 'child');
          const paired = existing.find((s) => s.status === 'paired');
          if (paired) {
            setActivePairingId(paired.id);
            return;
          }
        } catch {
          // Proceed to pairing screen
        }
      }
      setActivePairingId(null);
    }
  };

  const handleSignIn = async (pendingCredentials?: ParsedQrPairing) => {
    setAuthLoading(true);
    setAuthError(null);
    const currentRole = role;
    if (pendingCredentials) {
      setPendingQrPayload(pendingCredentials);
      try {
        window.sessionStorage.setItem(PENDING_QR_KEY, JSON.stringify(pendingCredentials));
      } catch {
        // ignore
      }
    }
    try {
      const result = await signInWithGoogle();
      if (!result) {
        // Redirect flow started on mobile browser
        return;
      }
      setActivePairingId(null);
      setCredentials(null);
      setRevokedNotice(null);
      if (currentRole === 'parent') {
        const existing = await loadActivePairingsForRole('cloud', 'parent').catch(() => []);
        const pairedList = existing.filter((s) => s.status === 'paired');
        const alreadyPaired = pairedList[0];
        if (alreadyPaired) {
          setParentChildren((prev) => {
            const merged = mergeParentChildSessions(pairedList, prev, 'cloud', revokedIdsRef.current);
            const otherMode = prev.filter((c) => c.mode !== 'cloud');
            const combined = [...otherMode, ...merged];
            writeCachedParentChildren(combined);
            return combined;
          });
          setIsAddingChild(false);
          setRole('parent');
          setActivePairingId(alreadyPaired.id);
          writePermanentSession({ role: 'parent', pairingId: alreadyPaired.id, mode: 'cloud' });
        } else {
          const created = await createPairingSession('cloud', parentLabel);
          setCredentials({
            code: created.code,
            password: created.password,
            pairingId: created.pairingId,
            codeHint: created.session.codeHint,
          });
          setActivePairingId(created.pairingId);
        }
      } else if (currentRole === 'child') {
        setRole('child');
        if (!pendingCredentials) {
          const existing = await loadActivePairingsForRole('cloud', 'child').catch(() => []);
          const alreadyPaired = existing.find((s) => s.status === 'paired');
          if (alreadyPaired) {
            setActivePairingId(alreadyPaired.id);
            writePermanentSession({ role: 'child', pairingId: alreadyPaired.id, mode: 'cloud' });
          }
        }
      } else {
        setRole(null);
      }
    } catch (err) {
      const code = (err as { code?: string })?.code ?? '';
      if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
        setAuthError(
          err instanceof Error
            ? `Google Sign-In failed: ${err.message}`
            : 'Unable to sign in with Google right now. Please try again.'
        );
      }
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSwitchChild = useCallback(
    (targetPairingId: string) => {
      if (isAddingChild && credentials?.pairingId && session?.status === 'waiting') {
        void deleteWaitingPairing(syncMode, credentials.pairingId).catch(() => {});
      }
      setIsAddingChild(false);
      setCredentials(null);
      setPairingError(null);
      setRevokedNotice(null);
      setSyncNotice(null);
      setRole('parent');
      setActivePairingId(targetPairingId);
      writePermanentSession({ role: 'parent', pairingId: targetPairingId, mode: syncMode });
    },
    [isAddingChild, credentials?.pairingId, session?.status, syncMode]
  );

  const handleAddAnotherChild = useCallback(async () => {
    if (session?.status === 'paired' && activePairingId) {
      previousPairingIdRef.current = activePairingId;
    } else if (visibleParentChildren.length > 0 && !previousPairingIdRef.current) {
      previousPairingIdRef.current = visibleParentChildren[0].id;
    }
    setRole('parent');
    setRevokedNotice(null);
    setPairingError(null);
    setSyncNotice(null);
    setSetupPinSaved(false);
    setIsAddingChild(true);
    await startParentPairing();
  }, [session?.status, activePairingId, visibleParentChildren, startParentPairing]);

  const handleCancelAddChild = useCallback(() => {
    if (credentials?.pairingId && session?.status === 'waiting') {
      void deleteWaitingPairing(syncMode, credentials.pairingId).catch(() => {});
    }
    const returnId = previousPairingIdRef.current ?? visibleParentChildren[0]?.id ?? null;
    setIsAddingChild(false);
    setCredentials(null);
    setPairingError(null);
    if (returnId) {
      setActivePairingId(returnId);
      writePermanentSession({ role: 'parent', pairingId: returnId, mode: syncMode });
    }
  }, [credentials?.pairingId, session?.status, syncMode, visibleParentChildren]);

  const handleSignOut = async () => {
    clearPermanentSession();
    clearNativeAuthSession();
    clearLogoutPinGuard();
    await signOutUser();
    setRole(null);
    setActivePairingId(null);
    setCredentials(null);
    setSession(null);
    setIsAddingChild(false);
  };

  const handleOpenDemo = (targetRole: DeviceRole) => {
    const demo = seedLocalDemoPairing();
    setRevokedNotice(null);
    setIsAddingChild(false);
    setRole(targetRole);
    setActivePairingId(demo.pairingId);
    writePermanentSession({ role: targetRole, pairingId: demo.pairingId, mode: 'local' });
  };

  const handleBackToRoleSelect = () => {
    // Keep any active waiting pairing session intact so a child device can still pair with the displayed code/QR
    clearPermanentSession();
    setIsAddingChild(false);
    setRole(null);
    setActivePairingId(null);
    setCredentials(null);
    setPairingError(null);
    setRevokedNotice(null);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F8FA] text-[#111827]">
      {/* Google Maps Demo Quota Banner (Tier 2 — compact sticky top bar) */}
      {mapsQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {/* Clean 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-[#E5E9F0]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-14 sm:h-16 flex items-center justify-between gap-4 sm:gap-8">
          <button
            type="button"
            onClick={handleBackToRoleSelect}
            className="text-lg font-bold tracking-tight text-[#111827] hover:text-[#0D6E6E] transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-2 cursor-pointer"
          >
            <ShieldCheck className="w-5 h-5 text-[#0D6E6E]" />
            <span>KinGuard</span>
          </button>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-[#4B5563]"
          >
            <button
              type="button"
              onClick={() => void handleSelectRole('parent')}
              className={`hover:text-[#111827] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                role === 'parent' ? 'text-[#0D6E6E] font-semibold' : ''
              }`}
            >
              Parent Mode
            </button>
            <button
              type="button"
              onClick={() => void handleSelectRole('child')}
              className={`hover:text-[#111827] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                role === 'child' ? 'text-[#0D6E6E] font-semibold' : ''
              }`}
            >
              Child Mode
            </button>
            <button
              type="button"
              onClick={() => handleOpenDemo('parent')}
              className="hover:text-[#111827] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Live Demo
            </button>
          </nav>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <div className={role === 'parent' && visibleParentChildren.length > 0 ? 'hidden sm:block' : ''}>
              <PWAInstallButton />
            </div>
            {role === 'parent' && visibleParentChildren.length > 0 && (
              <ChildSwitcherMenu
                childrenList={visibleParentChildren}
                activeChildId={activePairingId}
                isAddingChild={isAddingChild}
                parentEmail={user?.email ?? null}
                onSelectChild={handleSwitchChild}
                onAddAnotherChild={() => void handleAddAnotherChild()}
              />
            )}
            {user ? (
              <button
                type="button"
                aria-label="Sign out"
                onClick={() => setLogoutPromptReq(resolveLogoutRequirement(session, readLogoutPinGuard()))}
                className="min-h-[38px] sm:min-h-[40px] px-3 sm:px-4 py-2 rounded-xl border border-[#D1D5DB] bg-white text-xs font-medium text-[#111827] hover:bg-[#F3F4F6] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={authLoading}
                onClick={() => void handleSignIn()}
                aria-label="Sign in for Cloud Sync"
                className="min-h-[38px] sm:min-h-[40px] px-3 sm:px-4 py-2 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] disabled:opacity-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span className="sm:hidden">{authLoading ? 'Signing in…' : 'Sync'}</span>
                <span className="hidden sm:inline">
                  {authLoading ? 'Signing in…' : 'Sign in for Cloud Sync'}
                </span>
              </button>
            )}
          </div>
        </div>
      </header>

      {authError && (
        <div
          role="alert"
          className="bg-red-50 border-b border-red-200 text-red-800 px-4 py-2.5 text-xs sm:text-sm flex items-center justify-center gap-3"
        >
          <span>{authError}</span>
          <button
            type="button"
            onClick={() => setAuthError(null)}
            className="underline font-semibold hover:text-red-950 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {syncNotice && (
        <div
          role="status"
          className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2 text-xs text-center"
        >
          {syncNotice}
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1">
        {revokedNotice && (
          <div className="max-w-xl mx-auto px-4 pt-10">
            <div className="bg-white border border-[#E5E9F0] rounded-2xl p-6 sm:p-8 text-center space-y-5">
              <div className="w-12 h-12 rounded-xl bg-[#F3F4F6] text-[#374151] mx-auto flex items-center justify-center">
                <Unlink className="w-6 h-6" />
              </div>
              <div className="space-y-2">
                <h1 className="text-xl font-bold text-[#111827]">Supervision Ended</h1>
                <p className="text-sm text-[#4B5563] leading-relaxed">{revokedNotice}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setRevokedNotice(null);
                  setRole(null);
                }}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#0D6E6E] text-white text-sm font-semibold hover:bg-[#0B5A5A] transition-colors cursor-pointer"
              >
                Return to Role Selection
              </button>
            </div>
          </div>
        )}

        {!revokedNotice && !role && (
          <RoleSelector
            syncMode={syncMode}
            userEmail={user?.email ?? null}
            onSelectRole={(r) => void handleSelectRole(r)}
            onSignIn={() => void handleSignIn()}
            onOpenDemo={handleOpenDemo}
            authLoading={authLoading}
          />
        )}

        {!revokedNotice &&
          role === 'parent' &&
          (isAddingChild || !session || session.status === 'waiting') && (
            <ParentPairing
              syncMode={syncMode}
              credentials={credentials}
              parentLabel={parentLabel}
              onParentLabelChange={setParentLabel}
              setupPin={setupGuardianPin}
              onSetupPinChange={(val) => {
                setSetupGuardianPin(val);
                setSetupPinSaved(false);
              }}
              pinSaved={setupPinSaved || Boolean(session?.tamperLockEnabled)}
              pinSaving={setupPinSaving}
              onSaveSetupPin={handleSaveSetupPin}
              onRegenerate={() => void startParentPairing()}
              onBack={isAddingChild ? handleCancelAddChild : handleBackToRoleSelect}
              onSignIn={() => void handleSignIn()}
              authLoading={authLoading}
              onSwitchToChildLocal={() => {
                setIsAddingChild(false);
                setRole('child');
                setActivePairingId(null);
              }}
              busy={pairingBusy}
              error={pairingError}
              addingAnotherChild={isAddingChild}
              existingChildCount={visibleParentChildren.length}
            />
          )}

        {!revokedNotice && role === 'child' && (!session || session.status !== 'paired') && (
          <ChildPairing
            syncMode={syncMode}
            onSignIn={(pending) => void handleSignIn(pending)}
            authLoading={authLoading}
            initialQrPayload={pendingQrPayload}
            onConsumeInitialQr={() => {
              setPendingQrPayload(null);
              try {
                window.sessionStorage.removeItem(PENDING_QR_KEY);
              } catch {
                // ignore
              }
            }}
            onVerifyCredentials={(code, pass) => lookupWaitingPairing(syncMode, code, pass)}
            onCompletePairing={async (matched, childName, perms) => {
              const paired = await completeChildPairing(syncMode, matched.id, childName, perms, -1);
              setPendingQrPayload(null);
              try {
                window.sessionStorage.removeItem(PENDING_QR_KEY);
              } catch {
                // ignore
              }
              setActivePairingId(paired.id);
              setSession(paired);
            }}
            onBack={handleBackToRoleSelect}
          />
        )}

        {!revokedNotice && role === 'parent' && !isAddingChild && session?.status === 'paired' && (
          <ParentDashboard
            syncMode={syncMode}
            session={session}
            location={location}
            routePoints={routePoints}
            contacts={contacts}
            callLogs={callLogs}
            signals={signals}
            apps={apps}
            messages={messages}
            notifications={notifications}
            folders={folders}
            activeStream={activeStream}
            quotaExceeded={mapsQuotaExceeded}
            onRingChild={async (msg) => {
              await sendSafetySignal(syncMode, session.id, {
                type: 'ring',
                senderRole: 'parent',
                message: msg,
              });
            }}
            onFetchInstantLocation={async () => {
              await sendSafetySignal(syncMode, session.id, {
                type: 'location_request',
                senderRole: 'parent',
                message: 'Parent requested your instant live GPS location right now',
              });
            }}
            onAcknowledgeSignal={async (sigId) => {
              await acknowledgeSignal(syncMode, session.id, sigId);
            }}
            onSaveSafeZone={async (zone: SafeZoneConfig) => {
              await updateParentSafeZone(syncMode, session.id, zone);
            }}
            onUpdateAppControl={async (appId, updates) => {
              await updateParentAppControl(syncMode, session.id, appId, updates);
            }}
            onUpdateProtection={async (config) => {
              await updateParentProtectionConfig(syncMode, session.id, config);
            }}
            onMarkMessageReviewed={async (msgId) => {
              await markMessageReviewed(syncMode, session.id, msgId);
            }}
            onDeleteMessage={async (msgId) => {
              await deleteMonitoredMessage(syncMode, session.id, msgId);
            }}
            onPurgeExpiredMessages={async (ids) => {
              await purgeExpiredMessages(syncMode, session.id, ids);
            }}
            onMarkCallTrusted={async (callId) => {
              await markCallTrusted(syncMode, session.id, callId);
            }}
            onRequestCallSync={async () => {
              await sendSafetySignal(syncMode, session.id, {
                type: 'calls_sync_request',
                senderRole: 'parent',
                message: 'Parent requested latest Android call log sync',
              });
            }}
            subscribeFolderFiles={(folderId, cb) =>
              subscribeToFolderFiles(syncMode, session.id, folderId, cb)
            }
            loadFolderFileContent={(folderId, file) =>
              loadSharedFolderFileDataUrl(syncMode, session.id, folderId, file)
            }
            onStopSupervision={async () => {
              await revokeSupervision(syncMode, session.id);
            }}
            onSwitchToChildLocal={
              syncMode === 'local'
                ? () => {
                    setRole('child');
                  }
                : undefined
            }
          />
        )}

        {!revokedNotice && role === 'child' && session?.status === 'paired' && (
          <ChildDashboard
            syncMode={syncMode}
            session={session}
            location={location}
            contacts={contacts}
            signals={signals}
            apps={apps}
            folders={folders}
            callLogs={callLogs}
            activeStream={activeStream}
            onUpdatePermissions={async (perms, bat) => {
              await updateChildPermissions(syncMode, session.id, perms, bat);
            }}
            onPublishLocation={async (coords) => {
              await publishChildLocation(syncMode, session.id, coords);
            }}
            onAddContact={async (input) => {
              await addChildContact(syncMode, session.id, input);
            }}
            onBatchAddContacts={async (items, onProgress) =>
              batchAddChildContacts(syncMode, session.id, items, onProgress)
            }
            onRemoveContact={async (cid) => {
              await removeChildContact(syncMode, session.id, cid);
            }}
            onSendSignal={async (type, message) => {
              await sendSafetySignal(syncMode, session.id, {
                type,
                senderRole: 'child',
                message,
              });
            }}
            onAcknowledgeSignal={async (sigId) => {
              await acknowledgeSignal(syncMode, session.id, sigId);
            }}
            onReportNewApp={async (input) => {
              await reportNewChildApp(syncMode, session.id, input);
            }}
            onLogAppUsage={async (appId, nextMinutes) => {
              await logChildAppUsage(syncMode, session.id, appId, nextMinutes);
            }}
            onReceiveMessage={async (input) => {
              await receiveChildMessage(syncMode, session.id, input);
            }}
            onBatchReceiveMessages={async (items, onProgress) =>
              batchReceiveChildMessages(syncMode, session.id, items, onProgress)
            }
            onBatchAddCallLogs={async (records) =>
              batchAddCallLogs(syncMode, session.id, records, contacts)
            }
            onSyncNotification={async (input) => {
              await syncAppNotification(syncMode, session.id, input);
            }}
            onUnlockInstantLockLocal={
              syncMode === 'local'
                ? async () => {
                    await updateParentProtectionConfig('local', session.id, {
                      instantLockUntilMs: 0,
                    });
                  }
                : undefined
            }
            onToggleFolder={async (folderId, isShared) => {
              await toggleChildFolderAccess(syncMode, session.id, folderId, isShared);
            }}
            onAddFolder={async (input, fileEntries, onProgress) => {
              const created = await upsertChildFolder(syncMode, session.id, input);
              if (fileEntries && fileEntries.length > 0) {
                await uploadFolderFiles(syncMode, session.id, created.id, fileEntries, onProgress);
              }
            }}
            onRequestStopCoolingOff={async () => {
              await requestChildStopCoolingOff(syncMode, session.id);
            }}
            onStopSupervision={async () => {
              await revokeSupervision(syncMode, session.id);
            }}
            onSwitchToParentLocal={
              syncMode === 'local'
                ? () => {
                    setRole('parent');
                  }
                : undefined
            }
          />
        )}
      </div>

      {/* Quiet, Honest Footer */}
      <footer className="border-t border-[#E5E9F0] bg-white mt-auto">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-[#6B7280]">
          <span>KinGuard · Free Android-first child safety built on Play Protect transparency.</span>
          <span>
            Maps powered by Google Maps · Subject to{' '}
            <a
              href="https://maps.google.com/help/terms_maps/?utm_campaign=gmp_mcp_codeassist_v1_aistudio"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-[#111827]"
            >
              Google Maps Terms
            </a>
            .
          </span>
        </div>
      </footer>
      {logoutPromptReq && (
        <LogoutGuardModal
          requirement={logoutPromptReq}
          onWrongPinAttempt={async () => {
            if (role === 'child' && session?.status === 'paired') {
              await sendSafetySignal(syncMode, session.id, {
                type: 'tamper',
                senderRole: 'child',
                message: `Failed Guardian PIN attempt while trying to sign out on ${session.childLabel}.`,
              }).catch(() => {});
            }
          }}
          onConfirmLogout={async () => {
            setLogoutPromptReq(null);
            await handleSignOut();
          }}
          onClose={() => setLogoutPromptReq(null)}
        />
      )}
      <OfflineIndicator />
    </div>
  );
}

export default function App() {
  const isApkAuthBridge =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('apkAuth') === '1';

  return (
    <ErrorBoundary>
      {isApkAuthBridge ? <ApkAuthBridgeScreen /> : <KinGuardApp />}
    </ErrorBoundary>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';

interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
}

function getWakeLockApi(): { request: (type: 'screen') => Promise<WakeLockSentinelLike> } | null {
  if (typeof navigator === 'undefined') return null;
  const candidate = (navigator as unknown as { wakeLock?: { request?: unknown } }).wakeLock;
  if (candidate && typeof candidate.request === 'function') {
    return candidate as { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
  }
  return null;
}

export function useBackgroundReadiness(onResume?: () => void) {
  const [notificationSupported] = useState<boolean>(
    () => typeof window !== 'undefined' && 'Notification' in window
  );
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return Notification.permission;
    }
    return 'denied';
  });

  const [wakeLockSupported] = useState<boolean>(() => Boolean(getWakeLockApi()));
  const [wakeLockActive, setWakeLockActive] = useState(false);

  const wakeLockEnabledRef = useRef(false);
  const sentinelRef = useRef<WakeLockSentinelLike | null>(null);
  const onResumeRef = useRef(onResume);
  onResumeRef.current = onResume;

  const acquireWakeLock = useCallback(async () => {
    const wakeLock = getWakeLockApi();
    if (!wakeLock) return false;
    try {
      const sentinel = await wakeLock.request('screen');
      sentinelRef.current = sentinel;
      setWakeLockActive(true);
      sentinel.addEventListener?.('release', () => {
        setWakeLockActive(false);
      });
      return true;
    } catch {
      setWakeLockActive(false);
      return false;
    }
  }, []);

  const releaseWakeLock = useCallback(async () => {
    try {
      if (sentinelRef.current && !sentinelRef.current.released) {
        await sentinelRef.current.release();
      }
    } catch {
      // ignore
    } finally {
      sentinelRef.current = null;
      setWakeLockActive(false);
    }
  }, []);

  const toggleWakeLock = useCallback(async (): Promise<boolean> => {
    if (wakeLockEnabledRef.current || wakeLockActive) {
      wakeLockEnabledRef.current = false;
      await releaseWakeLock();
      return false;
    }
    wakeLockEnabledRef.current = true;
    const ok = await acquireWakeLock();
    if (!ok) wakeLockEnabledRef.current = false;
    return ok;
  }, [acquireWakeLock, releaseWakeLock, wakeLockActive]);

  const requestNotificationPermission = useCallback(async (): Promise<NotificationPermission> => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'denied';
    try {
      const result = await Notification.requestPermission();
      setNotificationPermission(result);
      return result;
    } catch {
      return 'denied';
    }
  }, []);

  const sendLocalNotification = useCallback((title: string, body: string, tag?: string) => {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([180, 90, 180]);
      }
    } catch {
      // ignore vibrate restrictions
    }

    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;

    try {
      // Prefer Service Worker registration notification on Android PWA when available
      if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
        void navigator.serviceWorker.ready
          .then((reg) => {
            if (typeof reg.showNotification === 'function') {
              return reg.showNotification(title, {
                body,
                tag,
                icon: '/pwa-192x192.png',
                badge: '/pwa-192x192.png',
              });
            }
            new Notification(title, { body, tag, icon: '/pwa-192x192.png' });
            return undefined;
          })
          .catch(() => {
            try {
              new Notification(title, { body, tag, icon: '/pwa-192x192.png' });
            } catch {
              // ignore
            }
          });
      } else {
        new Notification(title, { body, tag, icon: '/pwa-192x192.png' });
      }
    } catch {
      // ignore browser notification restrictions
    }
  }, []);

  // Re-sync automatically when returning from background or regaining internet
  useEffect(() => {
    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        onResumeRef.current?.();
        if (wakeLockEnabledRef.current && (!sentinelRef.current || sentinelRef.current.released)) {
          void acquireWakeLock();
        }
      }
    };

    const handleOnline = () => {
      onResumeRef.current?.();
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('online', handleOnline);

    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('online', handleOnline);
      void releaseWakeLock();
    };
  }, [acquireWakeLock, releaseWakeLock]);

  return {
    notificationSupported,
    notificationPermission,
    requestNotificationPermission,
    sendLocalNotification,
    wakeLockSupported,
    wakeLockActive,
    toggleWakeLock,
  };
}

import type { PushAlertPrefs, SignalType } from '../types';

const PUSH_PREFS_KEY = 'kinguard_push_alert_prefs_v1';

export const DEFAULT_PUSH_ALERT_PREFS: PushAlertPrefs = {
  enabled: true,
  soundEnabled: true,
  sos: true,
  safetyMessages: true,
  unknownCallers: true,
  newApps: true,
  tamper: true,
  checkIn: false,
};

export function loadPushAlertPrefs(): PushAlertPrefs {
  if (typeof window === 'undefined') return { ...DEFAULT_PUSH_ALERT_PREFS };
  try {
    const raw = window.localStorage.getItem(PUSH_PREFS_KEY);
    if (!raw) return { ...DEFAULT_PUSH_ALERT_PREFS };
    const parsed = JSON.parse(raw) as Partial<PushAlertPrefs>;
    return { ...DEFAULT_PUSH_ALERT_PREFS, ...parsed };
  } catch {
    return { ...DEFAULT_PUSH_ALERT_PREFS };
  }
}

export function savePushAlertPrefs(prefs: PushAlertPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PUSH_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

export function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function requestParentPushPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  if (Notification.permission === 'granted') return 'granted';
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function shouldNotifyForSignal(type: SignalType, prefs: PushAlertPrefs): boolean {
  if (!prefs.enabled) return false;
  switch (type) {
    case 'sos':
      return prefs.sos;
    case 'safety_message':
      return prefs.safetyMessages;
    case 'unknown_caller':
      return prefs.unknownCallers;
    case 'app_installed':
      return prefs.newApps;
    case 'tamper':
      return prefs.tamper;
    case 'checkin':
      return prefs.checkIn;
    default:
      return false;
  }
}

export function playAlertChime(urgent = false): void {
  if (typeof window === 'undefined') return;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return;

  try {
    const ctx = new AudioCtx();
    const notes = urgent ? [880, 1175, 880, 1175] : [660, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = urgent ? 'triangle' : 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.14;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.12);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.13);
    });
    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 1000);
  } catch {
    // Ignore autoplay restriction before user interaction
  }
}

/**
 * Dispatches an instant OS-level push notification via Service Worker (when registered)
 * or falls back cleanly to window.Notification + optional Web Audio chime.
 */
export async function dispatchParentPushNotification(
  title: string,
  body: string,
  options: { urgent?: boolean; tag?: string; soundEnabled?: boolean } = {}
): Promise<boolean> {
  if (options.soundEnabled !== false) {
    playAlertChime(Boolean(options.urgent));
  }

  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return false;
  }
  if (Notification.permission !== 'granted') {
    return false;
  }

  const notifOptions: NotificationOptions = {
    body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: options.tag ?? `kinguard-${Date.now()}`,
    requireInteraction: Boolean(options.urgent),
  };

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, notifOptions);
        return true;
      }
    }
  } catch {
    // Fallback to direct Notification API
  }

  try {
    new Notification(title, notifOptions);
    return true;
  } catch {
    return false;
  }
}

import type { ProtectionConfig } from '../types';

export type DowntimeReason = 'none' | 'instant_lock' | 'bedtime';

export interface DowntimeStatus {
  isLocked: boolean;
  reason: DowntimeReason;
  label: string;
  remainingMs: number;
  unlocksAtLabel: string;
}

export interface NativeEnforcementItem {
  id: string;
  title: string;
  androidApi: string;
  status: 'active' | 'apk_required';
  detail: string;
}

/**
 * Parses an "HH:MM" 24-hour clock string into minutes since midnight (0..1439).
 */
export function parseClockMinutes(hhmm: string): number | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function formatClockTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * Evaluates whether the child device is currently locked due to:
 * 1. Parent-triggered Instant Study / Focus Lock (`instantLockUntilMs > nowMs`), OR
 * 2. Scheduled Bedtime / Downtime window (supports overnight ranges like 21:30 -> 07:00).
 */
export function evaluateDowntimeStatus(
  config: Pick<ProtectionConfig, 'bedtimeStart' | 'bedtimeEnd' | 'instantLockUntilMs'>,
  nowMs: number = Date.now()
): DowntimeStatus {
  const instantUntil = config.instantLockUntilMs ?? 0;
  if (instantUntil > nowMs) {
    const remainingMs = instantUntil - nowMs;
    return {
      isLocked: true,
      reason: 'instant_lock',
      label: 'Study / Focus Lock Active',
      remainingMs,
      unlocksAtLabel: formatClockTime(new Date(instantUntil)),
    };
  }

  const startMin = parseClockMinutes(config.bedtimeStart || '');
  const endMin = parseClockMinutes(config.bedtimeEnd || '');
  if (startMin !== null && endMin !== null && startMin !== endMin) {
    const now = new Date(nowMs);
    const currentMin = now.getHours() * 60 + now.getMinutes();
    const isOvernight = startMin > endMin;
    const inBedtime = isOvernight
      ? currentMin >= startMin || currentMin < endMin
      : currentMin >= startMin && currentMin < endMin;

    if (inBedtime) {
      const unlockDate = new Date(nowMs);
      unlockDate.setSeconds(0, 0);
      if (isOvernight && currentMin >= startMin) {
        unlockDate.setDate(unlockDate.getDate() + 1);
      }
      unlockDate.setHours(Math.floor(endMin / 60), endMin % 60, 0, 0);
      const remainingMs = Math.max(0, unlockDate.getTime() - nowMs);

      return {
        isLocked: true,
        reason: 'bedtime',
        label: 'Bedtime Downtime Active',
        remainingMs,
        unlocksAtLabel: formatClockTime(unlockDate),
      };
    }
  }

  return {
    isLocked: false,
    reason: 'none',
    label: 'Device Unlocked',
    remainingMs: 0,
    unlocksAtLabel: '',
  };
}

export function formatLockCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.floor(remainingMs / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;

  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

/**
 * Returns transparent, accurate status of Android OS-level enforcement capabilities
 * depending on whether KinGuard is running inside the installed Native Android APK vs. browser PWA.
 */
export function evaluateNativeEnforcementState(
  isNativeApk: boolean,
  uninstallLockRequired: boolean
): NativeEnforcementItem[] {
  return [
    {
      id: 'app_blocker',
      title: 'OS-Level App Blocking & Downtime Overlay',
      androidApi: 'UsageStatsManager + SYSTEM_ALERT_WINDOW',
      status: isNativeApk ? 'active' : 'apk_required',
      detail: isNativeApk
        ? 'Native Android blocker active across all installed apps.'
        : 'In-app study/bedtime lock active now; compile Android APK for system-wide blocking.',
    },
    {
      id: 'uninstall_lock',
      title: 'Device Admin Uninstall Lock',
      androidApi: 'DevicePolicyManager (DeviceAdminReceiver)',
      status: isNativeApk && uninstallLockRequired ? 'active' : 'apk_required',
      detail: uninstallLockRequired
        ? isNativeApk
          ? 'Uninstall blocked by Android Device Admin + Guardian PIN.'
          : 'Guardian PIN + 24h Cooling-Off active now; Android APK adds OS Device Admin lock.'
        : 'Enable Uninstall Lock below to require Guardian PIN before removal.',
    },
    {
      id: 'notif_listener',
      title: 'Background Notification & Call Auto-Sync',
      androidApi: 'NotificationListenerService + READ_CALL_LOG',
      status: isNativeApk ? 'active' : 'apk_required',
      detail: isNativeApk
        ? 'Live Android notification and call-log listener connected.'
        : 'Real-time sync & bulk import active now; Android APK enables silent background listener.',
    },
    {
      id: 'media_projection',
      title: 'System-Wide Live Screen Mirroring',
      androidApi: 'MediaProjection + ForegroundService',
      status: isNativeApk ? 'active' : 'apk_required',
      detail: isNativeApk
        ? 'Native Android MediaProjection ready for whole-phone screen mirror.'
        : 'WebRTC screen/camera/audio streaming active now; Android APK mirrors all Android apps.',
    },
  ];
}

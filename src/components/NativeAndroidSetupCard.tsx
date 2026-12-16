import React, { useCallback, useEffect, useState } from 'react';
import {
  BatteryCharging,
  Bell,
  Camera,
  CheckCircle2,
  Lock,
  MapPin,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import {
  getNativePermissionsStatus,
  openNativePermissionScreen,
  requestNativeRuntimePermissions,
  type NativePermissionsStatus,
  type NativePermissionScreen,
} from '../lib/nativeAndroidBridge';

interface NativeAndroidSetupCardProps {
  onStatusToast: (msg: string) => void;
}

export const NativeAndroidSetupCard: React.FC<NativeAndroidSetupCardProps> = ({
  onStatusToast,
}) => {
  const [status, setStatus] = useState<NativePermissionsStatus | null>(() =>
    getNativePermissionsStatus()
  );

  const refreshStatus = useCallback(() => {
    setStatus(getNativePermissionsStatus());
  }, []);

  useEffect(() => {
    const onFocus = () => refreshStatus();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    const pollId = window.setInterval(refreshStatus, 2500);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      window.clearInterval(pollId);
    };
  }, [refreshStatus]);

  if (!status) return null;

  const runtimeReady =
    status.fineLocation &&
    status.camera &&
    status.audio &&
    status.callLogs &&
    status.contacts &&
    status.postNotifications;

  const items: Array<{
    key: string;
    title: string;
    subtitle: string;
    granted: boolean;
    icon: React.ComponentType<{ className?: string }>;
    action: () => void;
    actionLabel: string;
  }> = [
    {
      key: 'runtime',
      title: 'One-Time Core Permissions (GPS, Camera, Mic, Calls, Contacts, Alerts)',
      subtitle: 'Approve once here — Android will also chain "Allow all the time" GPS so camera, audio, location & call logs auto-connect without re-asking.',
      granted: runtimeReady,
      icon: Camera,
      actionLabel: 'Grant All',
      action: () => {
        requestNativeRuntimePermissions();
        onStatusToast('Approve each permission once — Background GPS ("Allow all the time") follows automatically.');
        window.setTimeout(refreshStatus, 900);
        window.setTimeout(refreshStatus, 2200);
        window.setTimeout(refreshStatus, 4500);
      },
    },
    {
      key: 'overlay',
      title: 'Display Over Other Apps (24/7 Background Camera & Audio)',
      subtitle: 'Required on Android 11–15 so Camera2 & Surround Mic start silently even when child app is closed or phone screen is locked.',
      granted: status.overlay,
      icon: ShieldCheck,
      actionLabel: 'Allow Overlay',
      action: () => openNativePermissionScreen('overlay'),
    },
    {
      key: 'bg_loc',
      title: '24/7 Background Location ("Allow all the time")',
      subtitle: 'Keeps live GPS & Route History running even when screen is off or app is closed.',
      granted: status.backgroundLocation,
      icon: MapPin,
      actionLabel: 'Open Location',
      action: () => openNativePermissionScreen('background_location'),
    },
    {
      key: 'battery',
      title: 'Unrestricted Battery (Disable Doze Kill)',
      subtitle: 'Prevents Android from sleeping KinGuard background service overnight.',
      granted: status.batteryUnrestricted,
      icon: BatteryCharging,
      actionLabel: 'Unrestrict',
      action: () => openNativePermissionScreen('battery'),
    },
    {
      key: 'notifications',
      title: 'Live App Notification Listener',
      subtitle: 'Auto-syncs WhatsApp, Instagram, Telegram & SMS alerts in real time.',
      granted: status.notificationListener,
      icon: Bell,
      actionLabel: 'Enable Listener',
      action: () => openNativePermissionScreen('notifications'),
    },
    {
      key: 'accessibility',
      title: 'OS App Blocker & Study Lock (Accessibility)',
      subtitle: 'Locks hidden apps, bedtime downtime & protects Settings with Guardian PIN.',
      granted: status.accessibility,
      icon: Lock,
      actionLabel: 'Enable Service',
      action: () => openNativePermissionScreen('accessibility'),
    },
    {
      key: 'device_admin',
      title: 'Uninstall Protection (Device Admin)',
      subtitle: 'Blocks uninstalling KinGuard and sends instant tamper alert if toggled off.',
      granted: status.deviceAdmin,
      icon: ShieldAlert,
      actionLabel: 'Activate Lock',
      action: () => openNativePermissionScreen('device_admin' as NativePermissionScreen),
    },
    {
      key: 'usage_stats',
      title: 'App Screen-Time Usage Access',
      subtitle: 'Reads real daily screen time across installed Android apps.',
      granted: status.usageStats,
      icon: Smartphone,
      actionLabel: 'Allow Usage',
      action: () => openNativePermissionScreen('usage_stats'),
    },
  ];

  const grantedCount = items.filter((i) => i.granted).length;

  return (
    <section className="bg-white border border-[#0D6E6E]/30 rounded-2xl p-5 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0D6E6E]">
            <ShieldCheck className="w-4 h-4" />
            <span>
              Native Android 24/7 Engine Active ({grantedCount}/{items.length} permissions ready)
            </span>
          </div>
          <h2 className="text-base font-bold text-[#111827]">
            One-Time Child Phone Setup Checklist
          </h2>
          <p className="text-xs text-[#4B5563]">
            Approve each Android permission once during setup. After that, GPS, Remote Ring,
            Notification Sync, Call Logs, App Blocker &amp; Uninstall Lock run 24/7 even when the
            app is closed or the phone reboots.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            refreshStatus();
            onStatusToast('Refreshed native Android permission status.');
          }}
          className="min-h-[36px] px-3 py-1.5 rounded-xl border border-[#D1D5DB] bg-white text-xs font-semibold text-[#374151] hover:bg-[#F3F4F6] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh Status
        </button>
      </div>

      <div className="divide-y divide-[#F1F5F9]">
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.key}
              className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start gap-3">
                <div
                  className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                    item.granted
                      ? 'bg-emerald-50 text-[#15803D]'
                      : 'bg-amber-50 text-amber-700'
                  }`}
                >
                  {item.granted ? (
                    <CheckCircle2 className="w-4 h-4" />
                  ) : (
                    <Icon className="w-4 h-4" />
                  )}
                </div>
                <div>
                  <div className="text-sm font-semibold text-[#111827]">{item.title}</div>
                  <div className="text-xs text-[#6B7280]">{item.subtitle}</div>
                </div>
              </div>

              {item.granted ? (
                <span className="text-xs font-semibold text-[#15803D] bg-emerald-50 px-3 py-1 rounded-lg self-start sm:self-center shrink-0">
                  Active
                </span>
              ) : (
                <button
                  type="button"
                  onClick={item.action}
                  className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0A5757] self-start sm:self-center shrink-0 cursor-pointer"
                >
                  {item.actionLabel}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
};

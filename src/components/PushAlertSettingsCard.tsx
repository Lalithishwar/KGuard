import React, { useState } from 'react';
import { Bell, BellRing, CheckCircle2, Volume2, VolumeX } from 'lucide-react';
import type { PushAlertPrefs } from '../types';
import {
  dispatchParentPushNotification,
  getBrowserNotificationPermission,
  requestParentPushPermission,
} from '../lib/pushNotifications';

interface PushAlertSettingsCardProps {
  prefs: PushAlertPrefs;
  onUpdatePrefs: (next: PushAlertPrefs) => void;
  onStatusToast: (msg: string) => void;
}

export const PushAlertSettingsCard: React.FC<PushAlertSettingsCardProps> = ({
  prefs,
  onUpdatePrefs,
  onStatusToast,
}) => {
  const [permission, setPermission] = useState(getBrowserNotificationPermission());

  const handleEnableBrowserPush = async () => {
    const result = await requestParentPushPermission();
    setPermission(result);
    if (result === 'granted') {
      onUpdatePrefs({ ...prefs, enabled: true });
      await dispatchParentPushNotification(
        'KinGuard Instant Alerts Active',
        'You will now receive instant SOS, scam message, unknown caller, and new app alerts.',
        { soundEnabled: prefs.soundEnabled, tag: 'kinguard-enabled' }
      );
      onStatusToast('Instant Parent Push Notifications enabled!');
    } else if (result === 'denied') {
      onStatusToast('Browser notifications are blocked. Allow notifications in browser site settings.');
    } else {
      onStatusToast('In-app instant alerts & sound chimes are active.');
    }
  };

  const handleTestPush = async () => {
    const delivered = await dispatchParentPushNotification(
      'KinGuard Test Safety Alert',
      'Instant parent notifications are working smoothly with zero delay.',
      { urgent: false, soundEnabled: prefs.soundEnabled, tag: 'kinguard-test' }
    );
    onStatusToast(
      delivered
        ? 'Test OS push notification delivered!'
        : 'Played test alert chime! Click Enable OS Push to also show system tray banners.'
    );
  };

  const toggleKey = (key: keyof PushAlertPrefs) => {
    onUpdatePrefs({ ...prefs, [key]: !prefs[key] });
  };

  return (
    <div className="bg-white rounded-2xl border border-[#E5E9F0] p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#E6F4F4] text-[#0D6E6E] flex items-center justify-center shrink-0">
            <BellRing className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-[#111827]">Instant Parent Push Notifications</h3>
            <p className="text-xs text-[#6B7280] mt-0.5">
              Real-time OS tray alerts + priority chime for SOS, scams, unknown callers &amp; new installs.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {permission === 'granted' ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F0FDF4] border border-[#BBF7D0] text-[#15803D] text-[11px] font-semibold">
              <CheckCircle2 className="w-3.5 h-3.5" />
              OS Push Ready
            </span>
          ) : (
            <button
              type="button"
              onClick={handleEnableBrowserPush}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0A5757]"
            >
              <Bell className="w-3.5 h-3.5" />
              Enable OS Push
            </button>
          )}
          <button
            type="button"
            onClick={handleTestPush}
            className="px-2.5 py-1.5 rounded-lg border border-[#D1D5DB] bg-white text-xs font-semibold text-[#374151] hover:bg-[#F9FAFB]"
          >
            Test Alert
          </button>
        </div>
      </div>

      {/* Category toggles */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-[#F1F5F9]">
        {(
          [
            ['sos', 'SOS Emergencies'],
            ['safetyMessages', 'Scam / Threat Alerts'],
            ['unknownCallers', 'Unknown Callers'],
            ['newApps', 'New App Installs'],
            ['tamper', 'Tamper / PIN Alerts'],
            ['checkIn', 'Safe Check-Ins'],
          ] as Array<[keyof PushAlertPrefs, string]>
        ).map(([key, label]) => (
          <label
            key={key}
            className="flex items-center gap-2 p-2 rounded-lg border border-[#E5E9F0] bg-[#FAFBFD] cursor-pointer text-xs font-medium text-[#374151]"
          >
            <input
              type="checkbox"
              checked={Boolean(prefs[key])}
              onChange={() => toggleKey(key)}
              className="accent-[#0D6E6E] rounded"
            />
            <span className="truncate">{label}</span>
          </label>
        ))}

        <button
          type="button"
          onClick={() => toggleKey('soundEnabled')}
          className="col-span-2 flex items-center justify-center gap-1.5 p-2 rounded-lg border border-[#E5E9F0] bg-white text-xs font-semibold text-[#374151] hover:bg-[#F9FAFB]"
        >
          {prefs.soundEnabled ? (
            <>
              <Volume2 className="w-3.5 h-3.5 text-[#0D6E6E]" />
              Priority Alert Chime: ON
            </>
          ) : (
            <>
              <VolumeX className="w-3.5 h-3.5 text-[#9CA3AF]" />
              Priority Alert Chime: Muted
            </>
          )}
        </button>
      </div>
    </div>
  );
};

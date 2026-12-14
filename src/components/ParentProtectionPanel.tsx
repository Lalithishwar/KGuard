import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Lock,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import type { PairingSession, ProtectionConfig } from '../types';
import {
  formatCoolingOffRemaining,
  hashGuardianPin,
  normalizeGuardianPin,
  validateGuardianPin,
} from '../utils/appControls';
import { evaluateNativeEnforcementState } from '../utils/osControls';
import { isNativeAndroidApk } from '../lib/nativeAndroidBridge';

interface ParentProtectionPanelProps {
  session: PairingSession;
  onUpdateProtection: (
    config: Partial<ProtectionConfig> & { stopRequestAtMs?: number }
  ) => Promise<void>;
}

const ANDROID_PLAY_PROTECT_LAYERS = [
  {
    title: 'Android Device Admin / Uninstall Guard',
    desc: 'Uses official DevicePolicyManager API with transparent disclosure so uninstalling KinGuard requires Parent PIN entry first.',
  },
  {
    title: 'Google Family Link-Style 24-Hour Cooling-Off',
    desc: 'Play Protect forbids invisible spyware. If a child requests supervision removal without the Parent PIN, the parent is alerted instantly and a 24-hour cooling-off notice starts.',
  },
  {
    title: 'UsageStatsManager & Accessibility Guard',
    desc: 'Detects if a child opens Android Settings to revoke Usage Access or Notification Listener permissions, and immediately sends a Tamper Alert to the parent.',
  },
  {
    title: 'Foreground Notification & Watchdog Heartbeat',
    desc: 'Displays a permanent transparent notification ("KinGuard Safety Active") per Google Play rules and alerts the parent if the app is force-stopped or goes offline.',
  },
];

export const ParentProtectionPanel: React.FC<ParentProtectionPanelProps> = ({
  session,
  onUpdateProtection,
}) => {
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const coolingOffLabel = formatCoolingOffRemaining(session.stopRequestAtMs);
  const nativeApkDetected = isNativeAndroidApk();
  const enforcementItems = evaluateNativeEnforcementState(
    nativeApkDetected,
    Boolean(session.uninstallLockRequired)
  );

  const handleSavePin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError(null);
    setStatusMsg(null);
    const check = validateGuardianPin(pinInput);
    if (!check.valid) {
      setPinError(check.error);
      return;
    }
    setSaving(true);
    try {
      const hash = hashGuardianPin(check.cleanPin, session.id);
      await onUpdateProtection({
        guardianPinHash: hash,
        tamperLockEnabled: true,
      });
      setPinInput('');
      setStatusMsg('Parent Guardian PIN updated & Anti-Tamper Lock enabled.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleLock = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      await onUpdateProtection({
        tamperLockEnabled: !session.tamperLockEnabled,
      });
      setStatusMsg(
        !session.tamperLockEnabled
          ? 'Guardian PIN Lock enabled on child device.'
          : 'Guardian PIN Lock turned off — child can toggle permissions freely.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Pending 24-Hour Cooling-Off Warning */}
      {coolingOffLabel && (
        <div
          role="alert"
          className="p-4 sm:p-5 rounded-2xl bg-amber-50 border border-amber-300 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="text-sm font-bold text-amber-950">
                Child requested to stop supervision without Parent PIN
              </div>
              <p className="text-xs text-amber-900">
                24-hour cooling-off active ({coolingOffLabel}). Talk with your child and cancel this
                request once resolved.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void onUpdateProtection({ stopRequestAtMs: 0 })}
            className="min-h-[40px] px-4 py-2 rounded-xl bg-amber-900 text-white text-xs font-semibold hover:bg-amber-950 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Cancel Stop Request
          </button>
        </div>
      )}

      {/* Guardian PIN & Anti-Tamper Lock Card */}
      <section className="bg-white border border-[#E5E9F0] rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-[#111827] flex items-center gap-2">
              <Lock className="w-5 h-5 text-[#0D6E6E]" />
              Anti-Tamper &amp; Guardian PIN Lock
            </h2>
            <p className="text-xs text-[#4B5563] max-w-xl">
              Prevents kids from silently stopping supervision or switching off safety permissions
              behind your back. Every failed PIN or uninstall attempt sends an immediate alert to
              your First Page.
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={session.tamperLockEnabled}
            aria-label="Toggle Guardian PIN Anti-Tamper Lock"
            disabled={saving || (!session.tamperLockEnabled && !session.guardianPinHash)}
            onClick={() => void handleToggleLock()}
            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-45 ${
              session.tamperLockEnabled ? 'bg-[#0D6E6E]' : 'bg-[#D1D5DB]'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                session.tamperLockEnabled ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        <form
          onSubmit={handleSavePin}
          className="p-4 rounded-xl bg-[#F7F8FA] border border-[#E5E9F0] space-y-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-end gap-3">
            <div className="flex-1 space-y-1">
              <label htmlFor="guardian-pin-input" className="block text-xs font-medium text-[#374151]">
                <span className="inline-flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-[#0D6E6E]" />
                  {session.guardianPinHash
                    ? 'Change Parent Guardian PIN (4–6 digits)'
                    : 'Set Parent Guardian PIN (4–6 digits)'}
                </span>
              </label>
              <input
                id="guardian-pin-input"
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={pinInput}
                onChange={(e) => {
                  setPinInput(normalizeGuardianPin(e.target.value));
                  setPinError(null);
                }}
                placeholder="Enter 4–6 digit PIN (Demo PIN is 1234)"
                className="w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-[#D1D5DB] bg-white font-mono text-sm tracking-widest"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="min-h-[42px] px-5 py-2 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              {saving ? 'Saving…' : 'Save Guardian PIN'}
            </button>
          </div>

          {pinError && (
            <p role="alert" className="text-xs text-red-600">
              {pinError}
            </p>
          )}
          {statusMsg && (
            <p role="status" className="text-xs font-medium text-[#15803D]">
              {statusMsg}
            </p>
          )}
          <p className="text-[11px] text-[#6B7280]">
            Stored only as a one-way cryptographic hash. Never stored as plaintext.
            {session.id && session.guardianPinHash ? ' (Demo sandbox default PIN: 1234)' : ''}
          </p>
        </form>

        {/* Uninstall Lock Policy Toggle */}
        <div className="pt-4 border-t border-[#E5E9F0] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-[#111827]">
              Require OS-Level Uninstall Lock (Device Admin)
            </p>
            <p className="text-xs text-[#4B5563] mt-0.5">
              Blocks child from uninstalling KinGuard without Guardian PIN on Android APK installs and
              enforces 24-hour cooling-off notice in web/PWA mode.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={Boolean(session.uninstallLockRequired)}
            aria-label="Toggle OS Uninstall Lock requirement"
            disabled={saving}
            onClick={() =>
              void onUpdateProtection({
                uninstallLockRequired: !session.uninstallLockRequired,
              })
            }
            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
              session.uninstallLockRequired ? 'bg-[#0D6E6E]' : 'bg-[#D1D5DB]'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                session.uninstallLockRequired ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        {/* Live OS Enforcement Readiness Checklist */}
        <div className="grid sm:grid-cols-2 gap-3 pt-2">
          {enforcementItems.map((item) => (
            <div
              key={item.id}
              className="p-3.5 rounded-xl border border-[#E5E9F0] bg-[#FAFBFD] space-y-1"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#111827]">{item.title}</span>
                <span
                  className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded shrink-0 ${
                    item.status === 'active'
                      ? 'bg-[#DCFCE7] text-[#15803D]'
                      : 'bg-[#EFF6FF] text-[#1D4ED8]'
                  }`}
                >
                  {item.status === 'active' ? 'Native OS Active' : 'Web Active · APK Ready'}
                </span>
              </div>
              <p className="text-[10px] font-mono text-[#6B7280]">{item.androidApi}</p>
              <p className="text-xs text-[#4B5563] leading-relaxed">{item.detail}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Android Play Protect Compliant Protection Architecture */}
      <section className="bg-white border border-[#E5E9F0] rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Smartphone className="w-5 h-5 text-[#0D6E6E]" />
          <h3 className="text-base font-semibold text-[#111827]">
            Android Play Protect Anti-Bypass Rules
          </h3>
        </div>
        <p className="text-xs text-[#4B5563] leading-relaxed">
          To deliver AirDroid / Family Link grade child safety for free while staying 100% compliant
          with Google Play Protect (never flagged as stalkerware), KinGuard Android follows four
          transparent protection layers:
        </p>

        <div className="grid sm:grid-cols-2 gap-3.5 pt-1">
          {ANDROID_PLAY_PROTECT_LAYERS.map((layer) => (
            <div
              key={layer.title}
              className="p-4 rounded-xl bg-[#F7F8FA] border border-[#E5E9F0] space-y-1.5"
            >
              <div className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-[#0D6E6E] shrink-0 mt-0.5" />
                <div className="text-xs font-semibold text-[#111827]">{layer.title}</div>
              </div>
              <p className="text-xs text-[#4B5563] leading-relaxed pl-6">{layer.desc}</p>
            </div>
          ))}
        </div>

        <div className="pt-2 border-t border-[#E5E9F0] flex items-center gap-2 text-xs text-[#4B5563]">
          <ShieldCheck className="w-4 h-4 text-[#0D6E6E] shrink-0" />
          <span>
            Android-first architecture · Transparent icon &amp; status notification · Zero hidden
            spyware behavior.
          </span>
        </div>
      </section>
    </div>
  );
};

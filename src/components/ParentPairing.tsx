import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  ArrowLeft,
  Check,
  Cloud,
  Copy,
  Globe,
  KeyRound,
  Link2,
  Lock,
  LogIn,
  QrCode,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  ExternalLink,
} from 'lucide-react';
import type { GeneratedCredentials, SyncMode } from '../types';
import { formatCodeDisplay, formatPasswordDisplay } from '../utils/pairing';
import { buildPairingQrPayload } from '../utils/qrPairing';
import { normalizeGuardianPin } from '../utils/appControls';
import { isNativeAndroidApk } from '../lib/nativeAndroidBridge';

const PUBLIC_WEB_ORIGIN = 'https://kingrd.ai.studio';

interface ParentPairingProps {
  syncMode: SyncMode;
  credentials: GeneratedCredentials | null;
  parentLabel: string;
  onParentLabelChange: (label: string) => void;
  setupPin: string;
  onSetupPinChange: (pin: string) => void;
  pinSaved: boolean;
  pinSaving?: boolean;
  onSaveSetupPin: () => Promise<void>;
  onRegenerate: () => void;
  onBack: () => void;
  onSignIn: () => void;
  authLoading: boolean;
  onSwitchToChildLocal: () => void;
  busy: boolean;
  error: string | null;
  addingAnotherChild?: boolean;
  existingChildCount?: number;
}

export const ParentPairing: React.FC<ParentPairingProps> = ({
  syncMode,
  credentials,
  parentLabel,
  onParentLabelChange,
  setupPin,
  onSetupPinChange,
  pinSaved,
  pinSaving,
  onSaveSetupPin,
  onRegenerate,
  onBack,
  onSignIn,
  authLoading,
  onSwitchToChildLocal,
  busy,
  error,
  addingAnotherChild = false,
  existingChildCount = 0,
}) => {
  const [copiedField, setCopiedField] = useState<'code' | 'password' | 'both' | 'link' | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  const qrPayload = useMemo(() => {
    if (!credentials || typeof window === 'undefined') return '';
    const origin =
      isNativeAndroidApk() || window.location.hostname === 'localhost'
        ? syncMode === 'cloud'
          ? PUBLIC_WEB_ORIGIN
          : window.location.origin
        : window.location.origin;
    return buildPairingQrPayload(origin, credentials.code, credentials.password, syncMode);
  }, [credentials, syncMode]);

  useEffect(() => {
    let active = true;
    if (!qrPayload) {
      setQrDataUrl(null);
      return;
    }
    QRCode.toDataURL(qrPayload, {
      width: 240,
      margin: 2,
      color: {
        dark: '#111827',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [qrPayload]);

  const handleCopy = async (text: string, field: 'code' | 'password' | 'both' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // Clipboard blocked in headless/sandbox context
    }
  };

  return (
    <main className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-12">
      <div className="mb-6 flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="min-h-[44px] inline-flex items-center gap-2 text-sm font-medium text-[#4B5563] hover:text-[#111827] transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          {addingAnotherChild ? 'Back to Child Dashboard' : 'Change device role'}
        </button>
        {addingAnotherChild && existingChildCount > 0 && (
          <span className="text-xs font-medium text-[#0D6E6E] bg-[#F2FAFA] border border-[#0D6E6E]/25 px-3 py-1.5 rounded-xl">
            {existingChildCount} {existingChildCount === 1 ? 'child' : 'children'} already connected &amp; saved
          </span>
        )}
      </div>

      <div className="grid lg:grid-cols-12 gap-8 items-stretch">
        {/* Left: Auto-generated 6-digit code & alphabetic passcode */}
        <section className="lg:col-span-7 bg-white border border-[#E5E9F0] rounded-2xl p-6 sm:p-8 flex flex-col justify-between space-y-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-medium text-[#0D6E6E]">
              <ShieldCheck className="w-4 h-4" />
              <span>
                {addingAnotherChild
                  ? `Add Child #${existingChildCount + 1} · Waiting for Child to Pair`
                  : 'Parent Device · Waiting for Child to Pair'}
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold text-[#111827]">
              {addingAnotherChild
                ? 'Pair another child’s device'
                : 'Pair your child’s device'}
            </h1>
            <p className="text-sm text-[#4B5563] leading-relaxed">
              {addingAnotherChild
                ? 'Your other connected children stay active and saved in the top-right switcher. Scan this QR code or enter the 6-digit code and 8-letter passcode on the new child phone.'
                : 'Scan the QR code from the child’s phone to connect directly, or enter this 6-digit code and 8-letter passcode. Once approved, this child stays permanently saved in your account.'}
            </p>
          </div>

          {syncMode === 'cloud' ? (
            <div className="p-3.5 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] flex items-start gap-2.5 text-xs text-[#065F46]">
              <Globe className="w-4 h-4 shrink-0 mt-0.5 text-[#059669]" />
              <span>
                <strong className="font-semibold">Global Internet Pairing Ready:</strong> Your
                child&rsquo;s phone can be on any 4G/5G mobile data or Wi-Fi network at a completely
                different location. Same Wi-Fi is never needed.
              </span>
            </div>
          ) : (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-900">
              <div className="flex items-start gap-2.5">
                <Cloud className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                <span>
                  <strong className="font-semibold">Local Mode only works in this browser.</strong>{' '}
                  To pair a child phone on a different network/location (4G/5G or separate Wi-Fi),
                  sign in with Google to generate a global cloud QR &amp; code.
                </span>
              </div>
              <button
                type="button"
                disabled={authLoading}
                onClick={onSignIn}
                className="min-h-[38px] px-3.5 py-2 rounded-lg bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] disabled:opacity-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                {authLoading ? 'Signing in…' : 'Enable Cloud Sync'}
              </button>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700"
            >
              {error}
            </div>
          )}

          {/* Device label input */}
          <div className="space-y-1.5">
            <label htmlFor="parent-device-label" className="block text-xs font-medium text-[#374151]">
              Your label shown on the child&rsquo;s phone
            </label>
            <input
              id="parent-device-label"
              type="text"
              maxLength={60}
              value={parentLabel}
              onChange={(e) => onParentLabelChange(e.target.value)}
              placeholder="e.g. Mom's Phone or Dad's Phone"
              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[#D1D5DB] bg-white text-sm text-[#111827] focus:border-[#0D6E6E]"
            />
          </div>

          {/* Code & Password Display */}
          <div className="grid sm:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl bg-[#F7F8FA] border border-[#E5E9F0] flex flex-col justify-between gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#4B5563] whitespace-nowrap">6-Digit Code</span>
                <button
                  type="button"
                  disabled={!credentials}
                  onClick={() => credentials && void handleCopy(credentials.code, 'code')}
                  aria-label="Copy 6-digit pairing code"
                  className="min-h-[32px] px-2 text-xs font-medium text-[#0D6E6E] hover:text-[#0B5A5A] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copiedField === 'code' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedField === 'code' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div
                data-testid="parent-pairing-code"
                className="font-mono tabular-nums text-2xl sm:text-[1.7rem] font-semibold tracking-wider text-[#111827]"
              >
                {busy || !credentials ? '······' : formatCodeDisplay(credentials.code)}
              </div>
            </div>

            <div className="p-4 rounded-xl bg-[#F7F8FA] border border-[#E5E9F0] flex flex-col justify-between gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#4B5563] whitespace-nowrap">Alphabetic Passcode</span>
                <button
                  type="button"
                  disabled={!credentials}
                  onClick={() => credentials && void handleCopy(credentials.password, 'password')}
                  aria-label="Copy alphabetic passcode"
                  className="min-h-[32px] px-2 text-xs font-medium text-[#0D6E6E] hover:text-[#0B5A5A] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copiedField === 'password' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedField === 'password' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div
                data-testid="parent-pairing-password"
                className="font-mono tabular-nums text-2xl sm:text-[1.7rem] font-semibold tracking-wider text-[#111827]"
              >
                {busy || !credentials ? '········' : formatPasswordDisplay(credentials.password)}
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="button"
              disabled={busy}
              onClick={onRegenerate}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#0D6E6E] text-white text-sm font-medium hover:bg-[#0B5A5A] disabled:opacity-50 transition-colors inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} />
              Regenerate Code &amp; Password
            </button>

            <button
              type="button"
              disabled={!credentials}
              onClick={() =>
                credentials &&
                void handleCopy(
                  `KinGuard Pairing Code: ${credentials.code} | Password: ${credentials.password}`,
                  'both'
                )
              }
              className="min-h-[44px] px-4 py-2.5 rounded-xl border border-[#D1D5DB] bg-white text-sm font-medium text-[#1F2937] hover:bg-[#F3F4F6] transition-colors inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              {copiedField === 'both' ? <Check className="w-4 h-4 text-[#15803D]" /> : <KeyRound className="w-4 h-4" />}
              {copiedField === 'both' ? 'Copied Both' : 'Copy Both'}
            </button>

            <button
              type="button"
              disabled={!qrPayload}
              onClick={() => qrPayload && void handleCopy(qrPayload, 'link')}
              className="min-h-[44px] px-4 py-2.5 rounded-xl border border-[#D1D5DB] bg-white text-sm font-medium text-[#1F2937] hover:bg-[#F3F4F6] transition-colors inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              {copiedField === 'link' ? <Check className="w-4 h-4 text-[#15803D]" /> : <Link2 className="w-4 h-4" />}
              {copiedField === 'link' ? 'Link Copied' : 'Copy Pairing Link'}
            </button>
          </div>
        </section>

        {/* Right: Instant Scan QR Code + Step-by-step Instructions */}
        <aside className="lg:col-span-5 bg-white border border-[#E5E9F0] rounded-2xl p-6 sm:p-8 flex flex-col justify-between space-y-6">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <QrCode className="w-4 h-4 text-[#0D6E6E]" />
                <h2 className="text-base font-semibold text-[#111827]">Scan QR to Connect</h2>
              </div>
              <span
                className={`text-[11px] font-semibold px-2 py-0.5 rounded-md ${
                  syncMode === 'cloud'
                    ? 'bg-[#ECFDF5] text-[#065F46]'
                    : 'bg-amber-50 text-amber-800'
                }`}
              >
                {syncMode === 'cloud' ? 'Cloud QR' : 'Local QR'}
              </span>
            </div>

            <div className="flex flex-col items-center justify-center p-4 rounded-xl bg-[#FAFBFD] border border-[#E5E9F0] space-y-3">
              {qrDataUrl && !busy ? (
                <img
                  src={qrDataUrl}
                  alt="Parent pairing QR code for child device"
                  data-testid="parent-pairing-qr"
                  className="w-48 h-48 rounded-lg border border-[#E5E9F0] bg-white p-1.5"
                />
              ) : (
                <div className="w-48 h-48 rounded-lg border border-dashed border-[#D1D5DB] bg-white flex items-center justify-center text-xs text-[#6B7280]">
                  Generating QR code…
                </div>
              )}
              <p className="text-xs text-[#4B5563] text-center leading-relaxed">
                On the child&rsquo;s phone, tap <strong>I am a Child → Scan Parent QR Code</strong>{' '}
                (or point the Android camera directly at this QR) to connect instantly.
              </p>
            </div>

            <ol className="space-y-2.5 text-xs text-[#4B5563]">
              <li className="flex items-start gap-2.5">
                <span className="font-mono font-semibold text-[#0D6E6E] mt-0.5">01.</span>
                <span>
                  Open KinGuard on the child&rsquo;s phone{' '}
                  {syncMode === 'cloud'
                    ? 'and sign in with Google (works on any 4G/5G or Wi-Fi).'
                    : '(sign in with Google on both phones to pair two separate devices).'}
                </span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="font-mono font-semibold text-[#0D6E6E] mt-0.5">02.</span>
                <span>Scan this QR code or type the 6-digit code &amp; password manually.</span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="font-mono font-semibold text-[#0D6E6E] mt-0.5">03.</span>
                <span>Child chooses permissions and taps Approve — dashboard opens live.</span>
              </li>
            </ol>
          </div>

          <div className="pt-4 border-t border-[#E5E9F0] space-y-3">
            <div className="flex items-center justify-between text-xs text-[#6B7280]">
              <span>Status</span>
              <span className="font-medium text-[#0D6E6E]">Listening for child device…</span>
            </div>

            {syncMode === 'local' && (
              <div className="space-y-2 pt-1">
                <p className="text-xs text-[#6B7280]">
                  Testing on one device? Open the Child setup screen in a new tab or switch now:
                </p>
                <div className="flex flex-wrap gap-2">
                  <a
                    href={qrPayload || `${window.location.origin}${window.location.pathname}?role=child`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[40px] px-3 py-2 rounded-lg border border-[#D1D5DB] text-xs font-medium text-[#1F2937] hover:bg-[#F3F4F6] inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open Child in New Tab
                  </a>
                  <button
                    type="button"
                    onClick={onSwitchToChildLocal}
                    className="min-h-[40px] px-3 py-2 rounded-lg border border-[#0D6E6E]/30 bg-[#F2FAFA] text-xs font-medium text-[#0D6E6E] hover:bg-[#E6F4F4] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Smartphone className="w-3.5 h-3.5" />
                    Pair Child on This Screen
                  </button>
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Step 2: Anti-Uninstall & Guardian PIN Setup (Prevent Child from Deleting App) */}
      <section
        data-testid="parent-setup-anti-uninstall"
        className="mt-8 bg-white border border-[#E5E9F0] rounded-2xl p-6 sm:p-8 space-y-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#0D6E6E]">
              <Lock className="w-4 h-4" />
              <span>Setup Step 2 · Prevent Child from Deleting or Stopping KinGuard</span>
            </div>
            <h2 className="text-lg sm:text-xl font-bold text-[#111827]">
              Set Anti-Uninstall Protection Before Handing Back the Phone
            </h2>
            <p className="text-xs sm:text-sm text-[#4B5563] leading-relaxed max-w-2xl">
              To stop a child from simply deleting the app or turning off location/message shields,
              set your Parent Guardian PIN right now and follow the Android OS uninstall lock steps
              below (100% Google Play Protect compliant).
            </p>
          </div>
          {pinSaved && (
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#15803D] bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-xl shrink-0">
              <Check className="w-4 h-4" />
              Guardian PIN Active
            </span>
          )}
        </div>

        <div className="grid lg:grid-cols-12 gap-6 items-start">
          {/* Guardian PIN Pre-Setup Form */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void onSaveSetupPin();
            }}
            className="lg:col-span-5 p-4 sm:p-5 rounded-xl bg-[#F2FAFA] border border-[#0D6E6E]/25 space-y-3"
          >
            <div className="space-y-1">
              <label
                htmlFor="setup-guardian-pin"
                className="block text-xs font-bold text-[#0D6E6E]"
              >
                1. Parent Guardian PIN (4–6 Digits)
              </label>
              <p className="text-xs text-[#374151]">
                Blocks turning off permissions or tapping &ldquo;Stop Supervision&rdquo; without your
                PIN. Wrong attempts alert you immediately.
              </p>
            </div>
            <div className="flex flex-wrap sm:flex-nowrap gap-2">
              <input
                id="setup-guardian-pin"
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={setupPin}
                onChange={(e) => onSetupPinChange(normalizeGuardianPin(e.target.value))}
                placeholder="e.g. 4820"
                className="flex-1 min-w-0 w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-[#D1D5DB] bg-white font-mono text-base tracking-widest text-[#111827]"
              />
              <button
                type="submit"
                disabled={pinSaving || setupPin.length < 4 || !credentials}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {pinSaving ? 'Saving…' : pinSaved ? 'Update PIN' : 'Lock with PIN'}
              </button>
            </div>
          </form>

          {/* Android OS Anti-Uninstall Checklist */}
          <div className="lg:col-span-7 grid sm:grid-cols-2 gap-3 text-xs">
            <div className="p-4 rounded-xl bg-[#FAFBFD] border border-[#E5E9F0] space-y-1.5">
              <div className="font-semibold text-[#111827] flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#0D6E6E] shrink-0" />
                2. Android Supervised Account (Strongest)
              </div>
              <p className="text-[#4B5563] leading-relaxed">
                Sign the child&rsquo;s Android into a <strong>Google Family Link</strong> supervised
                Google account and disable <strong>Uninstalling Apps</strong> &amp;{' '}
                <strong>Adding Users</strong>. Android itself blocks deleting KinGuard.
              </p>
            </div>
            <div className="p-4 rounded-xl bg-[#FAFBFD] border border-[#E5E9F0] space-y-1.5">
              <div className="font-semibold text-[#111827] flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0" />
                3. Lock Android Settings &amp; APK Admin
              </div>
              <p className="text-[#4B5563] leading-relaxed">
                Lock <strong>Android Settings</strong> &amp; <strong>Play Store</strong> using your
                phone&rsquo;s built-in App Lock PIN. When installing the native Android APK, also
                enable <strong>Device Admin Uninstall Lock</strong> &amp;{' '}
                <strong>Battery: Unrestricted</strong> for 24/7 background GPS &amp; Ring.
              </p>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
};

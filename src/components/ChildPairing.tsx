import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppWindow,
  ArrowLeft,
  BellRing,
  CheckCircle2,
  Cloud,
  FolderOpen,
  Globe,
  HeartHandshake,
  Lock,
  LogIn,
  MapPin,
  MessageSquare,
  QrCode,
  ShieldAlert,
  Smartphone,
  Users,
} from 'lucide-react';
import type { PairingSession, PermissionsState, SyncMode } from '../types';
import { normalizeCode, normalizePassword, validatePairingInput } from '../utils/pairing';
import {
  parsePairingQrPayload,
  sanitizeCodeFieldTyping,
  sanitizePasswordFieldTyping,
  type ParsedQrPairing,
} from '../utils/qrPairing';
import { QrScannerModal } from './QrScannerModal';
import { getFriendlySyncError } from '../utils/vcard';

interface ChildPairingProps {
  syncMode: SyncMode;
  onSignIn: (pendingCredentials?: ParsedQrPairing) => void;
  authLoading: boolean;
  initialQrPayload?: ParsedQrPairing | null;
  onConsumeInitialQr?: () => void;
  onVerifyCredentials: (code: string, password: string) => Promise<PairingSession | null>;
  onCompletePairing: (
    session: PairingSession,
    childLabel: string,
    permissions: PermissionsState
  ) => Promise<void>;
  onBack: () => void;
}

export const ChildPairing: React.FC<ChildPairingProps> = ({
  syncMode,
  onSignIn,
  authLoading,
  initialQrPayload,
  onConsumeInitialQr,
  onVerifyCredentials,
  onCompletePairing,
  onBack,
}) => {
  const [step, setStep] = useState<'credentials' | 'consent'>('credentials');
  const [code, setCode] = useState(initialQrPayload ? normalizeCode(initialQrPayload.code) : '');
  const [password, setPassword] = useState(
    initialQrPayload?.password ? normalizePassword(initialQrPayload.password) : ''
  );
  const [expectedMode, setExpectedMode] = useState<SyncMode | undefined>(initialQrPayload?.mode);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);

  const [matchedSession, setMatchedSession] = useState<PairingSession | null>(null);
  const [childLabel, setChildLabel] = useState('My Phone');
  const [permissions, setPermissions] = useState<PermissionsState>({
    allowLocation: true,
    allowContacts: true,
    allowRing: true,
    allowCheckIn: true,
    allowAppUsage: true,
    allowMessages: true,
    allowFolders: true,
  });
  const [completing, setCompleting] = useState(false);
  const autoVerifiedKeyRef = useRef<string | null>(null);

  const runVerification = useCallback(
    async (rawCode: string, rawPassword: string, hintedMode?: SyncMode) => {
      setSubmitError(null);
      const validation = validatePairingInput(rawCode, rawPassword);
      setCodeError(validation.codeError);
      setPasswordError(validation.passwordError);
      if (!validation.valid) return;

      if (hintedMode === 'cloud' && syncMode === 'local') {
        setSubmitError(
          'This Parent QR/code was created in Cloud Sync mode. Tap "Sign in for Cloud Sync" above on this child phone — your code is saved and will connect automatically!'
        );
        return;
      }

      setVerifying(true);
      try {
        const found = await onVerifyCredentials(validation.cleanCode, validation.cleanPassword);
        if (!found) {
          if (syncMode === 'local') {
            setSubmitError(
              'No waiting pairing matched in Local Mode (this browser only). If the Parent generated this code on another phone, tap "Sign in for Cloud Sync" above first — both phones must use Cloud Sync to connect across devices.'
            );
          } else {
            setSubmitError(
              'No waiting cloud pairing session matched that 6-digit code and password. Make sure the Parent device is ALSO signed in for Cloud Sync (not Local Mode), did not regenerate a newer code, and both values match.'
            );
          }
          return;
        }
        setMatchedSession(found);
        setScanNotice(null);
        onConsumeInitialQr?.();
        setStep('consent');
      } catch (err) {
        setSubmitError(getFriendlySyncError(err));
      } finally {
        setVerifying(false);
      }
    },
    [onVerifyCredentials, onConsumeInitialQr, syncMode]
  );

  // Auto-fill and auto-verify whenever a QR deep-link or saved post-signin payload arrives
  useEffect(() => {
    if (!initialQrPayload) return;
    const cleanCode = normalizeCode(initialQrPayload.code);
    const cleanPass = normalizePassword(initialQrPayload.password);
    const key = `${cleanCode}:${cleanPass}:${syncMode}`;
    setCode(cleanCode);
    setPassword(cleanPass);
    setExpectedMode(initialQrPayload.mode);

    if (initialQrPayload.mode === 'cloud' && syncMode === 'local') {
      setScanNotice(
        'Parent QR code loaded! Tap "Sign in for Cloud Sync" below to connect directly across different networks.'
      );
      return;
    }

    if (autoVerifiedKeyRef.current !== key) {
      autoVerifiedKeyRef.current = key;
      void runVerification(cleanCode, cleanPass, initialQrPayload.mode);
    }
  }, [initialQrPayload, syncMode, runVerification]);

  const handleVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await runVerification(code, password, expectedMode);
  };

  const handleQrScanned = (payload: ParsedQrPairing) => {
    const cleanCode = normalizeCode(payload.code);
    const cleanPass = normalizePassword(payload.password);
    setScannerOpen(false);
    setCode(cleanCode);
    setPassword(cleanPass);
    setExpectedMode(payload.mode);
    setCodeError(null);
    setPasswordError(null);
    setSubmitError(null);

    if (payload.mode === 'cloud' && syncMode === 'local') {
      setScanNotice(
        'Parent Cloud QR scanned! Tap "Sign in for Cloud Sync" below — it will connect automatically right after sign-in.'
      );
      return;
    }

    setScanNotice('QR scanned! Connecting to Parent device…');
    void runVerification(cleanCode, cleanPass, payload.mode);
  };

  const handleSmartPaste = (pastedText: string): boolean => {
    const parsed = parsePairingQrPayload(pastedText);
    if (!parsed) return false;
    setCode(normalizeCode(parsed.code));
    setPassword(normalizePassword(parsed.password));
    setExpectedMode(parsed.mode);
    setCodeError(null);
    setPasswordError(null);
    setSubmitError(null);
    setScanNotice('Pairing code & passcode auto-filled.');
    return true;
  };

  const handleSignInClick = () => {
    const validation = validatePairingInput(code, password);
    if (validation.valid) {
      onSignIn({
        code: validation.cleanCode,
        password: validation.cleanPassword,
        mode: expectedMode ?? 'cloud',
      });
    } else {
      onSignIn();
    }
  };

  const togglePermission = (key: keyof PermissionsState) => {
    setPermissions((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleApprovePairing = async () => {
    if (!matchedSession) return;
    setCompleting(true);
    setSubmitError(null);
    try {
      await onCompletePairing(matchedSession, childLabel, permissions);
    } catch (err) {
      setSubmitError(getFriendlySyncError(err));
    } finally {
      setCompleting(false);
    }
  };

  return (
    <main className="max-w-4xl mx-auto px-4 sm:px-6 py-8 sm:py-12">
      <div className="mb-6">
        <button
          type="button"
          onClick={() => (step === 'consent' ? setStep('credentials') : onBack())}
          className="min-h-[44px] inline-flex items-center gap-2 text-sm font-medium text-[#4B5563] hover:text-[#111827] transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          {step === 'consent' ? 'Back to pairing code' : 'Change device role'}
        </button>
      </div>

      {step === 'credentials' ? (
        <section className="bg-white border border-[#E5E9F0] rounded-2xl p-6 sm:p-8 max-w-xl mx-auto space-y-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-medium text-[#0D6E6E]">
              <Smartphone className="w-4 h-4" />
              <span>Child Device · Step 1 of 2</span>
            </div>
            <h1 className="text-2xl font-bold text-[#111827]">Connect to your parent</h1>
            <p className="text-sm text-[#4B5563]">
              Scan the Parent QR code to connect instantly, or enter the 6-digit code and password
              manually. Nothing is shared until you approve permissions in the next step.
            </p>
          </div>

          {syncMode === 'cloud' ? (
            <div className="p-3.5 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] flex items-start gap-2.5 text-xs text-[#065F46]">
              <Globe className="w-4 h-4 shrink-0 mt-0.5 text-[#059669]" />
              <span>
                <strong className="font-semibold">Global Internet Sync Active:</strong> Works over
                your mobile data (4G/5G) or any Wi-Fi at a different location from your parent.
              </span>
            </div>
          ) : (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-900">
              <div className="flex items-start gap-2.5">
                <Cloud className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                <span>
                  <strong className="font-semibold">Pairing with a separate parent phone?</strong>{' '}
                  Sign in with Google so this phone connects over any 4G/5G or Wi-Fi network without
                  needing the same Wi-Fi.
                </span>
              </div>
              <button
                type="button"
                disabled={authLoading}
                onClick={handleSignInClick}
                className="min-h-[38px] px-3.5 py-2 rounded-lg bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] disabled:opacity-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                {authLoading ? 'Signing in…' : 'Sign in for Cloud Sync'}
              </button>
            </div>
          )}

          {/* Primary QR Scan Action */}
          <button
            type="button"
            onClick={() => setScannerOpen(true)}
            className="w-full min-h-[50px] px-5 py-3 rounded-xl border-2 border-[#0D6E6E] bg-[#F2FAFA] text-[#0D6E6E] text-sm font-semibold hover:bg-[#E6F4F4] transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <QrCode className="w-5 h-5" />
            Scan Parent QR Code
          </button>

          {scanNotice && (
            <div
              role="status"
              className="p-3 rounded-xl bg-[#F2FAFA] border border-[#0D6E6E]/25 text-xs font-medium text-[#0D6E6E]"
            >
              {scanNotice}
            </div>
          )}

          <div className="relative flex items-center">
            <div className="flex-1 border-t border-[#E5E9F0]" />
            <span className="px-3 text-xs font-medium text-[#6B7280]">or enter manually</span>
            <div className="flex-1 border-t border-[#E5E9F0]" />
          </div>

          <form onSubmit={handleVerifySubmit} noValidate className="space-y-5">
            <div className="space-y-1.5">
              <label htmlFor="child-code-input" className="block text-sm font-medium text-[#111827]">
                6-Digit Pairing Code
              </label>
              <input
                id="child-code-input"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onPaste={(e) => {
                  const text = e.clipboardData.getData('text');
                  if (handleSmartPaste(text)) {
                    e.preventDefault();
                  }
                }}
                onChange={(e) => {
                  setCode(sanitizeCodeFieldTyping(e.target.value));
                  setCodeError(null);
                  setSubmitError(null);
                }}
                placeholder="e.g. 482916"
                aria-invalid={Boolean(codeError)}
                className="w-full min-h-[48px] px-4 py-3 rounded-xl border border-[#D1D5DB] font-mono tabular-nums text-lg tracking-widest text-[#111827] focus:border-[#0D6E6E]"
              />
              {codeError && (
                <p role="alert" className="text-xs text-red-600">
                  {codeError}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="child-password-input"
                className="block text-sm font-medium text-[#111827]"
              >
                Alphabetic Passcode
              </label>
              <input
                id="child-password-input"
                type="text"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                value={password}
                onPaste={(e) => {
                  const text = e.clipboardData.getData('text');
                  if (handleSmartPaste(text)) {
                    e.preventDefault();
                  }
                }}
                onChange={(e) => {
                  setPassword(sanitizePasswordFieldTyping(e.target.value));
                  setPasswordError(null);
                  setSubmitError(null);
                }}
                placeholder="e.g. KPMQVXWR"
                aria-invalid={Boolean(passwordError)}
                className="w-full min-h-[48px] px-4 py-3 rounded-xl border border-[#D1D5DB] font-mono tabular-nums text-lg tracking-wider uppercase text-[#111827] focus:border-[#0D6E6E]"
              />
              {passwordError && (
                <p role="alert" className="text-xs text-red-600">
                  {passwordError}
                </p>
              )}
            </div>

            {submitError && (
              <div
                role="alert"
                className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700"
              >
                {submitError}
              </div>
            )}

            <button
              type="submit"
              disabled={verifying}
              className="w-full min-h-[48px] px-5 py-3 rounded-xl bg-[#0D6E6E] text-white text-sm font-semibold hover:bg-[#0B5A5A] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {verifying ? 'Verifying Code & Password…' : 'Verify & Choose Permissions'}
            </button>
          </form>

          <div className="pt-4 border-t border-[#E5E9F0] flex items-center gap-2 text-xs text-[#6B7280]">
            <Lock className="w-3.5 h-3.5 shrink-0" />
            <span>You stay in control: you can disable any permission or stop supervision anytime.</span>
          </div>
        </section>
      ) : (
        <section className="bg-white border border-[#E5E9F0] rounded-2xl p-6 sm:p-8 max-w-2xl mx-auto space-y-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-medium text-[#15803D]">
              <CheckCircle2 className="w-4 h-4" />
              <span>Code Matched with {matchedSession?.parentLabel} · Step 2 of 2</span>
            </div>
            <h1 className="text-2xl font-bold text-[#111827]">Choose what to share</h1>
            <p className="text-sm text-[#4B5563]">
              Every permission below is optional and decided on this phone. You can change any toggle
              or tap &ldquo;Stop Supervision&rdquo; whenever you want.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-end gap-3 p-4 rounded-xl bg-[#F2FAFA] border border-[#0D6E6E]/25">
            <div className="flex-1 space-y-1.5">
              <label htmlFor="child-device-name" className="block text-xs font-semibold text-[#0D6E6E]">
                Name for this child&rsquo;s phone (visible in Parent switcher)
              </label>
              <input
                id="child-device-name"
                type="text"
                maxLength={60}
                value={childLabel}
                onChange={(e) => setChildLabel(e.target.value)}
                placeholder="e.g. Aarav's Phone or Child 2"
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-[#D1D5DB] bg-white text-sm text-[#111827]"
              />
            </div>
            <button
              type="button"
              disabled={completing}
              onClick={() => void handleApprovePairing()}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#0D6E6E] text-white text-sm font-semibold hover:bg-[#0B5A5A] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {completing ? 'Connecting…' : 'Connect & Approve'}
            </button>
          </div>

          {/* Granular Permission Switches */}
          <div className="divide-y divide-[#E5E9F0] border border-[#E5E9F0] rounded-xl overflow-hidden">
            {[
              {
                key: 'allowLocation' as const,
                title: 'Live Location Sharing',
                desc: 'Share your live GPS position on the parent map. Optional — decided during setup.',
                icon: MapPin,
              },
              {
                key: 'allowAppUsage' as const,
                title: 'App Usage, New Installs & Time Limits',
                desc: 'Share most-used Android apps, notify parent on new app installs, and allow Family Link time limits or hiding.',
                icon: AppWindow,
              },
              {
                key: 'allowMessages' as const,
                title: 'Incoming Message Safety Scanner',
                desc: 'Flags scams, threats, or stranger danger on parent First Page. Normal messages auto-delete in 7 days.',
                icon: MessageSquare,
              },
              {
                key: 'allowFolders' as const,
                title: 'Selected Folder Access',
                desc: 'Let you pick specific Android folders (like Downloads or School Notes) for parent review.',
                icon: FolderOpen,
              },
              {
                key: 'allowContacts' as const,
                title: 'Phone Contacts Visibility',
                desc: 'Let your parent see how many contacts you have and the contacts you sync.',
                icon: Users,
              },
              {
                key: 'allowRing' as const,
                title: 'Remote Phone Ring Alert',
                desc: 'Allow your parent to ring this phone loudly if it is misplaced or urgent.',
                icon: BellRing,
              },
              {
                key: 'allowCheckIn' as const,
                title: 'Safe Check-In & Emergency SOS',
                desc: 'Enable one-tap "I am safe" updates and emergency SOS alerts to your parent.',
                icon: ShieldAlert,
              },
            ].map((item) => {
              const Icon = item.icon;
              const enabled = permissions[item.key];
              return (
                <div
                  key={item.key}
                  className="p-4 flex items-center justify-between gap-4 bg-white"
                >
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-lg bg-[#F7F8FA] text-[#0D6E6E] flex items-center justify-center shrink-0 mt-0.5">
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="space-y-0.5">
                      <div className="text-sm font-semibold text-[#111827]">{item.title}</div>
                      <p className="text-xs text-[#4B5563] leading-relaxed">{item.desc}</p>
                    </div>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    aria-label={`Toggle ${item.title}`}
                    onClick={() => togglePermission(item.key)}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                      enabled ? 'bg-[#0D6E6E]' : 'bg-[#D1D5DB]'
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                        enabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              );
            })}
          </div>

          {/* Transparent Anti-Uninstall & Guardian Protection Notice (Play Protect Compliant) */}
          <div className="p-4 rounded-xl bg-[#F7F8FA] border border-[#E5E9F0] flex items-start gap-3 text-xs text-[#374151]">
            <Lock className="w-4 h-4 text-[#0D6E6E] shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold text-[#111827]">
                {matchedSession?.tamperLockEnabled
                  ? 'Anti-Uninstall Guardian PIN Lock is Pre-Enabled by Parent'
                  : 'Transparent Supervision & Anti-Tamper Rules'}
              </div>
              <p className="text-[#4B5563] leading-relaxed">
                {matchedSession?.tamperLockEnabled
                  ? `${matchedSession.parentLabel} set a Guardian PIN during setup. Turning off safety shields or stopping supervision requires their PIN (or a transparent 24-hour cooling-off notice).`
                  : `Your parent can also enable a Guardian PIN and Android uninstall lock to prevent accidental removal, while keeping supervision 100% visible under Google Play Protect rules.`}
              </p>
            </div>
          </div>

          {submitError && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700"
            >
              {submitError}
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2">
            <div className="flex items-center gap-2 text-xs text-[#4B5563]">
              <HeartHandshake className="w-4 h-4 text-[#0D6E6E] shrink-0" />
              <span>Pairing with {matchedSession?.parentLabel}</span>
            </div>
            <button
              type="button"
              disabled={completing}
              onClick={() => void handleApprovePairing()}
              className="min-h-[48px] px-6 py-3 rounded-xl bg-[#0D6E6E] text-white text-sm font-semibold hover:bg-[#0B5A5A] disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
            >
              {completing ? 'Activating Supervision…' : 'Approve & Pair Device'}
            </button>
          </div>
        </section>
      )}

      {scannerOpen && (
        <QrScannerModal
          onScanned={handleQrScanned}
          onClose={() => setScannerOpen(false)}
        />
      )}
    </main>
  );
};

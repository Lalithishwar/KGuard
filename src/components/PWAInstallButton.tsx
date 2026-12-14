import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  CloudCog,
  Copy,
  Download,
  Globe,
  ShieldCheck,
  Smartphone,
  Terminal,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const currentUrl = typeof window !== 'undefined' ? window.location.origin : '';

  const handlePrimaryClick = async () => {
    if (isInstallable) {
      const accepted = await install();
      if (accepted) return;
    }
    setShowGuide(true);
  };

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(currentUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // Clipboard blocked in sandbox
    }
  };

  if (isInstalled) {
    return null;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void handlePrimaryClick()}
        aria-label={isInstallable ? 'Install Android App' : 'Get Android App / APK'}
        className="min-h-[38px] sm:min-h-[40px] px-2.5 sm:px-3.5 py-2 rounded-xl border border-[#D1D5DB] bg-white text-xs font-semibold text-[#111827] hover:bg-[#F3F4F6] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
      >
        <Download className="w-3.5 h-3.5 text-[#0D6E6E]" />
        <span className="sm:hidden">{isInstallable ? 'Install' : 'APK'}</span>
        <span className="hidden sm:inline">
          {isInstallable ? 'Install Android App' : 'Get Android App / APK'}
        </span>
      </button>

      {showGuide &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="android-apk-modal-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 overflow-y-auto"
          >
            <div className="w-full max-w-lg rounded-2xl bg-white border border-[#E5E9F0] p-6 shadow-xl space-y-5 my-auto">
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0D6E6E]">
                    <Smartphone className="w-4 h-4" />
                    <span>Native Android 24/7 APK &amp; Web Setup</span>
                  </div>
                  <h2 id="android-apk-modal-title" className="text-lg font-bold text-[#111827]">
                    Get the Real Native KinGuard.apk
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  aria-label="Close Android App and APK guide"
                  className="min-h-[36px] min-w-[36px] rounded-lg border border-[#E5E9F0] flex items-center justify-center text-[#4B5563] hover:bg-[#F3F4F6] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Cross-network & 24/7 assurance */}
              <div className="p-3.5 rounded-xl bg-[#F2FAFA] border border-[#0D6E6E]/20 flex items-start gap-2.5 text-xs text-[#1F2937]">
                <Globe className="w-4 h-4 text-[#0D6E6E] shrink-0 mt-0.5" />
                <span>
                  <strong className="font-semibold text-[#111827]">
                    Works anywhere on 4G/5G or Wi-Fi:
                  </strong>{' '}
                  Parent and Child never need the same Wi-Fi. Our native Kotlin background services
                  talk directly to Firebase Cloud over HTTPS even when the child phone is locked or
                  restarted.
                </span>
              </div>

              <div className="space-y-3 text-sm">
                {/* Option 1: 1-Click GitHub Cloud APK Builder */}
                <div className="p-4 rounded-xl border-2 border-[#0D6E6E]/30 bg-[#F2FAFA]/60 space-y-2.5">
                  <div className="flex items-center gap-1.5 font-bold text-[#111827]">
                    <CloudCog className="w-4 h-4 text-[#0D6E6E]" />
                    <span>Option 1 · 1-Click Cloud Native APK (Recommended · Free)</span>
                  </div>
                  <p className="text-xs text-[#374151] leading-relaxed">
                    All <strong>11 native Android Kotlin services</strong> (24/7 GPS Foreground
                    Service, Silent-Override Remote Ring, Notification Listener, Accessibility App
                    Blocker, Guardian Lock Screen, Device Admin Uninstall Lock, Call Log Observer &amp;
                    One-Time Camera Permission) plus the automated builder{' '}
                    <code>.github/workflows/build-kinguard-apk.yml</code> are already built into
                    this project!
                  </p>
                  <ol className="text-xs text-[#1F2937] space-y-1.5 list-decimal list-inside font-medium">
                    <li>Push or export this project to a free GitHub repository.</li>
                    <li>
                      Open the <strong>Actions</strong> tab →{' '}
                      <strong>Build KinGuard Native Android APK</strong> (runs automatically in ~3
                      min, zero Android Studio needed).
                    </li>
                    <li>
                      Download the signed <strong>KinGuard.apk</strong> from{' '}
                      <strong>Artifacts</strong> or <strong>Releases</strong> and install on the
                      child&rsquo;s Android phone.
                    </li>
                  </ol>
                </div>

                {/* Option 2: Instant Chrome Install (Parent Phone) */}
                <div className="p-4 rounded-xl border border-[#E5E9F0] bg-[#FAFBFD] space-y-2">
                  <div className="flex items-center gap-1.5 font-semibold text-[#111827]">
                    <ShieldCheck className="w-4 h-4 text-[#0D6E6E]" />
                    <span>Option 2 · Instant Parent Dashboard Install (Chrome / Safari)</span>
                  </div>
                  {isIOS ? (
                    <p className="text-xs text-[#4B5563] leading-relaxed">
                      On iPhone, tap <strong>Share</strong> in Safari →{' '}
                      <strong>Add to Home Screen</strong> to use the Parent Dashboard full-screen.
                    </p>
                  ) : (
                    <p className="text-xs text-[#4B5563] leading-relaxed">
                      On the Parent&rsquo;s phone, open this URL in <strong>Chrome</strong> → tap{' '}
                      <strong>⋮ → Install app</strong> for instant full-screen Parent Dashboard
                      access.
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {isInstallable && (
                      <button
                        type="button"
                        onClick={() => void install()}
                        className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Install Now on This Device
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopyUrl()}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#D1D5DB] bg-white text-xs font-medium text-[#111827] hover:bg-[#F3F4F6] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {copiedUrl ? (
                        <Check className="w-3.5 h-3.5 text-[#15803D]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {copiedUrl ? 'App URL Copied' : 'Copy Live App URL'}
                    </button>
                  </div>
                </div>

                {/* Option 3: Local Android Studio Build */}
                <div className="p-4 rounded-xl border border-[#E5E9F0] bg-[#FAFBFD] space-y-1.5">
                  <div className="flex items-center gap-1.5 font-semibold text-[#111827]">
                    <Terminal className="w-4 h-4 text-[#0D6E6E]" />
                    <span>Option 3 · Local PC / Android Studio Build</span>
                  </div>
                  <p className="text-xs text-[#4B5563] leading-relaxed">
                    Run{' '}
                    <code>
                      npm run build &amp;&amp; npx cap add android &amp;&amp; node
                      scripts/apply-native-android.mjs &amp;&amp; npx cap sync android
                    </code>{' '}
                    and open <code>android/</code> in Android Studio. Full details in{' '}
                    <code>ANDROID_APK_GUIDE.md</code>.
                  </p>
                </div>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="min-h-[42px] px-5 py-2 rounded-xl bg-[#0D6E6E] text-white text-sm font-semibold hover:bg-[#0B5A5A] cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};

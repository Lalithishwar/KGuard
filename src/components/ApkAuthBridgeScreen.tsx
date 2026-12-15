import React, { useCallback, useEffect, useState } from 'react';
import {
  getRedirectResult,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  type UserCredential,
} from 'firebase/auth';
import { CheckCircle2, ExternalLink, LogIn, ShieldCheck } from 'lucide-react';
import { auth, googleProvider } from '../lib/firebase';

function buildApkDeepLink(idToken: string, accessToken: string): string {
  const params = new URLSearchParams();
  if (idToken) params.set('id_token', idToken);
  if (accessToken) params.set('access_token', accessToken);
  return `kinguard://auth#${params.toString()}`;
}

export const ApkAuthBridgeScreen: React.FC = () => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [returnDeepLink, setReturnDeepLink] = useState<string | null>(null);
  const [signedInEmail, setSignedInEmail] = useState<string | null>(null);

  const finalizeAndReturnToApk = useCallback((result: UserCredential) => {
    const cred = GoogleAuthProvider.credentialFromResult(result);
    const idToken = cred?.idToken ?? '';
    const accessToken = cred?.accessToken ?? '';
    if (!idToken && !accessToken) {
      setError('Google sign-in succeeded, but no OAuth token was returned. Please tap Continue again.');
      return;
    }
    const deepLink = buildApkDeepLink(idToken, accessToken);
    setSignedInEmail(result.user.email ?? 'Google Account');
    setReturnDeepLink(deepLink);
    // Immediately jump back into KinGuard.apk via Android deep link
    window.location.href = deepLink;
  }, []);

  useEffect(() => {
    let active = true;
    void getRedirectResult(auth)
      .then((res) => {
        if (active && res) {
          finalizeAndReturnToApk(res);
        }
      })
      .catch((err) => {
        if (active && err instanceof Error) {
          setError(err.message);
        }
      });
    return () => {
      active = false;
    };
  }, [finalizeAndReturnToApk]);

  const handleContinueWithGoogle = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await signInWithPopup(auth, googleProvider);
      finalizeAndReturnToApk(result);
    } catch (err) {
      const code = (err as { code?: string })?.code ?? '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment'
      ) {
        await signInWithRedirect(auth, googleProvider);
        return;
      }
      if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
        setError(err instanceof Error ? err.message : 'Unable to complete Google Sign-In.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F7F8FA] flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white border border-[#E5E9F0] rounded-2xl p-6 sm:p-8 shadow-sm space-y-6 text-center">
        <div className="w-14 h-14 rounded-2xl bg-[#F2FAFA] text-[#0D6E6E] mx-auto flex items-center justify-center">
          <ShieldCheck className="w-8 h-8" />
        </div>

        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#0D6E6E]">
            KinGuard Android APK Sign-In
          </div>
          <h1 className="text-xl font-bold text-[#111827]">
            {returnDeepLink ? 'Signed In — Returning to KinGuard' : 'Connect Your Google Account'}
          </h1>
          <p className="text-sm text-[#4B5563] leading-relaxed">
            {returnDeepLink
              ? `Authenticated as ${signedInEmail}. If Android did not switch back automatically, tap the button below to open KinGuard.`
              : 'Sign in with Google here in Chrome to securely connect your KinGuard Android APK to Firebase Cloud Sync.'}
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 text-left"
          >
            {error}
          </div>
        )}

        {returnDeepLink ? (
          <div className="space-y-3">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#15803D] bg-emerald-50 px-3 py-1.5 rounded-lg">
              <CheckCircle2 className="w-4 h-4" />
              <span>Google Account Verified</span>
            </div>
            <a
              href={returnDeepLink}
              className="w-full min-h-[48px] px-5 py-3 rounded-xl bg-[#0D6E6E] text-white text-sm font-semibold hover:bg-[#0B5A5A] inline-flex items-center justify-center gap-2 transition-colors"
            >
              <ExternalLink className="w-4 h-4" />
              Open KinGuard App Now
            </a>
          </div>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleContinueWithGoogle()}
            className="w-full min-h-[48px] px-5 py-3 rounded-xl bg-[#0D6E6E] text-white text-sm font-semibold hover:bg-[#0B5A5A] disabled:opacity-50 inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <LogIn className="w-4 h-4" />
            {busy ? 'Opening Google Sign-In…' : 'Continue with Google Account'}
          </button>
        )}
      </div>
    </div>
  );
};

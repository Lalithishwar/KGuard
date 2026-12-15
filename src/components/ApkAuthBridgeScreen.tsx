import React, { useCallback, useEffect, useState } from 'react';
import {
  getRedirectResult,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  type UserCredential,
} from 'firebase/auth';
import { CheckCircle2, ExternalLink, LogIn, RefreshCw, ShieldCheck } from 'lucide-react';
import { auth, googleProvider } from '../lib/firebase';

const LAST_APK_AUTH_KEY = 'kinguard_apk_auth_deeplink_v1';

function buildApkDeepLink(idToken: string, accessToken: string): string {
  const params = new URLSearchParams();
  if (idToken) params.set('id_token', idToken);
  if (accessToken) params.set('access_token', accessToken);
  return `kinguard://auth#${params.toString()}`;
}

function buildIntentFallbackUrl(idToken: string, accessToken: string): string {
  const params = new URLSearchParams();
  if (idToken) params.set('id_token', idToken);
  if (accessToken) params.set('access_token', accessToken);
  return `intent://auth?${params.toString()}#Intent;scheme=kinguard;package=org.kinguard.familysafety;end`;
}

export const ApkAuthBridgeScreen: React.FC = () => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [returnDeepLink, setReturnDeepLink] = useState<string | null>(() => {
    try {
      const raw = window.sessionStorage.getItem(LAST_APK_AUTH_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { deepLink?: string; savedAtMs?: number };
      // Only reuse a fresh token from the last 5 minutes in the same Custom Tab session
      if (parsed.deepLink && parsed.savedAtMs && Date.now() - parsed.savedAtMs < 5 * 60 * 1000) {
        return parsed.deepLink;
      }
    } catch {
      // ignore
    }
    return null;
  });
  const [intentFallbackLink, setIntentFallbackLink] = useState<string | null>(null);
  const [signedInEmail, setSignedInEmail] = useState<string | null>(null);

  const finalizeAndReturnToApk = useCallback((result: UserCredential) => {
    const cred = GoogleAuthProvider.credentialFromResult(result);
    const idToken = cred?.idToken ?? '';
    const accessToken = cred?.accessToken ?? '';
    if (!idToken && !accessToken) {
      setError('Google sign-in completed, but no login token was returned. Please tap Sign in with Google again.');
      return;
    }
    const deepLink = buildApkDeepLink(idToken, accessToken);
    const intentLink = buildIntentFallbackUrl(idToken, accessToken);
    setSignedInEmail(result.user.email ?? 'Google Account');
    setReturnDeepLink(deepLink);
    setIntentFallbackLink(intentLink);
    try {
      window.sessionStorage.setItem(
        LAST_APK_AUTH_KEY,
        JSON.stringify({ deepLink, savedAtMs: Date.now() })
      );
    } catch {
      // ignore
    }
    // Always keep the "Open KinGuard App Now" button visible on screen AND attempt instant auto-return
    window.setTimeout(() => {
      window.location.href = deepLink;
    }, 350);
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
      if (code === 'auth/operation-not-supported-in-this-environment') {
        await signInWithRedirect(auth, googleProvider);
        return;
      }
      if (code === 'auth/popup-blocked') {
        setError('Your browser blocked the Google popup. Please tap the button once more to allow Google Sign-In.');
      } else if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
        setError(err instanceof Error ? err.message : 'Unable to complete Google Sign-In. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchAccount = () => {
    try {
      window.sessionStorage.removeItem(LAST_APK_AUTH_KEY);
    } catch {
      // ignore
    }
    setReturnDeepLink(null);
    setIntentFallbackLink(null);
    setSignedInEmail(null);
    void handleContinueWithGoogle();
  };

  return (
    <div className="min-h-screen bg-[#F7F8FA] flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white border border-[#E5E9F0] rounded-2xl p-6 sm:p-8 shadow-sm space-y-6 text-center">
        <div className="w-14 h-14 rounded-2xl bg-[#F2FAFA] text-[#0D6E6E] mx-auto flex items-center justify-center">
          <ShieldCheck className="w-8 h-8" />
        </div>

        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#0D6E6E]">
            KinGuard Verified Sign-In
          </div>
          <h1 className="text-xl font-bold text-[#111827]">
            {returnDeepLink ? 'Login Successful — Go Back to KinGuard' : 'Single Sign-In for KinGuard APK'}
          </h1>
          <p className="text-sm text-[#4B5563] leading-relaxed">
            {returnDeepLink
              ? `Signed in as ${signedInEmail ?? 'your Google Account'}. Tap the button below to return to KinGuard APK — you will already be logged in.`
              : 'Tap once below to sign in with Google on KinGuard’s verified Firebase domain. Once done, you will return directly to KinGuard APK already signed in.'}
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
              className="w-full min-h-[50px] px-5 py-3 rounded-xl bg-[#0D6E6E] text-white text-sm font-bold hover:bg-[#0B5A5A] inline-flex items-center justify-center gap-2 transition-colors shadow-sm"
            >
              <ExternalLink className="w-4 h-4" />
              Go Back to KinGuard App
            </a>

            {intentFallbackLink && (
              <a
                href={intentFallbackLink}
                className="w-full min-h-[42px] px-4 py-2 rounded-xl border border-[#D1D5DB] bg-white text-xs font-semibold text-[#374151] hover:bg-[#F3F4F6] inline-flex items-center justify-center gap-2 transition-colors"
              >
                Alternative Android App Return Link
              </a>
            )}

            <button
              type="button"
              onClick={handleSwitchAccount}
              className="w-full min-h-[38px] px-4 py-2 text-xs font-medium text-[#6B7280] hover:text-[#111827] inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Use a different Google account
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleContinueWithGoogle()}
            className="w-full min-h-[50px] px-5 py-3 rounded-xl bg-[#0D6E6E] text-white text-sm font-bold hover:bg-[#0B5A5A] disabled:opacity-50 inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <LogIn className="w-4 h-4" />
            {busy ? 'Opening Google Sign-In…' : 'Sign in with Google'}
          </button>
        )}
      </div>
    </div>
  );
};

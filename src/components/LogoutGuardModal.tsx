import React, { useState } from 'react';
import { AlertTriangle, KeyRound, Lock, LogOut, X } from 'lucide-react';
import { normalizeGuardianPin } from '../utils/appControls';
import { verifyLogoutGuardianPin, type LogoutRequirement } from '../utils/logoutGuard';

interface LogoutGuardModalProps {
  requirement: LogoutRequirement;
  onWrongPinAttempt?: () => Promise<void> | void;
  onConfirmLogout: () => Promise<void> | void;
  onClose: () => void;
}

export const LogoutGuardModal: React.FC<LogoutGuardModalProps> = ({
  requirement,
  onWrongPinAttempt,
  onConfirmLogout,
  onClose,
}) => {
  const [pinEntry, setPinEntry] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [confirmStep, setConfirmStep] = useState<1 | 2>(1);
  const [busy, setBusy] = useState(false);

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (requirement.mode !== 'pin') return;
    const clean = normalizeGuardianPin(pinEntry);
    if (clean.length < 4) {
      setPinError('Enter your 4 to 6 digit Guardian PIN.');
      return;
    }
    if (!verifyLogoutGuardianPin(clean, requirement)) {
      setPinError('Incorrect Guardian PIN. Logout blocked.');
      await onWrongPinAttempt?.();
      return;
    }
    setBusy(true);
    try {
      await onConfirmLogout();
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDoubleStep = async () => {
    if (confirmStep === 1) {
      setConfirmStep(2);
      return;
    }
    setBusy(true);
    try {
      await onConfirmLogout();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="logout-guard-title"
      data-testid="logout-guard-modal"
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="max-w-sm w-full bg-white rounded-2xl border border-[#E5E9F0] p-6 space-y-4 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                requirement.mode === 'pin'
                  ? 'bg-[#E6F4F4] text-[#0D6E6E]'
                  : 'bg-[#FEF3C7] text-[#B45309]'
              }`}
            >
              {requirement.mode === 'pin' ? (
                <Lock className="w-5 h-5" />
              ) : (
                <AlertTriangle className="w-5 h-5" />
              )}
            </div>
            <div>
              <h2 id="logout-guard-title" className="text-base font-bold text-[#111827]">
                {requirement.mode === 'pin'
                  ? 'Guardian PIN Required'
                  : confirmStep === 1
                  ? 'Do You Really Want to Log Out?'
                  : 'Final Confirmation to Log Out'}
              </h2>
              <p className="text-xs text-[#6B7280] mt-0.5">
                {requirement.mode === 'pin'
                  ? 'Protected by the same Parent Guardian PIN used for supervision protection.'
                  : `Step ${confirmStep} of 2 · Prevents accidental sign-out`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cancel Sign Out"
            className="p-1.5 rounded-lg text-[#6B7280] hover:bg-[#F3F4F6] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {requirement.mode === 'pin' ? (
          <form onSubmit={(e) => void handlePinSubmit(e)} className="space-y-3">
            <div className="space-y-1.5">
              <label
                htmlFor="logout-pin-input"
                className="text-xs font-medium text-[#374151] inline-flex items-center gap-1.5"
              >
                <KeyRound className="w-3.5 h-3.5 text-[#0D6E6E]" />
                Enter Parent Guardian PIN (4–6 digits)
              </label>
              <input
                id="logout-pin-input"
                data-testid="logout-pin-input"
                type="password"
                inputMode="numeric"
                maxLength={6}
                autoFocus
                value={pinEntry}
                onChange={(e) => {
                  setPinEntry(normalizeGuardianPin(e.target.value));
                  setPinError(null);
                }}
                placeholder="••••"
                className="w-full min-h-[44px] px-4 py-2 rounded-xl border border-[#D1D5DB] text-center font-mono text-lg tracking-widest"
              />
            </div>

            {pinError && (
              <p
                role="alert"
                className="text-xs text-red-700 bg-red-50 border border-red-200 px-3 py-2 rounded-lg"
              >
                {pinError}
              </p>
            )}

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 min-h-[42px] px-3 py-2 rounded-xl border border-[#D1D5DB] text-xs font-semibold text-[#374151] hover:bg-[#F3F4F6] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || pinEntry.length < 4}
                data-testid="confirm-pin-logout-btn"
                className="flex-1 min-h-[42px] px-3 py-2 rounded-xl bg-[#DC2626] text-white text-xs font-semibold hover:bg-[#B91C1C] disabled:opacity-50 inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                {busy ? 'Signing out…' : 'Verify & Log Out'}
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-4">
            <p className="text-xs text-[#374151] leading-relaxed bg-[#F9FAFB] border border-[#E5E9F0] rounded-xl p-3">
              {confirmStep === 1
                ? 'Do you really want to log out? Logging out disconnects cloud sync on this device until you sign in again.'
                : 'Second check: Are you completely sure you want to log out right now? Set a Guardian PIN in Anti-Tamper to require a PIN next time.'}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 min-h-[42px] px-3 py-2 rounded-xl border border-[#D1D5DB] text-xs font-semibold text-[#374151] hover:bg-[#F3F4F6] cursor-pointer"
              >
                Stay Signed In
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmDoubleStep()}
                data-testid={confirmStep === 1 ? 'logout-step1-btn' : 'logout-step2-btn'}
                className={`flex-1 min-h-[42px] px-3 py-2 rounded-xl text-white text-xs font-semibold disabled:opacity-50 inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                  confirmStep === 1
                    ? 'bg-[#D97706] hover:bg-[#B45309]'
                    : 'bg-[#DC2626] hover:bg-[#B91C1C]'
                }`}
              >
                <LogOut className="w-3.5 h-3.5" />
                {busy
                  ? 'Signing out…'
                  : confirmStep === 1
                  ? 'Yes, Log Out (1/2)'
                  : 'Confirm Log Out (2/2)'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

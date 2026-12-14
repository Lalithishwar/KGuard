import React, { useEffect, useState } from 'react';
import { AlertTriangle, Clock, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import type { DowntimeStatus } from '../utils/osControls';
import { formatLockCountdown } from '../utils/osControls';
import { verifyGuardianPin } from '../utils/appControls';

interface ChildDowntimeOverlayProps {
  downtime: DowntimeStatus;
  pairingId: string;
  guardianPinHash: string;
  parentLabel: string;
  onUnlockWithPin: () => Promise<void>;
  onEmergencySos: () => Promise<void>;
}

export const ChildDowntimeOverlay: React.FC<ChildDowntimeOverlayProps> = ({
  downtime,
  pairingId,
  guardianPinHash,
  parentLabel,
  onUnlockWithPin,
  onEmergencySos,
}) => {
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const snapshotRef = React.useRef<{ remainingMs: number; capturedAtMs: number }>({
    remainingMs: downtime.remainingMs,
    capturedAtMs: Date.now(),
  });

  useEffect(() => {
    snapshotRef.current = {
      remainingMs: downtime.remainingMs,
      capturedAtMs: Date.now(),
    };
    setNowMs(Date.now());
  }, [downtime.remainingMs, downtime.reason, downtime.isLocked]);

  useEffect(() => {
    if (!downtime.isLocked) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [downtime.isLocked]);

  if (!downtime.isLocked) return null;

  const elapsedMs = Math.max(0, nowMs - snapshotRef.current.capturedAtMs);
  const remainingLive = Math.max(0, snapshotRef.current.remainingMs - elapsedMs);

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError(null);
    if (!guardianPinHash) {
      setUnlocking(true);
      try {
        await onUnlockWithPin();
      } finally {
        setUnlocking(false);
      }
      return;
    }

    if (!verifyGuardianPin(pinInput, pairingId, guardianPinHash)) {
      setPinError('Incorrect Guardian PIN. Ask your parent to unlock downtime early.');
      return;
    }

    setUnlocking(true);
    try {
      await onUnlockWithPin();
      setPinInput('');
    } finally {
      setUnlocking(false);
    }
  };

  return (
    <div
      data-testid="child-downtime-overlay"
      className="rounded-2xl border-2 border-[#0D6E6E] bg-[#0F172A] text-white p-5 sm:p-6 space-y-5 shadow-lg"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-12 h-12 rounded-2xl bg-[#0D6E6E] text-white flex items-center justify-center shrink-0">
            <Lock className="w-6 h-6" />
          </div>
          <div>
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#5EEAD4]">
              <Clock className="w-3.5 h-3.5" />
              {downtime.reason === 'instant_lock' ? 'Instant Study / Focus Lock' : 'Scheduled Bedtime Downtime'}
            </span>
            <h2 className="text-lg sm:text-xl font-bold mt-1">{downtime.label}</h2>
            <p className="text-xs sm:text-sm text-[#94A3B8] mt-1">
              Set by {parentLabel}. Entertainment apps are paused until{' '}
              <strong className="text-white">{downtime.unlocksAtLabel}</strong>. Emergency SOS always stays available.
            </p>
          </div>
        </div>

        <div className="px-4 py-2.5 rounded-xl bg-[#1E293B] border border-[#334155] text-right">
          <p className="text-[10px] uppercase tracking-wider text-[#94A3B8] font-semibold">
            Time Remaining
          </p>
          <p className="text-xl font-mono font-bold text-[#5EEAD4] tabular-nums mt-0.5">
            {formatLockCountdown(remainingLive)}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-[#1E293B]">
        {/* Guardian PIN Unlock */}
        <form onSubmit={handlePinSubmit} className="bg-[#1E293B] rounded-xl p-3.5 space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#E2E8F0]">
            <KeyRound className="w-3.5 h-3.5 text-[#5EEAD4]" />
            Parent Guardian PIN Early Unlock
          </div>
          <div className="flex gap-2">
            <input
              type="password"
              inputMode="numeric"
              maxLength={6}
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder={guardianPinHash ? 'Enter 4-6 digit PIN' : 'Tap Unlock'}
              className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#0F172A] border border-[#334155] text-sm font-mono tracking-widest text-white placeholder-[#64748B]"
            />
            <button
              type="submit"
              disabled={unlocking}
              className="px-3.5 py-2 rounded-lg bg-[#0D6E6E] hover:bg-[#0F8080] text-white text-xs font-semibold shrink-0 disabled:opacity-50"
            >
              {unlocking ? 'Unlocking...' : 'Unlock'}
            </button>
          </div>
          {pinError && <p className="text-[11px] text-[#FCA5A5]">{pinError}</p>}
        </form>

        {/* Emergency SOS Always Allowed */}
        <div className="bg-[#1E293B] rounded-xl p-3.5 flex flex-col justify-between gap-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#FCA5A5]">
            <ShieldCheck className="w-3.5 h-3.5" />
            Emergency Access Never Blocked
          </div>
          <button
            type="button"
            onClick={onEmergencySos}
            className="w-full py-2.5 px-4 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-bold flex items-center justify-center gap-2"
          >
            <AlertTriangle className="w-4 h-4" />
            Send Emergency SOS to {parentLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

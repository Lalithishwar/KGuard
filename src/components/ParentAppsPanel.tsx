import React, { useMemo, useState } from 'react';
import {
  AppWindow,
  Clock,
  Eye,
  EyeOff,
  Lock,
  Moon,
  ShieldOff,
  Sparkles,
  Unlock,
} from 'lucide-react';
import type { PairingSession, ProtectionConfig, TrackedApp } from '../types';
import {
  formatDurationMinutes,
  getAppAccessStatus,
  getTotalScreenMinutes,
  rankAppsByUsage,
} from '../utils/appControls';
import { evaluateDowntimeStatus, formatLockCountdown } from '../utils/osControls';
import { formatRelativeTime } from '../utils/pairing';

interface ParentAppsPanelProps {
  session: PairingSession;
  apps: TrackedApp[];
  onUpdateAppControl: (
    appId: string,
    updates: { dailyLimitMinutes?: number; isHidden?: boolean; isNewlyInstalled?: boolean }
  ) => Promise<void>;
  onUpdateSchedule: (config: Partial<ProtectionConfig>) => Promise<void>;
}

const LIMIT_OPTIONS = [
  { value: 0, label: 'No limit' },
  { value: 15, label: '15m / day' },
  { value: 30, label: '30m / day' },
  { value: 45, label: '45m / day' },
  { value: 60, label: '1h / day' },
  { value: 90, label: '1h 30m / day' },
  { value: 120, label: '2h / day' },
];

export const ParentAppsPanel: React.FC<ParentAppsPanelProps> = ({
  session,
  apps,
  onUpdateAppControl,
  onUpdateSchedule,
}) => {
  const [dailyCap, setDailyCap] = useState(session.dailyScreenLimitMinutes);
  const [bedStart, setBedStart] = useState(session.bedtimeStart || '21:30');
  const [bedEnd, setBedEnd] = useState(session.bedtimeEnd || '07:00');
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [scheduleSaved, setScheduleSaved] = useState(false);
  const [lockBusy, setLockBusy] = useState(false);

  const rankedApps = useMemo(() => rankAppsByUsage(apps), [apps]);
  const totalMinutes = useMemo(() => getTotalScreenMinutes(apps), [apps]);
  const maxMinutes = useMemo(
    () => Math.max(1, ...rankedApps.map((a) => a.minutesUsedToday)),
    [rankedApps]
  );

  const newApps = useMemo(() => rankedApps.filter((a) => a.isNewlyInstalled), [rankedApps]);
  const downtime = evaluateDowntimeStatus(session);

  const handleInstantLock = async (minutes: number) => {
    setLockBusy(true);
    try {
      const nextUntil = minutes > 0 ? Date.now() + minutes * 60_000 : 0;
      await onUpdateSchedule({ instantLockUntilMs: nextUntil });
    } finally {
      setLockBusy(false);
    }
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSchedule(true);
    setScheduleSaved(false);
    try {
      await onUpdateSchedule({
        dailyScreenLimitMinutes: dailyCap,
        bedtimeStart: bedStart,
        bedtimeEnd: bedEnd,
      });
      setScheduleSaved(true);
      window.setTimeout(() => setScheduleSaved(false), 2600);
    } finally {
      setSavingSchedule(false);
    }
  };

  if (!session.allowAppUsage) {
    return (
      <section className="bg-white border border-[#E5E9F0] rounded-2xl p-8 text-center space-y-3">
        <div className="w-12 h-12 rounded-xl bg-[#F7F8FA] border border-[#E5E9F0] text-[#6B7280] mx-auto flex items-center justify-center">
          <ShieldOff className="w-6 h-6" />
        </div>
        <h2 className="text-base font-semibold text-[#111827]">
          App usage &amp; restrictions are turned off on {session.childLabel}
        </h2>
        <p className="text-sm text-[#4B5563] max-w-md mx-auto">
          Android Usage Access permission must be granted on the child&rsquo;s device to see most-used
          apps, receive new-install notifications, or apply Family Link style time limits.
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {/* Daily Screen Time & Bedtime Schedule (Family Link style) */}
      <section className="bg-white border border-[#E5E9F0] rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-[#111827]">
              Android App Usage &amp; Restrictions
            </h2>
            <p className="text-xs text-[#4B5563]">
              Ranked by most-used apps today. Hide distracting apps or enforce daily time limits like
              Google Family Link — completely free.
            </p>
          </div>
          <div className="text-left sm:text-right">
            <div className="text-xs text-[#6B7280]">Total Screen Time Today</div>
            <div
              data-testid="parent-total-screen-time"
              className="font-mono tabular-nums text-2xl font-bold text-[#111827]"
            >
              {formatDurationMinutes(totalMinutes)}
              {session.dailyScreenLimitMinutes > 0 && (
                <span className="text-sm font-normal text-[#6B7280]">
                  {' '}
                  / {formatDurationMinutes(session.dailyScreenLimitMinutes)}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Instant Study / Focus Lock Bar */}
        <div
          data-testid="instant-downtime-bar"
          className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            downtime.isLocked
              ? 'bg-[#0F172A] border-[#1E293B] text-white'
              : 'bg-[#F2FAFA] border-[#CCF0EE] text-[#111827]'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <div
              className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                downtime.isLocked ? 'bg-[#0D6E6E] text-white' : 'bg-white text-[#0D6E6E] border border-[#CCF0EE]'
              }`}
            >
              {downtime.isLocked ? <Lock className="w-4 h-4" /> : <Unlock className="w-4 h-4" />}
            </div>
            <div>
              <p className="text-xs sm:text-sm font-bold">
                {downtime.isLocked
                  ? `${downtime.label} (${formatLockCountdown(downtime.remainingMs)} left)`
                  : 'Instant Study / Focus Lock'}
              </p>
              <p className={`text-xs mt-0.5 ${downtime.isLocked ? 'text-[#94A3B8]' : 'text-[#4B5563]'}`}>
                {downtime.isLocked
                  ? `Child device displays lock screen until ${downtime.unlocksAtLabel}. Emergency SOS remains active.`
                  : 'Pause distracting apps immediately during homework, dinner, or family time.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {[
              { label: 'Lock 30m', mins: 30 },
              { label: 'Lock 1h', mins: 60 },
              { label: 'Lock 2h', mins: 120 },
            ].map((preset) => (
              <button
                key={preset.mins}
                type="button"
                disabled={lockBusy}
                onClick={() => void handleInstantLock(preset.mins)}
                className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                  downtime.isLocked
                    ? 'bg-[#1E293B] text-white hover:bg-[#334155] border border-[#334155]'
                    : 'bg-[#0D6E6E] text-white hover:bg-[#0B5A5A]'
                }`}
              >
                {preset.label}
              </button>
            ))}
            {downtime.isLocked && downtime.reason === 'instant_lock' && (
              <button
                type="button"
                disabled={lockBusy}
                onClick={() => void handleInstantLock(0)}
                className="min-h-[36px] px-3 py-1.5 rounded-lg bg-emerald-500 text-white text-xs font-bold hover:bg-emerald-600 cursor-pointer disabled:opacity-50"
              >
                Unlock Now
              </button>
            )}
          </div>
        </div>

        <form
          onSubmit={handleSaveSchedule}
          className="p-4 rounded-xl bg-[#F7F8FA] border border-[#E5E9F0] grid sm:grid-cols-4 gap-3 items-end"
        >
          <div className="space-y-1">
            <label htmlFor="daily-screen-cap" className="block text-xs font-medium text-[#374151]">
              Daily Total Cap
            </label>
            <select
              id="daily-screen-cap"
              value={dailyCap}
              onChange={(e) => setDailyCap(Number(e.target.value))}
              className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-[#D1D5DB] bg-white text-sm"
            >
              <option value={0}>Unlimited</option>
              <option value={60}>1 hour</option>
              <option value={120}>2 hours</option>
              <option value={180}>3 hours</option>
              <option value={210}>3h 30m</option>
              <option value={240}>4 hours</option>
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="bedtime-start" className="block text-xs font-medium text-[#374151]">
              <span className="inline-flex items-center gap-1">
                <Moon className="w-3.5 h-3.5 text-[#0D6E6E]" />
                Bedtime Lock
              </span>
            </label>
            <input
              id="bedtime-start"
              type="time"
              value={bedStart}
              onChange={(e) => setBedStart(e.target.value)}
              className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-[#D1D5DB] bg-white text-sm font-mono tabular-nums"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="bedtime-end" className="block text-xs font-medium text-[#374151]">
              Unlock Morning
            </label>
            <input
              id="bedtime-end"
              type="time"
              value={bedEnd}
              onChange={(e) => setBedEnd(e.target.value)}
              className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-[#D1D5DB] bg-white text-sm font-mono tabular-nums"
            />
          </div>

          <button
            type="submit"
            disabled={savingSchedule}
            className="min-h-[40px] px-4 py-2 rounded-lg bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] disabled:opacity-50 transition-colors cursor-pointer"
          >
            {savingSchedule ? 'Saving…' : scheduleSaved ? 'Schedule Saved' : 'Save Schedule'}
          </button>
        </form>

        {/* Newly Installed App Banner inside Apps tab */}
        {newApps.length > 0 && (
          <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-900">
              <Sparkles className="w-4 h-4 text-amber-700" />
              <span>
                {newApps.length} Newly Installed Android App{newApps.length > 1 ? 's' : ''} Pending
                Review
              </span>
            </div>
            <div className="divide-y divide-amber-200/70">
              {newApps.map((app) => (
                <div
                  key={app.id}
                  className="py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div>
                    <div className="text-sm font-semibold text-amber-950">
                      {app.name}{' '}
                      <span className="text-xs font-normal text-amber-800">({app.category})</span>
                    </div>
                    <div className="text-xs text-amber-800 font-mono">
                      {app.packageName} · Installed {formatRelativeTime(app.installedAtMs)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void onUpdateAppControl(app.id, { isHidden: true, isNewlyInstalled: false })
                      }
                      className="min-h-[36px] px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 cursor-pointer"
                    >
                      Hide App
                    </button>
                    <button
                      type="button"
                      onClick={() => void onUpdateAppControl(app.id, { isNewlyInstalled: false })}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-xs font-medium text-amber-950 hover:bg-amber-100 cursor-pointer"
                    >
                      Allow &amp; Dismiss
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Most-Used Apps Ranked List & Per-App Controls */}
        {rankedApps.length === 0 ? (
          <div className="py-10 text-center space-y-2 border-t border-[#E5E9F0]">
            <AppWindow className="w-6 h-6 text-[#9CA3AF] mx-auto" />
            <p className="text-sm font-medium text-[#111827]">No Android apps reported yet</p>
            <p className="text-xs text-[#6B7280]">
              Apps used or newly installed on {session.childLabel} will appear here automatically.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#E5E9F0] border-t border-[#E5E9F0]">
            {rankedApps.map((app, index) => {
              const status = getAppAccessStatus(app, totalMinutes, session.dailyScreenLimitMinutes);
              const pct = Math.min(100, Math.round((app.minutesUsedToday / maxMinutes) * 100));

              return (
                <div
                  key={app.id}
                  className="py-4 flex flex-col md:flex-row md:items-center justify-between gap-4"
                >
                  <div className="flex-1 min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs text-[#6B7280] w-5">#{index + 1}</span>
                      <span className="text-sm font-semibold text-[#111827]">{app.name}</span>
                      <span className="text-xs text-[#6B7280]">{app.category}</span>
                      {app.isNewlyInstalled && (
                        <span className="text-[11px] font-semibold text-amber-800 bg-amber-100 px-2 py-0.5 rounded">
                          New Install
                        </span>
                      )}
                      {status === 'hidden' && (
                        <span className="text-[11px] font-semibold text-red-700 bg-red-50 px-2 py-0.5 rounded">
                          Hidden on Child Phone
                        </span>
                      )}
                      {status === 'app_limit_reached' && (
                        <span className="text-[11px] font-semibold text-amber-800 bg-amber-100 px-2 py-0.5 rounded">
                          Time Limit Reached
                        </span>
                      )}
                    </div>

                    {/* Horizontal usage bar */}
                    <div className="flex items-center gap-3 pl-7">
                      <div className="flex-1 h-2 bg-[#EEF2F6] rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${
                            status === 'hidden'
                              ? 'bg-red-500'
                              : status === 'app_limit_reached'
                              ? 'bg-amber-500'
                              : 'bg-[#0D6E6E]'
                          }`}
                          style={{ width: `${Math.max(4, pct)}%` }}
                        />
                      </div>
                      <span className="font-mono tabular-nums text-xs font-medium text-[#111827] whitespace-nowrap">
                        {formatDurationMinutes(app.minutesUsedToday)}
                        {app.dailyLimitMinutes > 0
                          ? ` / ${formatDurationMinutes(app.dailyLimitMinutes)}`
                          : ''}
                      </span>
                    </div>
                  </div>

                  {/* Per-app time limit & Hide toggle */}
                  <div className="flex flex-wrap items-center gap-2.5 pl-7 md:pl-0 shrink-0">
                    <div className="inline-flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-[#6B7280]" />
                      <select
                        aria-label={`Daily time limit for ${app.name}`}
                        value={app.dailyLimitMinutes}
                        onChange={(e) =>
                          void onUpdateAppControl(app.id, {
                            dailyLimitMinutes: Number(e.target.value),
                          })
                        }
                        className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#D1D5DB] bg-white text-xs text-[#111827] cursor-pointer"
                      >
                        {LIMIT_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        void onUpdateAppControl(app.id, {
                          isHidden: !app.isHidden,
                          isNewlyInstalled: false,
                        })
                      }
                      aria-label={app.isHidden ? `Unhide ${app.name}` : `Hide ${app.name}`}
                      className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                        app.isHidden
                          ? 'bg-red-50 border-red-200 text-red-700 hover:bg-red-100'
                          : 'bg-white border-[#D1D5DB] text-[#374151] hover:bg-[#F3F4F6]'
                      }`}
                    >
                      {app.isHidden ? (
                        <>
                          <Eye className="w-3.5 h-3.5" />
                          Unhide App
                        </>
                      ) : (
                        <>
                          <EyeOff className="w-3.5 h-3.5" />
                          Hide App
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};

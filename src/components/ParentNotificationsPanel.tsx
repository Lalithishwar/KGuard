import React, { useMemo, useState } from 'react';
import { AlertTriangle, Bell, ShieldCheck } from 'lucide-react';
import type { AppNotificationEntry } from '../types';
import { deduplicateNotifications } from '../utils/notificationSync';
import { formatAutoDeleteCountdown, getFlagCategoryLabel } from '../utils/messageSafety';
import { formatRelativeTime } from '../utils/pairing';

interface ParentNotificationsPanelProps {
  notifications: AppNotificationEntry[];
  allowMessages: boolean;
}

export const ParentNotificationsPanel: React.FC<ParentNotificationsPanelProps> = ({
  notifications,
  allowMessages,
}) => {
  const [selectedApp, setSelectedApp] = useState<string>('ALL');

  const uniqueList = useMemo(() => deduplicateNotifications(notifications), [notifications]);

  const appNames = useMemo(() => {
    const set = new Set<string>();
    uniqueList.forEach((n) => set.add(n.appName));
    return Array.from(set).sort();
  }, [uniqueList]);

  const filtered = useMemo(() => {
    if (selectedApp === 'ALL') return uniqueList;
    if (selectedApp === 'FLAGGED') return uniqueList.filter((n) => n.severity !== 'safe');
    return uniqueList.filter((n) => n.appName === selectedApp);
  }, [uniqueList, selectedApp]);

  const flaggedCount = useMemo(
    () => uniqueList.filter((n) => n.severity !== 'safe').length,
    [uniqueList]
  );

  if (!allowMessages) {
    return (
      <div className="bg-white rounded-2xl border border-[#E5E9F0] p-6 text-center space-y-2">
        <Bell className="w-8 h-8 text-[#9CA3AF] mx-auto" />
        <p className="text-sm font-semibold text-[#111827]">Live Notification Sync Disabled</p>
        <p className="text-xs text-[#6B7280] max-w-md mx-auto">
          Enable Message &amp; Notification Safety on the child device to receive real-time synced app
          notifications from WhatsApp, Instagram, YouTube, SMS, and more.
        </p>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-2xl border border-[#E5E9F0] p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-[#0D6E6E]" />
            <h3 className="text-base font-bold text-[#111827]">Real-Time App Notification Stream</h3>
          </div>
          <p className="text-xs text-[#6B7280] mt-0.5">
            Auto-deduplicated notifications synced from Android apps with instant threat/scam scanning.
          </p>
        </div>
        <span className="text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-[#F2FAFA] text-[#0D6E6E] border border-[#CCF0EE]">
          {uniqueList.length} synced · {flaggedCount} flagged
        </span>
      </div>

      {/* Filter Chips */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setSelectedApp('ALL')}
          className={`px-3 py-1 rounded-lg text-xs font-semibold border ${
            selectedApp === 'ALL'
              ? 'bg-[#0D6E6E] text-white border-[#0D6E6E]'
              : 'bg-white text-[#4B5563] border-[#D1D5DB]'
          }`}
        >
          All Apps
        </button>
        <button
          type="button"
          onClick={() => setSelectedApp('FLAGGED')}
          className={`px-3 py-1 rounded-lg text-xs font-semibold border ${
            selectedApp === 'FLAGGED'
              ? 'bg-[#DC2626] text-white border-[#DC2626]'
              : 'bg-white text-[#B91C1C] border-[#FECACA]'
          }`}
        >
          Flagged ({flaggedCount})
        </button>
        {appNames.map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => setSelectedApp(name)}
            className={`px-3 py-1 rounded-lg text-xs font-semibold border ${
              selectedApp === name
                ? 'bg-[#111827] text-white border-[#111827]'
                : 'bg-white text-[#4B5563] border-[#D1D5DB]'
            }`}
          >
            {name}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="py-8 text-center text-xs text-[#6B7280]">
          No app notifications in this view yet.
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((item) => {
            const isFlagged = item.severity !== 'safe';
            return (
              <div
                key={item.id}
                className={`p-3.5 rounded-xl border ${
                  isFlagged
                    ? 'border-[#FECACA] bg-[#FEF2F2]'
                    : 'border-[#E5E9F0] bg-[#FAFBFD]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold px-2 py-0.5 rounded bg-white border border-[#E5E9F0] text-[#111827]">
                      {item.appName}
                    </span>
                    {isFlagged ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-[#DC2626] text-white">
                        <AlertTriangle className="w-3 h-3" />
                        {getFlagCategoryLabel(item.flagCategory)}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded bg-[#DCFCE7] text-[#15803D]">
                        <ShieldCheck className="w-3 h-3" />
                        Safe
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-[#6B7280]">
                    {formatRelativeTime(item.postedAtMs)}
                  </span>
                </div>

                {item.title && (
                  <p className="text-sm font-semibold text-[#111827] mt-2">{item.title}</p>
                )}
                {item.body && (
                  <p className="text-xs text-[#374151] mt-1 leading-relaxed break-words">
                    {item.body}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 mt-2 pt-2 border-t border-black/5 text-[11px]">
                  <span className={isFlagged ? 'text-[#B91C1C] font-medium' : 'text-[#6B7280]'}>
                    {isFlagged ? item.flagReason : formatAutoDeleteCountdown(item.expiresAtMs)}
                  </span>
                  <span className="font-mono text-[10px] text-[#9CA3AF] truncate max-w-[200px]">
                    {item.packageName}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

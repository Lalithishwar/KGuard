import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  MessageSquare,
  Search,
  ShieldAlert,
  ShieldOff,
  Trash2,
} from 'lucide-react';
import type { MonitoredMessage, PairingSession } from '../types';
import {
  formatAutoDeleteCountdown,
  getFlagCategoryLabel,
  partitionMessages,
} from '../utils/messageSafety';
import { formatRelativeTime } from '../utils/pairing';

interface ParentMessagesPanelProps {
  session: PairingSession;
  messages: MonitoredMessage[];
  onMarkReviewed: (messageId: string) => Promise<void>;
  onDeleteMessage: (messageId: string) => Promise<void>;
}

export const ParentMessagesPanel: React.FC<ParentMessagesPanelProps> = ({
  session,
  messages,
  onMarkReviewed,
  onDeleteMessage,
}) => {
  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState('All');

  const { flaggedFirstPage, inboxMessages } = useMemo(
    () => partitionMessages(messages),
    [messages]
  );

  const sources = useMemo(() => {
    const set = new Set<string>(['All']);
    messages.forEach((m) => set.add(m.appSource));
    return Array.from(set);
  }, [messages]);

  const filteredInbox = useMemo(() => {
    const q = search.trim().toLowerCase();
    return inboxMessages.filter((m) => {
      const matchSrc = sourceFilter === 'All' || m.appSource === sourceFilter;
      const matchQuery =
        !q ||
        m.senderName.toLowerCase().includes(q) ||
        m.senderHandle.toLowerCase().includes(q) ||
        m.body.toLowerCase().includes(q);
      return matchSrc && matchQuery;
    });
  }, [inboxMessages, search, sourceFilter]);

  if (!session.allowMessages) {
    return (
      <section className="bg-white border border-[#E5E9F0] rounded-2xl p-8 text-center space-y-3">
        <div className="w-12 h-12 rounded-xl bg-[#F7F8FA] border border-[#E5E9F0] text-[#6B7280] mx-auto flex items-center justify-center">
          <ShieldOff className="w-6 h-6" />
        </div>
        <h2 className="text-base font-semibold text-[#111827]">
          Message safety scanning is turned off on {session.childLabel}
        </h2>
        <p className="text-sm text-[#4B5563] max-w-md mx-auto">
          When enabled, KinGuard scans incoming messages for scams, threats, and stranger danger.
          Normal messages auto-delete within 7 days for child privacy.
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {/* Flagged Safety Issues Section */}
      <section className="bg-white border border-[#E5E9F0] rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="space-y-0.5">
            <h2 className="text-lg font-semibold text-[#111827] flex items-center gap-2">
              <ShieldAlert className="w-5 h-5 text-red-600" />
              Flagged Safety Issues ({flaggedFirstPage.length})
            </h2>
            <p className="text-xs text-[#4B5563]">
              Threats, OTP scams, grooming, or bullying are automatically pinned to your First Page
              until you review them.
            </p>
          </div>
        </div>

        {flaggedFirstPage.length === 0 ? (
          <div className="p-5 rounded-xl bg-emerald-50/60 border border-emerald-200 flex items-center gap-3 text-sm text-emerald-900">
            <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" />
            <span>No unreviewed safety threats or scam messages right now.</span>
          </div>
        ) : (
          <div className="space-y-3">
            {flaggedFirstPage.map((msg) => (
              <article
                key={msg.id}
                className="p-4 rounded-xl bg-red-50/70 border border-red-200 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-bold text-red-700 inline-flex items-center gap-1">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      {getFlagCategoryLabel(msg.flagCategory)}
                    </span>
                    <span aria-hidden="true" className="text-red-300">
                      ·
                    </span>
                    <span className="font-semibold text-[#111827]">{msg.senderName}</span>
                    <span className="font-mono text-[#4B5563]">({msg.appSource})</span>
                    <span className="text-[#6B7280]">{formatRelativeTime(msg.receivedAtMs)}</span>
                  </div>

                  <button
                    type="button"
                    onClick={() => void onMarkReviewed(msg.id)}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg bg-white border border-red-300 text-xs font-semibold text-red-800 hover:bg-red-100 transition-colors cursor-pointer"
                  >
                    Mark Reviewed (7-Day Auto-Delete)
                  </button>
                </div>

                <p className="text-sm text-[#111827] bg-white p-3 rounded-lg border border-red-100 leading-relaxed">
                  &ldquo;{msg.body}&rdquo;
                </p>

                <p className="text-xs text-red-800 font-medium">Reason: {msg.flagReason}</p>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Normal Messages Received Inbox (Auto-Deletes in 7 Days) */}
      <section className="bg-white border border-[#E5E9F0] rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-[#111827]">
              Messages Received Box ({inboxMessages.length})
            </h2>
            <p className="text-xs text-[#4B5563]">
              Safe messages stay here briefly for parent review and{' '}
              <strong>auto-delete within 7 days</strong> to respect your child&rsquo;s privacy.
            </p>
          </div>
          <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0D6E6E]">
            <Clock className="w-3.5 h-3.5" />
            <span>7-Day Auto-Delete Active</span>
          </div>
        </div>

        {/* Search & Source Filter */}
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#6B7280] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search received messages"
              placeholder="Search sender or message text…"
              className="w-full min-h-[42px] pl-10 pr-4 py-2 rounded-xl border border-[#D1D5DB] text-sm"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-[#F3F4F6] rounded-xl overflow-x-auto">
            {sources.map((src) => (
              <button
                key={src}
                type="button"
                onClick={() => setSourceFilter(src)}
                className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer ${
                  sourceFilter === src
                    ? 'bg-white text-[#111827] shadow-xs'
                    : 'text-[#4B5563] hover:text-[#111827]'
                }`}
              >
                {src}
              </button>
            ))}
          </div>
        </div>

        {filteredInbox.length === 0 ? (
          <div className="py-10 text-center space-y-2 border-t border-[#E5E9F0]">
            <MessageSquare className="w-6 h-6 text-[#9CA3AF] mx-auto" />
            <p className="text-sm font-medium text-[#111827]">No messages in this inbox</p>
            <p className="text-xs text-[#6B7280]">
              Safe incoming messages appear here and are automatically erased after 7 days.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-[#E5E9F0] border-t border-[#E5E9F0]">
            {filteredInbox.map((msg) => (
              <li key={msg.id} className="py-4 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-[#111827]">{msg.senderName}</span>
                    <span className="font-mono text-[#6B7280]">{msg.senderHandle}</span>
                    <span className="text-[#0D6E6E] font-medium">{msg.appSource}</span>
                    {msg.reviewedByParent && msg.severity !== 'safe' && (
                      <span className="text-amber-700 font-medium">Reviewed Alert</span>
                    )}
                  </div>

                  <div className="flex items-center gap-3 text-xs text-[#6B7280]">
                    <span className="font-mono tabular-nums text-[#0D6E6E]">
                      {formatAutoDeleteCountdown(msg.expiresAtMs)}
                    </span>
                    <button
                      type="button"
                      aria-label={`Delete message from ${msg.senderName}`}
                      onClick={() => void onDeleteMessage(msg.id)}
                      className="p-1.5 rounded-lg text-[#6B7280] hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <p className="text-sm text-[#374151] leading-relaxed">{msg.body}</p>
                <div className="text-[11px] text-[#6B7280]">
                  Received {formatRelativeTime(msg.receivedAtMs)}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};

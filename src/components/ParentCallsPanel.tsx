import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type { CallLogEntry } from '../types';
import { formatCallDuration } from '../utils/callSafety';
import { formatRelativeTime } from '../utils/pairing';

type CallFilter = 'all' | 'unknown' | 'high_risk' | 'missed';

interface ParentCallsPanelProps {
  callLogs: CallLogEntry[];
  allowContacts: boolean;
  onMarkTrusted: (callId: string) => Promise<void>;
  onRequestCallSync?: () => Promise<void>;
}

export const ParentCallsPanel: React.FC<ParentCallsPanelProps> = ({
  callLogs,
  allowContacts,
  onMarkTrusted,
  onRequestCallSync,
}) => {
  const [filter, setFilter] = useState<CallFilter>('all');
  const [trustingId, setTrustingId] = useState<string | null>(null);
  const [syncingCalls, setSyncingCalls] = useState(false);

  const highRiskCount = useMemo(
    () => callLogs.filter((c) => c.isUnknownCaller && !c.trustedByParent && c.riskLevel === 'high').length,
    [callLogs]
  );

  const unknownCount = useMemo(
    () => callLogs.filter((c) => c.isUnknownCaller && !c.trustedByParent).length,
    [callLogs]
  );

  const filtered = useMemo(() => {
    return callLogs.filter((c) => {
      if (filter === 'unknown') return c.isUnknownCaller && !c.trustedByParent;
      if (filter === 'high_risk') return c.riskLevel === 'high' && !c.trustedByParent;
      if (filter === 'missed') return c.direction === 'missed' || c.direction === 'rejected';
      return true;
    });
  }, [callLogs, filter]);

  const handleTrust = async (callId: string) => {
    setTrustingId(callId);
    try {
      await onMarkTrusted(callId);
    } finally {
      setTrustingId(null);
    }
  };

  const handleRequestSync = async () => {
    if (!onRequestCallSync || syncingCalls) return;
    setSyncingCalls(true);
    try {
      await onRequestCallSync();
    } finally {
      setSyncingCalls(false);
    }
  };

  if (!allowContacts) {
    return (
      <div className="bg-white rounded-2xl border border-[#E5E9F0] p-6 text-center space-y-2">
        <PhoneCall className="w-8 h-8 text-[#9CA3AF] mx-auto" />
        <p className="text-sm font-semibold text-[#111827]">Call Logs Permission Disabled</p>
        <p className="text-xs text-[#6B7280] max-w-md mx-auto">
          Enable Contacts &amp; Call Logs on the child device to automatically match phonebook contacts
          and detect high-risk unknown callers.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Unknown Caller Risk Summary Banner */}
      {highRiskCount > 0 ? (
        <div className="rounded-2xl border border-[#FECACA] bg-[#FEF2F2] p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#DC2626] text-white flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <p className="text-sm font-bold text-[#991B1B]">
                {highRiskCount} High-Risk Unknown {highRiskCount === 1 ? 'Caller' : 'Callers'} Detected
              </p>
              <p className="text-xs text-[#B91C1C] mt-0.5">
                Flagged automatically by KinGuard&apos;s phonebook cross-reference (repeated calls, late-night calls, or long unsaved calls).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setFilter('high_risk')}
            className="px-3 py-1.5 rounded-lg bg-[#DC2626] text-white text-xs font-semibold hover:bg-[#B91C1C]"
          >
            Review Flagged Calls
          </button>
        </div>
      ) : (
        <div className="rounded-2xl border border-[#BBF7D0] bg-[#F0FDF4] p-4 flex items-center gap-3">
          <ShieldCheck className="w-5 h-5 text-[#15803D] shrink-0" />
          <p className="text-xs sm:text-sm font-medium text-[#166534]">
            No high-risk unknown callers pending review. All synced calls are cross-checked against the family phonebook.
          </p>
        </div>
      )}

      {/* Filter Bar & List */}
      <div className="bg-white rounded-2xl border border-[#E5E9F0] p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-[#111827]">Call Logs &amp; Unknown Caller Alerts</h2>
            <p className="text-xs text-[#6B7280] mt-0.5">
              {callLogs.length} calls synced · {unknownCount} unsaved numbers
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {onRequestCallSync && (
              <button
                type="button"
                data-testid="sync-calls-now-btn"
                disabled={syncingCalls}
                onClick={() => void handleRequestSync()}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-[#0D6E6E]/40 bg-[#F2FAFA] text-[#0D6E6E] hover:bg-[#E6F4F4] disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingCalls ? 'animate-spin' : ''}`} />
                {syncingCalls ? 'Requesting…' : 'Sync Calls Now'}
              </button>
            )}
            {(
              [
                ['all', `All (${callLogs.length})`],
                ['unknown', `Unknown (${unknownCount})`],
                ['high_risk', `High Risk (${highRiskCount})`],
                ['missed', 'Missed'],
              ] as Array<[CallFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                  filter === key
                    ? 'bg-[#0D6E6E] text-white border-[#0D6E6E]'
                    : 'bg-white text-[#4B5563] border-[#D1D5DB] hover:bg-[#F9FAFB]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="py-10 text-center text-xs text-[#6B7280]">
            No calls match this filter yet.
          </div>
        ) : (
          <div className="divide-y divide-[#F1F5F9]">
            {filtered.map((call) => {
              const Icon =
                call.direction === 'incoming'
                  ? PhoneIncoming
                  : call.direction === 'outgoing'
                  ? PhoneOutgoing
                  : call.direction === 'missed'
                  ? PhoneMissed
                  : PhoneOff;
              const isHigh = call.riskLevel === 'high' && !call.trustedByParent;
              const isMed = call.riskLevel === 'medium' && !call.trustedByParent;

              return (
                <div
                  key={call.id}
                  className={`py-3.5 flex flex-wrap items-start justify-between gap-3 ${
                    isHigh ? 'bg-[#FEF2F2]/50 -mx-4 px-4 rounded-xl my-1' : ''
                  }`}
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <div
                      className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                        isHigh
                          ? 'bg-[#FEE2E2] text-[#DC2626]'
                          : isMed
                          ? 'bg-[#FEF3C7] text-[#D97706]'
                          : 'bg-[#F0FDF4] text-[#15803D]'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-bold text-[#111827] truncate">{call.callerName}</p>
                        <span className="font-mono text-xs text-[#4B5563]">{call.phoneNumber}</span>
                        {isHigh && (
                          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-[#DC2626] text-white">
                            High Risk Unknown
                          </span>
                        )}
                        {isMed && (
                          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-[#FEF3C7] text-[#B45309] border border-[#FDE68A]">
                            Unsaved Number
                          </span>
                        )}
                        {call.trustedByParent && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded bg-[#DCFCE7] text-[#15803D]">
                            <CheckCircle2 className="w-3 h-3" />
                            Trusted
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[#6B7280] mt-0.5">
                        <span className="capitalize">{call.direction}</span> · Duration:{' '}
                        <strong className="text-[#374151]">{formatCallDuration(call.durationSec)}</strong> ·{' '}
                        {formatRelativeTime(call.calledAtMs)}
                      </p>
                      {call.riskReason && (
                        <p
                          className={`text-xs mt-1 ${
                            isHigh ? 'text-[#B91C1C] font-medium' : 'text-[#6B7280]'
                          }`}
                        >
                          {call.riskReason}
                        </p>
                      )}
                    </div>
                  </div>

                  {call.isUnknownCaller && !call.trustedByParent && (
                    <button
                      type="button"
                      disabled={trustingId === call.id}
                      onClick={() => handleTrust(call.id)}
                      className="px-3 py-1.5 rounded-lg border border-[#0D6E6E] text-[#0D6E6E] bg-white hover:bg-[#F2FAFA] text-xs font-semibold shrink-0 disabled:opacity-50"
                    >
                      {trustingId === call.id ? 'Saving...' : 'Mark Trusted'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

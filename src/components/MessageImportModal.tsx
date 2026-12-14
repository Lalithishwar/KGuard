import React, { useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  FileUp,
  MessageSquare,
  ShieldAlert,
  ShieldCheck,
  Square,
  X,
} from 'lucide-react';
import type { MessageSource } from '../types';
import { parseBulkMessages, type ParsedBulkMessage } from '../utils/messageImport';
import { getFlagCategoryLabel } from '../utils/messageSafety';
import { getFriendlySyncError } from '../utils/vcard';

interface MessageImportModalProps {
  parentLabel: string;
  onBatchReceiveMessages: (
    items: Array<{
      senderName: string;
      senderHandle: string;
      appSource: MessageSource;
      body: string;
    }>,
    onProgress?: (done: number, total: number) => void
  ) => Promise<{ importedCount: number; flaggedCount: number }>;
  onClose: () => void;
  onSuccessToast: (text: string) => void;
}

export const MessageImportModal: React.FC<MessageImportModalProps> = ({
  parentLabel,
  onBatchReceiveMessages,
  onClose,
  onSuccessToast,
}) => {
  const [pasteText, setPasteText] = useState('');
  const [defaultSource, setDefaultSource] = useState<MessageSource>('WhatsApp');
  const [stagedMessages, setStagedMessages] = useState<ParsedBulkMessage[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [sourceLabel, setSourceLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stageParsed = (list: ParsedBulkMessage[], label: string) => {
    setStagedMessages(list);
    setSelectedIds(new Set(list.map((m) => m.id)));
    setSourceLabel(label);
    setNote(null);
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setBusy(true);
    setNote(null);
    try {
      if (file.size > 10 * 1024 * 1024) {
        setNote('Message backup file is too large (max 10 MB).');
        return;
      }
      const text = await file.text();
      const inferredSource: MessageSource = file.name.toLowerCase().endsWith('.xml')
        ? 'SMS'
        : defaultSource;
      const parsed = parseBulkMessages(text, inferredSource, 250);
      if (parsed.length === 0) {
        setNote('No readable messages were found in that file.');
        return;
      }
      stageParsed(parsed, file.name);
    } catch (err) {
      setNote(getFriendlySyncError(err, 'Could not read that message export file.'));
    } finally {
      setBusy(false);
    }
  };

  const handleParsePasted = () => {
    setNote(null);
    const parsed = parseBulkMessages(pasteText, defaultSource, 250);
    if (parsed.length === 0) {
      setNote('Paste at least one message line (e.g. "Sender: message text") to scan.');
      return;
    }
    stageParsed(parsed, 'Pasted Messages');
  };

  const flaggedCountInStaged = useMemo(
    () => stagedMessages.filter((m) => m.severity !== 'safe').length,
    [stagedMessages]
  );

  const allSelected =
    stagedMessages.length > 0 && selectedIds.size === stagedMessages.length;

  const handleToggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(stagedMessages.map((m) => m.id)));
    }
  };

  const handleToggleOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSyncSelected = async () => {
    const chosen = stagedMessages.filter((m) => selectedIds.has(m.id));
    if (chosen.length === 0) {
      setNote('Select at least one message to scan and upload.');
      return;
    }
    setBusy(true);
    setNote(null);
    setProgressText(`Scanning & syncing 0 / ${chosen.length}…`);
    try {
      const res = await onBatchReceiveMessages(
        chosen.map((m) => ({
          senderName: m.senderName,
          senderHandle: m.senderHandle,
          appSource: m.appSource,
          body: m.body,
        })),
        (done, total) => setProgressText(`Scanning & syncing ${done} / ${total}…`)
      );
      onSuccessToast(
        res.flaggedCount > 0
          ? `Uploaded ${res.importedCount} messages (${res.flaggedCount} safety threat${res.flaggedCount === 1 ? '' : 's'} flagged on ${parentLabel}'s First Page!).`
          : `Uploaded ${res.importedCount} safe messages to ${parentLabel}'s 7-day auto-delete box.`
      );
      onClose();
    } catch (err) {
      setNote(getFriendlySyncError(err, 'Could not upload messages right now.'));
    } finally {
      setBusy(false);
      setProgressText(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="message-import-title"
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="max-w-lg w-full bg-white rounded-2xl border border-[#E5E9F0] p-5 sm:p-6 space-y-4 max-h-[90vh] flex flex-col">
        <div className="flex items-start justify-between gap-3 shrink-0">
          <div>
            <h2 id="message-import-title" className="text-lg font-bold text-[#111827]">
              Bulk Import &amp; Scan Messages
            </h2>
            <p className="text-xs text-[#4B5563] mt-0.5">
              {stagedMessages.length > 0
                ? `Found ${stagedMessages.length} messages (${flaggedCountInStaged} flagged threats) from ${sourceLabel}.`
                : `Upload WhatsApp (.txt), Android SMS Backup (.xml), or paste chats with one-tap Select All.`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Import Messages modal"
            className="p-1.5 rounded-lg text-[#6B7280] hover:bg-[#F3F4F6] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {stagedMessages.length === 0 ? (
          <div className="space-y-4 overflow-y-auto">
            {/* Option 1: Upload Export File */}
            <div className="p-4 rounded-xl bg-[#F2FAFA] border border-[#0D6E6E]/30 space-y-2.5">
              <div className="text-xs font-bold text-[#0D6E6E]">
                Upload Android SMS Backup (.xml) or WhatsApp Export (.txt)
              </div>
              <p className="text-xs text-[#374151] leading-relaxed">
                Supports Android <strong>SMS Backup &amp; Restore (.xml)</strong>,{' '}
                <strong>WhatsApp → More → Export chat (.txt)</strong>, or JSON exports (up to 250
                messages with one-tap Select All).
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,.xml,.json,text/plain,application/xml,text/xml,application/json"
                onChange={(e) => void handleFileSelected(e)}
                className="hidden"
                data-testid="messages-file-input"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
                className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] disabled:opacity-50 inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <FileUp className="w-4 h-4" />
                {busy ? 'Reading File…' : 'Choose SMS (.xml) or WhatsApp (.txt) File'}
              </button>
            </div>

            {/* Option 2: Paste Multiple Messages */}
            <div className="p-4 rounded-xl bg-[#F7F8FA] border border-[#E5E9F0] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="bulk-messages-textarea"
                  className="text-xs font-semibold text-[#111827] inline-flex items-center gap-1.5"
                >
                  <MessageSquare className="w-3.5 h-3.5 text-[#0D6E6E]" />
                  Or Paste Multiple Messages
                </label>
                <select
                  aria-label="Default source app for pasted messages"
                  value={defaultSource}
                  onChange={(e) => setDefaultSource(e.target.value as MessageSource)}
                  className="min-h-[32px] px-2 py-1 rounded-lg border border-[#D1D5DB] bg-white text-xs"
                >
                  <option value="WhatsApp">WhatsApp</option>
                  <option value="SMS">SMS</option>
                  <option value="Instagram">Instagram</option>
                  <option value="Telegram">Telegram</option>
                  <option value="Discord">Discord</option>
                </select>
              </div>
              <textarea
                id="bulk-messages-textarea"
                rows={4}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={
                  'Example:\nUnknown: Share the OTP right now to claim free diamonds\nTeacher: Homework is due tomorrow at 9 AM'
                }
                className="w-full p-3 rounded-xl border border-[#D1D5DB] bg-white text-xs font-mono leading-relaxed"
              />
              <button
                type="button"
                disabled={!pasteText.trim()}
                onClick={handleParsePasted}
                className="w-full min-h-[40px] px-4 py-2 rounded-xl bg-white border border-[#0D6E6E] text-[#0D6E6E] text-xs font-semibold hover:bg-[#F2FAFA] disabled:opacity-45 cursor-pointer"
              >
                Review &amp; Select All Messages
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3 min-h-0 flex-1">
            {/* Select All Bar + Threat Summary */}
            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-[#F7F8FA] border border-[#E5E9F0] shrink-0">
              <button
                type="button"
                onClick={handleToggleSelectAll}
                className="min-h-[36px] px-3 py-1.5 rounded-lg bg-white border border-[#0D6E6E] text-xs font-semibold text-[#0D6E6E] hover:bg-[#F2FAFA] inline-flex items-center gap-1.5 cursor-pointer"
              >
                {allSelected ? (
                  <CheckSquare className="w-4 h-4" />
                ) : (
                  <Square className="w-4 h-4" />
                )}
                {allSelected ? 'Deselect All' : `Select All (${stagedMessages.length})`}
              </button>
              <div className="text-xs font-mono tabular-nums">
                <span className="font-semibold text-[#111827]">{selectedIds.size} selected</span>
                {flaggedCountInStaged > 0 && (
                  <span className="ml-2 text-red-600 font-bold">
                    · {flaggedCountInStaged} Threat{flaggedCountInStaged === 1 ? '' : 's'}
                  </span>
                )}
              </div>
            </div>

            <div className="overflow-y-auto border border-[#E5E9F0] rounded-xl divide-y divide-[#F1F5F9] flex-1 min-h-[160px] max-h-[290px]">
              {stagedMessages.map((msg) => {
                const checked = selectedIds.has(msg.id);
                const isFlagged = msg.severity !== 'safe';
                return (
                  <label
                    key={msg.id}
                    className={`px-3.5 py-2.5 flex items-start gap-3 cursor-pointer ${
                      isFlagged ? 'bg-red-50/50 hover:bg-red-50' : 'hover:bg-[#F9FAFB]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => handleToggleOne(msg.id)}
                      className="w-4 h-4 accent-[#0D6E6E] rounded mt-0.5 shrink-0"
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="font-semibold text-[#111827]">{msg.senderName}</span>
                        <span className="text-[11px] font-mono text-[#6B7280]">
                          ({msg.appSource})
                        </span>
                        {isFlagged ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-red-700 bg-red-100 px-1.5 py-0.5 rounded">
                            <ShieldAlert className="w-3 h-3" />
                            {getFlagCategoryLabel(msg.flagCategory)}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[10px] font-medium text-[#15803D] bg-emerald-50 px-1.5 py-0.5 rounded">
                            <ShieldCheck className="w-3 h-3" />
                            Safe (7d)
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[#374151] break-words leading-snug">{msg.body}</p>
                    </div>
                  </label>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 shrink-0">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setStagedMessages([]);
                  setSelectedIds(new Set());
                }}
                className="min-h-[42px] px-3.5 py-2 rounded-xl border border-[#D1D5DB] text-xs font-medium text-[#374151] hover:bg-[#F3F4F6] cursor-pointer"
              >
                Back
              </button>
              <button
                type="button"
                disabled={busy || selectedIds.size === 0}
                onClick={() => void handleSyncSelected()}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] disabled:opacity-45 cursor-pointer"
              >
                {progressText ?? `Scan & Upload ${selectedIds.size} Selected`}
              </button>
            </div>
          </div>
        )}

        {note && (
          <p
            role="status"
            className="text-xs text-amber-900 bg-amber-50 border border-amber-200 p-3 rounded-xl leading-relaxed shrink-0"
          >
            {note}
          </p>
        )}
      </div>
    </div>
  );
};

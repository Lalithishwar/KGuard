import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  Contact,
  FileUp,
  Search,
  ShieldCheck,
  Smartphone,
  Square,
  X,
} from 'lucide-react';
import { getFriendlySyncError, parseVCardContacts, type ParsedVCardContact } from '../utils/vcard';
import {
  fetchNativeAndroidContacts,
  getNativePermissionsStatus,
  isNativeAndroidApk,
  requestNativeRuntimePermissions,
} from '../lib/nativeAndroidBridge';

interface PhonebookImportModalProps {
  parentLabel: string;
  onSyncContacts: (
    items: Array<{ name: string; phone: string; relation: string }>,
    onProgress?: (done: number, total: number) => void
  ) => Promise<{ importedCount: number; skippedCount: number }>;
  onClose: () => void;
  onSuccessToast: (text: string) => void;
}

interface NavigatorWithContacts extends Navigator {
  contacts?: {
    select: (
      properties: string[],
      options?: { multiple?: boolean }
    ) => Promise<Array<{ name?: string[]; tel?: string[] }>>;
  };
}

export const PhonebookImportModal: React.FC<PhonebookImportModalProps> = ({
  parentLabel,
  onSyncContacts,
  onClose,
  onSuccessToast,
}) => {
  const [stagedContacts, setStagedContacts] = useState<ParsedVCardContact[]>([]);
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(new Set());
  const [sourceLabel, setSourceLabel] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const vcfInputRef = useRef<HTMLInputElement | null>(null);

  const isApk = useMemo(() => isNativeAndroidApk(), []);

  const hasNativeContactPicker = useMemo(() => {
    if (isApk) return true;
    if (typeof navigator === 'undefined') return false;
    const nav = navigator as NavigatorWithContacts;
    return Boolean(nav.contacts && typeof nav.contacts.select === 'function');
  }, [isApk]);

  const stageParsedList = useCallback((list: ParsedVCardContact[], label: string) => {
    setStagedContacts(list);
    // Select ALL by default so user can sync 1,000+ contacts in 1 tap (or uncheck any contact)
    setSelectedIndices(new Set(list.map((_, i) => i)));
    setSourceLabel(label);
    setSearchQuery('');
    setNote(null);
  }, []);

  const loadNativeApkPhonebook = useCallback(() => {
    setBusy(true);
    setNote(null);
    try {
      const status = getNativePermissionsStatus();
      if (status && !status.contacts) {
        requestNativeRuntimePermissions();
        setNote(
          'Please allow Contacts permission in the Android prompt, then tap "Open Android Phonebook" again.'
        );
        return;
      }

      const nativeContacts = fetchNativeAndroidContacts(1500);
      if (!nativeContacts) {
        setNote('Could not access the native Android phonebook bridge.');
        return;
      }
      if (nativeContacts.length === 0) {
        setNote(
          'No saved phone numbers were found on this device (or Contacts permission was denied).'
        );
        return;
      }

      const normalized: ParsedVCardContact[] = nativeContacts.map((c) => ({
        name: c.name || c.phone,
        phone: c.phone,
        relation: 'Phonebook',
      }));
      stageParsedList(normalized, 'Android Phonebook');
    } finally {
      setBusy(false);
    }
  }, [stageParsedList]);

  // Inside the compiled Android APK, auto-load the multi-select phonebook immediately!
  useEffect(() => {
    if (isApk) {
      loadNativeApkPhonebook();
    }
  }, [isApk, loadNativeApkPhonebook]);

  const handleVcfFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setBusy(true);
    setNote(null);
    try {
      if (file.size > 15 * 1024 * 1024) {
        setNote('Contacts file is too large (max 15 MB).');
        return;
      }
      const text = await file.text();
      const parsed = parseVCardContacts(text, 1000);
      if (parsed.length === 0) {
        setNote('No valid contacts with phone numbers were found in that .vcf file.');
        return;
      }
      stageParsedList(parsed, file.name);
    } catch (err) {
      setNote(getFriendlySyncError(err, 'Could not read that .vcf contacts file.'));
    } finally {
      setBusy(false);
    }
  };

  const handleNativeContactPicker = async () => {
    if (isApk) {
      loadNativeApkPhonebook();
      return;
    }

    const nav = navigator as NavigatorWithContacts;
    if (!nav.contacts || typeof nav.contacts.select !== 'function') {
      setNote(
        'Direct multi-select Android Phonebook reads automatically inside KinGuard.apk (with Contacts permission). In desktop/other browsers, choose a .vcf export file below.'
      );
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      const picked = await nav.contacts.select(['name', 'tel'], { multiple: true });
      const normalized: ParsedVCardContact[] = [];
      for (const item of picked) {
        const name = item.name?.[0]?.trim() ?? '';
        const phone = item.tel?.[0]?.trim() ?? '';
        if (name && phone) {
          normalized.push({ name, phone, relation: 'Phonebook' });
        }
      }
      if (normalized.length === 0) {
        setNote('No contacts with both a name and phone number were selected.');
        return;
      }
      stageParsedList(normalized, 'Android Phonebook');
    } catch (err) {
      const errName = (err as { name?: string })?.name ?? '';
      if (errName === 'SecurityError' || errName === 'InvalidStateError') {
        setNote(
          'Your browser blocked the native Contact Picker here. Use KinGuard.apk or choose a .vcf file below.'
        );
      } else {
        setNote('Phonebook selection was canceled.');
      }
    } finally {
      setBusy(false);
    }
  };

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return stagedContacts
      .map((contact, idx) => ({ contact, idx }))
      .filter(({ contact }) => {
        if (!q) return true;
        return (
          contact.name.toLowerCase().includes(q) ||
          contact.phone.toLowerCase().includes(q)
        );
      });
  }, [stagedContacts, searchQuery]);

  const allSelected =
    stagedContacts.length > 0 && selectedIndices.size === stagedContacts.length;

  const handleToggleSelectAll = () => {
    if (allSelected) {
      setSelectedIndices(new Set());
    } else {
      setSelectedIndices(new Set(stagedContacts.map((_, i) => i)));
    }
  };

  const handleToggleOne = (idx: number) => {
    setSelectedIndices((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const handleConfirmSync = async () => {
    const chosen = stagedContacts.filter((_, idx) => selectedIndices.has(idx));
    if (chosen.length === 0) {
      setNote('Select at least one contact to sync.');
      return;
    }
    setBusy(true);
    setNote(null);
    setProgressText(`Syncing 0 / ${chosen.length} contacts…`);
    try {
      const res = await onSyncContacts(chosen, (done, total) => {
        setProgressText(`Syncing ${done} / ${total} contacts…`);
      });
      if (res.importedCount > 0) {
        onSuccessToast(
          `Synced ${res.importedCount} phonebook contact${res.importedCount === 1 ? '' : 's'} to ${parentLabel}.`
        );
        onClose();
      } else {
        setNote('Could not sync contacts. Make sure Phone Contacts Visibility is turned ON.');
      }
    } catch (err) {
      setNote(getFriendlySyncError(err, 'Could not sync contacts right now.'));
    } finally {
      setBusy(false);
      setProgressText(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="phonebook-import-title"
      data-testid="phonebook-import-modal"
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="max-w-lg w-full bg-white rounded-2xl border border-[#E5E9F0] p-5 sm:p-6 space-y-4 max-h-[90vh] flex flex-col">
        <div className="flex items-start justify-between gap-3 shrink-0">
          <div>
            <h2 id="phonebook-import-title" className="text-lg font-bold text-[#111827]">
              Import Phonebook Contacts
            </h2>
            <p className="text-xs text-[#4B5563] mt-0.5">
              {stagedContacts.length > 0
                ? `Loaded ${stagedContacts.length} contacts from ${sourceLabel}. Check/uncheck or use Select All to save.`
                : `Select contacts directly from the Android Phonebook to sync with ${parentLabel}.`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Import Phonebook modal"
            className="p-1.5 rounded-lg text-[#6B7280] hover:bg-[#F3F4F6] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {stagedContacts.length === 0 ? (
          <div className="space-y-4 overflow-y-auto">
            {/* Primary Option: Direct Android Phonebook Multi-Select */}
            <div className="p-4 rounded-xl bg-[#F2FAFA] border border-[#0D6E6E]/30 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#0D6E6E] inline-flex items-center gap-1.5">
                  <Smartphone className="w-4 h-4" />
                  Android Phonebook (Multi-Select &amp; Select All)
                </span>
                <span className="text-[11px] font-medium text-[#0D6E6E]">
                  {isApk ? 'Native APK Ready' : hasNativeContactPicker ? 'Supported' : 'APK / Chrome'}
                </span>
              </div>
              <p className="text-xs text-[#374151] leading-relaxed">
                Load saved phonebook contacts directly with checkboxes and one-tap Select All—no{' '}
                <span className="font-mono">.vcf</span> export required inside KinGuard.apk.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleNativeContactPicker()}
                data-testid="open-android-phonebook-btn"
                className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] disabled:opacity-50 inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <Contact className="w-4 h-4" />
                {busy ? 'Loading Phonebook…' : 'Open Android Phonebook'}
              </button>
              {isApk && (
                <button
                  type="button"
                  onClick={() => requestNativeRuntimePermissions()}
                  className="w-full min-h-[38px] px-3 py-1.5 rounded-lg bg-white border border-[#0D6E6E]/30 text-[#0D6E6E] text-xs font-semibold hover:bg-[#E6F4F4] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Grant Contacts Permission
                </button>
              )}
            </div>

            {/* Secondary Option: .vcf File Upload (useful on desktop web browser) */}
            <div className="p-4 rounded-xl bg-[#F7F8FA] border border-[#E5E9F0] space-y-2.5">
              <span className="text-xs font-semibold text-[#111827] block">
                Optional: Import from .vcf Contacts File (Desktop / Browser Backup)
              </span>
              <input
                ref={vcfInputRef}
                type="file"
                accept=".vcf,text/vcard,text/x-vcard"
                onChange={(e) => void handleVcfFileSelected(e)}
                className="hidden"
                data-testid="phonebook-vcf-input"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => vcfInputRef.current?.click()}
                className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-white border border-[#D1D5DB] text-[#111827] text-xs font-semibold hover:bg-[#F3F4F6] disabled:opacity-50 inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <FileUp className="w-4 h-4 text-[#0D6E6E]" />
                {busy ? 'Reading .vcf File…' : 'Choose .vcf Contacts File'}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3 min-h-0 flex-1">
            {/* Select All Bar + Search */}
            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-[#F7F8FA] border border-[#E5E9F0] shrink-0">
              <button
                type="button"
                onClick={handleToggleSelectAll}
                data-testid="phonebook-select-all-btn"
                className="min-h-[36px] px-3 py-1.5 rounded-lg bg-white border border-[#0D6E6E] text-xs font-semibold text-[#0D6E6E] hover:bg-[#F2FAFA] inline-flex items-center gap-1.5 cursor-pointer"
              >
                {allSelected ? (
                  <CheckSquare className="w-4 h-4" />
                ) : (
                  <Square className="w-4 h-4" />
                )}
                {allSelected ? 'Deselect All' : `Select All (${stagedContacts.length})`}
              </button>
              <span
                data-testid="phonebook-selected-count"
                className="text-xs font-mono tabular-nums font-semibold text-[#111827]"
              >
                {selectedIndices.size} of {stagedContacts.length} selected
              </span>
            </div>

            <div className="relative shrink-0">
              <Search className="w-4 h-4 text-[#6B7280] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Filter loaded contacts"
                placeholder="Filter contacts by name or number…"
                className="w-full min-h-[40px] pl-9 pr-3 py-2 rounded-xl border border-[#D1D5DB] text-xs"
              />
            </div>

            <div className="overflow-y-auto border border-[#E5E9F0] rounded-xl divide-y divide-[#F1F5F9] flex-1 min-h-[160px] max-h-[280px]">
              {filteredEntries.slice(0, 400).map(({ contact, idx }) => {
                const checked = selectedIndices.has(idx);
                return (
                  <label
                    key={`${contact.phone}_${idx}`}
                    className="px-3.5 py-2.5 flex items-center gap-3 hover:bg-[#F9FAFB] cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => handleToggleOne(idx)}
                      className="w-4 h-4 accent-[#0D6E6E] rounded shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-[#111827] truncate">
                        {contact.name}
                      </div>
                      <div className="text-[11px] text-[#6B7280] font-mono tabular-nums truncate">
                        {contact.phone}
                      </div>
                    </div>
                  </label>
                );
              })}
              {filteredEntries.length > 400 && (
                <div className="p-3 text-center text-[11px] text-[#6B7280] bg-[#FAFBFD]">
                  Showing first 400 in preview · All {selectedIndices.size} selected contacts will
                  save!
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 shrink-0">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setStagedContacts([]);
                  setSelectedIndices(new Set());
                }}
                className="min-h-[42px] px-3.5 py-2 rounded-xl border border-[#D1D5DB] text-xs font-medium text-[#374151] hover:bg-[#F3F4F6] cursor-pointer"
              >
                Reload / Other Source
              </button>
              <button
                type="button"
                disabled={busy || selectedIndices.size === 0}
                onClick={() => void handleConfirmSync()}
                data-testid="phonebook-save-btn"
                className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0D6E6E] text-white text-xs font-semibold hover:bg-[#0B5A5A] disabled:opacity-45 cursor-pointer"
              >
                {progressText ?? `Save ${selectedIndices.size} Selected Contacts`}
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

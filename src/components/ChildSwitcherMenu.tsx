import React, { useEffect, useRef, useState } from 'react';
import { Battery, Check, ChevronDown, Lock, Plus, Users } from 'lucide-react';
import {
  getChildAvatarColor,
  getChildInitials,
  type SavedChildSummary,
} from '../utils/multiChild';

interface ChildSwitcherMenuProps {
  childrenList: SavedChildSummary[];
  activeChildId: string | null;
  isAddingChild: boolean;
  parentEmail?: string | null;
  onSelectChild: (pairingId: string) => void;
  onAddAnotherChild: () => void;
}

export const ChildSwitcherMenu: React.FC<ChildSwitcherMenuProps> = ({
  childrenList,
  activeChildId,
  isAddingChild,
  parentEmail,
  onSelectChild,
  onAddAnotherChild,
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  if (childrenList.length === 0) return null;

  const activeIndex = Math.max(
    0,
    childrenList.findIndex((c) => c.id === activeChildId)
  );
  const activeChild = childrenList[activeIndex] ?? childrenList[0];
  const activeColor = getChildAvatarColor(activeIndex);
  const activeInitials = getChildInitials(activeChild.childLabel, activeIndex);

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        data-testid="child-switcher-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Switch child account. Active: ${activeChild.childLabel}`}
        onClick={() => setOpen((prev) => !prev)}
        className="min-h-[38px] sm:min-h-[40px] pl-1.5 pr-2.5 sm:pr-3 py-1 rounded-full border border-[#D1D5DB] bg-white hover:bg-[#F7F8FA] transition-colors inline-flex items-center gap-2 max-w-[165px] sm:max-w-[230px] cursor-pointer"
      >
        <span
          className={`w-7 h-7 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 ${activeColor}`}
        >
          {activeInitials}
        </span>
        <span className="text-xs font-semibold text-[#111827] truncate">
          {isAddingChild ? 'Add Child' : activeChild.childLabel}
        </span>
        {childrenList.length > 1 && (
          <span className="hidden sm:inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-[#F2FAFA] border border-[#0D6E6E]/25 text-[10px] font-bold text-[#0D6E6E] font-mono tabular-nums shrink-0">
            {childrenList.length}
          </span>
        )}
        <ChevronDown
          className={`w-3.5 h-3.5 text-[#4B5563] shrink-0 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          role="menu"
          data-testid="child-switcher-menu"
          aria-label="Supervised children"
          className="absolute right-0 mt-2 w-[290px] sm:w-[320px] max-w-[calc(100vw-24px)] rounded-2xl bg-white border border-[#E5E9F0] shadow-xl z-50 overflow-hidden"
        >
          {/* Header */}
          <div className="px-4 py-3 bg-[#FAFBFD] border-b border-[#E5E9F0] space-y-0.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-[#111827] inline-flex items-center gap-1.5 whitespace-nowrap">
                <Users className="w-3.5 h-3.5 text-[#0D6E6E] shrink-0" />
                Children ({childrenList.length})
              </span>
              <span className="text-[10px] font-semibold text-[#0D6E6E] bg-[#F2FAFA] border border-[#0D6E6E]/20 px-2 py-0.5 rounded-md whitespace-nowrap shrink-0">
                Saved Permanently
              </span>
            </div>
            <p className="text-[11px] text-[#6B7280] truncate">
              {parentEmail
                ? `${parentEmail} · Switch anytime without signing out`
                : 'Switch between children without losing any logs or sessions'}
            </p>
          </div>

          {/* Child List */}
          <div className="max-h-[280px] overflow-y-auto divide-y divide-[#F3F4F6]">
            {childrenList.map((child, idx) => {
              const isSelected = !isAddingChild && child.id === activeChildId;
              const colorClass = getChildAvatarColor(idx);
              const initials = getChildInitials(child.childLabel, idx);

              return (
                <button
                  key={child.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  onClick={() => {
                    onSelectChild(child.id);
                    setOpen(false);
                  }}
                  className={`w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                    isSelected ? 'bg-[#F2FAFA]' : 'bg-white hover:bg-[#F9FAFB]'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className={`w-9 h-9 rounded-full text-xs font-bold flex items-center justify-center shrink-0 ${colorClass}`}
                    >
                      {initials}
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#111827] truncate">
                        {child.childLabel}
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-[#6B7280] font-mono tabular-nums">
                        <span>Child {idx + 1}</span>
                        {child.batteryLevel >= 0 && (
                          <span className="inline-flex items-center gap-0.5">
                            <Battery className="w-3 h-3" />
                            {child.batteryLevel}%
                          </span>
                        )}
                        {child.tamperLockEnabled && (
                          <span className="inline-flex items-center gap-0.5 text-[#0D6E6E]">
                            <Lock className="w-2.5 h-2.5" />
                            PIN
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {isSelected && (
                    <span className="w-6 h-6 rounded-full bg-[#0D6E6E] text-white flex items-center justify-center shrink-0">
                      <Check className="w-3.5 h-3.5" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Add Another Child Footer Action */}
          <div className="p-2.5 border-t border-[#E5E9F0] bg-[#FAFBFD]">
            <button
              type="button"
              role="menuitem"
              data-testid="add-another-child-btn"
              onClick={() => {
                setOpen(false);
                onAddAnotherChild();
              }}
              className="w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-dashed border-[#0D6E6E]/45 bg-white hover:bg-[#F2FAFA] text-xs font-semibold text-[#0D6E6E] inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Add Another Child
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

import React from 'react';
import { Pin, Plus, Sparkles } from 'lucide-react';
import { Note } from '../types/note';

interface WindowHeaderProps {
  notes: Note[];
  activeNoteId: string;
  onSelectNote: (id: string) => void;
  onCreateNote: () => void;
  isPinned: boolean;
  onTogglePin: () => void;
  onOpenActions: () => void;
  onCloseWindow?: () => void;
  onMinimizeWindow?: () => void;
  isPro?: boolean;
  onOpenLicense?: () => void;
  onShowAllTabs: () => void;
}

const MAX_VISIBLE_TABS = 4;

export const WindowHeader: React.FC<WindowHeaderProps> = ({
  notes,
  activeNoteId,
  onSelectNote,
  onCreateNote,
  isPinned,
  onTogglePin,
  onOpenActions,
  onCloseWindow,
  onMinimizeWindow,
  isPro,
  onOpenLicense,
  onShowAllTabs,
}) => {
  // Only a few tabs fit. When the active one is further along, it takes the last visible slot.
  const visibleTabs = notes.slice(0, MAX_VISIBLE_TABS).map((note, index) => ({ note, index }));
  const activeIndex = notes.findIndex(note => note.id === activeNoteId);
  if (activeIndex >= MAX_VISIBLE_TABS) {
    visibleTabs[MAX_VISIBLE_TABS - 1] = { note: notes[activeIndex], index: activeIndex };
  }
  const hiddenCount = notes.length - visibleTabs.length;

  return (
    <div
      data-tauri-drag-region
      className="window-header h-10 px-3.5 flex items-center gap-3 select-none cursor-grab active:cursor-grabbing shrink-0"
    >
      <div className="flex items-center gap-2 shrink-0" data-tauri-drag-region>
        <button
          onClick={onCloseWindow}
          title="Hide window (Esc)"
          className="mac-dot bg-[#FF5F56] border border-[#E0443E]/50 hover:opacity-80 active:opacity-60 cursor-pointer"
        />
        <button
          onClick={onMinimizeWindow}
          title="Minimize (⌘M)"
          className="mac-dot bg-[#FFBD2E] border border-[#DEA123]/50 hover:opacity-80 active:opacity-60 cursor-pointer"
        />
        {/* Greyed like macOS greys zoom on a window that cannot zoom. */}
        <span aria-hidden data-tauri-drag-region className="mac-dot bg-[var(--bg-surface-active)] border border-[var(--border-subtle)]" />
      </div>

      <div data-tauri-drag-region className="header-fade flex-1 min-w-0 flex justify-center">
        <div data-tauri-drag-region className="flex items-center gap-0.5 min-w-0 max-w-full">
          {visibleTabs.map(({ note, index: idx }) => {
            const isActive = note.id === activeNoteId;
            return (
              <button
                key={note.id}
                onClick={() => onSelectNote(note.id)}
                className={`px-2 py-1 text-xs rounded-md transition-colors truncate btn-press ${
                  isActive
                    ? 'shrink-0 max-w-[200px] bg-[var(--bg-surface-active)] text-[var(--text-primary)] font-semibold'
                    : 'min-w-[2.5rem] max-w-[96px] font-medium text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'
                }`}
                title={`${note.title} (⌘${idx + 1})`}
              >
                {note.title.replace(/^[#\s]+/, '')}
              </button>
            );
          })}

          {hiddenCount > 0 && (
            <button
              onClick={onShowAllTabs}
              title={`${hiddenCount} more open ${hiddenCount === 1 ? 'tab' : 'tabs'} (⌘K)`}
              className="shrink-0 px-1.5 py-1 rounded-md font-mono text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors btn-press"
            >
              +{hiddenCount}
            </button>
          )}

          <button
            onClick={onCreateNote}
            title="New note (⌘N)"
            className="w-6 h-6 flex items-center justify-center rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors btn-press shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div data-tauri-drag-region className="header-fade flex items-center gap-1 shrink-0">
        {onOpenLicense && !isPro && (
          <button
            onClick={onOpenLicense}
            title="Unlock Float Pro"
            className="btn-press p-1.5 rounded-md text-[var(--text-muted)] hover:text-amber-400 hover:bg-[var(--bg-surface-hover)] transition-colors"
          >
            <Sparkles className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          onClick={onTogglePin}
          title={isPinned ? 'Pinned above other windows (⌥P)' : 'Pin above other windows (⌥P)'}
          aria-pressed={isPinned}
          className={`btn-press p-1.5 rounded-md transition-colors ${
            isPinned
              ? 'text-[var(--accent-color)] hover:bg-[var(--bg-surface-hover)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
          }`}
        >
          <Pin className={`w-3.5 h-3.5 ${isPinned ? 'fill-current' : ''}`} />
        </button>

        <button
          onClick={onOpenActions}
          title="Actions (⌘K)"
          className="btn-press px-1.5 py-1 rounded-md font-mono text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
        >
          ⌘K
        </button>
      </div>
    </div>
  );
};

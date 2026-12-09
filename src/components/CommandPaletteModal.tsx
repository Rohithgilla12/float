import React, { useState, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react';
import {
  Copy,
  Pin,
  Palette,
  Plus,
  Trash2,
  FileDown,
  Search,
  Sparkles,
  Key,
  Settings,
  Image as ImageIcon,
  Eye,
  Maximize2,
  Lock,
  Volume2,
  VolumeX,
  ArrowDownToLine,
  FileText,
  SunMoon,
  EyeOff,
} from 'lucide-react';
import { isThemeUnlocked, PRO_PRICE } from '../utils/license';
import { ThemeId, THEMES } from '../types/theme';
import { haptics } from '../utils/audioHaptics';
import { searchNotes } from '../sync/search';
import type { LibraryNote } from '../sync/library';
import { isTauri } from '../utils/updater';
import { browseNotes, DANGER_CATEGORY, NOTES_CATEGORY, rankPaletteItems } from './paletteRank';

const RECENT_NOTES = 5;
const DELETE_CONFIRM = isTauri ? 'Press ↵ again to move it to the Trash' : 'Press ↵ again to delete it';

interface CommandPaletteModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCopyNote: () => void;
  isPinned: boolean;
  onTogglePin: () => void;
  currentTheme: ThemeId;
  onSelectTheme: (theme: ThemeId) => void;
  onToggleThemeMode?: () => void;
  fadeWhileTyping?: boolean;
  onToggleFadeWhileTyping?: () => void;
  noteStats?: { words: number; characters: number };
  onCreateNote: () => void;
  onDeleteNote: () => void;
  onExportNote: () => void;
  isPro?: boolean;
  onOpenLicense?: () => void;
  onOpenSettings?: () => void;
  onOpenImageExport?: () => void;
  opacity?: number;
  onCycleOpacity?: () => void;
  isFocusMode?: boolean;
  onToggleFocusMode?: () => void;
  soundsOn?: boolean;
  onToggleSounds?: () => void;
  onCheckForUpdates?: () => void;
  notes?: readonly LibraryNote[];
  onOpenNote?: (name: string) => void;
  activeNoteId: string;
  /** Opened from the header's hidden-tabs button, so the notes come before the actions. */
  tabsFirst?: boolean;
}

interface ActionItem {
  id: string;
  label: string;
  description: string;
  shortcut?: string;
  icon: React.ReactNode;
  category: string;
  action: () => void;
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  isOpen,
  onClose,
  onCopyNote,
  isPinned,
  onTogglePin,
  currentTheme,
  onSelectTheme,
  onToggleThemeMode,
  fadeWhileTyping,
  onToggleFadeWhileTyping,
  noteStats,
  onCreateNote,
  onDeleteNote,
  onExportNote,
  isPro,
  onOpenLicense,
  onOpenSettings,
  onOpenImageExport,
  opacity = 1.0,
  onCycleOpacity,
  isFocusMode,
  onToggleFocusMode,
  soundsOn = true,
  onToggleSounds,
  onCheckForUpdates,
  notes,
  onOpenNote,
  activeNoteId,
  tabsFirst = false,
}) => {
  const proTag = isPro ? undefined : 'Pro';
  const [search, setSearch] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [viewingThemes, setViewingThemes] = useState(false);
  // The note a first press of Delete armed. Switching tabs underneath disarms it.
  const [armedDelete, setArmedDelete] = useState<string | null>(null);
  const confirmingDelete = armedDelete === activeNoteId;
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const selectedByPointer = useRef(false);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  const listId = useId();
  const optionId = (idx: number) => `${listId}-opt-${idx}`;

  // A layout effect so the stale query never paints and the first keystroke lands in the input.
  useLayoutEffect(() => {
    if (isOpen) {
      setSearch('');
      setSelectedIndex(0);
      setViewingThemes(false);
      setArmedDelete(null);
      inputRef.current?.focus();
    }
  }, [isOpen]);

  const select = (idx: number) => {
    setSelectedIndex(idx);
    setArmedDelete(null);
  };

  const showThemes = (on: boolean) => {
    setViewingThemes(on);
    setSearch('');
    select(0);
  };

  // App owns Esc. In the theme view the palette takes it first, in the capture phase, to step back instead of closing.
  useEffect(() => {
    if (!isOpen || !viewingThemes) return;
    const stepBack = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setViewingThemes(false);
      setSearch('');
      setSelectedIndex(0);
    };
    window.addEventListener('keydown', stepBack, true);
    return () => window.removeEventListener('keydown', stepBack, true);
  }, [isOpen, viewingThemes]);

  const licensingActions: ActionItem[] = onOpenLicense
    ? [
        isPro
          ? {
              id: 'license-active',
              label: 'Float Pro',
              description: 'Licensed on this Mac. Manage or release the key.',
              shortcut: 'PRO',
              icon: <Sparkles className="w-4 h-4 fill-current text-amber-400" />,
              category: 'Float Pro',
              action: () => {
                onClose();
                onOpenLicense();
              },
            }
          : {
              id: 'upgrade-pro',
              label: `Unlock Float Pro (${PRO_PRICE})`,
              description: 'All themes, unlimited tabs, image cards, ghost and zen modes, custom folder',
              icon: <Key className="w-4 h-4 text-amber-400" />,
              category: 'Float Pro',
              action: () => {
                onClose();
                onOpenLicense();
              },
            },
      ]
    : [];

  const mainActions: ActionItem[] = [
    ...licensingActions,
    ...(onOpenImageExport
      ? [
          {
            id: 'export-image',
            label: 'Export as image card',
            description: 'A 2x PNG of this note for sharing',
            shortcut: proTag ?? '⌘⇧E',
            icon: <ImageIcon className="w-4 h-4 text-pink-400" />,
            category: 'Primary Actions',
            action: () => {
              onClose();
              onOpenImageExport();
            },
          },
        ]
      : []),
    ...(onCycleOpacity
      ? [
          {
            id: 'ghost-mode',
            label: isPro ? `Ghost mode (${Math.round(opacity * 100)}% opacity)` : 'Ghost mode',
            description: 'See through the window to what is behind it',
            shortcut: proTag ?? '⌥[ / ⌥]',
            icon: <Eye className="w-4 h-4 text-cyan-400" />,
            category: 'Preferences',
            action: () => {
              onCycleOpacity();
            },
          },
        ]
      : []),
    ...(onToggleFocusMode
      ? [
          {
            id: 'focus-mode',
            label: isFocusMode ? 'Exit zen mode' : 'Zen mode',
            description: 'Hide every control and keep only the page',
            shortcut: proTag ?? '⌘⇧F',
            icon: <Maximize2 className="w-4 h-4 text-indigo-400" />,
            category: 'Preferences',
            action: () => {
              onClose();
              onToggleFocusMode();
            },
          },
        ]
      : []),
    ...(onToggleSounds
      ? [
          {
            id: 'sounds',
            label: soundsOn ? 'Turn sounds off' : 'Turn sounds on',
            description: 'Click and tick sounds for keys and checkboxes',
            icon: soundsOn ? <Volume2 className="w-4 h-4 text-teal-400" /> : <VolumeX className="w-4 h-4 text-teal-400" />,
            category: 'Preferences',
            action: () => {
              onToggleSounds();
            },
          },
        ]
      : []),
    ...(onCheckForUpdates
      ? [
          {
            id: 'updates',
            label: 'Check for updates',
            description: 'Fetch the latest Float release',
            icon: <ArrowDownToLine className="w-4 h-4 text-sky-400" />,
            category: 'Preferences',
            action: () => {
              onClose();
              onCheckForUpdates();
            },
          },
        ]
      : []),
    {
      id: 'copy',
      label: 'Copy as Markdown',
      description: 'Copy the whole note to the clipboard',
      icon: <Copy className="w-4 h-4 text-emerald-400" />,
      category: 'Primary Actions',
      action: () => {
        onCopyNote();
        onClose();
      },
    },
    {
      id: 'pin',
      label: isPinned ? 'Unpin' : 'Pin above other windows',
      description: 'Stay on top of full-screen apps',
      shortcut: '⌥P',
      icon: <Pin className={`w-4 h-4 ${isPinned ? 'fill-current text-amber-400' : 'text-amber-400'}`} />,
      category: 'Primary Actions',
      action: () => {
        onTogglePin();
        onClose();
      },
    },
    {
      id: 'theme',
      label: 'Change theme',
      description: `Current: ${THEMES[currentTheme].name}`,
      icon: <Palette className="w-4 h-4 text-purple-400" />,
      category: 'Preferences',
      action: () => showThemes(true),
    },
    ...(onToggleThemeMode
      ? [
          {
            id: 'theme-mode',
            label: THEMES[currentTheme].isDark ? 'Switch to light mode' : 'Switch to dark mode',
            description: 'Flip between the light and dark theme',
            icon: <SunMoon className="w-4 h-4 text-amber-400" />,
            category: 'Preferences',
            action: () => {
              onToggleThemeMode();
              onClose();
            },
          },
        ]
      : []),
    ...(onToggleFadeWhileTyping
      ? [
          {
            id: 'fade-while-typing',
            label: fadeWhileTyping ? 'Keep controls visible while typing' : 'Fade controls while typing',
            description: 'Dim the tabs and buttons until the pointer moves',
            icon: <EyeOff className="w-4 h-4 text-slate-400" />,
            category: 'Preferences',
            action: () => {
              onToggleFadeWhileTyping();
            },
          },
        ]
      : []),
    ...(onOpenSettings
      ? [
          {
            id: 'settings',
            label: 'Settings',
            description: 'Notes folder, shortcuts, licence, appearance',
            shortcut: '⌘,',
            icon: <Settings className="w-4 h-4 text-cyan-400" />,
            category: 'Preferences',
            action: () => {
              onClose();
              onOpenSettings();
            },
          },
        ]
      : []),
    {
      id: 'new',
      label: 'New note',
      description: 'Create a note in a new tab',
      shortcut: '⌘N',
      icon: <Plus className="w-4 h-4 text-blue-400" />,
      category: 'Note Management',
      action: () => {
        onCreateNote();
        onClose();
      },
    },
    {
      id: 'export',
      label: 'Export as .md',
      description: 'Save this note as a Markdown file',
      icon: <FileDown className="w-4 h-4 text-sky-400" />,
      category: 'Note Management',
      action: () => {
        onExportNote();
        onClose();
      },
    },
    {
      id: 'delete',
      label: 'Delete note',
      description: confirmingDelete
        ? DELETE_CONFIRM
        : isTauri
          ? 'Move this note and its file to the Trash'
          : 'Delete this note',
      icon: <Trash2 className="w-4 h-4 text-rose-400" />,
      category: DANGER_CATEGORY,
      action: () => {
        if (!confirmingDelete) {
          setArmedDelete(activeNoteId);
          return;
        }
        onDeleteNote();
        onClose();
      },
    },
  ];

  const themeActions: ActionItem[] = Object.values(THEMES).map(t => ({
    id: `theme:${t.id}`,
    label: t.name,
    description: `${t.isDark ? 'Dark' : 'Light'} theme. ${t.tagline}`,
    shortcut: t.id === currentTheme ? 'Active' : isThemeUnlocked(t.id, !!isPro) ? undefined : 'Pro',
    icon: isThemeUnlocked(t.id, !!isPro) ? (
      <span
        className="w-3.5 h-3.5 rounded-full border border-white/30"
        style={{ backgroundColor: t.accent }}
      />
    ) : (
      <Lock className="w-3.5 h-3.5 text-amber-400" />
    ),
    category: t.isDark ? 'Dark Themes' : 'Light Themes',
    action: () => {
      onSelectTheme(t.id);
      setViewingThemes(false);
      onClose();
    },
  }));

  const query = search.trim();
  const noteHits = useMemo(() => {
    if (!notes || !onOpenNote || viewingThemes) return [];
    if (query) return searchNotes(notes, query);
    return browseNotes(notes, activeNoteId, RECENT_NOTES).map(note => ({
      name: note.name,
      title: note.title,
      snippet: note.tabId ? 'Open tab' : '',
    }));
  }, [notes, onOpenNote, viewingThemes, query, activeNoteId]);
  const noteActions: ActionItem[] = noteHits.map(hit => ({
    id: `note:${hit.name}`,
    label: hit.title,
    description: hit.snippet || hit.name,
    icon: <FileText className="w-4 h-4 text-[var(--accent-color)]" />,
    category: NOTES_CATEGORY,
    action: () => {
      onOpenNote?.(hit.name);
      onClose();
    },
  }));
  const listItems = (): ActionItem[] => {
    if (viewingThemes) return rankPaletteItems(themeActions, [], search);
    // Themes can be found by name from the top level too, once something is typed.
    if (query) return rankPaletteItems([...mainActions, ...themeActions], noteActions, query);
    return tabsFirst ? [...noteActions, ...mainActions] : rankPaletteItems(mainActions, noteActions, '');
  };
  const filteredActions = listItems();
  const hasResults = filteredActions.length > 0;

  // Follows keyboard moves and new queries. A row chosen by the pointer is already under it.
  useLayoutEffect(() => {
    if (selectedByPointer.current) {
      selectedByPointer.current = false;
      return;
    }
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, search, viewingThemes]);

  const run = (item: ActionItem | undefined) => {
    if (!item) return;
    haptics.playClick();
    item.action();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!hasResults) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      select((selectedIndex + step + filteredActions.length) % filteredActions.length);
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      // A held Enter repeats, and would confirm a delete before its prompt could be read.
      if (!e.repeat) run(filteredActions[selectedIndex]);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-14 bg-black/60 backdrop-blur-sm p-4 animate-fadeIn">
      {/* Click outside to dismiss */}
      <div className="absolute inset-0" onClick={onClose} />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onMouseDown={e => {
          // Keeps focus in the search field, which owns the arrow and Enter keys.
          if (e.target !== inputRef.current) e.preventDefault();
        }}
        className="morph-palette-container relative w-full max-w-md rounded-2xl bg-[var(--bg-window-solid)] border border-[var(--border-highlight)] shadow-2xl overflow-hidden flex flex-col z-10"
      >

        {/* Search Header */}
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center gap-3">
          <Search className="w-4 h-4 text-[var(--accent-color)]" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label={viewingThemes ? 'Search themes' : 'Search commands and notes'}
            aria-autocomplete="list"
            aria-expanded={hasResults}
            aria-controls={hasResults ? listId : undefined}
            aria-activedescendant={hasResults ? optionId(selectedIndex) : undefined}
            value={search}
            onChange={e => {
              setSearch(e.target.value);
              select(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder={viewingThemes ? 'Search themes' : 'Type a command or search notes'}
            className="bg-transparent text-sm text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none w-full font-sans"
          />
          <kbd className="px-1.5 py-0.5 rounded bg-[var(--kbd-bg)] border border-[var(--kbd-border)] text-[10px] font-mono text-[var(--text-muted)]">
            ESC
          </kbd>
        </div>

        {/* Breadcrumb if in theme picker */}
        {viewingThemes && (
          <div className="px-4 py-1.5 bg-[var(--bg-surface-hover)] border-b border-[var(--border-subtle)] text-[11px] font-mono text-[var(--text-muted)] flex items-center justify-between">
            <span>Themes</span>
            <button
              onClick={() => showThemes(false)}
              className="text-[var(--accent-color)] hover:underline"
            >
              &larr; Back
            </button>
          </div>
        )}

        {/* List of Actions */}
        {!hasResults ? (
          <div className="py-6 text-center text-xs text-[var(--text-muted)] font-mono">
            Nothing matches
          </div>
        ) : (
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={viewingThemes ? 'Themes' : 'Commands and notes'}
            className="max-h-72 overflow-y-auto p-1.5 space-y-0.5"
          >
            {filteredActions.map((item, idx) => {
              const isSelected = idx === selectedIndex;
              const isNote = item.category === NOTES_CATEGORY;
              const prev = filteredActions[idx - 1];
              const section = (prev ? (prev.category === NOTES_CATEGORY) !== isNote : isNote)
                ? isNote ? 'Notes' : 'Actions'
                : null;
              return (
                <React.Fragment key={item.id}>
                {section && (
                  <div
                    role="presentation"
                    className="px-3 pt-2 pb-1 text-[10px] font-mono uppercase tracking-wider text-[var(--text-muted)]"
                  >
                    {section}
                  </div>
                )}
                <div
                  id={optionId(idx)}
                  role="option"
                  aria-selected={isSelected}
                  onClick={e => {
                    // The second click of a double click would confirm a delete the first one armed.
                    if (e.detail <= 1) run(item);
                  }}
                  onMouseMove={e => {
                    // WebKit sends a mousemove with an unchanged position when the list scrolls under a resting pointer.
                    const last = lastPointer.current;
                    if (last && last.x === e.clientX && last.y === e.clientY) return;
                    lastPointer.current = { x: e.clientX, y: e.clientY };
                    if (idx === selectedIndex) return;
                    selectedByPointer.current = true;
                    select(idx);
                  }}
                  className={`flex items-center justify-between px-3 py-2 rounded-xl cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-[var(--accent-glow)] text-[var(--text-primary)] border border-[color-mix(in_srgb,var(--accent-color)_30%,transparent)] font-medium'
                      : 'hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)] border border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-3 truncate">
                    <span
                      className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                        isSelected
                          ? 'bg-[color-mix(in_srgb,var(--accent-color)_20%,transparent)]'
                          : 'bg-[var(--bg-surface-hover)]'
                      }`}
                    >
                      {item.icon}
                    </span>
                    <div className="truncate">
                      <div className="text-xs truncate">{item.label}</div>
                      <div className={`text-[11px] truncate ${isSelected ? 'text-[var(--text-secondary)]' : 'text-[var(--text-muted)]'}`}>
                        {item.description}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 pl-2">
                    {item.shortcut && (
                      <kbd className="px-1.5 py-0.5 rounded bg-[var(--kbd-bg)] border border-[var(--kbd-border)] text-[10px] font-mono text-[var(--text-muted)]">
                        {item.shortcut}
                      </kbd>
                    )}
                    {isSelected && (
                      <span className="text-xs font-mono text-[var(--accent-color)]">
                        ↵
                      </span>
                    )}
                  </div>
                </div>
                </React.Fragment>
              );
            })}
          </div>
        )}

        {/* Footer Shortcut Helper */}
        <div className="px-4 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] font-mono text-[var(--text-muted)] flex items-center justify-between">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> to move, <kbd>↵</kbd> to run
          </span>
          {noteStats && (
            <span>
              {noteStats.words.toLocaleString()} words · {noteStats.characters.toLocaleString()} characters
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNotes, LibraryEvent } from './hooks/useNotes';
import { useTheme } from './hooks/useTheme';
import { WindowHeader } from './components/WindowHeader';
import { NoteEditor } from './components/NoteEditor';
import { CommandPaletteModal } from './components/CommandPaletteModal';
import { LicenseModal } from './components/LicenseModal';
import { SettingsModal } from './components/SettingsModal';
import { ImageExportModal } from './components/ImageExportModal';
import { UpdateBanner } from './components/UpdateBanner';
import { ParticleBurstCanvas, ParticleCanvasHandle } from './components/ParticleBurstCanvas';
import { haptics, useSoundProfile } from './utils/audioHaptics';
import {
  getStoredLicense,
  revalidateStoredLicense,
  isThemeUnlocked,
  FREE_NOTE_LIMIT,
  LicenseStatus,
  ProFeature,
} from './utils/license';
import { checkForUpdates, isTauri, AvailableUpdate } from './utils/updater';
import { isMac, shortcutFor } from './utils/shortcuts';
import { ThemeId } from './types/theme';
import { DEFAULT_TEXT_SIZE, getStoredTextSize, stepTextSize, storeTextSize } from './utils/textSize';

const OPACITY_STORAGE_KEY = 'float_window_opacity';
const FADE_STORAGE_KEY = 'float_fade_while_typing';
const STARTUP_UPDATE_CHECK_DELAY_MS = 4000;

interface AppProps {
  /** Set by the landing page demo, so the page keeps its own keys (zoom, Back, Forward). */
  embedded?: boolean;
}

export const App: React.FC<AppProps> = ({ embedded = false }) => {
  // A new id restarts the timer even when the text repeats, such as copying twice.
  const [toast, setToast] = useState<{ text: string; id: number; leaving: boolean } | null>(null);

  const showToast = useCallback((text: string) => {
    setToast(prev => ({ text, id: (prev?.id ?? 0) + 1, leaving: false }));
  }, []);

  const handleSyncEvent = useCallback(
    (event: LibraryEvent) => {
      if (event.type === 'conflict') showToast(`Kept both versions of ${event.title}`);
      else if (event.type === 'removed') showToast(`${event.title} was removed from the folder`);
      else if (event.type === 'unreadable') showToast(`${event.title} can no longer be read. Showing the last version.`);
      else showToast('Cannot reach the notes folder');
    },
    [showToast]
  );

  const {
    notes,
    allNotes,
    activeNote,
    activeNoteId,
    ready,
    setActiveNoteId,
    updateActiveNoteContent,
    createNote,
    deleteActiveNote,
    closeActiveNote,
    switchToNextNote,
    switchToPrevNote,
    openNote,
    switchFolder,
    flushNotes,
    unsaved,
    folderError,
  } = useNotes(handleSyncEvent, { demo: embedded });

  const { theme, themeConfig, setTheme, fallBackFromLockedTheme, restoreThemeBeforeDowngrade, toggleLightDark } =
    useTheme();

  const [isPinned, setIsPinned] = useState(true);
  const [actionsPaletteOpen, setActionsPaletteOpen] = useState(false);
  const [paletteTabsFirst, setPaletteTabsFirst] = useState(false);
  const [licenseModalOpen, setLicenseModalOpen] = useState(false);
  const [lockedFeature, setLockedFeature] = useState<ProFeature | null>(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [imageExportOpen, setImageExportOpen] = useState(false);
  const [isFocusMode, setIsFocusMode] = useState(false);
  const soundsOn = useSoundProfile() !== 'silent';
  const [opacity, setOpacity] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(OPACITY_STORAGE_KEY);
      if (saved) {
        const val = parseFloat(saved);
        if (!isNaN(val) && val >= 0.3 && val <= 1.0) return val;
      }
    } catch {}
    return 1.0;
  });
  const [textSize, setTextSize] = useState<number>(getStoredTextSize);
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatus>(getStoredLicense);
  const [availableUpdate, setAvailableUpdate] = useState<AvailableUpdate | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<number | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);

  const [fadeWhileTyping, setFadeWhileTyping] = useState(() => {
    try {
      return localStorage.getItem(FADE_STORAGE_KEY) !== 'off';
    } catch {
      return true;
    }
  });
  const [typing, setTyping] = useState(false);

  const isPro = licenseStatus.isPro;

  const particleCanvasRef = useRef<ParticleCanvasHandle>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const activeNoteRef = useRef(activeNote);
  activeNoteRef.current = activeNote;

  const overlayOpen = actionsPaletteOpen || settingsModalOpen || licenseModalOpen || imageExportOpen;
  const dialogOpen = settingsModalOpen || licenseModalOpen || imageExportOpen;

  const focusEditor = useCallback(() => {
    shellRef.current?.querySelector<HTMLElement>('.note-editor .cm-content')?.focus();
  }, []);

  // Closing the last overlay unmounts whatever held focus, so typing would go nowhere.
  // Only an open-to-closed change counts: on mount the embedded demo must not take focus.
  const overlayWasOpen = useRef(false);
  useEffect(() => {
    if (overlayWasOpen.current && !overlayOpen) focusEditor();
    overlayWasOpen.current = overlayOpen;
  }, [overlayOpen, focusEditor]);

  // The licence dialog can close over Settings, which then has to take focus back from the removed dialog.
  const licenseWasOpen = useRef(false);
  useEffect(() => {
    if (licenseWasOpen.current && !licenseModalOpen && settingsModalOpen) {
      shellRef.current?.querySelector<HTMLElement>('[role="dialog"]')?.focus();
    }
    licenseWasOpen.current = licenseModalOpen;
  }, [licenseModalOpen, settingsModalOpen]);

  // The editor is inert while the folder loads, so the window's focus on launch found nothing to focus.
  useEffect(() => {
    if (!ready || embedded) return;
    if (!document.activeElement || document.activeElement === document.body) focusEditor();
  }, [ready, embedded, focusEditor]);

  useEffect(() => {
    if (!toast) return;
    const timer = toast.leaving
      ? setTimeout(() => setToast(null), 150)
      : setTimeout(() => setToast(t => t && { ...t, leaving: true }), 2200);
    return () => clearTimeout(timer);
  }, [toast]);

  // The licence dialog may sit over Settings, but never over the palette.
  const openLicense = useCallback((feature: ProFeature | null = null) => {
    haptics.playClick();
    setActionsPaletteOpen(false);
    setLockedFeature(feature);
    setLicenseModalOpen(true);
  }, []);

  const requirePro = useCallback(
    (feature: ProFeature, run: () => void) => {
      if (isPro) run();
      else openLicense(feature);
    },
    [isPro, openLicense]
  );

  const applyLicense = useCallback(
    (status: LicenseStatus) => {
      setLicenseStatus(status);
      if (status.isPro) {
        restoreThemeBeforeDowngrade();
        showToast('Float Pro is active');
      }
    },
    [showToast, restoreThemeBeforeDowngrade]
  );

  useEffect(() => {
    revalidateStoredLicense().then(setLicenseStatus);
  }, []);

  useEffect(() => {
    if (!isThemeUnlocked(theme, isPro)) fallBackFromLockedTheme();
  }, [theme, isPro, fallBackFromLockedTheme]);

  useEffect(() => {
    if (!isPro && opacity < 1) setOpacity(1);
    if (!isPro && isFocusMode) setIsFocusMode(false);
  }, [isPro, opacity, isFocusMode]);

  useEffect(() => {
    if (!isTauri) return;
    const timer = setTimeout(async () => {
      const result = await checkForUpdates();
      if (result.kind === 'available') setAvailableUpdate(result.update);
    }, STARTUP_UPDATE_CHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  const handleCheckForUpdates = useCallback(async () => {
    haptics.playClick();
    if (!isTauri) {
      showToast('Updates apply to the Mac app only');
      return;
    }
    setCheckingUpdates(true);
    const result = await checkForUpdates();
    setCheckingUpdates(false);
    if (result.kind === 'available') {
      setAvailableUpdate(result.update);
      setUpdateDismissed(false);
      showToast(`Float ${result.update.version} is ready to install`);
    } else if (result.kind === 'up-to-date') {
      showToast(`You are on the latest version (${result.version})`);
    } else if (result.kind === 'error') {
      showToast(`Update check failed: ${result.message}`);
    }
  }, [showToast]);

  const handleInstallUpdate = useCallback(async () => {
    if (!availableUpdate) return;
    haptics.playClick();
    setUpdateProgress(0);
    try {
      await availableUpdate.install(setUpdateProgress, flushNotes);
    } catch (err) {
      setUpdateProgress(null);
      showToast(`Update failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [availableUpdate, showToast, flushNotes]);

  // A keyboard-driven change to what the header shows must be readable, so it wakes the header too.
  useEffect(() => setTyping(false), [activeNoteId, notes.length, isPinned]);

  // The header dims while the user types and returns as soon as the pointer moves.
  useEffect(() => {
    if (!fadeWhileTyping) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return;
      if ((e.target as HTMLElement | null)?.closest?.('.note-editor')) setTyping(true);
    };
    const wake = () => setTyping(false);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousemove', wake);
    window.addEventListener('blur', wake);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousemove', wake);
      window.removeEventListener('blur', wake);
    };
  }, [fadeWhileTyping]);

  const handleToggleFadeWhileTyping = useCallback(() => {
    setFadeWhileTyping(prev => {
      const next = !prev;
      try {
        localStorage.setItem(FADE_STORAGE_KEY, next ? 'on' : 'off');
      } catch {}
      showToast(next ? 'Controls fade while you type' : 'Controls stay visible');
      return next;
    });
  }, [showToast]);

  const handleTogglePin = useCallback(async () => {
    const nextState = !isPinned;
    setIsPinned(nextState);
    haptics.playClick();
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('set_always_on_top', { alwaysOnTop: nextState });
    } catch {}
    showToast(nextState ? 'Pinned above other windows' : 'Unpinned');
  }, [isPinned, showToast]);

  const handleCloseWindow = useCallback(async () => {
    haptics.playClick();
    await flushNotes();
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('hide_window');
    } catch {
      showToast('Hide window (Esc)');
    }
  }, [showToast, flushNotes]);

  const handleMinimizeWindow = useCallback(async () => {
    haptics.playClick();
    await flushNotes();
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('minimize_window');
    } catch {
      showToast('Minimise window (⌘M)');
    }
  }, [showToast, flushNotes]);

  const persistOpacity = (next: number) => {
    try {
      localStorage.setItem(OPACITY_STORAGE_KEY, String(next));
    } catch {}
  };

  const handleAdjustOpacity = useCallback(
    (delta: number) => {
      requirePro('ghost', () => {
        haptics.playClick();
        setOpacity(prev => {
          const next = Math.max(0.4, Math.min(1.0, Number((prev + delta).toFixed(2))));
          persistOpacity(next);
          showToast(`Ghost mode: ${Math.round(next * 100)}% opacity`);
          return next;
        });
      });
    },
    [requirePro, showToast]
  );

  const handleCycleOpacity = useCallback(() => {
    requirePro('ghost', () => {
      haptics.playClick();
      setOpacity(prev => {
        let next = 1.0;
        if (prev >= 0.95) next = 0.85;
        else if (prev >= 0.8) next = 0.7;
        else if (prev >= 0.65) next = 0.5;
        persistOpacity(next);
        showToast(`Ghost mode: ${Math.round(next * 100)}% opacity`);
        return next;
      });
    });
  }, [requirePro, showToast]);

  const handleSetOpacity = useCallback(
    (val: number) => {
      requirePro('ghost', () => {
        const clamped = Math.max(0.4, Math.min(1.0, val));
        setOpacity(clamped);
        persistOpacity(clamped);
      });
    },
    [requirePro]
  );

  const handleSetTextSize = useCallback(
    (size: number) => {
      setTextSize(size);
      storeTextSize(size);
      showToast(`Text size: ${size}px`);
    },
    [showToast]
  );

  const handleStepTextSize = useCallback(
    (direction: 1 | -1 | 0) => {
      haptics.playClick();
      handleSetTextSize(direction === 0 ? DEFAULT_TEXT_SIZE : stepTextSize(textSize, direction));
    },
    [handleSetTextSize, textSize]
  );

  const handleToggleFocusMode = useCallback(() => {
    requirePro('zen', () => {
      haptics.playClick();
      setIsFocusMode(prev => {
        showToast(prev ? 'Zen mode off' : 'Zen mode on');
        return !prev;
      });
    });
  }, [requirePro, showToast]);

  const handleOpenImageExport = useCallback(() => {
    requirePro('image-cards', () => {
      haptics.playClick();
      setActionsPaletteOpen(false);
      setImageExportOpen(true);
    });
  }, [requirePro]);

  const handleCreateNote = useCallback(() => {
    if (!isPro && notes.length >= FREE_NOTE_LIMIT) {
      openLicense('notes');
      return;
    }
    haptics.playClick();
    createNote().then(created => {
      showToast(created ? 'New note' : 'Could not create a note');
      if (created) focusEditor();
    });
  }, [isPro, notes.length, openLicense, createNote, showToast, focusEditor]);

  const handleOpenNote = useCallback(
    (name: string) => {
      // At the free tab limit a note from search takes the active tab's place instead of adding one.
      openNote(name, !isPro && notes.length >= FREE_NOTE_LIMIT);
    },
    [isPro, notes.length, openNote]
  );

  const handleDeleteNote = useCallback(() => {
    haptics.playClick();
    deleteActiveNote().then(removed => {
      if (isTauri) showToast(removed ? 'Moved to Trash' : 'Could not move the note to the Trash');
      else showToast(removed ? 'Deleted' : 'Could not delete the note');
    });
  }, [deleteActiveNote, showToast]);

  const handleSelectTheme = useCallback(
    (next: ThemeId) => {
      if (!isThemeUnlocked(next, isPro)) {
        openLicense('themes');
        return;
      }
      haptics.playClick();
      setTheme(next);
    },
    [isPro, openLicense, setTheme]
  );

  const handleToggleSounds = useCallback(() => {
    showToast(haptics.toggleSounds() === 'silent' ? 'Sounds off' : 'Sounds on');
  }, [showToast]);

  const handleCopyNote = useCallback(async () => {
    haptics.playClick();
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(activeNote.content);
      showToast('Copied as Markdown');
    } catch (e) {
      console.error('Clipboard copy error:', e);
      showToast('Could not copy to the clipboard');
    }
  }, [activeNote.content, showToast]);

  const handleExportNote = useCallback(() => {
    haptics.playClick();
    try {
      const blob = new Blob([activeNote.content], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const filename = `${activeNote.title.replace(/[^a-zA-Z0-9_-]/g, '_') || 'note'}.md`;
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Exported ${filename}`);
    } catch (e) {
      console.error('Export error:', e);
      showToast('Could not export the note');
    }
  }, [activeNote, showToast]);

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      // Topmost layer first: the licence dialog can sit over Settings.
      const closers: Array<[boolean, () => void]> = [
        [licenseModalOpen, () => setLicenseModalOpen(false)],
        [settingsModalOpen, () => setSettingsModalOpen(false)],
        [imageExportOpen, () => setImageExportOpen(false)],
        [actionsPaletteOpen, () => setActionsPaletteOpen(false)],
        [isFocusMode, () => { setIsFocusMode(false); showToast('Zen mode off'); }],
      ];
      const open = closers.find(([isOpen]) => isOpen);
      if (open) {
        e.preventDefault();
        haptics.playClick();
        open[1]();
        return;
      }
      if (!isTauri) return;
      if (document.querySelector('.slash-popover, .bubble-popover')) return;
      const active = document.activeElement as HTMLElement | null;
      const activeTag = active?.tagName.toLowerCase();
      const otherField =
        active && !active.closest('.note-editor') && (activeTag === 'textarea' || activeTag === 'input' || active.isContentEditable);
      if (otherField) {
        active.blur();
        return;
      }
      e.preventDefault();
      handleCloseWindow();
    };

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      // Esc that cancels an IME composition belongs to the composition.
      if (e.isComposing) return;
      if (embedded && !(e.target instanceof Node && shellRef.current?.contains(e.target))) return;
      if (e.key === 'Escape') {
        handleEscape(e);
        return;
      }

      const shortcut = shortcutFor(e, isMac);
      if (!shortcut) return;
      if (typeof shortcut === 'object') {
        const note = notes[shortcut.tab];
        if (!note) return;
        e.preventDefault();
        haptics.playClick();
        setActiveNoteId(note.id);
        return;
      }

      e.preventDefault();
      switch (shortcut) {
        case 'image-export':
          if (!dialogOpen) handleOpenImageExport();
          return;
        case 'zen':
          handleToggleFocusMode();
          return;
        case 'settings':
          if (licenseModalOpen || imageExportOpen) return;
          haptics.playClick();
          setActionsPaletteOpen(false);
          setSettingsModalOpen(prev => !prev);
          return;
        case 'palette':
          if (dialogOpen) return;
          haptics.playClick();
          setPaletteTabsFirst(false);
          setActionsPaletteOpen(prev => !prev);
          return;
        case 'pin':
          handleTogglePin();
          return;
        case 'opacity-down':
          handleAdjustOpacity(-0.1);
          return;
        case 'opacity-up':
          handleAdjustOpacity(0.1);
          return;
        case 'new-note':
          handleCreateNote();
          return;
        case 'close-tab':
          haptics.playClick();
          closeActiveNote();
          showToast('Closed tab');
          return;
        case 'next-tab':
          haptics.playClick();
          switchToNextNote();
          return;
        case 'prev-tab':
          haptics.playClick();
          switchToPrevNote();
          return;
        case 'text-bigger':
          handleStepTextSize(1);
          return;
        case 'text-smaller':
          handleStepTextSize(-1);
          return;
        case 'text-reset':
          handleStepTextSize(0);
          return;
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [
    embedded,
    dialogOpen,
    settingsModalOpen,
    licenseModalOpen,
    actionsPaletteOpen,
    imageExportOpen,
    isFocusMode,
    handleTogglePin,
    handleCloseWindow,
    handleCreateNote,
    closeActiveNote,
    switchToNextNote,
    switchToPrevNote,
    notes,
    setActiveNoteId,
    showToast,
    handleAdjustOpacity,
    handleToggleFocusMode,
    handleOpenImageExport,
    handleStepTextSize,
  ]);

  const trimmed = activeNote.content.trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 0;

  const openActions = (tabsFirst = false) => {
    haptics.playClick();
    setPaletteTabsFirst(tabsFirst);
    setActionsPaletteOpen(true);
  };
  const openSettings = () => {
    haptics.playClick();
    setActionsPaletteOpen(false);
    setSettingsModalOpen(true);
  };

  return (
    <div className={`theme-${theme} w-full h-full flex flex-col overflow-hidden bg-transparent`}>
      <div
        ref={shellRef}
        style={{ opacity }}
        className={`window-shell ${typing && fadeWhileTyping ? 'chrome-quiet' : ''} w-full h-full rounded-2xl flex flex-col overflow-hidden relative transition-opacity duration-150`}
      >
        <ParticleBurstCanvas ref={particleCanvasRef} />

        {/* Under an overlay, Tab must not reach the controls behind the backdrop. */}
        <div className="contents" {...(overlayOpen ? { inert: '' } : {})}>
          {!isFocusMode ? (
            <WindowHeader
              notes={notes}
              activeNoteId={activeNoteId}
              onSelectNote={id => {
                haptics.playClick();
                setActiveNoteId(id);
                focusEditor();
              }}
              onCreateNote={handleCreateNote}
              isPinned={isPinned}
              onTogglePin={() => {
                handleTogglePin();
                focusEditor();
              }}
              onOpenActions={() => openActions()}
              onCloseWindow={handleCloseWindow}
              onMinimizeWindow={handleMinimizeWindow}
              isPro={isPro}
              onOpenLicense={() => openLicense(null)}
              onShowAllTabs={() => openActions(true)}
            />
          ) : (
            // Same height as the header, so the text does not jump and the window stays draggable.
            <div data-tauri-drag-region className="h-10 shrink-0 flex items-center justify-end px-3.5 select-none">
              <button
                onClick={handleToggleFocusMode}
                className="zen-exit px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-[var(--border-subtle)] text-[10px] font-mono cursor-pointer"
                title="Exit Zen mode (Esc or ⌘⇧F)"
              >
                Exit Zen (Esc)
              </button>
            </div>
          )}

          {availableUpdate && !updateDismissed && !isFocusMode && (
            <UpdateBanner
              version={availableUpdate.version}
              progress={updateProgress}
              onInstall={handleInstallUpdate}
              onDismiss={() => setUpdateDismissed(true)}
            />
          )}
        </div>

        {/* Until the folder is read the editor shows a preview, and typing into it would be lost.
            Under an overlay, keys that miss the dialog would edit the hidden note. */}
        <div className="contents" {...(ready && !overlayOpen ? {} : { inert: '' })}>
          <NoteEditor
            noteId={activeNoteId}
            content={activeNote.content}
            onChange={updateActiveNoteContent}
            textSize={textSize}
            embedded={embedded}
            onTaskCheckBurst={(x, y) => {
              const highlight = themeConfig.isDark ? '#FFFFFF' : themeConfig.accent;
              particleCanvasRef.current?.burst(x, y, [themeConfig.accent, highlight, '#38BDF8', '#F59E0B']);
            }}
          />
        </div>

        {/* Always mounted so the change is announced. Absolute, so showing it never moves the text. */}
        <div className="absolute bottom-2 left-3.5 z-20 max-w-[calc(100%-7rem)] flex items-center gap-2 font-mono text-[10px] text-[var(--text-secondary)] select-none">
          <div role="status" className="truncate pointer-events-none">
            {folderError ? `Cannot open ${folderError}` : unsaved && 'Not saved. Float will keep trying.'}
          </div>
          {folderError && !embedded && (
            <button
              onClick={openSettings}
              className="shrink-0 underline underline-offset-2 text-[var(--text-primary)] hover:text-[var(--accent-color)] cursor-pointer"
            >
              Choose another folder
            </button>
          )}
        </div>

        {!isFocusMode && words > 0 && (
          <div className="word-count absolute bottom-2 right-3.5 z-20 font-mono text-[10px] text-[var(--text-muted)] pointer-events-none select-none">
            {words} {words === 1 ? 'word' : 'words'}
          </div>
        )}

        <CommandPaletteModal
          isOpen={actionsPaletteOpen}
          onClose={() => setActionsPaletteOpen(false)}
          onCopyNote={handleCopyNote}
          isPinned={isPinned}
          onTogglePin={handleTogglePin}
          currentTheme={theme}
          onSelectTheme={handleSelectTheme}
          onToggleThemeMode={toggleLightDark}
          fadeWhileTyping={fadeWhileTyping}
          onToggleFadeWhileTyping={handleToggleFadeWhileTyping}
          noteStats={{ words, characters: activeNote.content.length }}
          onCreateNote={handleCreateNote}
          onDeleteNote={handleDeleteNote}
          notes={allNotes}
          onOpenNote={handleOpenNote}
          activeNoteId={activeNoteId}
          tabsFirst={paletteTabsFirst}
          onExportNote={handleExportNote}
          isPro={isPro}
          onOpenLicense={() => openLicense(null)}
          onOpenSettings={openSettings}
          onOpenImageExport={handleOpenImageExport}
          opacity={opacity}
          onCycleOpacity={handleCycleOpacity}
          isFocusMode={isFocusMode}
          onToggleFocusMode={handleToggleFocusMode}
          soundsOn={soundsOn}
          onToggleSounds={handleToggleSounds}
          onCheckForUpdates={handleCheckForUpdates}
        />

        <ImageExportModal
          isOpen={imageExportOpen}
          onClose={() => setImageExportOpen(false)}
          note={activeNote}
          themeConfig={themeConfig}
          onShowToast={showToast}
        />

        <SettingsModal
          isOpen={settingsModalOpen}
          onClose={() => setSettingsModalOpen(false)}
          currentTheme={theme}
          onSelectTheme={handleSelectTheme}
          licenseStatus={licenseStatus}
          onLicenseChanged={applyLicense}
          onRequirePro={feature => openLicense(feature)}
          onShowToast={showToast}
          onSwitchFolder={switchFolder}
          opacity={opacity}
          onChangeOpacity={handleSetOpacity}
          textSize={textSize}
          onChangeTextSize={handleSetTextSize}
          onCheckForUpdates={handleCheckForUpdates}
          checkingUpdates={checkingUpdates}
          folderUnreachable={folderError !== null}
        />

        <LicenseModal
          isOpen={licenseModalOpen}
          onClose={() => setLicenseModalOpen(false)}
          licenseStatus={licenseStatus}
          onLicenseChanged={applyLicense}
          lockedFeature={lockedFeature}
        />

        {/* The fade-out sits on an inner element: the outer one's fadeIn fill would hold opacity at 1. */}
        {toast && (
          <div
            key={toast.id}
            className="absolute bottom-6 left-1/2 -translate-x-1/2 z-50 pointer-events-none animate-fadeIn"
          >
            <div
              className={`px-3.5 py-1.5 rounded-xl bg-black/90 text-white border border-white/20 text-xs font-medium shadow-2xl transition-opacity duration-150 ${
                toast.leaving ? 'opacity-0' : ''
              }`}
            >
              {toast.text}
            </div>
          </div>
        )}

        {/* Always mounted, because text inserted with a new live region is not reliably announced.
            The landing page demo stays quiet so site visitors do not hear it. */}
        {!embedded && (
          <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
            {toast?.text}
          </div>
        )}
      </div>
    </div>
  );
};

export default App;

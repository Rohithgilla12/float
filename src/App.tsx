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
import { haptics } from './utils/audioHaptics';
import {
  getStoredLicense,
  revalidateStoredLicense,
  isThemeUnlocked,
  FREE_NOTE_LIMIT,
  LicenseStatus,
  ProFeature,
} from './utils/license';
import { checkForUpdates, isTauri, AvailableUpdate } from './utils/updater';
import { ThemeId } from './types/theme';
import { DEFAULT_TEXT_SIZE, getStoredTextSize, stepTextSize, storeTextSize } from './utils/textSize';

const OPACITY_STORAGE_KEY = 'float_window_opacity';
const FADE_STORAGE_KEY = 'float_fade_while_typing';
const STARTUP_UPDATE_CHECK_DELAY_MS = 4000;

export const App: React.FC = () => {
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  const handleSyncEvent = useCallback(
    (event: LibraryEvent) => {
      if (event.type === 'conflict') showToast(`Kept both versions of ${event.title}`);
      else if (event.type === 'removed') showToast(`${event.title} was removed from the folder`);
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
  } = useNotes(handleSyncEvent);

  const { theme, themeConfig, setTheme, toggleLightDark } = useTheme();

  const [isPinned, setIsPinned] = useState(true);
  const [actionsPaletteOpen, setActionsPaletteOpen] = useState(false);
  const [licenseModalOpen, setLicenseModalOpen] = useState(false);
  const [lockedFeature, setLockedFeature] = useState<ProFeature | null>(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [imageExportOpen, setImageExportOpen] = useState(false);
  const [isFocusMode, setIsFocusMode] = useState(false);
  const [soundsOn, setSoundsOn] = useState(haptics.enabled);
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
  const activeNoteRef = useRef(activeNote);
  activeNoteRef.current = activeNote;

  useEffect(() => {
    if (!toastMessage) return;
    const timer = setTimeout(() => setToastMessage(null), 2200);
    return () => clearTimeout(timer);
  }, [toastMessage]);

  const openLicense = useCallback((feature: ProFeature | null = null) => {
    haptics.playClick();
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
      if (status.isPro) showToast('Float Pro is active');
    },
    [showToast]
  );

  useEffect(() => {
    revalidateStoredLicense().then(setLicenseStatus);
  }, []);

  useEffect(() => {
    if (!isThemeUnlocked(theme, isPro)) setTheme('obsidian');
  }, [theme, isPro, setTheme]);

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
      await availableUpdate.install(setUpdateProgress);
    } catch (err) {
      setUpdateProgress(null);
      showToast(`Update failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [availableUpdate, showToast]);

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
      setImageExportOpen(true);
    });
  }, [requirePro]);

  const handleCreateNote = useCallback(() => {
    if (!isPro && notes.length >= FREE_NOTE_LIMIT) {
      openLicense('notes');
      return;
    }
    haptics.playClick();
    createNote().then(created => showToast(created ? 'New note' : 'Could not create a note'));
  }, [isPro, notes.length, openLicense, createNote, showToast]);

  const handleOpenNote = useCallback(
    (name: string) => {
      // At the free tab limit a note from search takes the active tab's place instead of adding one.
      openNote(name, !isPro && notes.length >= FREE_NOTE_LIMIT);
    },
    [isPro, notes.length, openNote]
  );

  const handleDeleteNote = useCallback(() => {
    haptics.playClick();
    deleteActiveNote().then(removed =>
      showToast(removed ? 'Moved to Trash' : 'Could not move the note to the Trash')
    );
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
    const next = !haptics.enabled;
    haptics.setProfile(next ? 'thock' : 'silent');
    setSoundsOn(next);
    showToast(next ? 'Sounds on' : 'Sounds off');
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
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      if (mod && e.shiftKey && key === 'e') {
        e.preventDefault();
        handleOpenImageExport();
        return;
      }
      if (e.altKey && (e.key === '[' || e.key === '“')) {
        e.preventDefault();
        handleAdjustOpacity(-0.1);
        return;
      }
      if (e.altKey && (e.key === ']' || e.key === '‘')) {
        e.preventDefault();
        handleAdjustOpacity(0.1);
        return;
      }
      if (mod && e.shiftKey && key === 'f') {
        e.preventDefault();
        handleToggleFocusMode();
        return;
      }
      if (mod && e.key === ',') {
        e.preventDefault();
        haptics.playClick();
        setSettingsModalOpen(prev => !prev);
        return;
      }
      if (mod && (key === 'k' || key === 'o')) {
        e.preventDefault();
        haptics.playClick();
        setActionsPaletteOpen(prev => !prev);
        return;
      }
      if (e.altKey && key === 'p') {
        e.preventDefault();
        handleTogglePin();
        return;
      }
      if (mod && (key === 'n' || key === 't')) {
        e.preventDefault();
        handleCreateNote();
        return;
      }
      if (mod && key === 'w') {
        e.preventDefault();
        haptics.playClick();
        closeActiveNote();
        showToast('Closed tab');
        return;
      }
      if (mod && (e.key === ']' || (e.shiftKey && e.key === '}'))) {
        e.preventDefault();
        haptics.playClick();
        switchToNextNote();
        return;
      }
      if (mod && (e.key === '[' || (e.shiftKey && e.key === '{'))) {
        e.preventDefault();
        haptics.playClick();
        switchToPrevNote();
        return;
      }
      // ⌘= and ⌘+ (⇧=) grow the text, ⌘- shrinks it, ⌘0 resets it.
      if (mod && !e.altKey && (e.key === '=' || e.key === '+' || e.key === '-' || e.key === '0')) {
        e.preventDefault();
        handleStepTextSize(e.key === '-' ? -1 : e.key === '0' ? 0 : 1);
        return;
      }
      if (mod && /^[1-9]$/.test(e.key)) {
        const index = parseInt(e.key, 10) - 1;
        if (notes[index]) {
          e.preventDefault();
          haptics.playClick();
          setActiveNoteId(notes[index].id);
        }
        return;
      }

      if (e.key === 'Escape') {
        const closers: Array<[boolean, () => void]> = [
          [imageExportOpen, () => setImageExportOpen(false)],
          [settingsModalOpen, () => setSettingsModalOpen(false)],
          [licenseModalOpen, () => setLicenseModalOpen(false)],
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
        if (isTauri) {
          if (document.querySelector('.slash-popover, .bubble-popover')) return;
          const active = document.activeElement as HTMLElement | null;
          const activeTag = active?.tagName.toLowerCase();
          if (active && (activeTag === 'textarea' || activeTag === 'input' || active.isContentEditable)) {
            active.blur();
            return;
          }
          e.preventDefault();
          handleCloseWindow();
        }
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [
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

  const openActions = () => {
    haptics.playClick();
    setActionsPaletteOpen(true);
  };
  const openSettings = () => {
    haptics.playClick();
    setSettingsModalOpen(true);
  };

  return (
    <div className={`theme-${theme} w-full h-full flex flex-col overflow-hidden bg-transparent`}>
      <div
        style={{ opacity }}
        className={`window-shell ${typing && fadeWhileTyping ? 'chrome-quiet' : ''} w-full h-full rounded-2xl flex flex-col overflow-hidden relative transition-opacity duration-150`}
      >
        <ParticleBurstCanvas ref={particleCanvasRef} />

        {!isFocusMode ? (
          <WindowHeader
            notes={notes}
            activeNoteId={activeNoteId}
            onSelectNote={id => {
              haptics.playClick();
              setActiveNoteId(id);
            }}
            onCreateNote={handleCreateNote}
            isPinned={isPinned}
            onTogglePin={handleTogglePin}
            onOpenActions={openActions}
            onCloseWindow={handleCloseWindow}
            onMinimizeWindow={handleMinimizeWindow}
            isPro={isPro}
            onOpenLicense={() => openLicense(null)}
          />
        ) : (
          <button
            onClick={handleToggleFocusMode}
            className="absolute top-3 right-3 z-30 px-2.5 py-1 rounded-lg bg-black/60 hover:bg-black/90 text-white/50 hover:text-white border border-white/15 text-[10px] font-mono transition-all flex items-center gap-1 shadow-lg cursor-pointer"
            title="Exit Zen mode (Esc or ⌘⇧F)"
          >
            <span>Exit Zen (Esc)</span>
          </button>
        )}

        {availableUpdate && !updateDismissed && !isFocusMode && (
          <UpdateBanner
            version={availableUpdate.version}
            progress={updateProgress}
            onInstall={handleInstallUpdate}
            onDismiss={() => setUpdateDismissed(true)}
          />
        )}

        {/* Until the folder is read the editor shows a preview, and typing into it would be lost. */}
        <div className="contents" {...(ready ? {} : { inert: '' })}>
          <NoteEditor
            noteId={activeNoteId}
            content={activeNote.content}
            onChange={updateActiveNoteContent}
            textSize={textSize}
            onTaskCheckBurst={(x, y) => {
              particleCanvasRef.current?.burst(x, y, [themeConfig.accent, '#FFFFFF', '#38BDF8', '#F59E0B']);
            }}
          />
        </div>

        {!isFocusMode && words > 0 && (
          <div className="word-count absolute bottom-2 right-3.5 z-20 font-mono text-[10px] text-[var(--text-muted)] opacity-70 pointer-events-none select-none">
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
        />

        <LicenseModal
          isOpen={licenseModalOpen}
          onClose={() => setLicenseModalOpen(false)}
          licenseStatus={licenseStatus}
          onLicenseChanged={applyLicense}
          lockedFeature={lockedFeature}
        />

        {toastMessage && (
          <div className="absolute bottom-6 left-1/2 -translate-x-1/2 z-50 px-3.5 py-1.5 rounded-xl bg-black/90 text-white border border-white/20 text-xs font-medium shadow-2xl pointer-events-none animate-fadeIn">
            {toastMessage}
          </div>
        )}
      </div>
    </div>
  );
};

export default App;

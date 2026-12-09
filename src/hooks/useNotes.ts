import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Note } from '../types/note';
import { readLegacy } from '../sync/legacy';
import { Library, LibraryEvent, LibraryNote, SESSION_KEY } from '../sync/library';
import { storeDisk, StoredFiles } from '../sync/memoryDisk';
import { normaliseDir, titleOf } from '../sync/names';
import { createPoller } from '../sync/poller';
import { createRecovery, Recovery } from '../sync/recovery';
import { tauriDisk, tauriRecovery } from '../sync/tauriDisk';
import { webDisk } from '../sync/webDisk';
import { WELCOME_NOTES } from '../sync/welcome';
import { isTauri, resolveStorageDirectory, saveStoredSettings } from '../utils/storage';

export type { LibraryEvent, LibraryNote };

const SYNC_INTERVAL_MS = 2000;

const BLANK_NOTE: Note = { id: '', title: '', content: '', createdAt: 0, updatedAt: 0 };

let library: Library | null = null;

function getLibrary(): Library {
  library ??= new Library({
    openDisk: dir => (isTauri ? tauriDisk(dir) : webDisk()),
    storage: localStorage,
    welcome: WELCOME_NOTES,
    legacy: () => readLegacy(localStorage),
  });
  return library;
}

let recovery: Recovery | null = null;

/**
 * Saves the notes. In the app, text the folder will not take is also copied to the app's own data
 * folder, so a quit or an update relaunch that follows cannot throw it away.
 */
function flushKeepingUnsaved(lib: Library): Promise<void> {
  if (!isTauri || lib !== library) return lib.flush();
  recovery ??= createRecovery(lib, tauriRecovery);
  return recovery.flush();
}

let demoLibrary: Library | null = null;

/** The landing page's demo keeps its notes in memory, so typing in it never touches the notes of the web app or its settings. */
function getDemoLibrary(): Library {
  if (!demoLibrary) {
    const files: StoredFiles = {};
    const values = new Map<string, string>();
    demoLibrary = new Library({
      openDisk: () => storeDisk({ load: () => files, save: () => {} }, Date.now),
      storage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) },
      welcome: WELCOME_NOTES,
      legacy: () => null,
    });
  }
  return demoLibrary;
}

/**
 * What to draw until the folder has been read. On a first run that is the welcome notes, which are
 * exactly what the load is about to create, so the landing page prerender and the first paint show
 * a real note. Otherwise it is nothing: old notes kept in localStorage may be stale by now.
 */
function previewNotes(demo: boolean): Note[] {
  try {
    if (!demo && (localStorage.getItem(SESSION_KEY) || readLegacy(localStorage))) return [];
  } catch {
    return [];
  }
  return WELCOME_NOTES.map((content, index) => ({
    id: `preview-${index}`,
    title: titleOf(content, ''),
    content,
    createdAt: 0,
    updatedAt: 0,
  }));
}

async function isWindowVisible(): Promise<boolean> {
  if (document.visibilityState !== 'visible') return false;
  if (!isTauri) return true;
  try {
    // A hidden Tauri window can still report its document as visible, so ask the window itself.
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    return await getCurrentWindow().isVisible();
  } catch {
    return true;
  }
}

/**
 * Quitting waits for this: the app asks, the unsaved text is written, and only then does it exit.
 * Without it the last 300 ms of typing would still be waiting for the write debounce.
 */
function flushBeforeQuit(lib: Library): () => void {
  let stopped = false;
  let unlisten = () => {};
  void (async () => {
    const [{ listen }, { invoke }] = await Promise.all([import('@tauri-apps/api/event'), import('@tauri-apps/api/core')]);
    const stop = await listen('quit-requested', async () => {
      await flushKeepingUnsaved(lib);
      await invoke('finish_quit');
    });
    if (stopped) stop();
    else unlisten = stop;
  })().catch(err => console.error('Could not listen for quit:', err));
  return () => {
    stopped = true;
    unlisten();
  };
}

interface UseNotesOptions {
  /** True for the demo embedded in the landing page, which must not read or change the visitor's stored notes. */
  demo?: boolean;
}

export function useNotes(onSyncEvent?: (event: LibraryEvent) => void, { demo = false }: UseNotesOptions = {}) {
  const lib = demo ? getDemoLibrary() : getLibrary();
  const snapshot = useSyncExternalStore(lib.subscribe, lib.getSnapshot, lib.getSnapshot);

  const [startError, setStartError] = useState<string | null>(null);

  const onSyncEventRef = useRef(onSyncEvent);
  onSyncEventRef.current = onSyncEvent;

  useEffect(() => {
    const stopEvents = lib.onEvent(event => onSyncEventRef.current?.(event));
    if (demo) {
      void lib.start('demo');
      return stopEvents;
    }
    // Until the folder has loaded, every sync works out the folder again, which also retries creating the default one.
    const sync = async () => {
      if (lib.getSnapshot().loaded) return lib.sync();
      const { dir, error } = await resolveStorageDirectory();
      setStartError(error);
      // Only a failed lookup leaves the unexpanded "~" path. The library keeps its first folder, so it must not get that one.
      if (!isTauri || !dir.startsWith('~')) await lib.start(dir);
    };
    void sync();
    // Loads the recovery copy, so text kept by the last run is put back once the folder has loaded.
    void flushKeepingUnsaved(lib);

    const poller = createPoller({ intervalMs: SYNC_INTERVAL_MS, visible: isWindowVisible, task: () => void sync() });
    const syncAndPoll = () => {
      void sync();
      poller.start();
    };
    const flush = () => void flushKeepingUnsaved(lib);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
      else syncAndPoll();
    };
    window.addEventListener('focus', syncAndPoll);
    window.addEventListener('blur', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', onVisibilityChange);
    poller.start();
    const stopQuitListener = isTauri ? flushBeforeQuit(lib) : () => {};

    return () => {
      stopEvents();
      window.removeEventListener('focus', syncAndPoll);
      window.removeEventListener('blur', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      poller.stop();
      stopQuitListener();
    };
  }, [lib, demo]);

  const preview = useMemo(() => previewNotes(demo), [demo]);
  const ready = snapshot.loaded && snapshot.tabs.length > 0;

  const notes = useMemo<Note[]>(
    () =>
      snapshot.loaded
        ? snapshot.tabs.map(tab => ({
            id: tab.id,
            title: tab.title,
            content: tab.content,
            createdAt: tab.modifiedMs,
            updatedAt: tab.modifiedMs,
          }))
        : preview,
    [snapshot.loaded, snapshot.tabs, preview]
  );

  const activeNoteId = ready ? snapshot.activeId : (notes[0]?.id ?? '');
  const activeNote = notes.find(n => n.id === activeNoteId) ?? notes[0] ?? BLANK_NOTE;

  const setActiveNoteId = useCallback((id: string) => lib.activate(id), [lib]);

  const updateActiveNoteContent = useCallback(
    (content: string) => lib.edit(lib.getSnapshot().activeId, content),
    [lib]
  );

  const createNote = useCallback(() => lib.create(), [lib]);
  const closeActiveNote = useCallback(() => lib.close(lib.getSnapshot().activeId), [lib]);
  const deleteActiveNote = useCallback(() => lib.remove(lib.getSnapshot().activeId), [lib]);

  const step = useCallback(
    (offset: number) => {
      const { tabs, activeId } = lib.getSnapshot();
      const index = tabs.findIndex(tab => tab.id === activeId);
      if (index !== -1) lib.activate(tabs[(index + offset + tabs.length) % tabs.length].id);
    },
    [lib]
  );
  const switchToNextNote = useCallback(() => step(1), [step]);
  const switchToPrevNote = useCallback(() => step(-1), [step]);

  const openNote = useCallback(
    (name: string, inPlace = false) => (inPlace ? lib.openInPlace(name) : lib.open(name)),
    [lib]
  );

  const switchFolder = useCallback(
    async (dir: string) => {
      const switched = await lib.switchFolder(dir);
      if (switched && !demo) saveStoredSettings({ notesDir: normaliseDir(dir) });
      return switched;
    },
    [lib, demo]
  );

  const flushNotes = useCallback(() => flushKeepingUnsaved(lib), [lib]);

  return {
    notes,
    allNotes: snapshot.all,
    activeNote,
    activeNoteId,
    /** False until the folder has been read. The notes shown before that are a preview and cannot be edited. */
    ready,
    /** True while some text could not be written to the notes folder. It is only in memory until a later save succeeds. */
    unsaved: snapshot.unsaved,
    /** Why the notes folder could not be opened at startup: its path and the system's message. null once a folder has loaded. */
    folderError: snapshot.loaded ? null : (startError ?? snapshot.loadError),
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
  };
}

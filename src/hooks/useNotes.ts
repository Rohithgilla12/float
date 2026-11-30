import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { Note } from '../types/note';
import { readLegacy } from '../sync/legacy';
import { Library, LibraryEvent, LibraryNote, SESSION_KEY } from '../sync/library';
import { titleOf } from '../sync/names';
import { tauriDisk } from '../sync/tauriDisk';
import { webDisk } from '../sync/webDisk';
import { WELCOME_NOTES } from '../sync/welcome';
import { initStorageDirectory, isTauri, saveStoredSettings } from '../utils/storage';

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

/**
 * What to draw until the folder has been read. On a first run that is the welcome notes, which are
 * exactly what the load is about to create, so the landing page prerender and the first paint show
 * a real note. Otherwise it is nothing: old notes kept in localStorage may be stale by now.
 */
function previewNotes(): Note[] {
  try {
    if (localStorage.getItem(SESSION_KEY) || readLegacy(localStorage)) return [];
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

export function useNotes(onSyncEvent?: (event: LibraryEvent) => void) {
  const lib = getLibrary();
  const snapshot = useSyncExternalStore(lib.subscribe, lib.getSnapshot, lib.getSnapshot);

  const onSyncEventRef = useRef(onSyncEvent);
  onSyncEventRef.current = onSyncEvent;

  useEffect(() => {
    const stopEvents = lib.onEvent(event => onSyncEventRef.current?.(event));
    void initStorageDirectory().then(dir => lib.start(dir));

    const sync = () => void lib.sync();
    const flush = () => void lib.flush();
    const flushWhenHidden = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('focus', sync);
    window.addEventListener('blur', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', flushWhenHidden);
    const timer = setInterval(async () => {
      if (await isWindowVisible()) sync();
    }, SYNC_INTERVAL_MS);

    return () => {
      stopEvents();
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', flushWhenHidden);
      clearInterval(timer);
    };
  }, [lib]);

  const preview = useMemo(previewNotes, []);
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
      if (switched) saveStoredSettings({ notesDir: dir });
      return switched;
    },
    [lib]
  );

  const flushNotes = useCallback(() => lib.flush(), [lib]);

  return {
    notes,
    allNotes: snapshot.all,
    activeNote,
    activeNoteId,
    /** False until the folder has been read. The notes shown before that are a preview and cannot be edited. */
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
  };
}

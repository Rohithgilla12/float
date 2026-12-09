export interface StorageSettings {
  notesDir: string;
}

const STORAGE_SETTINGS_KEY = 'float_storage_settings_v1';
const DEFAULT_NOTES_DIR = '~/Documents/Float';

export function getStoredSettings(): StorageSettings {
  try {
    const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { notesDir?: unknown };
      if (typeof parsed.notesDir === 'string' && parsed.notesDir) return { notesDir: parsed.notesDir };
    }
  } catch {}
  return { notesDir: DEFAULT_NOTES_DIR };
}

export function saveStoredSettings(settings: StorageSettings): void {
  try {
    localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
  } catch {}
}

export const isTauri = typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);

export interface StorageDirectory {
  dir: string;
  /** Why the default folder could not be created: its path and the system's message. null when nothing went wrong. */
  error: string | null;
}

/**
 * Works out the folder to use, creating the default one when it is the one in use. In the app the
 * folder comes back as an absolute path even when it could not be created, so a later try can succeed.
 */
export async function resolveStorageDirectory(): Promise<StorageDirectory> {
  const current = getStoredSettings();
  if (!isTauri) return { dir: current.notesDir, error: null };
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const usesDefault = current.notesDir === DEFAULT_NOTES_DIR;
    // Naming the folder in use lets the command create the default one only when it is that folder.
    const fallback = await invoke<{ path: string; error: string | null }>('get_default_notes_dir', {
      stored: usesDefault ? null : current.notesDir,
    });
    if (!usesDefault) return { dir: current.notesDir, error: fallback.error };
    saveStoredSettings({ notesDir: fallback.path });
    return { dir: fallback.path, error: fallback.error };
  } catch (e) {
    console.warn('Could not initialize Tauri storage directory:', e);
    return { dir: current.notesDir, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function initStorageDirectory(): Promise<string> {
  return (await resolveStorageDirectory()).dir;
}

/** Resolves null when the user cancels. Rejects when the chooser itself could not be shown. */
export async function pickStorageFolder(): Promise<string | null> {
  if (!isTauri) return null;
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<string | null>('pick_folder');
}

export async function revealStorageInFinder(dir: string): Promise<void> {
  if (!isTauri) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('reveal_in_finder', { path: dir });
  } catch (e) {
    console.error('Failed to reveal in Finder:', e);
  }
}

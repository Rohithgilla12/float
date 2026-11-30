import { Disk } from './types';
import { storeDisk, StoredFiles } from './memoryDisk';

const WEB_NOTES_KEY = 'float_web_notes_v1';

function load(): StoredFiles {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(WEB_NOTES_KEY) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const files: StoredFiles = {};
    for (const [name, file] of Object.entries(parsed as Record<string, { content?: unknown; mtimeMs?: unknown }>)) {
      if (typeof file?.content === 'string' && typeof file.mtimeMs === 'number') {
        files[name] = { content: file.content, mtimeMs: file.mtimeMs };
      }
    }
    return files;
  } catch {
    return {};
  }
}

/** The browser preview has no folder, so its notes live under one localStorage key. */
export function webDisk(): Disk {
  return storeDisk(
    {
      load,
      save: files => localStorage.setItem(WEB_NOTES_KEY, JSON.stringify(files)),
    },
    Date.now
  );
}

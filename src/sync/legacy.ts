const LEGACY_KEYS = ['float_notes_data_v2', 'float_notes_data_v1'];
const LEGACY_ACTIVE_KEY = 'float_notes_active_id';

export interface LegacyNote {
  id: string;
  title: string;
  content: string;
}

export interface LegacyData {
  notes: LegacyNote[];
  activeId: string | null;
}

function cleanLegacyContent(content: string): string {
  return content
    .replace(/#\s*FloatNotes/gi, '# Float')
    .replace(/Instant floating desktop scratchpad inspired by Raycast\.?/gi, 'Instant floating desktop scratchpad for macOS.')
    .replace(/Install emilkowalski skills & impeccable/gi, 'Ultra-fast keyboard navigation (⌘N, ⌘W, ⌘,)')
    .replace(/Full Light Mode \(Catppuccin Latte & Raycast Paper\)/gi, 'Full Light & Dark Modes (Obsidian, Sonoma, Catppuccin)')
    .replace(/Raycast Paper/gi, 'Editorial Paper')
    .replace(/inspired by Raycast/gi, 'built for macOS');
}

/** Reads the notes Float kept in localStorage before the folder became the source of truth. Never writes. */
export function readLegacy(storage: Pick<Storage, 'getItem'>): LegacyData | null {
  try {
    const raw = LEGACY_KEYS.map(key => storage.getItem(key)).find(Boolean);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const notes = parsed.flatMap((note: { id?: unknown; title?: unknown; content?: unknown }): LegacyNote[] =>
      note && typeof note.content === 'string'
        ? [
            {
              id: String(note.id ?? ''),
              title: typeof note.title === 'string' ? note.title.replace('FloatNotes', 'Float') : '',
              content: cleanLegacyContent(note.content),
            },
          ]
        : []
    );
    return notes.length ? { notes, activeId: storage.getItem(LEGACY_ACTIVE_KEY) } : null;
  } catch (err) {
    console.error('Could not read the notes kept in localStorage:', err);
    return null;
  }
}

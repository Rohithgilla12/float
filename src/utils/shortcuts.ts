export type Shortcut =
  | 'image-export'
  | 'zen'
  | 'settings'
  | 'palette'
  | 'pin'
  | 'opacity-down'
  | 'opacity-up'
  | 'new-note'
  | 'close-tab'
  | 'next-tab'
  | 'prev-tab'
  | 'text-bigger'
  | 'text-smaller'
  | 'text-reset'
  | { tab: number };

export type ShortcutKey = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);

/**
 * On macOS Option composes a character, so a shortcut fires only on the character the US layout
 * composes for it; any other character is one the user meant to type (French ⌥$ is €). `macCode`
 * also pins the physical key where another key composes the same character (German ⌥2 is “).
 * Only ⌥P composes π, so pin follows the key labelled P on any layout. Elsewhere Alt composes
 * nothing and the physical key decides.
 */
const OPTION_SHORTCUTS: ReadonlyArray<{ shortcut: Shortcut; code: string; composed: string; macCode: string | null }> = [
  { shortcut: 'pin', code: 'KeyP', composed: 'π', macCode: null },
  { shortcut: 'opacity-down', code: 'BracketLeft', composed: '“', macCode: 'BracketLeft' },
  { shortcut: 'opacity-up', code: 'BracketRight', composed: '‘', macCode: 'BracketRight' },
];

export function shortcutFor(e: ShortcutKey, mac: boolean): Shortcut | null {
  // On macOS Ctrl belongs to the editor's text-navigation keys (Ctrl+N moves down a line).
  const mod = mac ? e.metaKey : e.ctrlKey;
  const key = e.key.toLowerCase();

  if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
    const match = OPTION_SHORTCUTS.find(option =>
      mac ? e.key === option.composed && (option.macCode === null || e.code === option.macCode) : e.code === option.code
    );
    return match?.shortcut ?? null;
  }
  if (!mod) return null;

  if (e.shiftKey && key === 'e') return 'image-export';
  if (e.shiftKey && key === 'f') return 'zen';
  if (e.key === ',') return 'settings';
  if (!e.shiftKey && (key === 'k' || key === 'o')) return 'palette';
  if (key === 'n' || key === 't') return 'new-note';
  if (key === 'w') return 'close-tab';
  if (e.key === ']' || (e.shiftKey && e.key === '}')) return 'next-tab';
  if (e.key === '[' || (e.shiftKey && e.key === '{')) return 'prev-tab';
  if (!e.altKey) {
    if (e.key === '=' || e.key === '+') return 'text-bigger';
    if (e.key === '-') return 'text-smaller';
    if (e.key === '0') return 'text-reset';
  }
  if (/^[1-9]$/.test(e.key)) return { tab: parseInt(e.key, 10) - 1 };
  return null;
}

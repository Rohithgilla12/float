import { describe, expect, it } from 'vitest';
import { Shortcut, shortcutFor, ShortcutKey } from './shortcuts';

const press = (key: string, code: string, mods: Partial<ShortcutKey> = {}): ShortcutKey => ({
  key,
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe('shortcutFor on macOS', () => {
  const option = (key: string, code: string) => press(key, code, { altKey: true });

  // [layout, what the user presses, the key event macOS sends, the shortcut or null when the character must be typed]
  const optionTable: Array<[string, string, ShortcutKey, Shortcut | null]> = [
    ['US', '⌥P', option('π', 'KeyP'), 'pin'],
    ['US', '⌥[', option('“', 'BracketLeft'), 'opacity-down'],
    ['US', '⌥]', option('‘', 'BracketRight'), 'opacity-up'],
    ['US', '⌥⇧P', press('∏', 'KeyP', { altKey: true, shiftKey: true }), null],
    ['US', '⌥E (dead key)', option('Dead', 'KeyE'), null],
    ['German', '⌥P', option('π', 'KeyP'), 'pin'],
    ['German', '⌥5 types [', option('[', 'Digit5'), null],
    ['German', '⌥6 types ]', option(']', 'Digit6'), null],
    ['German', '⌥ü types •', option('•', 'BracketLeft'), null],
    ['German', '⌥+ types ±', option('±', 'BracketRight'), null],
    ['German', '⌥2 types “', option('“', 'Digit2'), null],
    ['French', '⌥P', option('π', 'KeyP'), 'pin'],
    ['French', '⌥$ types €', option('€', 'BracketRight'), null],
    ['French', '⌥^ types ô', option('ô', 'BracketLeft'), null],
    ['French', '⌥⇧( types [', press('[', 'Digit5', { altKey: true, shiftKey: true }), null],
    ['Spanish', '⌥ on the [ key types [', option('[', 'BracketLeft'), null],
    ['Spanish', '⌥ on the ] key types ]', option(']', 'BracketRight'), null],
    ['Dvorak', '⌥ on the key labelled P', option('π', 'KeyR'), 'pin'],
    ['Dvorak', '⌥ on the US P position types ¬', option('¬', 'KeyP'), null],
  ];

  it.each(optionTable)('%s %s', (_layout, _keys, event, expected) => {
    expect(shortcutFor(event, true)).toEqual(expected);
  });

  it('treats only Cmd as the modifier, leaving Ctrl to the editor', () => {
    expect(shortcutFor(press('n', 'KeyN', { metaKey: true }), true)).toBe('new-note');
    expect(shortcutFor(press('n', 'KeyN', { ctrlKey: true }), true)).toBeNull();
    expect(shortcutFor(press('k', 'KeyK', { ctrlKey: true }), true)).toBeNull();
    expect(shortcutFor(press('t', 'KeyT', { ctrlKey: true }), true)).toBeNull();
    expect(shortcutFor(press('o', 'KeyO', { ctrlKey: true }), true)).toBeNull();
  });

  it('opens the palette only on the unshifted key', () => {
    expect(shortcutFor(press('k', 'KeyK', { metaKey: true }), true)).toBe('palette');
    expect(shortcutFor(press('K', 'KeyK', { metaKey: true, shiftKey: true }), true)).toBeNull();
  });

  it('maps the remaining Cmd shortcuts', () => {
    expect(shortcutFor(press('E', 'KeyE', { metaKey: true, shiftKey: true }), true)).toBe('image-export');
    expect(shortcutFor(press('F', 'KeyF', { metaKey: true, shiftKey: true }), true)).toBe('zen');
    expect(shortcutFor(press(',', 'Comma', { metaKey: true }), true)).toBe('settings');
    expect(shortcutFor(press('w', 'KeyW', { metaKey: true }), true)).toBe('close-tab');
    expect(shortcutFor(press(']', 'BracketRight', { metaKey: true }), true)).toBe('next-tab');
    expect(shortcutFor(press('}', 'BracketRight', { metaKey: true, shiftKey: true }), true)).toBe('next-tab');
    expect(shortcutFor(press('[', 'BracketLeft', { metaKey: true }), true)).toBe('prev-tab');
    expect(shortcutFor(press('+', 'Equal', { metaKey: true, shiftKey: true }), true)).toBe('text-bigger');
    expect(shortcutFor(press('-', 'Minus', { metaKey: true }), true)).toBe('text-smaller');
    expect(shortcutFor(press('0', 'Digit0', { metaKey: true }), true)).toBe('text-reset');
    expect(shortcutFor(press('3', 'Digit3', { metaKey: true }), true)).toEqual({ tab: 2 });
  });

  it('ignores plain typing', () => {
    expect(shortcutFor(press('p', 'KeyP'), true)).toBeNull();
    expect(shortcutFor(press('Escape', 'Escape'), true)).toBeNull();
  });
});

describe('shortcutFor elsewhere', () => {
  it('uses Ctrl as the modifier', () => {
    expect(shortcutFor(press('n', 'KeyN', { ctrlKey: true }), false)).toBe('new-note');
    expect(shortcutFor(press('n', 'KeyN', { metaKey: true }), false)).toBeNull();
    expect(shortcutFor(press('p', 'KeyP', { altKey: true }), false)).toBe('pin');
  });

  it('matches Alt shortcuts by physical key, since Alt composes nothing there', () => {
    expect(shortcutFor(press('ü', 'BracketLeft', { altKey: true }), false)).toBe('opacity-down');
    expect(shortcutFor(press('+', 'BracketRight', { altKey: true }), false)).toBe('opacity-up');
  });
});

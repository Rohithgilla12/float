import { describe, expect, it } from 'vitest';
import { conflictStem, titleOf } from './names';

describe('titleOf', () => {
  it('never cuts a title through the middle of an emoji', () => {
    const title = titleOf(`# ${'a'.repeat(59)}😀 tail`, 'x.md');
    expect(title).not.toMatch(/[\uD800-\uDBFF]$/);
    expect(title).toBe('a'.repeat(59));
  });

  it('keeps an emoji that fits', () => {
    expect(titleOf(`# ${'a'.repeat(58)}😀 tail`, 'x.md')).toBe(`${'a'.repeat(58)}😀`);
  });
});

describe('conflictStem', () => {
  const at = new Date(2026, 0, 2, 9, 5);

  it('names the copy after the note and the time', () => {
    expect(conflictStem('a', at)).toBe('a (conflict 2026-01-02 0905)');
  });

  it('shortens a very long name so the copy still fits in a file name', () => {
    const stem = conflictStem('n'.repeat(250), at);
    expect(`${stem} 99.md`.length).toBeLessThanOrEqual(255);
    expect(stem.endsWith(' (conflict 2026-01-02 0905)')).toBe(true);
  });
});

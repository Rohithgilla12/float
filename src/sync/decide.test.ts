import { describe, expect, it } from 'vitest';
import { decide, Verdict } from './decide';

describe('decide', () => {
  const rows: Array<[string, { base: string; local: string; disk: string | null }, Verdict]> = [
    ['nothing changed', { base: 'a', local: 'a', disk: 'a' }, 'noop'],
    ['only the editor changed', { base: 'a', local: 'b', disk: 'a' }, 'write'],
    ['only the file changed', { base: 'a', local: 'a', disk: 'c' }, 'adopt'],
    ['both changed to the same text', { base: 'a', local: 'b', disk: 'b' }, 'noop'],
    ['both changed to different text', { base: 'a', local: 'b', disk: 'c' }, 'conflict'],
    ['file deleted, editor untouched', { base: 'a', local: 'a', disk: null }, 'drop'],
    ['file deleted, editor has unsaved text', { base: 'a', local: 'b', disk: null }, 'recreate'],
    ['an empty file is still a file', { base: '', local: '', disk: '' }, 'noop'],
    ['file emptied externally', { base: 'a', local: 'a', disk: '' }, 'adopt'],
    ['editor emptied, file deleted', { base: 'a', local: '', disk: null }, 'recreate'],
    ['editor emptied while the file changed', { base: 'a', local: '', disk: 'c' }, 'conflict'],
  ];

  it.each(rows)('%s', (_label, versions, verdict) => {
    expect(decide(versions)).toBe(verdict);
  });
});

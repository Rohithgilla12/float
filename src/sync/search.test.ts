import { describe, expect, it } from 'vitest';
import { searchNotes, Searchable } from './search';

const note = (name: string, content: string, modifiedMs: number): Searchable => ({
  name,
  title: name.replace(/\.md$/, ''),
  content,
  modifiedMs,
});

describe('searchNotes', () => {
  const docs = [
    note('Groceries.md', 'milk, eggs and budget notes', 10),
    note('Budget.md', 'rent and savings', 5),
    note('Old budget.md', 'last year', 1),
    note('Trip.md', 'Flights to Lisbon.\n\nRemember the BUDGET for hotels and the train to Porto.', 20),
  ];

  it('returns nothing for a blank query', () => {
    expect(searchNotes(docs, '   ')).toEqual([]);
  });

  it('ranks title matches first, then the most recently modified', () => {
    expect(searchNotes(docs, 'budget').map(hit => hit.name)).toEqual([
      'Budget.md',
      'Old budget.md',
      'Trip.md',
      'Groceries.md',
    ]);
  });

  it('needs every term to match the title or the content, ignoring case', () => {
    expect(searchNotes(docs, 'BUDGET lisbon').map(hit => hit.name)).toEqual(['Trip.md']);
    expect(searchNotes(docs, 'budget rent').map(hit => hit.name)).toEqual(['Budget.md']);
    expect(searchNotes(docs, 'budget zebra')).toEqual([]);
  });

  it('gives a snippet around the first content match', () => {
    const [hit] = searchNotes(docs, 'hotels');
    expect(hit.snippet).toContain('BUDGET for hotels and the train');
    expect(hit.snippet.startsWith('…')).toBe(true);
    expect(hit.snippet).not.toContain('\n');
  });

  it('falls back to the start of the note when only the title matches', () => {
    expect(searchNotes(docs, 'groceries')[0].snippet).toBe('milk, eggs and budget notes');
  });

  it('returns at most 20 results', () => {
    const many = Array.from({ length: 30 }, (_, i) => note(`Note ${i}.md`, 'same words', i));
    const hits = searchNotes(many, 'same');
    expect(hits).toHaveLength(20);
    expect(hits[0].name).toBe('Note 29.md');
  });
});

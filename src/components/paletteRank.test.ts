import { describe, expect, it } from 'vitest';
import { browseNotes, NOTES_CATEGORY, rankPaletteItems, Rankable } from './paletteRank';

const action = (label: string, description: string, category = 'Preferences'): Rankable => ({
  label,
  description,
  category,
});
const note = (title: string, snippet = ''): Rankable => ({ label: title, description: snippet, category: NOTES_CATEGORY });

const actions = [
  action('Unlock Float Pro ($4.99)', 'All themes, unlimited tabs, image cards', 'Float Pro'),
  action('Pin above other windows', 'Stay on top of full-screen apps', 'Primary Actions'),
  action('Change theme', 'Current: Obsidian'),
  action('Switch to light mode', 'Flip between the light and dark theme'),
  action('Settings', 'Notes folder, shortcuts, licence, appearance'),
  action('Delete note', 'Move this note and its file to the Trash', 'Danger'),
];

const labels = (items: Rankable[]) => items.map(item => item.label);

describe('rankPaletteItems', () => {
  it('keeps the declared order for an empty query', () => {
    expect(labels(rankPaletteItems(actions, [], '  '))).toEqual(labels(actions));
  });

  it('puts a note whose title matches above an action that matches only by description', () => {
    expect(labels(rankPaletteItems(actions, [note('Notes')], 'notes'))).toEqual(['Notes', 'Settings']);
  });

  it('never matches the delete action by its description', () => {
    expect(labels(rankPaletteItems(actions, [note('Trash day')], 'trash'))).toEqual(['Trash day']);
  });

  it('never puts a destructive action first when anything else matches', () => {
    expect(labels(rankPaletteItems(actions, [note('Delivery')], 'del'))).toEqual(['Delivery', 'Delete note']);
  });

  it('does not let the upsell win on its description', () => {
    expect(labels(rankPaletteItems(actions, [], 'theme'))).toEqual(['Change theme', 'Switch to light mode']);
  });

  it('ranks a label prefix above a label that contains the query', () => {
    const items = [action('Export as image card', ''), action('Image tools', '')];
    expect(labels(rankPaletteItems(items, [], 'image'))).toEqual(['Image tools', 'Export as image card']);
  });

  it('puts a note matched only in its body below label matches', () => {
    expect(labels(rankPaletteItems(actions, [note('Groceries', 'pin the list')], 'pin'))).toEqual([
      'Pin above other windows',
      'Groceries',
    ]);
  });
});

describe('browseNotes', () => {
  const doc = (name: string, tabId: string | null) => ({ name, title: name, content: '', modifiedMs: 0, tabId });

  it('lists every open tab but the active one, then the most recent closed notes', () => {
    // The library hands notes over newest first.
    const all = [
      doc('a.md', 'tab-a'),
      doc('b.md', null),
      doc('c.md', 'tab-c'),
      doc('d.md', null),
      doc('e.md', 'tab-e'),
      doc('f.md', null),
    ];
    expect(browseNotes(all, 'tab-a', 2).map(note => note.name)).toEqual(['c.md', 'e.md', 'b.md', 'd.md']);
  });

  it('keeps every hidden tab even past the limit', () => {
    const tabs = ['1', '2', '3', '4', '5', '6'].map(id => doc(`${id}.md`, id));
    expect(browseNotes(tabs, '1', 2)).toHaveLength(5);
  });
});

import { describe, expect, it } from 'vitest';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView } from '@codemirror/view';
import { livePreview, previewFocus } from './livePreview';

const DOC = [
  '# Title with **bold**',
  '',
  'Plain text, *em*, ~~gone~~, `code` and a [link](https://example.com).',
  '- [ ] open task',
  '- [x] done task with **bold**',
  '> quoted line',
  '---',
  '```ts',
  'const a = 1;',
  '```',
  'last line',
].join('\n');

function focused(doc: string, anchor: number, head = anchor) {
  const state = EditorState.create({ doc, selection: { anchor, head }, extensions: [livePreview, markdownLanguage] });
  ensureSyntaxTree(state, doc.length, 5000);
  return state.update({ effects: previewFocus.of(true) }).state;
}

function decorations(state: EditorState): DecorationSet {
  const sets = state.facet(EditorView.decorations).filter((set): set is DecorationSet => typeof set !== 'function');
  expect(sets).toHaveLength(1);
  return sets[0];
}

function list(set: DecorationSet) {
  const out: Array<{ from: number; to: number; value: Decoration }> = [];
  for (const cursor = set.iter(); cursor.value; cursor.next()) {
    out.push({ from: cursor.from, to: cursor.to, value: cursor.value });
  }
  return out;
}

function expectSameDrawing(actual: EditorState, expected: EditorState, where: string) {
  const a = list(decorations(actual));
  const b = list(decorations(expected));
  expect(a.map(d => [d.from, d.to]), where).toEqual(b.map(d => [d.from, d.to]));
  a.forEach((d, i) => expect(d.value.eq(b[i].value), `${where}, decoration at ${d.from}`).toBe(true));
}

describe('live preview', () => {
  it('draws the same after any caret move as it would from scratch', () => {
    let state = focused(DOC, 0);
    for (let pos = 0; pos <= DOC.length; pos++) {
      state = state.update({ selection: { anchor: pos } }).state;
      expectSameDrawing(state, focused(DOC, state.selection.main.head), `caret at ${pos}`);
    }
    for (let pos = DOC.length; pos >= 0; pos -= 3) {
      state = state.update({ selection: { anchor: pos } }).state;
      expectSameDrawing(state, focused(DOC, state.selection.main.head), `caret back at ${pos}`);
    }
  });

  it('draws the same after a range selection as it would from scratch', () => {
    let state = focused(DOC, 0);
    for (let pos = 0; pos + 7 <= DOC.length; pos += 5) {
      state = state.update({ selection: { anchor: pos, head: pos + 7 } }).state;
      expectSameDrawing(state, focused(DOC, pos, pos + 7), `selection ${pos} to ${pos + 7}`);
    }
  });

  it('does not rebuild when the caret moves through plain text', () => {
    const at = DOC.indexOf('last line');
    const state = focused(DOC, at);
    const moved = state.update({ selection: { anchor: at + 4 } }).state;
    expect(decorations(moved)).toBe(decorations(state));
  });

  it('shows the markers around the caret once it is told the editor has focus', () => {
    const inBold = DOC.indexOf('bold') + 1;
    const marker = DOC.indexOf('**bold');
    const hides = (state: EditorState) => list(decorations(state)).some(d => d.from === marker && d.to === marker + 2);
    const unfocused = EditorState.create({ doc: DOC, selection: { anchor: inBold }, extensions: [livePreview, markdownLanguage] });
    expect(hides(unfocused)).toBe(true);
    expect(hides(unfocused.update({ effects: previewFocus.of(true) }).state)).toBe(false);
  });
});

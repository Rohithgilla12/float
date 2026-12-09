import { describe, expect, it } from 'vitest';
import { history, redo, undo } from '@codemirror/commands';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState, Transaction } from '@codemirror/state';
import {
  applyDiskText,
  diskText,
  editorKeymap,
  insideCode,
  lineBreakOf,
  toggleTask,
  undoHistory,
  wrapSelection,
} from './commands';
import { livePreview } from './livePreview';

function make(doc: string, anchor = 0, head = anchor) {
  const state = EditorState.create({
    doc,
    selection: { anchor, head },
    extensions: [history(), livePreview, markdownLanguage],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

function run(state: EditorState, command: (target: { state: EditorState; dispatch: (tr: Transaction) => void }) => unknown) {
  let next = state;
  command({ state, dispatch: tr => (next = tr.state) });
  return next;
}

describe('editorKeymap', () => {
  it('leaves the keys the app uses for tabs and the palette alone', () => {
    const keys = editorKeymap.map(binding => binding.key);
    for (const key of ['Mod-[', 'Mod-]', 'Shift-Mod-k', 'Mod-i']) expect(keys).not.toContain(key);
  });

  it('still has the editing keys', () => {
    const keys = editorKeymap.map(binding => binding.key);
    for (const key of ['Enter', 'Backspace', 'Mod-a', 'Mod-z', 'Mod-Enter']) expect(keys).toContain(key);
  });
});

describe('wrapSelection', () => {
  const bold = (state: EditorState) => run(state, target => wrapSelection(target, '**'));

  it('wraps a selection inside a line', () => {
    const after = bold(make('Plan the launch', 5, 8));
    expect(after.doc.toString()).toBe('Plan **the** launch');
    expect(after.selection.main.head).toBe(12);
  });

  it('keeps the closing marker on a triple-clicked line', () => {
    // A triple click selects the line and its line break.
    const after = bold(make('Plan the launch\n# Agenda', 0, 16));
    expect(after.doc.toString()).toBe('**Plan the launch**\n# Agenda');
    expect(after.selection.main.head).toBe(19);
  });

  it('leaves the block marker of a to-do or heading outside the pair', () => {
    expect(bold(make('- [ ] Ship it', 0, 13)).doc.toString()).toBe('- [ ] **Ship it**');
    expect(bold(make('# Agenda', 0, 8)).doc.toString()).toBe('# **Agenda**');
  });

  it('leaves surrounding spaces outside the pair', () => {
    expect(bold(make('one two three', 3, 8)).doc.toString()).toBe('one **two** three');
  });

  it('wraps each line of a selection that spans lines', () => {
    const doc = '- one\n- two';
    expect(bold(make(doc, 0, doc.length)).doc.toString()).toBe('- **one**\n- **two**');
  });

  it('starts an empty pair when nothing is selected, and keeps the paragraph unselected', () => {
    const after = run(make('A long paragraph.', 2), target => wrapSelection(target, '*'));
    expect(after.doc.toString()).toBe('A **long paragraph.');
    expect(after.selection.main.empty).toBe(true);
    expect(after.selection.main.head).toBe(3);
  });
});

describe('toggleTask', () => {
  it('ticks and unticks the to-do on the line', () => {
    const doc = 'intro\n  - [ ] Ship build';
    let outcome: string | null = null;
    const ticked = run(make(doc), target => (outcome = toggleTask(target, doc.length)));
    expect(ticked.doc.toString()).toBe('intro\n  - [x] Ship build');
    expect(outcome).toBe('done');
    const unticked = run(ticked, target => (outcome = toggleTask(target, 8)));
    expect(unticked.doc.toString()).toBe(doc);
    expect(outcome).toBe('open');
  });

  it('does nothing on a line that is not a to-do', () => {
    let outcome: string | null = 'unset';
    const after = run(make('- plain bullet'), target => (outcome = toggleTask(target, 3)));
    expect(after.doc.toString()).toBe('- plain bullet');
    expect(outcome).toBeNull();
  });
});

describe('insideCode', () => {
  it('is true on a line of a fenced block, closed or still open', () => {
    const closed = '```ts\n\n```\nafter';
    expect(insideCode(make(closed), 6)).toBe(true);
    expect(insideCode(make(closed), closed.length - 5)).toBe(false);
    expect(insideCode(make('```sh\n'), 6)).toBe(true);
  });

  it('is true inside inline code and false around it', () => {
    const doc = 'run `ls ` now';
    expect(insideCode(make(doc), 8)).toBe(true);
    expect(insideCode(make(doc), 4)).toBe(false);
    expect(insideCode(make(doc), doc.length)).toBe(false);
  });

  it('is false in ordinary text', () => {
    expect(insideCode(make('Take the bus '), 13)).toBe(false);
    expect(insideCode(make(''), 0)).toBe(false);
  });
});

function holder(doc: string, anchor = 0) {
  const target = {
    state: EditorState.create({ doc, selection: { anchor }, extensions: [undoHistory] }),
    dispatch: (tr: Transaction) => {
      target.state = tr.state;
    },
  };
  return target;
}

describe('applyDiskText', () => {
  it('changes nothing when the text is already there', () => {
    const note = holder('same');
    const before = note.state;
    expect(applyDiskText(note, 'same')).toBe(false);
    expect(note.state).toBe(before);
  });

  it('replaces only the part that differs, so a caret before it stays put', () => {
    const note = holder('one two three', 2);
    expect(applyDiskText(note, 'one 2 three')).toBe(true);
    expect(note.state.doc.toString()).toBe('one 2 three');
    expect(note.state.selection.main.head).toBe(2);
  });

  it('is not undone by ⌘Z', () => {
    const note = holder('my line\n');
    applyDiskText(note, 'Edited elsewhere\nmy line\n');
    undo(note);
    expect(note.state.doc.toString()).toBe('Edited elsewhere\nmy line\n');
  });

  it('never lets ⌘Z put text the user deleted back into the version from disk', () => {
    const note = holder('line one\nline two\nline three');
    note.dispatch(note.state.update({ changes: { from: 14, to: 17 }, userEvent: 'delete.backward' }));
    const fromOtherApp = 'LINE ONE\ncompletely different\nLINE THREE';
    applyDiskText(note, fromOtherApp);
    undo(note);
    expect(note.state.doc.toString()).toBe(fromOtherApp);
    redo(note);
    expect(note.state.doc.toString()).toBe(fromOtherApp);
  });

  it('still undoes what is typed after the disk change', () => {
    const note = holder('a');
    applyDiskText(note, 'b');
    note.dispatch(note.state.update({ changes: { from: 1, insert: 'c' }, userEvent: 'input.type' }));
    undo(note);
    expect(note.state.doc.toString()).toBe('b');
  });

  it('reads a CRLF file as the same text, with no added line', () => {
    const note = holder('a\r\nb\r\nc');
    expect(applyDiskText(note, 'a\r\nb\r\nc')).toBe(false);
    expect(note.state.doc.toString()).toBe('a\nb\nc');
    applyDiskText(note, 'a\r\nB\r\nc\r\n');
    expect(note.state.doc.toString()).toBe('a\nB\nc\n');
  });
});

describe('diskText', () => {
  it('writes an edited note back with the line endings its file had', () => {
    for (const lineBreak of ['\r\n', '\r', '\n']) {
      const file = ['a', 'b', 'c'].join(lineBreak);
      const note = holder(file);
      note.dispatch(note.state.update({ changes: { from: 1, insert: '!\nnew' }, userEvent: 'input.type' }));
      expect(diskText(note.state, lineBreakOf(file)!)).toBe(['a!', 'new', 'b', 'c'].join(lineBreak));
    }
  });

  it('finds no line ending in a one-line note', () => {
    expect(lineBreakOf('one line')).toBeNull();
  });
});

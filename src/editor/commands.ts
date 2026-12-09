import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { Annotation, Compartment, EditorSelection, EditorState, Extension, Transaction } from '@codemirror/state';
import type { KeyBinding } from '@codemirror/view';
import { contentStart } from './livePreview';

/** An EditorView, or anything else that holds a state and takes transactions. */
interface Target {
  state: EditorState;
  dispatch: (tr: Transaction) => void;
}

// ⌘[ and ⌘] switch tabs and ⇧⌘K sits next to the palette key, so the stock bindings would edit the
// note as well. ⌘I is italic here; the stock binding selects the whole paragraph.
const TAKEN_BY_THE_APP = new Set(['Mod-[', 'Mod-]', 'Shift-Mod-k', 'Mod-i']);

export const editorKeymap: readonly KeyBinding[] = [
  ...defaultKeymap.filter(binding => !TAKEN_BY_THE_APP.has(binding.key ?? '')),
  ...historyKeymap,
];

const TASK_MARKER = /^(\s*[-*+] \[)([ xX])\]/;

/**
 * Wraps the selected text in `marker`, one pair per line, around the visible text only: not the
 * hidden `# ` or `- [ ] ` prefix, not surrounding spaces, and not the line break a triple click
 * selects. With nothing selected it leaves an empty pair with the caret inside.
 */
export function wrapSelection({ state, dispatch }: Target, marker: string): boolean {
  const { from, to } = state.selection.main;
  if (from === to) {
    dispatch(
      state.update({
        changes: { from, insert: marker + marker },
        selection: EditorSelection.cursor(from + marker.length),
        userEvent: 'input',
      })
    );
    return true;
  }
  const changes: Array<{ from: number; insert: string }> = [];
  let end = to;
  for (let pos = from; pos <= to; ) {
    const line = state.doc.lineAt(pos);
    const lineFrom = Math.max(from, contentStart(state, line));
    const text = state.sliceDoc(lineFrom, Math.max(lineFrom, Math.min(to, line.to)));
    const inner = text.trim();
    if (inner) {
      const start = lineFrom + text.indexOf(inner);
      end = start + inner.length;
      changes.push({ from: start, insert: marker }, { from: end, insert: marker });
    }
    pos = line.to + 1;
  }
  if (changes.length === 0) return true;
  dispatch(
    state.update({
      changes,
      selection: EditorSelection.cursor(end + marker.length * changes.length),
      userEvent: 'input',
    })
  );
  return true;
}

/** Ticks or unticks the to-do on the line at `pos`. Returns the new state, or null off a to-do line. */
export function toggleTask({ state, dispatch }: Target, pos: number): 'done' | 'open' | null {
  const line = state.doc.lineAt(pos);
  const marker = TASK_MARKER.exec(line.text);
  if (!marker) return null;
  const checking = marker[2] === ' ';
  const at = line.from + marker[1].length;
  dispatch(state.update({ changes: { from: at, to: at + 1, insert: checking ? 'x' : ' ' }, userEvent: 'input' }));
  return checking ? 'done' : 'open';
}

/** Whether `pos` sits in a code block or inline code, where a slash is just a slash. */
export function insideCode(state: EditorState, pos: number): boolean {
  const tree = syntaxTree(state);
  for (const side of [-1, 1] as const) {
    for (let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, side); node; node = node.parent) {
      if (node.name === 'FencedCode' || node.name === 'CodeBlock') return true;
      if (node.name === 'InlineCode' && pos > node.from && pos < node.to) return true;
    }
  }
  return false;
}

export const fromDisk = Annotation.define<boolean>();

const historySlot = new Compartment();
/** The undo history, held where `applyDiskText` can empty it. */
export const undoHistory: Extension = historySlot.of(history());

/** The line ending a file uses, or null when it has one line. The editor itself only holds `\n`. */
export function lineBreakOf(text: string): string | null {
  return /\r\n?|\n/.exec(text)?.[0] ?? null;
}

/** The note as it goes back to its file, with the line ending the file came with. */
export function diskText(state: EditorState, lineBreak: string): string {
  return state.doc.sliceString(0, state.doc.length, lineBreak);
}

/**
 * Shows text that arrived from outside the editor (the file changed on disk), as the smallest
 * single replacement so the caret keeps its place. Returns false when it is already shown.
 *
 * The undo history is emptied with it. Kept, ⌘Z would either revert the other program's edit or
 * replay an older step on top of it, putting text the user had deleted back into a version that
 * never held it, and the result would be saved over the file.
 */
export function applyDiskText({ state, dispatch }: Target, text: string): boolean {
  const before = state.doc.toString();
  const after = text.replace(/\r\n?/g, '\n');
  if (before === after) return false;
  const limit = Math.min(before.length, after.length);
  let start = 0;
  while (start < limit && before[start] === after[start]) start++;
  let tail = 0;
  while (tail < limit - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  const replaced = state.update({
    changes: { from: start, to: before.length - tail, insert: after.slice(start, after.length - tail) },
    effects: historySlot.reconfigure([]),
    annotations: fromDisk.of(true),
  });
  dispatch(replaced);
  dispatch(replaced.state.update({ effects: historySlot.reconfigure(history()) }));
  return true;
}

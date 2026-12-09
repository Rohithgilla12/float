import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bold, Code2, Italic, Strikethrough } from 'lucide-react';
import { markdownKeymap, markdownLanguage, pasteURLAsLink } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, Prec, Text } from '@codemirror/state';
import { EditorView, drawSelection, keymap, placeholder } from '@codemirror/view';
import {
  applyDiskText,
  diskText,
  editorKeymap,
  fromDisk,
  insideCode,
  lineBreakOf,
  toggleTask,
  undoHistory,
  wrapSelection,
} from '../editor/commands';
import { contentStart, livePreview, previewFocus } from '../editor/livePreview';
import { applySlashCommand, rankSlashCommands, slashQueryAt } from '../editor/slashCommands';
import { SlashCommand } from '../types/note';
import { SlashCommandMenu, SlashMenuPlacement } from './SlashCommandMenu';
import { haptics } from '../utils/audioHaptics';
import { evaluateMathExpression } from '../utils/mathEvaluator';
import { DEFAULT_TEXT_SIZE } from '../utils/textSize';

interface NoteEditorProps {
  /** Identifies the note. Each id keeps its own undo history, caret and scroll position. */
  noteId: string;
  content: string;
  onChange: (content: string) => void;
  onTaskCheckBurst?: (x: number, y: number) => void;
  textSize?: number;
  /** Set for the demo on the marketing page, where the editor must not take focus or keys from the page. */
  embedded?: boolean;
}

interface SlashMenu {
  /** Where the slash sits. The filter is the note text between it and the caret. */
  pos: number;
  query: string;
  index: number;
  /** The arrow keys moved `index` last, so the list should scroll to it. */
  byKeys: boolean;
  placement: SlashMenuPlacement;
}

type InlineFormat = 'bold' | 'italic' | 'code' | 'strike';

const FORMAT_MARKERS: Record<InlineFormat, string> = { bold: '**', italic: '*', code: '`', strike: '~~' };
const SLASH_MENU_WIDTH = 288;
const SLASH_LIST_HEIGHT = 256;
// Padding and border around the list, plus the gap kept to the window edge.
const SLASH_MENU_CHROME = 22;
// Undo history is kept for this many notes besides the one on screen.
const PARKED_NOTES = 24;

const theme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: 'var(--editor-text-size)',
    color: 'var(--text-primary)',
    backgroundColor: 'transparent',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-sans)', lineHeight: '1.6', overflowX: 'hidden' },
  '.cm-content': { padding: '18px 22px 72px', minHeight: '100%', caretColor: 'var(--accent-color)' },
  '.cm-line': { padding: '1.5px 0' },
  '.cm-cursor, .cm-dropCursor': {
    borderLeft: '2px solid var(--accent-color)',
    marginLeft: '-1px',
    borderRadius: '1px',
  },
  '.cm-cursorLayer': { animationTimingFunction: 'ease-in-out !important' },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    background: 'color-mix(in srgb, var(--accent-color) 30%, transparent)',
  },
  '.cm-placeholder': { color: 'var(--text-muted)' },
});

function indentLine(view: EditorView): boolean {
  const { head } = view.state.selection.main;
  const line = view.state.doc.lineAt(head);
  const inList = contentStart(view.state, line) > line.from;
  view.dispatch({
    changes: { from: inList ? line.from : head, insert: '  ' },
    selection: EditorSelection.cursor(head + 2),
    userEvent: 'input.indent',
  });
  return true;
}

function outdentLine(view: EditorView): boolean {
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const indent = /^ {1,2}/.exec(line.text)?.[0].length ?? 0;
  if (indent) view.dispatch({ changes: { from: line.from, to: line.from + indent }, userEvent: 'delete.dedent' });
  return true;
}

function fencedCodeAt(view: EditorView, pos: number, side: -1 | 1) {
  let node = syntaxTree(view.state).resolveInner(pos, side);
  while (node.parent && node.name !== 'FencedCode') node = node.parent;
  return node.name === 'FencedCode' ? node : null;
}

function leaveCodeBlock(view: EditorView): boolean {
  const block = fencedCodeAt(view, view.state.selection.main.head, -1);
  if (!block) return false;
  const end = view.state.doc.lineAt(block.to).to;
  view.dispatch({
    changes: { from: end, insert: '\n' },
    selection: EditorSelection.cursor(end + 1),
    scrollIntoView: true,
    userEvent: 'input',
  });
  return true;
}

function checkboxAt(view: EditorView, pos: number): Element | null {
  const { node } = view.domAtPos(view.state.doc.lineAt(pos).from);
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest('.cm-line')?.querySelector('.fl-check') ?? null;
}

function placeSlashMenu(caret: { top: number; bottom: number; left: number }, box: DOMRect): SlashMenuPlacement {
  const left = Math.max(12, Math.min(box.width - SLASH_MENU_WIDTH - 12, caret.left - box.left));
  const below = caret.bottom - box.top + 6;
  const roomBelow = box.height - below - SLASH_MENU_CHROME;
  const roomAbove = caret.top - box.top - 6 - SLASH_MENU_CHROME;
  if (roomBelow >= SLASH_LIST_HEIGHT || roomBelow >= roomAbove) {
    return { left, top: below, maxHeight: Math.max(96, Math.min(SLASH_LIST_HEIGHT, roomBelow)) };
  }
  return {
    left,
    bottom: box.height - (caret.top - box.top) + 6,
    maxHeight: Math.max(96, Math.min(SLASH_LIST_HEIGHT, roomAbove)),
  };
}

export const NoteEditor: React.FC<NoteEditorProps> = ({
  noteId,
  content,
  onChange,
  onTaskCheckBurst,
  textSize = DEFAULT_TEXT_SIZE,
  embedded = false,
}) => {
  const frameRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const shownNoteId = useRef(noteId);
  // The editor holds `\n` only. Edits go back out with the line ending the note's file has.
  const lineBreak = useRef(lineBreakOf(content) ?? '\n');
  // Each note keeps its whole editor state while another is shown, so its undo history survives.
  const parked = useRef(new Map<string, { state: EditorState; scrollTop: number }>());
  const callbacks = useRef({ onChange, onTaskCheckBurst });
  callbacks.current = { onChange, onTaskCheckBurst };

  // The editor's handlers run between renders, so they read the menu from the ref.
  const slashRef = useRef<SlashMenu | null>(null);
  const [slash, showSlash] = useState<SlashMenu | null>(null);
  const setSlash = useCallback((next: SlashMenu | null) => {
    slashRef.current = next;
    showSlash(next);
  }, []);
  const [bubble, setBubble] = useState<{ x: number; y: number } | null>(null);

  const placeBubble = useCallback(() => {
    const view = viewRef.current;
    const frame = frameRef.current;
    if (!view || !frame) return;
    const { from, to } = view.state.selection.main;
    const start = from === to || !view.hasFocus ? null : view.coordsAtPos(from);
    if (!start || !view.state.sliceDoc(from, to).trim()) {
      setBubble(null);
      return;
    }
    const end = view.coordsAtPos(to) ?? start;
    const box = frame.getBoundingClientRect();
    const middle = end.top === start.top ? (start.left + end.right) / 2 : box.left + box.width / 2;
    setBubble({
      x: Math.max(80, Math.min(box.width - 80, middle - box.left)),
      y: Math.max(8, start.top - box.top - 42),
    });
  }, []);

  const openSlash = useCallback(
    (view: EditorView, pos: number) => {
      const frame = frameRef.current;
      const at = view.coordsAtPos(pos);
      if (!frame || !at) return;
      setSlash({ pos, query: '', index: 0, byKeys: false, placement: placeSlashMenu(at, frame.getBoundingClientRect()) });
    },
    [setSlash]
  );

  const runSlashCommand = useCallback(
    (command: SlashCommand) => {
      const view = viewRef.current;
      const menu = slashRef.current;
      if (!view || !menu) return;
      applySlashCommand(view, menu, command);
      setSlash(null);
      view.focus();
    },
    [setSlash]
  );

  // The caret stays in the note while the menu is open, so these keys are taken from the editor.
  const slashKey = useCallback(
    (event: KeyboardEvent): boolean => {
      const menu = slashRef.current;
      if (!menu || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return false;
      const commands = rankSlashCommands(menu.query);
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (step) {
        setSlash({ ...menu, index: (menu.index + step + commands.length) % commands.length, byKeys: true });
      } else if (event.key === 'Enter' || event.key === 'Tab') {
        runSlashCommand(commands[menu.index]);
      } else if (event.key === 'Escape') {
        // The app closes the window on Escape; this one only closes the menu.
        event.stopPropagation();
        setSlash(null);
      } else {
        return false;
      }
      event.preventDefault();
      return true;
    },
    [runSlashCommand, setSlash]
  );

  const flipTask = useCallback((view: EditorView, pos: number, box: Element | null): boolean => {
    const rect = box?.getBoundingClientRect();
    const outcome = toggleTask(view, pos);
    if (outcome === 'done') {
      haptics.playCheck();
      if (rect) callbacks.current.onTaskCheckBurst?.(rect.left + rect.width / 2, rect.top + rect.height / 2);
    } else if (outcome === 'open') {
      haptics.playUncheck();
    }
    return outcome !== null;
  }, []);

  const createState = useCallback(
    (text: string, caretAtEnd = false) => {
      // The length of `text` is not the caret's limit: a CRLF pair becomes one character here.
      const doc = Text.of(text.split(/\r\n?|\n/));
      return EditorState.create({
        doc,
        selection: { anchor: caretAtEnd ? doc.length : 0 },
        extensions: [
          Prec.highest(EditorView.domEventHandlers({ keydown: slashKey })),
          undoHistory,
          drawSelection({ cursorBlinkRate: 1100 }),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ spellcheck: 'true', autocapitalize: 'sentences', 'aria-label': 'Note' }),
          EditorView.scrollMargins.of(() => ({ top: 36, bottom: 64 })),
          placeholder("Start typing, or press '/' for commands"),
          Prec.high(
            keymap.of([
              { key: 'Tab', run: indentLine, shift: outdentLine },
              { key: 'Mod-Enter', run: leaveCodeBlock },
              {
                key: 'Mod-Enter',
                run: view => flipTask(view, view.state.selection.main.head, checkboxAt(view, view.state.selection.main.head)),
              },
              { key: 'Mod-b', run: view => wrapSelection(view, FORMAT_MARKERS.bold) },
              { key: 'Mod-i', run: view => wrapSelection(view, FORMAT_MARKERS.italic) },
            ])
          ),
          livePreview,
          // Not markdown(): that also bundles the HTML, CSS and JavaScript grammars, which nothing here uses.
          markdownLanguage,
          Prec.high(keymap.of(markdownKeymap)),
          pasteURLAsLink,
          keymap.of(editorKeymap),
          theme,
          EditorView.inputHandler.of((view, from, to, text) => {
            if (from !== to) return false;
            const line = view.state.doc.lineAt(from);
            const start = contentStart(view.state, line);
            if (text === '=' && to === line.to) {
              const math = evaluateMathExpression(`${view.state.sliceDoc(start, from)}=`);
              if (!math) return false;
              const insert = `= ${math.formattedResult}`;
              view.dispatch({
                changes: { from, insert },
                selection: EditorSelection.cursor(from + insert.length),
                userEvent: 'input.type',
              });
              haptics.playSuccess();
              return true;
            }
            const opensMenu = () => from <= start || /\s/.test(view.state.sliceDoc(from - 1, from));
            if (text === '/' && opensMenu() && !insideCode(view.state, from)) {
              view.dispatch({
                changes: { from, insert: '/' },
                selection: EditorSelection.cursor(from + 1),
                userEvent: 'input.type',
              });
              openSlash(view, from);
              return true;
            }
            return false;
          }),
          EditorView.domEventHandlers({
            // WebKit leaves an empty line behind when it replaces a selection that covers whole
            // lines itself (stock CodeMirror turns "a\nb\nc" into "Z\n"), so that edit is made here.
            beforeinput(event, view) {
              const { from, to } = view.state.selection.main;
              if (event.inputType !== 'insertText' || event.data == null) return false;
              if (view.state.doc.lineAt(from).number === view.state.doc.lineAt(to).number) return false;
              event.preventDefault();
              view.dispatch(view.state.replaceSelection(event.data), { scrollIntoView: true, userEvent: 'input.type' });
              return true;
            },
            mousedown(event, view) {
              const target = event.target as HTMLElement;
              const box = target.closest('.fl-check');
              if (box) {
                event.preventDefault();
                flipTask(view, view.posAtDOM(box), box);
                return true;
              }
              const copy = target.closest('.fl-copy');
              if (copy) {
                event.preventDefault();
                const code = fencedCodeAt(view, view.posAtDOM(copy), -1)?.getChild('CodeText');
                void navigator.clipboard.writeText(code ? view.state.sliceDoc(code.from, code.to) : '');
                haptics.playClick();
                copy.textContent = 'Copied';
                setTimeout(() => (copy.textContent = 'Copy'), 1200);
                return true;
              }
              return false;
            },
          }),
          EditorView.updateListener.of(update => {
            if (update.docChanged && !update.transactions.some(tr => tr.annotation(fromDisk))) {
              callbacks.current.onChange(diskText(update.state, lineBreak.current));
            }
            if (update.selectionSet && update.state.selection.main.empty) setBubble(null);
            if (update.focusChanged && !update.view.hasFocus) setBubble(null);

            const menu = slashRef.current;
            if (!menu) return;
            if (update.focusChanged && !update.view.hasFocus) {
              setSlash(null);
            } else if (update.docChanged || update.selectionSet) {
              const pos = update.changes.mapPos(menu.pos, 1);
              const query = slashQueryAt(update.state, pos);
              if (query === null) setSlash(null);
              else if (query !== menu.query || pos !== menu.pos) setSlash({ ...menu, pos, query, index: 0, byKeys: false });
            }
          }),
        ],
      });
    },
    [openSlash, slashKey, flipTask, setSlash]
  );

  useEffect(() => {
    const view = new EditorView({ state: createState(content), parent: hostRef.current! });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // The view is created once; later content arrives through the sync effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createState]);

  // The parent echoes our own edits back as `content`. Anything else is another note or a change
  // on disk, and is applied as one small replacement so the caret and scroll position survive.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (shownNoteId.current !== noteId) {
      const notes = parked.current;
      notes.delete(shownNoteId.current);
      notes.set(shownNoteId.current, { state: view.state, scrollTop: view.scrollDOM.scrollTop });
      if (notes.size > PARKED_NOTES) notes.delete(notes.keys().next().value!);
      shownNoteId.current = noteId;
      lineBreak.current = lineBreakOf(content) ?? '\n';
      const saved = notes.get(noteId);
      const hadFocus = view.hasFocus;
      view.setState(saved?.state ?? createState(content, true));
      // The note may have changed on disk while it was parked.
      applyDiskText(view, content);
      view.scrollDOM.scrollTop = saved?.scrollTop ?? 0;
      if (hadFocus) view.focus();
      // setState does not tell the new state that the view still has focus.
      view.dispatch({ effects: previewFocus.of(view.hasFocus) });
      setSlash(null);
      setBubble(null);
      return;
    }
    // A note cut down to one line keeps the ending it had.
    lineBreak.current = lineBreakOf(content) ?? lineBreak.current;
    applyDiskText(view, content);
  }, [content, noteId, createState, setSlash]);

  useEffect(() => {
    viewRef.current?.requestMeasure();
  }, [textSize]);

  // With nothing focused (the window was just summoned, or Escape was pressed), typing and ⌘A
  // should still reach the note. Not in the embedded demo, where the page around it owns both.
  useEffect(() => {
    if (embedded) return;
    const unfocused = () => !document.activeElement || document.activeElement === document.body;
    const restoreCaret = () => {
      if (unfocused()) viewRef.current?.focus();
    };
    const selectAll = (e: KeyboardEvent) => {
      const view = viewRef.current;
      if (!view || !unfocused() || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.key.toLowerCase() !== 'a') return;
      e.preventDefault();
      view.focus();
      view.dispatch({ selection: EditorSelection.range(0, view.state.doc.length) });
    };
    window.addEventListener('focus', restoreCaret);
    window.addEventListener('keydown', selectAll);
    return () => {
      window.removeEventListener('focus', restoreCaret);
      window.removeEventListener('keydown', selectAll);
    };
  }, [embedded]);

  const slashOpen = slash !== null;
  useEffect(() => {
    if (!slashOpen) return;
    const closeOnOutsidePress = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.slash-popover')) setSlash(null);
    };
    window.addEventListener('mousedown', closeOnOutsidePress);
    return () => window.removeEventListener('mousedown', closeOnOutsidePress);
  }, [slashOpen, setSlash]);

  const formatButtons: Array<{ format: InlineFormat; title: string; Icon: typeof Bold }> = [
    { format: 'bold', title: 'Bold (⌘B)', Icon: Bold },
    { format: 'italic', title: 'Italic (⌘I)', Icon: Italic },
    { format: 'code', title: 'Inline code', Icon: Code2 },
    { format: 'strike', title: 'Strikethrough', Icon: Strikethrough },
  ];

  return (
    <div
      ref={frameRef}
      className="note-editor flex-1 min-h-0 relative z-10"
      style={{ '--editor-text-size': `${textSize}px` } as React.CSSProperties}
      onMouseUp={placeBubble}
      onKeyUp={placeBubble}
    >
      <div ref={hostRef} className="absolute inset-0" />

      {bubble && (
        <div
          className="bubble-popover absolute z-40 -translate-x-1/2 flex items-center gap-0.5 p-1 rounded-xl bg-[var(--bg-window-solid)] border border-[var(--border-highlight)] shadow-2xl backdrop-blur-md animate-fadeIn"
          style={{ top: bubble.y, left: bubble.x }}
          onMouseDown={e => e.preventDefault()}
        >
          {formatButtons.map(({ format, title, Icon }) => (
            <button
              key={format}
              title={title}
              onClick={() => {
                const view = viewRef.current;
                if (view) {
                  wrapSelection(view, FORMAT_MARKERS[format]);
                  view.focus();
                }
                setBubble(null);
              }}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] btn-press cursor-pointer"
            >
              <Icon className="w-3.5 h-3.5" />
            </button>
          ))}
        </div>
      )}

      {slash && (
        <SlashCommandMenu
          commands={rankSlashCommands(slash.query)}
          selectedIndex={slash.index}
          followSelection={slash.byKeys}
          onHover={index => {
            const menu = slashRef.current;
            if (menu && menu.index !== index) setSlash({ ...menu, index, byKeys: false });
          }}
          onSelectCommand={runSlashCommand}
          placement={slash.placement}
        />
      )}
    </div>
  );
};

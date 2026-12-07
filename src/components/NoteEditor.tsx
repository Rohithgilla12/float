import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bold, Code2, Italic, Strikethrough } from 'lucide-react';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { Annotation, EditorSelection, EditorState, Prec } from '@codemirror/state';
import { EditorView, drawSelection, keymap, placeholder } from '@codemirror/view';
import { contentStart, livePreview } from '../editor/livePreview';
import { SlashCommand } from '../types/note';
import { SlashCommandMenu } from './SlashCommandMenu';
import { haptics } from '../utils/audioHaptics';
import { evaluateMathExpression } from '../utils/mathEvaluator';
import { DEFAULT_TEXT_SIZE } from '../utils/textSize';

interface NoteEditorProps {
  /** Identifies the note. A new id starts a fresh undo history and restores that note's caret. */
  noteId: string;
  content: string;
  onChange: (content: string) => void;
  onTaskCheckBurst?: (x: number, y: number) => void;
  textSize?: number;
}

type InlineFormat = 'bold' | 'italic' | 'code' | 'strike';

const FORMAT_MARKERS: Record<InlineFormat, string> = { bold: '**', italic: '*', code: '`', strike: '~~' };
const BLOCK_PREFIX = /^\s*(?:#{1,6} |[-*+] (?:\[[ xX]\] )?|>\s*(?:💡\s*\*\*Note:\*\*\s*|\[![A-Za-z]+\]\s*)?)/;
const TASK_MARKER = /^(\s*[-*+] \[)([ xX])\]/;
const SLASH_MENU_WIDTH = 288;
const SLASH_MENU_HEIGHT = 300;

const fromDisk = Annotation.define<boolean>();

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

function wrapSelection(view: EditorView, marker: string): boolean {
  const { from, to } = view.state.selection.main;
  if (from === to) return false;
  view.dispatch({
    changes: [
      { from, insert: marker },
      { from: to, insert: marker },
    ],
    selection: EditorSelection.cursor(to + marker.length * 2),
    userEvent: 'input',
  });
  view.focus();
  return true;
}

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

/** The smallest single replacement that turns `before` into `after`, so the caret keeps its place. */
function diff(before: string, after: string) {
  const limit = Math.min(before.length, after.length);
  let start = 0;
  while (start < limit && before[start] === after[start]) start++;
  let tail = 0;
  while (tail < limit - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  return { from: start, to: before.length - tail, insert: after.slice(start, after.length - tail) };
}

export const NoteEditor: React.FC<NoteEditorProps> = ({
  noteId,
  content,
  onChange,
  onTaskCheckBurst,
  textSize = DEFAULT_TEXT_SIZE,
}) => {
  const frameRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const shownNoteId = useRef(noteId);
  const carets = useRef(new Map<string, { anchor: number; head: number; scrollTop: number }>());
  const callbacks = useRef({ onChange, onTaskCheckBurst });
  callbacks.current = { onChange, onTaskCheckBurst };

  const [slash, setSlash] = useState<{ pos: number; top: number; left: number } | null>(null);
  const [slashQuery, setSlashQuery] = useState('');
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

  const openSlash = useCallback((view: EditorView, pos: number) => {
    const frame = frameRef.current;
    const at = view.coordsAtPos(pos);
    if (!frame || !at) return;
    const box = frame.getBoundingClientRect();
    const below = at.bottom - box.top + 6;
    setSlashQuery('');
    setSlash({
      pos,
      top: below + SLASH_MENU_HEIGHT < box.height ? below : Math.max(8, at.top - box.top - SLASH_MENU_HEIGHT - 6),
      left: Math.max(12, Math.min(box.width - SLASH_MENU_WIDTH - 12, at.left - box.left)),
    });
  }, []);

  const createState = useCallback(
    (doc: string, selection?: { anchor: number; head: number }) =>
      EditorState.create({
        doc,
        selection: selection && {
          anchor: Math.min(selection.anchor, doc.length),
          head: Math.min(selection.head, doc.length),
        },
        extensions: [
          history(),
          drawSelection({ cursorBlinkRate: 1100 }),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ spellcheck: 'true', autocapitalize: 'sentences' }),
          EditorView.scrollMargins.of(() => ({ top: 36, bottom: 64 })),
          placeholder("Start typing, or press '/' for commands"),
          Prec.high(
            keymap.of([
              { key: 'Tab', run: indentLine, shift: outdentLine },
              { key: 'Mod-Enter', run: leaveCodeBlock },
              { key: 'Mod-b', run: view => wrapSelection(view, FORMAT_MARKERS.bold) },
              { key: 'Mod-i', run: view => wrapSelection(view, FORMAT_MARKERS.italic) },
            ])
          ),
          livePreview,
          markdown({ base: markdownLanguage }),
          keymap.of([...defaultKeymap, ...historyKeymap]),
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
            if (text === '/' && (from <= start || /\s/.test(view.state.sliceDoc(from - 1, from)))) {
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
                const line = view.state.doc.lineAt(view.posAtDOM(box));
                const marker = TASK_MARKER.exec(line.text);
                if (!marker) return true;
                const checking = marker[2] === ' ';
                const at = line.from + marker[1].length;
                view.dispatch({ changes: { from: at, to: at + 1, insert: checking ? 'x' : ' ' }, userEvent: 'input' });
                if (checking) {
                  haptics.playCheck();
                  callbacks.current.onTaskCheckBurst?.(event.clientX, event.clientY);
                } else {
                  haptics.playUncheck();
                }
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
              callbacks.current.onChange(update.state.doc.toString());
            }
            if (update.selectionSet && update.state.selection.main.empty) setBubble(null);
            if (update.focusChanged && !update.view.hasFocus) setBubble(null);
          }),
        ],
      }),
    [openSlash]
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
      const { anchor, head } = view.state.selection.main;
      carets.current.set(shownNoteId.current, { anchor, head, scrollTop: view.scrollDOM.scrollTop });
      shownNoteId.current = noteId;
      const saved = carets.current.get(noteId);
      const hadFocus = view.hasFocus;
      view.setState(createState(content, saved ?? { anchor: content.length, head: content.length }));
      view.scrollDOM.scrollTop = saved?.scrollTop ?? 0;
      if (hadFocus) view.focus();
      setSlash(null);
      setBubble(null);
      return;
    }
    const current = view.state.doc.toString();
    if (content === current) return;
    view.dispatch({ changes: diff(current, content), annotations: [fromDisk.of(true)] });
  }, [content, noteId, createState]);

  useEffect(() => {
    viewRef.current?.requestMeasure();
  }, [textSize]);

  // With nothing focused (the window was just summoned, or Escape was pressed), typing and ⌘A
  // should still reach the note.
  useEffect(() => {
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
  }, []);

  useEffect(() => {
    if (!slash) return;
    const closeOnOutsidePress = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.slash-popover')) setSlash(null);
    };
    window.addEventListener('mousedown', closeOnOutsidePress);
    return () => window.removeEventListener('mousedown', closeOnOutsidePress);
  }, [slash]);

  const closeSlash = () => {
    setSlash(null);
    viewRef.current?.focus();
  };

  const applySlashCommand = (command: SlashCommand) => {
    const view = viewRef.current;
    if (!view || !slash) return;
    const line = view.state.doc.lineAt(slash.pos);
    const column = slash.pos - line.from;
    const before = line.text.slice(0, column);
    const rest = before + line.text.slice(column + 1);
    const ownLine = `${rest}${rest ? '\n' : ''}`;
    const replaceLine = (text: string, caret = text.length) =>
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: text },
        selection: EditorSelection.cursor(line.from + caret),
        scrollIntoView: true,
        userEvent: 'input',
      });

    switch (command.id) {
      case 'todo':
      case 'h1':
      case 'h2':
      case 'h3':
      case 'bullet':
      case 'callout':
      case 'quote':
        replaceLine(`${command.insertText}${rest.replace(BLOCK_PREFIX, '')}`);
        break;
      case 'code':
        replaceLine(`${ownLine}\`\`\`\n\n\`\`\``, ownLine.length + 4);
        break;
      case 'divider':
        replaceLine(`${ownLine}---\n`);
        break;
      case 'timestamp': {
        const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        replaceLine(`${before}${now} ${line.text.slice(column + 1)}`, before.length + now.length + 1);
        break;
      }
      default:
        replaceLine(`${ownLine}${command.insertText}`);
    }
    setSlash(null);
    view.focus();
  };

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
                if (viewRef.current) wrapSelection(viewRef.current, FORMAT_MARKERS[format]);
                setBubble(null);
              }}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] btn-press cursor-pointer"
            >
              <Icon className="w-3.5 h-3.5" />
            </button>
          ))}
        </div>
      )}

      <SlashCommandMenu
        isOpen={slash !== null}
        onClose={closeSlash}
        onSelectCommand={applySlashCommand}
        searchQuery={slashQuery}
        onSearchChange={setSlashQuery}
        position={slash ?? undefined}
      />
    </div>
  );
};

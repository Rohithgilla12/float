import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import {
  EditorSelection,
  EditorState,
  Extension,
  Line,
  Prec,
  Range,
  StateEffect,
  StateField,
} from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, WidgetType, keymap } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';

/**
 * The note stays plain Markdown text. This module only decides how each piece of it is drawn:
 * which markers are hidden, which are swapped for a widget, and which lines carry a block style.
 */
interface Preview {
  decorations: DecorationSet;
  /** Start of a line to the end of its hidden block marker (`# `, `- `, `- [ ] `, `> `). */
  prefixes: Map<number, number>;
  /** From/to pairs of every range whose markers show while the selection touches it. */
  reveals: number[];
}

const CALLOUT_PREFIX = /^>\s*(?:💡\s*\*\*Note:\*\*\s*|\[![A-Za-z]+\]\s*)/;
const QUOTE_PREFIX = /^> ?/;
const CLOSING_FENCE = /^\s*(?:`{3,}|~{3,})\s*$/;
const INDENT_COLUMNS: Record<string, number> = { ' ': 1, '\t': 2 };

const SVG_NS = 'http://www.w3.org/2000/svg';

function icon(paths: string[], className: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('class', className);
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

class BulletWidget extends WidgetType {
  toDOM(): HTMLElement {
    const slot = document.createElement('span');
    slot.className = 'fl-marker';
    slot.setAttribute('aria-hidden', 'true');
    slot.appendChild(document.createElement('span')).className = 'fl-bullet';
    return slot;
  }
  eq(): boolean {
    return true;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(private readonly checked: boolean) {
    super();
  }
  toDOM(): HTMLElement {
    const slot = document.createElement('span');
    slot.className = 'fl-marker';
    const box = slot.appendChild(document.createElement('span'));
    box.className = this.checked ? 'fl-check fl-check-on' : 'fl-check';
    box.setAttribute('role', 'checkbox');
    // A fixed name: one that quoted the line would rebuild the widget on every keystroke in it.
    box.setAttribute('aria-label', 'Task');
    box.setAttribute('aria-checked', String(this.checked));
    box.appendChild(icon(['M20 6 9 17l-5-5'], 'fl-check-tick'));
    return slot;
  }
  // Keeps the same element when the box is ticked, so its CSS transitions run.
  updateDOM(dom: HTMLElement): boolean {
    const box = dom.querySelector('.fl-check');
    if (!box) return false;
    box.classList.toggle('fl-check-on', this.checked);
    box.setAttribute('aria-checked', String(this.checked));
    return true;
  }
  eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

class CalloutIconWidget extends WidgetType {
  toDOM(): HTMLElement {
    const slot = document.createElement('span');
    slot.className = 'fl-callout-icon';
    slot.setAttribute('aria-hidden', 'true');
    slot.appendChild(
      icon(
        [
          'M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5',
          'M9 18h6',
          'M10 22h4',
        ],
        'fl-callout-svg'
      )
    );
    return slot;
  }
  eq(): boolean {
    return true;
  }
}

class RuleWidget extends WidgetType {
  toDOM(): HTMLElement {
    const rule = document.createElement('span');
    rule.className = 'fl-rule';
    return rule;
  }
  eq(): boolean {
    return true;
  }
}

class CopyCodeWidget extends WidgetType {
  toDOM(): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'fl-copy';
    button.textContent = 'Copy';
    return button;
  }
  eq(): boolean {
    return true;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

const hidden = Decoration.replace({});
const bullet = Decoration.replace({ widget: new BulletWidget() });
const calloutIcon = Decoration.replace({ widget: new CalloutIconWidget() });
const rule = Decoration.replace({ widget: new RuleWidget() });
const copyCode = Decoration.widget({ widget: new CopyCodeWidget(), side: 1 });

const INLINE_STYLES: Record<string, { style: Decoration; markers: string }> = {
  StrongEmphasis: { style: Decoration.mark({ class: 'fl-strong' }), markers: 'EmphasisMark' },
  Emphasis: { style: Decoration.mark({ class: 'fl-em' }), markers: 'EmphasisMark' },
  Strikethrough: { style: Decoration.mark({ class: 'fl-strike' }), markers: 'StrikethroughMark' },
  InlineCode: { style: Decoration.mark({ class: 'fl-inline-code' }), markers: 'CodeMark' },
};
const linkText = Decoration.mark({ class: 'fl-link' });
const orderedMark = Decoration.mark({ class: 'fl-ordered-mark' });

function lineClass(className: string, style?: string): Decoration {
  return Decoration.line({ attributes: style ? { class: className, style } : { class: className } });
}

function build(state: EditorState, focused: boolean): Preview {
  const tree = ensureSyntaxTree(state, state.doc.length, 200) ?? syntaxTree(state);
  const doc = state.doc;
  const selection = state.selection.main;
  const ranges: Range<Decoration>[] = [];
  const prefixes = new Map<number, number>();
  const reveals: number[] = [];

  const touched = (from: number, to: number) => {
    reveals.push(from, to);
    return focused && selection.from <= to && selection.to >= from;
  };
  const hide = (from: number, to: number, decoration = hidden) => {
    if (to > from) ranges.push(decoration.range(from, to));
  };
  const hidePrefix = (line: Line, to: number, decoration = hidden) => {
    hide(line.from, to, decoration);
    prefixes.set(line.from, to);
  };
  const insidePrefix = (pos: number) => pos < (prefixes.get(doc.lineAt(pos).from) ?? -1);
  const children = (node: SyntaxNode, name: string) => node.getChildren(name);

  tree.iterate({
    enter(ref) {
      const { name, from, to } = ref;
      const line = doc.lineAt(from);
      const startsLine = from === line.from;

      const heading = /^ATXHeading([1-6])$/.exec(name);
      if (heading) {
        const mark = ref.node.getChild('HeaderMark');
        if (!startsLine || !mark || doc.sliceString(mark.to, mark.to + 1) !== ' ') return;
        ranges.push(lineClass(`fl-h fl-h${heading[1]}`).range(line.from));
        hidePrefix(line, mark.to + 1);
        return;
      }

      if (name === 'Blockquote') {
        if (!startsLine) return;
        const callout = CALLOUT_PREFIX.exec(line.text);
        const last = doc.lineAt(to).number;
        for (let n = line.number; n <= last; n++) {
          const each = doc.line(n);
          const edge = `${n === line.number ? ' fl-block-first' : ''}${n === last ? ' fl-block-last' : ''}`;
          ranges.push(lineClass(`${callout ? 'fl-callout' : 'fl-quote'}${edge}`).range(each.from));
          if (callout && n === line.number) {
            hidePrefix(each, each.from + callout[0].length, calloutIcon);
          } else {
            const quote = QUOTE_PREFIX.exec(each.text);
            if (quote) hidePrefix(each, each.from + quote[0].length);
          }
        }
        return;
      }

      if (name === 'ListMark') {
        const indent = doc.sliceString(line.from, from);
        if (indent.trim() !== '') return;
        const item = ref.node.parent;
        if (item?.parent?.name === 'OrderedList') {
          ranges.push(orderedMark.range(from, to));
          return;
        }
        if (doc.sliceString(to, to + 1) !== ' ') return;
        const columns = [...indent].reduce((sum, char) => sum + (INDENT_COLUMNS[char] ?? 1), 0);
        const marker = item?.getChild('Task')?.getChild('TaskMarker');
        const task = marker && marker.from === to + 1 && /^( |$)/.test(doc.sliceString(marker.to, marker.to + 1));
        if (marker && task) {
          const checked = /x/i.test(doc.sliceString(marker.from, marker.to));
          const end = Math.min(marker.to + 1, line.to);
          ranges.push(lineClass(checked ? 'fl-li fl-task-done' : 'fl-li', `--fl-indent:${columns}`).range(line.from));
          hidePrefix(line, end, Decoration.replace({ widget: new CheckboxWidget(checked) }));
        } else {
          ranges.push(lineClass('fl-li', `--fl-indent:${columns}`).range(line.from));
          hidePrefix(line, to + 1, bullet);
        }
        return;
      }

      if (name === 'FencedCode') {
        if (!startsLine) return false;
        const last = doc.lineAt(to);
        const closed = last.number > line.number && CLOSING_FENCE.test(last.text);
        for (let n = line.number; n <= last.number; n++) {
          const each = doc.line(n);
          const role =
            n === line.number ? ' fl-code-open' : closed && n === last.number ? ' fl-code-close' : '';
          const edge = n === last.number ? ' fl-block-last' : '';
          ranges.push(lineClass(`fl-code${role}${edge}`).range(each.from));
        }
        if (!touched(line.from, line.to)) {
          const fence = ref.node.getChild('CodeMark');
          if (fence) hide(fence.from, fence.to);
        }
        ranges.push(copyCode.range(line.to));
        if (closed && !touched(last.from, last.to)) hide(last.from, last.to);
        return false;
      }

      if (name === 'HorizontalRule') {
        if (!startsLine || to !== line.to) return;
        ranges.push(lineClass('fl-rule-line').range(line.from));
        if (!touched(line.from, line.to)) hide(line.from, line.to, rule);
        return;
      }

      const inline = INLINE_STYLES[name];
      if (inline) {
        if (insidePrefix(from)) return false;
        ranges.push(inline.style.range(from, to));
        if (!touched(from, to)) for (const mark of children(ref.node, inline.markers)) hide(mark.from, mark.to);
        return;
      }

      if (name === 'Link') {
        const marks = children(ref.node, 'LinkMark');
        if (marks.length < 4 || !ref.node.getChild('URL') || insidePrefix(from)) return;
        ranges.push(linkText.range(marks[0].to, marks[1].from));
        if (!touched(from, to)) {
          hide(marks[0].from, marks[0].to);
          hide(marks[1].from, to);
        }
        return false;
      }

      if (name === 'URL') ranges.push(linkText.range(from, to));
    },
  });

  return { decorations: Decoration.set(ranges, true), prefixes, reveals };
}

/**
 * Tells the preview whether the editor has focus. CodeMirror reports focus changes by itself, but
 * not after `view.setState`, where the new state starts unfocused while the view keeps its focus.
 */
export const previewFocus = StateEffect.define<boolean>();

/** Whether moving the selection changes which ranges show their markers. */
function revealsDiffer(reveals: number[], before: { from: number; to: number }, after: { from: number; to: number }) {
  for (let i = 0; i < reveals.length; i += 2) {
    const from = reveals[i];
    const to = reveals[i + 1];
    if ((before.from <= to && before.to >= from) !== (after.from <= to && after.to >= from)) return true;
  }
  return false;
}

const previewField = StateField.define<{ focused: boolean; preview: Preview }>({
  create: state => ({ focused: false, preview: build(state, false) }),
  update(value, tr) {
    let focused = value.focused;
    for (const effect of tr.effects) if (effect.is(previewFocus)) focused = effect.value;
    const sameText =
      !tr.docChanged && focused === value.focused && syntaxTree(tr.state) === syntaxTree(tr.startState);
    // A caret move redraws only when it enters or leaves a range that shows its markers.
    const unchanged =
      sameText &&
      (!tr.selection ||
        !focused ||
        !revealsDiffer(value.preview.reveals, tr.startState.selection.main, tr.state.selection.main));
    return unchanged ? value : { focused, preview: build(tr.state, focused) };
  },
  provide: field => EditorView.decorations.from(field, value => value.preview.decorations),
});

/** Where the visible text of the line starts, past any hidden block marker. */
export function contentStart(state: EditorState, line: Line): number {
  return state.field(previewField).preview.prefixes.get(line.from) ?? line.from;
}

// A hidden marker still holds caret positions. Without this, an arrow key would step through
// them and the caret would appear to stick at the start of the line.
const skipHiddenPrefix = EditorState.transactionFilter.of(tr => {
  if (tr.docChanged || !tr.selection || tr.selection.ranges.length > 1) return tr;
  const { head, empty } = tr.selection.main;
  if (!empty) return tr;
  const line = tr.startState.doc.lineAt(head);
  const end = tr.startState.field(previewField).preview.prefixes.get(line.from);
  if (end === undefined || head >= end) return tr;
  const steppedLeft = head > line.from && tr.startState.selection.main.head === end && line.from > 0;
  return [tr, { selection: EditorSelection.cursor(steppedLeft ? line.from - 1 : end), sequential: true }];
});

const removePrefixOnBackspace = Prec.high(
  keymap.of([
    {
      key: 'Backspace',
      run(view) {
        const { main } = view.state.selection;
        if (!main.empty) return false;
        const line = view.state.doc.lineAt(main.head);
        const end = view.state.field(previewField).preview.prefixes.get(line.from);
        if (end === undefined || main.head !== end) return false;
        const indent = /^[ \t]+/.exec(line.text)?.[0].length ?? 0;
        const to = indent > 0 ? line.from + Math.min(2, indent) : end;
        view.dispatch({ changes: { from: line.from, to }, userEvent: 'delete.backward' });
        return true;
      },
    },
  ])
);

export const livePreview: Extension = [
  previewField,
  skipHiddenPrefix,
  removePrefixOnBackspace,
  EditorView.focusChangeEffect.of((_, focusing) => previewFocus.of(focusing)),
];

import { EditorSelection, EditorState, Transaction } from '@codemirror/state';
import type { SlashCommand } from '../types/note';

export const SLASH_COMMANDS: SlashCommand[] = [
  {
    id: 'todo',
    label: 'To-do list',
    description: 'Track tasks with an interactive checkbox',
    icon: 'CheckSquare',
    category: 'Blocks',
    insertText: '- [ ] ',
  },
  {
    id: 'h1',
    label: 'Heading 1',
    description: 'Large top-level title',
    icon: 'Heading1',
    category: 'Blocks',
    insertText: '# ',
  },
  {
    id: 'h2',
    label: 'Heading 2',
    description: 'Medium section heading',
    icon: 'Heading2',
    category: 'Blocks',
    insertText: '## ',
  },
  {
    id: 'h3',
    label: 'Heading 3',
    description: 'Sub-section header',
    icon: 'Heading3',
    category: 'Blocks',
    insertText: '### ',
  },
  {
    id: 'bullet',
    label: 'Bulleted list',
    description: 'Simple bullet point list',
    icon: 'List',
    category: 'Blocks',
    insertText: '- ',
  },
  {
    id: 'code',
    label: 'Code Block',
    description: 'Code snippet with syntax block',
    icon: 'Code2',
    category: 'Blocks',
    insertText: '',
  },
  {
    id: 'callout',
    label: 'Callout Note',
    description: 'Highlight an important insight',
    icon: 'Lightbulb',
    category: 'Blocks',
    insertText: '> 💡 **Note:** ',
  },
  {
    id: 'quote',
    label: 'Blockquote',
    description: 'Capture a quote or reference',
    icon: 'Quote',
    category: 'Blocks',
    insertText: '> ',
  },
  {
    id: 'divider',
    label: 'Divider',
    description: 'Horizontal separation rule',
    icon: 'Minus',
    category: 'Formatting',
    insertText: '',
  },
  {
    id: 'timestamp',
    label: 'Current time',
    description: 'Insert the time right now',
    icon: 'Clock',
    category: 'Utility',
    insertText: '',
  },
  {
    id: 'calc',
    label: 'Math',
    description: 'Type 240 * 15 = on any line to get the answer',
    icon: 'Sparkles',
    category: 'Utility',
    insertText: '',
  },
  {
    id: 'table',
    label: 'Markdown Table',
    description: '2x2 formatted comparison grid',
    icon: 'Code2',
    category: 'Blocks',
    insertText: '| Item | Status |\n| :--- | :--- |\n| Task 1 | Done |\n| Task 2 | Next |\n',
  },
];

function matchTier(command: SlashCommand, query: string): number | null {
  const label = command.label.toLowerCase();
  if (label.startsWith(query) || command.id.startsWith(query)) return 0;
  if (label.includes(query) || command.id.includes(query)) return 1;
  return command.description.toLowerCase().includes(query) ? 2 : null;
}

/** Commands matching the text typed after the slash: names before descriptions, menu order within a tier. */
export function rankSlashCommands(search: string): SlashCommand[] {
  const query = search.toLowerCase();
  return SLASH_COMMANDS.map((command, order) => ({ command, order, tier: matchTier(command, query) }))
    .filter((ranked): ranked is { command: SlashCommand; order: number; tier: number } => ranked.tier !== null)
    .sort((a, b) => a.tier - b.tier || a.order - b.order)
    .map(ranked => ranked.command);
}

/**
 * The filter text for a slash menu opened at `slashPos`: what sits between that slash and the
 * caret. Null once the menu no longer applies, so whatever was typed simply stays in the note.
 */
export function slashQueryAt(state: EditorState, slashPos: number): string | null {
  const { main } = state.selection;
  if (!main.empty || state.sliceDoc(slashPos, slashPos + 1) !== '/') return null;
  if (main.head <= slashPos || main.head > state.doc.lineAt(slashPos).to) return null;
  const query = state.sliceDoc(slashPos + 1, main.head);
  return /^\s/.test(query) || rankSlashCommands(query).length === 0 ? null : query;
}

const BLOCK_PREFIX = /^\s*(?:#{1,6} |[-*+] (?:\[[ xX]\] )?|>\s*(?:💡\s*\*\*Note:\*\*\s*|\[![A-Za-z]+\]\s*)?)/;

/**
 * Runs `command` for a menu opened by the slash at `menu.pos`, replacing the slash and the filter
 * text typed after it. `now` is read here, when the command runs.
 */
export function applySlashCommand(
  { state, dispatch }: { state: EditorState; dispatch: (tr: Transaction) => void },
  menu: { pos: number; query: string },
  command: SlashCommand,
  now = new Date()
): void {
  const line = state.doc.lineAt(menu.pos);
  const column = menu.pos - line.from;
  const before = line.text.slice(0, column);
  const after = line.text.slice(column + 1 + menu.query.length);
  const rest = before + after;
  const ownLine = `${rest}${rest ? '\n' : ''}`;
  const replaceLine = (text: string, caret = text.length) =>
    dispatch(
      state.update({
        changes: { from: line.from, to: line.to, insert: text },
        selection: EditorSelection.cursor(line.from + caret),
        scrollIntoView: true,
        userEvent: 'input',
      })
    );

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
      const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      replaceLine(`${before}${time} ${after}`, before.length + time.length + 1);
      break;
    }
    case 'calc':
      // The command only teaches the `=` trigger, so it leaves the line as it was before the slash.
      replaceLine(rest, before.length);
      break;
    default:
      replaceLine(`${ownLine}${command.insertText}`);
  }
}

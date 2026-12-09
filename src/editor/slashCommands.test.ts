import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { applySlashCommand, rankSlashCommands, slashQueryAt, SLASH_COMMANDS } from './slashCommands';

const ids = (query: string) => rankSlashCommands(query).map(command => command.id);

describe('rankSlashCommands', () => {
  it('lists every command in menu order for an empty filter', () => {
    expect(ids('')).toEqual(SLASH_COMMANDS.map(command => command.id));
  });

  it('puts a name match above a description match', () => {
    // "checkbox" in the to-do description also contains "he".
    expect(ids('he').slice(0, 4)).toEqual(['h1', 'h2', 'h3', 'todo']);
  });

  it('finds a command by the short name people type', () => {
    expect(ids('todo')[0]).toBe('todo');
    expect(ids('H2')[0]).toBe('h2');
    expect(ids('table')[0]).toBe('table');
  });

  it('returns nothing when no command matches', () => {
    expect(ids('usr/local')).toEqual([]);
  });
});

describe('slashQueryAt', () => {
  const at = (doc: string, caret: number) => EditorState.create({ doc, selection: { anchor: caret } });

  it('reads the text between the slash and the caret', () => {
    expect(slashQueryAt(at('/', 1), 0)).toBe('');
    expect(slashQueryAt(at('note /he', 8), 5)).toBe('he');
  });

  it('closes on a space after the slash, so "bus / train" stays prose', () => {
    expect(slashQueryAt(at('Take the bus / ', 15), 13)).toBeNull();
  });

  it('closes when the text stops matching a command, as in a path', () => {
    expect(slashQueryAt(at('/usr', 4), 0)).toBeNull();
    expect(slashQueryAt(at('//', 2), 0)).toBeNull();
  });

  it('closes when the slash is deleted or the caret leaves it', () => {
    expect(slashQueryAt(at('', 0), 0)).toBeNull();
    expect(slashQueryAt(at('/h1', 0), 0)).toBeNull();
    expect(slashQueryAt(at('/h1\nnext', 6), 0)).toBeNull();
    expect(slashQueryAt(EditorState.create({ doc: '/h1', selection: { anchor: 1, head: 3 } }), 0)).toBeNull();
  });
});

describe('applySlashCommand', () => {
  const apply = (doc: string, pos: number, query: string, id: string, now?: Date) => {
    let state = EditorState.create({ doc, selection: { anchor: pos + 1 + query.length } });
    const command = SLASH_COMMANDS.find(each => each.id === id)!;
    applySlashCommand({ state, dispatch: tr => (state = tr.state) }, { pos, query }, command, now);
    return { text: state.doc.toString(), caret: state.selection.main.head };
  };

  it('removes the slash and the filter text along with it', () => {
    expect(apply('/he', 0, 'he', 'h1')).toEqual({ text: '# ', caret: 2 });
    expect(apply('Buy milk /to', 9, 'to', 'todo')).toEqual({ text: '- [ ] Buy milk ', caret: 15 });
  });

  it('swaps an existing block marker instead of stacking a second one', () => {
    expect(apply('- item /h2', 7, 'h2', 'h2').text).toBe('## item ');
  });

  it('puts the caret inside a new code block', () => {
    expect(apply('/code', 0, 'code', 'code')).toEqual({ text: '```\n\n```', caret: 4 });
  });

  it('stamps the time the command runs, where the slash was', () => {
    const morning = new Date(2026, 0, 5, 9, 7);
    const evening = new Date(2026, 0, 5, 21, 45);
    const stamp = (now: Date) => now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    expect(apply('Call at /ti', 8, 'ti', 'timestamp', morning).text).toBe(`Call at ${stamp(morning)} `);
    expect(apply('Call at /ti', 8, 'ti', 'timestamp', evening).text).toBe(`Call at ${stamp(evening)} `);
    expect(stamp(morning)).not.toBe(stamp(evening));
  });

  it('adds nothing to the note for the math hint', () => {
    expect(apply('Total /calc', 6, 'calc', 'calc')).toEqual({ text: 'Total ', caret: 6 });
  });
});

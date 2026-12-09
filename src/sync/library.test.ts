import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LegacyData } from './legacy';
import { Library, LibraryEvent, MIGRATED_KEY } from './library';
import { memoryDisk, MemoryDisk } from './memoryDisk';

const DIR = '/notes';

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

interface Setup {
  files?: Record<string, string>;
  disks?: Record<string, MemoryDisk>;
  legacy?: LegacyData | null;
  welcome?: string[];
  storage?: ReturnType<typeof memoryStorage>;
}

async function setup({ files = {}, disks, legacy = null, welcome = [], storage = memoryStorage() }: Setup = {}) {
  const disk = disks?.[DIR] ?? memoryDisk(files);
  const events: LibraryEvent[] = [];
  const library = new Library({
    openDisk: dir => disks?.[dir] ?? disk,
    storage,
    welcome,
    legacy: () => legacy,
    now: () => new Date(2026, 0, 2, 9, 5),
  });
  library.onEvent(event => events.push(event));
  await library.start(DIR);

  const tabs = () => library.getSnapshot().tabs;
  const active = () => tabs().find(tab => tab.id === library.getSnapshot().activeId)!;
  const type = (content: string) => library.edit(active().id, content);
  /** Lets the write debounce fire and the write finish. */
  const settleWrite = async () => {
    await vi.advanceTimersByTimeAsync(300);
    await library.idle();
  };
  /** Lets the write debounce and the title-follow idle timer both fire. */
  const settleIdle = async () => {
    await vi.advanceTimersByTimeAsync(1500);
    await library.idle();
  };
  return { disk, library, storage, events, tabs, active, type, settleWrite, settleIdle };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('loading a folder', () => {
  it('holds every file as a note and opens the three most recently modified', async () => {
    const { library, tabs } = await setup({ files: { 'a.md': 'A', 'b.md': 'B', 'c.md': 'C', 'd.md': 'D' } });
    expect(library.getSnapshot().all.map(note => note.name)).toEqual(['d.md', 'c.md', 'b.md', 'a.md']);
    expect(tabs().map(tab => tab.name)).toEqual(['d.md', 'c.md', 'b.md']);
  });

  it('seeds the welcome notes into an empty folder on the first run', async () => {
    const { disk, tabs } = await setup({ welcome: ['# Float\nhello', '# Today\n'] });
    expect(disk.names()).toEqual(['Float.md', 'Today.md']);
    expect(tabs().map(tab => tab.title)).toEqual(['Float', 'Today']);
  });

  it('restores the open tabs of the last session', async () => {
    const storage = memoryStorage();
    const disk = memoryDisk({ 'a.md': 'A', 'b.md': 'B', 'c.md': 'C', 'd.md': 'D' });
    const first = await setup({ disks: { [DIR]: disk }, storage });
    first.library.close(first.tabs()[0].id);
    first.library.open('a.md');
    const expected = first.tabs().map(tab => tab.name);

    const second = await setup({ disks: { [DIR]: disk }, storage });
    expect(second.tabs().map(tab => tab.name)).toEqual(expected);
    expect(second.active().name).toBe('a.md');
  });

  it('uses the first heading as the title and the file name otherwise', async () => {
    const { library } = await setup({ files: { 'plain.md': 'no heading', 'h.md': '#  Shopping list  \nmilk' } });
    const titles = Object.fromEntries(library.getSnapshot().all.map(note => [note.name, note.title]));
    expect(titles).toEqual({ 'plain.md': 'plain', 'h.md': 'Shopping list' });
  });

  it('retries after the folder was unreachable, and says so once', async () => {
    const disk = memoryDisk({ 'a.md': 'A' });
    disk.failing = true;
    const { library, events, tabs } = await setup({ disks: { [DIR]: disk } });
    expect(library.getSnapshot().loaded).toBe(false);
    await library.sync();
    expect(events).toEqual([{ type: 'unavailable' }]);

    disk.failing = false;
    await library.sync();
    expect(tabs().map(tab => tab.name)).toEqual(['a.md']);
  });
});

describe('editing and syncing', () => {
  it('writes an edit to the note\'s file after the debounce', async () => {
    const { disk, type, settleWrite } = await setup({ files: { 'a.md': 'one' } });
    type('one two');
    expect(disk.read('a.md')).toBe('one');
    await settleWrite();
    expect(disk.read('a.md')).toBe('one two');
  });

  it('flush writes unsaved text without waiting', async () => {
    const { disk, library, type } = await setup({ files: { 'a.md': 'one' } });
    type('one two');
    await library.flush();
    expect(disk.read('a.md')).toBe('one two');
  });

  it('adopts an external edit to a clean note', async () => {
    const { disk, library, active, events } = await setup({ files: { 'a.md': 'one' } });
    disk.externalWrite('a.md', 'edited elsewhere');
    await library.sync();
    expect(active().content).toBe('edited elsewhere');
    expect(events).toEqual([]);
  });

  it('does not treat its own write as an external edit', async () => {
    const { disk, library, active, type, settleWrite, events } = await setup({ files: { 'a.md': 'one' } });
    type('one two');
    await settleWrite();
    type('one two three');
    await library.sync();
    await library.sync();
    expect(active().content).toBe('one two three');
    expect(disk.read('a.md')).toBe('one two three');
    expect(disk.names()).toEqual(['a.md']);
    expect(events).toEqual([]);
  });

  it('ignores a file whose timestamp changed and text did not', async () => {
    const { disk, library, active, type, settleWrite, events } = await setup({ files: { 'a.md': 'one' } });
    disk.touch('a.md');
    type('one two');
    await settleWrite();
    disk.touch('a.md');
    await library.sync();
    expect(active().content).toBe('one two');
    expect(disk.names()).toEqual(['a.md']);
    expect(events).toEqual([]);
  });

  it('keeps both versions when the note changed in Float and on disk', async () => {
    const { disk, library, active, type, settleWrite, events } = await setup({ files: { 'a.md': '# Plan\none' } });
    type('# Plan\nmine');
    disk.externalWrite('a.md', '# Plan\ntheirs');
    await settleWrite();

    const copy = 'a (conflict 2026-01-02 0905).md';
    expect(disk.read('a.md')).toBe('# Plan\nmine');
    expect(disk.read(copy)).toBe('# Plan\ntheirs');
    expect(active().content).toBe('# Plan\nmine');
    expect(library.getSnapshot().all.map(note => note.name)).toContain(copy);
    expect(events).toEqual([{ type: 'conflict', title: 'Plan' }]);

    await library.sync();
    expect(disk.names()).toEqual([copy, 'a.md']);
  });

  it('detects the same conflict from a sync pass', async () => {
    const { disk, library, active, type } = await setup({ files: { 'a.md': 'one' } });
    type('mine');
    disk.externalWrite('a.md', 'theirs');
    await library.sync();
    expect(disk.read('a.md')).toBe('mine');
    expect(disk.read('a (conflict 2026-01-02 0905).md')).toBe('theirs');
    expect(active().content).toBe('mine');
  });

  it('treats matching edits on both sides as already saved', async () => {
    const { disk, library, type, events } = await setup({ files: { 'a.md': 'one' } });
    type('same');
    disk.externalWrite('a.md', 'same');
    await library.sync();
    expect(disk.names()).toEqual(['a.md']);
    expect(events).toEqual([]);
  });

  it('closes the tab of a clean note deleted externally', async () => {
    const { disk, library, tabs, events } = await setup({ files: { 'a.md': '# Alpha', 'b.md': 'B' } });
    library.open('a.md');
    disk.externalDelete('a.md');
    await library.sync();
    expect(tabs().map(tab => tab.name)).toEqual(['b.md']);
    expect(library.getSnapshot().all.map(note => note.name)).toEqual(['b.md']);
    expect(events).toEqual([{ type: 'removed', title: 'Alpha' }]);
  });

  it('recreates a note with unsaved text that was deleted externally', async () => {
    const { disk, library, active, type, events } = await setup({ files: { 'a.md': 'one' } });
    type('one and unsaved');
    disk.externalDelete('a.md');
    await library.sync();
    expect(disk.read('a.md')).toBe('one and unsaved');
    expect(active().content).toBe('one and unsaved');
    expect(events).toEqual([]);
  });

  it('keeps the tab when its file is renamed externally', async () => {
    const { disk, library, active, type, settleWrite, events } = await setup({ files: { 'a.md': 'one' } });
    const id = active().id;
    disk.externalRename('a.md', 'renamed.md');
    await library.sync();
    expect(active()).toMatchObject({ id, name: 'renamed.md', content: 'one' });
    expect(events).toEqual([]);

    type('one two');
    await settleWrite();
    expect(disk.names()).toEqual(['renamed.md']);
    expect(disk.read('renamed.md')).toBe('one two');
  });

  it('lists a file created externally as a closed note', async () => {
    const { disk, library, tabs } = await setup({ files: { 'a.md': 'one' } });
    disk.externalWrite('new.md', 'hello');
    await library.sync();
    expect(tabs().map(tab => tab.name)).toEqual(['a.md']);
    expect(library.getSnapshot().all.find(note => note.name === 'new.md')).toMatchObject({ content: 'hello', tabId: null });
  });

  it('keeps the editor text while the folder is unreachable and saves it once it is back', async () => {
    const { disk, library, active, type, settleWrite } = await setup({ files: { 'a.md': 'one' } });
    disk.failing = true;
    type('typed while offline');
    await settleWrite();
    await library.sync();
    expect(active().content).toBe('typed while offline');

    disk.failing = false;
    await library.sync();
    expect(disk.read('a.md')).toBe('typed while offline');
  });

  it('shares one pass between concurrent sync calls', async () => {
    const { disk, library } = await setup({ files: { 'a.md': 'one' } });
    const scan = vi.spyOn(disk, 'scan');
    await Promise.all([library.sync(), library.sync(), library.sync()]);
    expect(scan).toHaveBeenCalledTimes(1);
  });
});

describe('file names', () => {
  it('produces exactly one file when a heading is typed character by character', async () => {
    const { disk, library, active, type } = await setup({ files: { 'keep.md': 'K' } });
    await library.create();
    const id = active().id;
    const heading = '# Today';
    for (let length = 3; length <= heading.length; length++) {
      type(`${heading.slice(0, length)}\n\n`);
      await vi.advanceTimersByTimeAsync(120);
    }
    await vi.advanceTimersByTimeAsync(1500);
    await library.idle();

    expect(disk.names()).toEqual(['Today.md', 'keep.md']);
    expect(disk.read('Today.md')).toBe('# Today\n\n');
    expect(active()).toMatchObject({ id, name: 'Today.md', title: 'Today' });
  });

  it('follows the title again when it changes after a pause', async () => {
    const { disk, library, type, settleIdle } = await setup({ files: { 'keep.md': 'K' } });
    await library.create();
    type('# Tod\n');
    await settleIdle();
    expect(disk.names()).toEqual(['Tod.md', 'keep.md']);
    type('# Today\n');
    await settleIdle();
    expect(disk.names()).toEqual(['Today.md', 'keep.md']);
  });

  it('gives notes with the same title distinct files', async () => {
    const { disk, library, type, settleIdle } = await setup({ files: { 'keep.md': 'K' } });
    await library.create();
    type('# Ideas\nfirst');
    await settleIdle();
    await library.create();
    type('# Ideas\nsecond');
    await settleIdle();
    await settleIdle();

    expect(disk.read('Ideas.md')).toBe('# Ideas\nfirst');
    expect(disk.read('Ideas 2.md')).toBe('# Ideas\nsecond');
    expect(disk.names()).toEqual(['Ideas 2.md', 'Ideas.md', 'keep.md']);
  });

  it('gives each new note its own file before any title is typed', async () => {
    const { disk, library, tabs } = await setup({ files: { 'keep.md': 'K' } });
    await library.create();
    await library.create();
    expect(disk.names()).toEqual(['Untitled 2.md', 'Untitled.md', 'keep.md']);
    expect(tabs().map(tab => tab.name)).toEqual(['keep.md', 'Untitled.md', 'Untitled 2.md']);
  });

  it('never renames a file Float did not create', async () => {
    const { disk, type, settleIdle } = await setup({ files: { 'meeting notes.md': '# Old title\n' } });
    type('# A brand new title\n');
    await settleIdle();
    expect(disk.names()).toEqual(['meeting notes.md']);
    expect(disk.read('meeting notes.md')).toBe('# A brand new title\n');
  });

  it('stops following the title once the user renames the file themselves', async () => {
    const { disk, library, type, settleIdle } = await setup({ files: { 'keep.md': 'K' } });
    await library.create();
    type('# Draft\n');
    await settleIdle();
    disk.externalRename('Draft.md', 'my-name.md');
    await library.sync();
    type('# Draft two\n');
    await settleIdle();
    expect(disk.names()).toEqual(['keep.md', 'my-name.md']);
  });

  it('replaces characters a file name cannot hold', async () => {
    const { disk, library, type, settleIdle } = await setup({ files: { 'keep.md': 'K' } });
    await library.create();
    type('# .notes: a/b?\n');
    await settleIdle();
    expect(disk.names()).toEqual(['keep.md', 'notes_ a_b_.md']);
  });
});

describe('tabs', () => {
  it('close keeps the file and opens another note', async () => {
    const { disk, library, tabs, active } = await setup({ files: { 'a.md': 'A', 'b.md': 'B' } });
    library.close(tabs()[0].id);
    library.close(tabs()[0].id);
    expect(disk.names()).toEqual(['a.md', 'b.md']);
    expect(disk.trashed).toEqual([]);
    expect(tabs()).toHaveLength(1);
    expect(active()).toBeDefined();
  });

  it('close saves unsaved text first', async () => {
    const { disk, library, active, type } = await setup({ files: { 'a.md': 'A', 'b.md': 'B' } });
    library.open('a.md');
    type('A edited');
    library.close(active().id);
    await library.idle();
    expect(disk.read('a.md')).toBe('A edited');
  });

  it('open switches to the tab of a note that is already open', async () => {
    const { library, tabs, active } = await setup({ files: { 'a.md': 'A', 'b.md': 'B' } });
    library.open('a.md');
    library.open('a.md');
    expect(tabs()).toHaveLength(2);
    expect(active().name).toBe('a.md');
  });

  it('openInPlace swaps the active tab without adding one', async () => {
    const { library, tabs, active } = await setup({ files: { 'a.md': 'A', 'b.md': 'B', 'c.md': 'C', 'd.md': 'D' } });
    expect(tabs()).toHaveLength(3);
    library.openInPlace('a.md');
    expect(tabs()).toHaveLength(3);
    expect(active().name).toBe('a.md');
  });

  it('remove moves the file to the Trash and closes its tab', async () => {
    const { disk, library, tabs, active } = await setup({ files: { 'a.md': 'A', 'b.md': 'B' } });
    library.open('a.md');
    expect(await library.remove(active().id)).toBe(true);
    expect(disk.trashed).toEqual(['a.md']);
    expect(tabs().map(tab => tab.name)).toEqual(['b.md']);
  });

  it('remove of the last note leaves a fresh one open', async () => {
    const { disk, library, tabs } = await setup({ files: { 'a.md': 'A' } });
    await library.remove(tabs()[0].id);
    expect(tabs().map(tab => tab.name)).toEqual(['Untitled.md']);
    expect(disk.names()).toEqual(['Untitled.md']);
  });

  it('remove keeps the note when the Trash refuses', async () => {
    const { disk, library, tabs } = await setup({ files: { 'a.md': 'A' } });
    disk.failing = true;
    expect(await library.remove(tabs()[0].id)).toBe(false);
    expect(tabs().map(tab => tab.name)).toEqual(['a.md']);
  });
});

describe('switching folders', () => {
  it('saves, then shows the other folder without copying notes across', async () => {
    const here = memoryDisk({ 'a.md': 'A' });
    const there = memoryDisk({ 'x.md': 'X', 'y.md': 'Y' });
    const { library, tabs, type } = await setup({ disks: { [DIR]: here, '/other': there } });
    type('A edited');
    expect(await library.switchFolder('/other')).toBe(true);

    expect(here.read('a.md')).toBe('A edited');
    expect(here.names()).toEqual(['a.md']);
    expect(there.names()).toEqual(['x.md', 'y.md']);
    expect(tabs().map(tab => tab.name)).toEqual(['y.md', 'x.md']);
  });

  it('takes unsaved text along when the old folder cannot be written', async () => {
    const here = memoryDisk({ 'a.md': 'A' });
    const there = memoryDisk({ 'a.md': 'another A', 'x.md': 'X' });
    const { library, active, type } = await setup({ disks: { [DIR]: here, '/other': there } });
    type('A edited');
    here.failing = true;
    expect(await library.switchFolder('/other')).toBe(true);

    expect(there.read('a.md')).toBe('another A');
    expect(there.read('a 2.md')).toBe('A edited');
    expect(active()).toMatchObject({ name: 'a 2.md', content: 'A edited' });
    expect(library.getSnapshot().unsaved).toBe(false);
  });

  it('stays put when neither folder can take the unsaved text', async () => {
    const here = memoryDisk({ 'a.md': 'A' });
    const there = memoryDisk({ 'x.md': 'X' });
    const { library, active, type } = await setup({ disks: { [DIR]: here, '/other': there } });
    type('A edited');
    here.failing = true;
    there.failing = true;
    expect(await library.switchFolder('/other')).toBe(false);
    expect(active()).toMatchObject({ name: 'a.md', content: 'A edited' });
  });

  it('saves text typed while the other folder is still being read', async () => {
    const here = memoryDisk({ 'a.md': 'A' });
    const there = memoryDisk({ 'x.md': 'X' });
    const { library, type, tabs } = await setup({ disks: { [DIR]: here, '/other': there } });
    let release = () => {};
    const gate = new Promise<void>(resolve => (release = resolve));
    const scan = there.scan;
    there.scan = async known => {
      await gate;
      return scan(known);
    };

    const switching = library.switchFolder('/other');
    await vi.advanceTimersByTimeAsync(0);
    type('typed during the switch');
    release();
    expect(await switching).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    await library.idle();

    expect(here.read('a.md')).toBe('typed during the switch');
    expect(tabs().map(tab => tab.name)).toEqual(['x.md']);
  });

  it('remembers each folder\'s tabs and which files Float named', async () => {
    const here = memoryDisk({ 'keep.md': 'K', 'other.md': 'O' });
    const there = memoryDisk({ 'x.md': 'X' });
    const { library, tabs, type, settleIdle } = await setup({ disks: { [DIR]: here, '/other': there } });
    await library.create();
    library.close(tabs()[0].id);
    const before = tabs().map(tab => tab.name);

    expect(await library.switchFolder('/other')).toBe(true);
    expect(await library.switchFolder(DIR)).toBe(true);
    expect(tabs().map(tab => tab.name)).toEqual(before);

    type('# Groceries\n');
    await settleIdle();
    expect(here.names()).toEqual(['Groceries.md', 'keep.md', 'other.md']);
  });

  it('treats a path with a trailing slash as the same folder', async () => {
    const here = memoryDisk({ 'keep.md': 'K', 'other.md': 'O' });
    const there = memoryDisk({ 'x.md': 'X' });
    const { library, tabs, type, settleIdle } = await setup({ disks: { [DIR]: here, '/other': there } });
    await library.create();
    library.close(tabs()[0].id);
    const before = tabs().map(tab => tab.name);

    const scans = vi.spyOn(here, 'scan');
    expect(await library.switchFolder(`${DIR}/`)).toBe(true);
    expect(scans).not.toHaveBeenCalled();

    expect(await library.switchFolder('/other/')).toBe(true);
    expect(await library.switchFolder(`${DIR}/`)).toBe(true);
    expect(tabs().map(tab => tab.name)).toEqual(before);

    type('# Groceries\n');
    await settleIdle();
    expect(here.names()).toEqual(['Groceries.md', 'keep.md', 'other.md']);
  });

  it('does not duplicate the notes it carried when a switch fails part-way and is tried again', async () => {
    const here = memoryDisk({ 'a.md': 'A', 'b.md': 'B' });
    const there = memoryDisk({ 'x.md': 'X' });
    const { library, tabs } = await setup({ disks: { [DIR]: here, '/other': there } });
    for (const tab of tabs()) library.edit(tab.id, `${tab.name} edited`);
    here.failing = true;
    const write = there.write;
    let refuseB = true;
    there.write = async (name, content, expected) => {
      if (refuseB && name.startsWith('b')) throw new Error('disk full');
      return write(name, content, expected);
    };

    expect(await library.switchFolder('/other')).toBe(false);
    expect(await library.switchFolder('/other')).toBe(false);
    expect(there.names()).toEqual(['a.md', 'x.md']);

    refuseB = false;
    expect(await library.switchFolder('/other')).toBe(true);
    expect(there.names()).toEqual(['a.md', 'b.md', 'x.md']);
    expect(tabs().map(tab => tab.name).sort()).toEqual(['a.md', 'b.md', 'x.md']);
  });
});

describe('text kept across a quit', () => {
  it('lists the text the folder has not taken', async () => {
    const { disk, library, type } = await setup({ files: { 'a.md': 'one', 'b.md': 'two' } });
    expect(library.unsavedNotes()).toEqual([]);
    disk.failing = true;
    type('typed while offline');
    await library.flush();
    const name = library.getSnapshot().tabs.find(tab => tab.content === 'typed while offline')!.name;
    expect(library.unsavedNotes()).toEqual([{ name, content: 'typed while offline' }]);
  });

  it('puts kept text back as a note of its own, next to the file it could not reach', async () => {
    const { disk, library, active } = await setup({ files: { 'a.md': 'one' } });
    expect(await library.restore([{ name: 'a.md', content: 'typed before the quit' }])).toBe(true);
    expect(disk.read('a.md')).toBe('one');
    expect(disk.read('Recovered a.md')).toBe('typed before the quit');
    expect(active()).toMatchObject({ name: 'Recovered a.md', content: 'typed before the quit' });
  });

  it('creates nothing when the text is already in the folder, or was already put back', async () => {
    const { disk, library } = await setup({ files: { 'a.md': 'one' } });
    const kept = [
      { name: 'a.md', content: 'one' },
      { name: 'b.md', content: 'two' },
    ];
    expect(await library.restore(kept)).toBe(true);
    expect(await library.restore(kept)).toBe(true);
    expect(disk.names()).toEqual(['Recovered b.md', 'a.md']);
  });

  it('puts nothing back while the folder cannot be written', async () => {
    const { disk, library } = await setup({ files: { 'a.md': 'one' } });
    disk.failing = true;
    expect(await library.restore([{ name: 'a.md', content: 'typed before the quit' }])).toBe(false);
  });
});

describe('a folder that cannot be loaded', () => {
  it('says which folder and why, until it loads', async () => {
    const disk = memoryDisk({ 'a.md': 'A' });
    disk.failing = true;
    const { library } = await setup({ disks: { [DIR]: disk } });
    expect(library.getSnapshot().loadError).toBe('/notes: disk unavailable');

    disk.failing = false;
    await library.sync();
    expect(library.getSnapshot()).toMatchObject({ loaded: true, loadError: null });
  });
});

describe('save health', () => {
  it('is not unsaved while an edit is only waiting for the debounce', async () => {
    const { library, type } = await setup({ files: { 'a.md': 'one' } });
    expect(library.getSnapshot().unsaved).toBe(false);
    type('one two');
    expect(library.getSnapshot().unsaved).toBe(false);
  });

  it('reports unsaved text while the folder refuses writes, and clears it once the text is saved', async () => {
    const { disk, library, type, settleWrite } = await setup({ files: { 'a.md': 'one' } });
    const notified = vi.fn();
    library.subscribe(notified);
    disk.failing = true;
    type('typed while offline');
    notified.mockClear();
    await settleWrite();
    expect(library.getSnapshot().unsaved).toBe(true);
    expect(notified).toHaveBeenCalled();

    disk.failing = false;
    await library.sync();
    expect(disk.read('a.md')).toBe('typed while offline');
    expect(library.getSnapshot().unsaved).toBe(false);
  });

  it('reports unsaved text when the folder cannot even be listed', async () => {
    const { disk, library, type } = await setup({ files: { 'a.md': 'one' } });
    type('typed while offline');
    disk.failing = true;
    await library.sync();
    expect(library.getSnapshot().unsaved).toBe(true);
  });

  it('clears when the file turns out to hold the unsaved text already', async () => {
    const { disk, library, type, settleWrite } = await setup({ files: { 'a.md': 'one' } });
    disk.failing = true;
    type('one two');
    await settleWrite();
    disk.failing = false;
    disk.externalWrite('a.md', 'one two');
    const notified = vi.fn();
    library.subscribe(notified);
    await library.sync();
    expect(library.getSnapshot().unsaved).toBe(false);
    expect(notified).toHaveBeenCalled();
  });

  it('stops reporting a note that was reverted to what the file holds', async () => {
    const { disk, library, type, settleWrite } = await setup({ files: { 'a.md': 'one' } });
    disk.failing = true;
    type('one two');
    await settleWrite();
    type('one');
    expect(library.getSnapshot().unsaved).toBe(false);
  });
});

describe('files the folder holds that Float cannot read', () => {
  it('keeps a note open when its file becomes unreadable instead of treating it as deleted, and says so once', async () => {
    const { disk, library, events, tabs } = await setup({ files: { 'a.md': 'one', 'b.md': 'two' } });
    disk.skip('a.md', 'unreadable');
    await library.sync();
    await library.sync();
    expect(events).toEqual([{ type: 'unreadable', title: 'a' }]);
    expect(tabs().map(tab => tab.name).sort()).toEqual(['a.md', 'b.md']);

    disk.externalWrite('a.md', 'readable again');
    await library.sync();
    expect(tabs().find(tab => tab.name === 'a.md')!.content).toBe('readable again');
  });

  it('does not move a file it can no longer read to the Trash', async () => {
    const { disk, library, tabs } = await setup({ files: { 'a.md': 'one' } });
    disk.externalWrite('a.md', 'bytes from another program');
    disk.skip('a.md', 'unreadable');
    await library.sync();
    expect(await library.remove(tabs()[0].id)).toBe(false);
    expect(disk.trashed).toEqual([]);
    expect(tabs().map(tab => tab.name)).toEqual(['a.md']);
  });

  it('does not move a version it has not read to the Trash', async () => {
    const { disk, library, tabs } = await setup({ files: { 'a.md': 'one' } });
    disk.externalWrite('a.md', 'edited in another program');
    expect(await library.remove(tabs()[0].id)).toBe(false);
    expect(disk.trashed).toEqual([]);
    expect(disk.read('a.md')).toBe('edited in another program');
  });

  it('saves text typed over a file that turned unreadable under another name, leaving that file alone', async () => {
    const { disk, library, events, active, type, settleWrite } = await setup({ files: { 'a.md': 'one' } });
    disk.externalWrite('a.md', 'bytes from another program');
    disk.skip('a.md', 'unreadable');
    type('one two');
    await settleWrite();
    await library.sync();

    expect(disk.read('a.md')).toBe('bytes from another program');
    expect(disk.read('a 2.md')).toBe('one two');
    expect(active()).toMatchObject({ name: 'a 2.md', content: 'one two' });
    expect(library.getSnapshot().unsaved).toBe(false);
    expect(events).toEqual([{ type: 'conflict', title: 'a 2' }]);
  });

  it('does not list an unreadable file as a note', async () => {
    const disk = memoryDisk({ 'a.md': 'one', 'binary.md': 'x' });
    disk.skip('binary.md', 'unreadable');
    const { library } = await setup({ disks: { [DIR]: disk } });
    expect(library.getSnapshot().all.map(note => note.name)).toEqual(['a.md']);
  });

  it('keeps a note that outgrew the size limit, in this session and after a restart', async () => {
    const storage = memoryStorage();
    const disk = memoryDisk({ 'a.md': 'one', 'b.md': 'two' }, { maxBytes: 100 });
    const first = await setup({ disks: { [DIR]: disk }, storage });
    first.library.activate(first.tabs().find(tab => tab.name === 'a.md')!.id);
    const long = 'x'.repeat(200);
    first.type(long);
    await first.settleWrite();
    await first.library.sync();
    expect(first.events).toEqual([]);
    expect(first.active()).toMatchObject({ name: 'a.md', content: long });

    disk.externalWrite('a.md', long + ' and more');
    await first.library.sync();
    expect(first.active().content).toBe(long + ' and more');

    const second = await setup({ disks: { [DIR]: disk }, storage });
    expect(second.active()).toMatchObject({ name: 'a.md', content: long + ' and more' });
  });

  it('moves to the next free name when a new note\'s name is held by a file it cannot read', async () => {
    const disk = memoryDisk({ 'keep.md': 'K', 'Untitled.md': 'x', 'Groceries.md': 'x' });
    disk.skip('Untitled.md', 'unreadable');
    disk.skip('Groceries.md', 'unreadable');
    const { library, active, type, settleIdle } = await setup({ disks: { [DIR]: disk } });
    expect(await library.create()).toBe(true);
    expect(active().name).toBe('Untitled 2.md');

    type('# Groceries\n');
    await settleIdle();
    expect(active().name).toBe('Groceries 2.md');
  });
});

describe('migrating notes kept in localStorage', () => {
  const legacy: LegacyData = {
    notes: [
      { id: 'n1', title: 'Scratchpad', content: '# Scratchpad\nmine' },
      { id: 'n2', title: 'Today', content: '# Today\nmine' },
      { id: 'n3', title: 'Today', content: '# Today\nanother' },
      { id: 'n4', title: 'Mirror', content: '# Mirror\nsame' },
    ],
    activeId: 'n2',
  };
  const files = { 'Today.md': '# Today\nsomebody else wrote this', 'Mirror.md': '# Mirror\nsame', 'other.md': 'unrelated' };

  it('creates missing files, reuses identical ones and never overwrites a differing one', async () => {
    const { disk, tabs, active, storage } = await setup({ files, legacy });
    expect(disk.read('Today.md')).toBe('# Today\nsomebody else wrote this');
    expect(disk.read('Scratchpad.md')).toBe('# Scratchpad\nmine');
    expect(disk.read('Today 2.md')).toBe('# Today\nmine');
    expect(disk.read('Today 3.md')).toBe('# Today\nanother');
    expect(disk.names()).toEqual(['Mirror.md', 'Scratchpad.md', 'Today 2.md', 'Today 3.md', 'Today.md', 'other.md']);
    expect(tabs().map(tab => tab.name)).toEqual(['Scratchpad.md', 'Today 2.md', 'Today 3.md', 'Mirror.md']);
    expect(active().name).toBe('Today 2.md');
    expect(storage.getItem(MIGRATED_KEY)).toBeTruthy();
  });

  it('changes nothing when it runs again', async () => {
    const disk = memoryDisk(files);
    await setup({ disks: { [DIR]: disk }, legacy });
    const before = Object.fromEntries(disk.names().map(name => [name, disk.read(name)]));

    const again = await setup({ disks: { [DIR]: disk }, legacy });
    expect(Object.fromEntries(disk.names().map(name => [name, disk.read(name)]))).toEqual(before);
    expect(again.tabs().map(tab => tab.name)).toEqual(['Scratchpad.md', 'Today 2.md', 'Today 3.md', 'Mirror.md']);
  });

  it('does not run once it has completed, even if the old notes are still stored', async () => {
    const storage = memoryStorage();
    const disk = memoryDisk(files);
    const first = await setup({ disks: { [DIR]: disk }, legacy, storage });
    await first.library.remove(first.active().id);

    await setup({ disks: { [DIR]: disk }, legacy, storage });
    expect(disk.names()).not.toContain('Today 2.md');
  });

  it('lets a migrated file follow its title afterwards', async () => {
    const { disk, type, settleIdle } = await setup({ legacy: { notes: [{ id: 'n1', title: 'Old', content: '# Old\n' }], activeId: 'n1' } });
    type('# New\n');
    await settleIdle();
    expect(disk.names()).toEqual(['New.md']);
  });
});

describe('following a title while another program edits the file', () => {
  it('does not rename a version it has not read, so the other edit is not hidden and overwritten', async () => {
    const { disk, library, active, type, settleWrite, settleIdle } = await setup({ files: { 'keep.md': 'K' } });
    await library.create();
    type('# Draft\nmine\n');
    await settleWrite();
    disk.externalWrite('Untitled.md', '# Draft\nmine\nadded in another editor\n');
    await settleIdle();

    await library.sync();
    expect(active().content).toBe('# Draft\nmine\nadded in another editor\n');
    type('# Draft\nmine\nadded in another editor\nmore from Float\n');
    await settleIdle();
    expect(disk.names().map(name => disk.read(name)).join('')).toContain('added in another editor');
    expect(disk.names()).toEqual(['Draft.md', 'keep.md']);
  });

  it('tries the rename again once it has read the version that made it stop', async () => {
    const { disk, library, type, settleWrite, settleIdle } = await setup({ files: { 'keep.md': 'K' } });
    await library.create();
    type('# Groceries\n');
    await settleWrite();
    disk.touch('Untitled.md');
    await settleIdle();
    expect(disk.names()).toEqual(['Untitled.md', 'keep.md']);

    await library.sync();
    expect(disk.names()).toEqual(['Groceries.md', 'keep.md']);
  });
});

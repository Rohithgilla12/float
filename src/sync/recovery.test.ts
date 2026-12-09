import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Library } from './library';
import { memoryDisk, MemoryDisk } from './memoryDisk';
import { createRecovery, RecoveryStore } from './recovery';
import { RecoveredNote } from './types';

interface MemoryStore extends RecoveryStore {
  kept: RecoveredNote[];
  saves: number;
}

function memoryStore(initial: RecoveredNote[] = []): MemoryStore {
  const store: MemoryStore = {
    kept: initial,
    saves: 0,
    load: async () => store.kept,
    save: async notes => {
      store.kept = notes;
      store.saves++;
    },
  };
  return store;
}

function open(disk: MemoryDisk) {
  const values = new Map<string, string>();
  return new Library({
    openDisk: () => disk,
    storage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) },
    welcome: [],
    legacy: () => null,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the recovery copy', () => {
  it('holds the text the folder would not take when the app is about to quit', async () => {
    const disk = memoryDisk({ 'a.md': 'one' });
    const library = open(disk);
    await library.start('/notes');
    const store = memoryStore();
    const recovery = createRecovery(library, store);

    disk.failing = true;
    library.edit(library.getSnapshot().activeId, 'typed while offline');
    await recovery.flush();
    expect(store.kept).toEqual([{ name: 'a.md', content: 'typed while offline' }]);
  });

  it('is written before the save is tried, so a folder that never answers cannot hold it up', async () => {
    const disk = memoryDisk({ 'a.md': 'one' });
    const library = open(disk);
    await library.start('/notes');
    const store = memoryStore();
    const recovery = createRecovery(library, store);

    disk.write = () => new Promise(() => {});
    library.edit(library.getSnapshot().activeId, 'typed before the folder hung');
    void recovery.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.kept).toEqual([{ name: 'a.md', content: 'typed before the folder hung' }]);
  });

  it('is empty again once the text reaches the folder', async () => {
    const disk = memoryDisk({ 'a.md': 'one' });
    const library = open(disk);
    await library.start('/notes');
    const store = memoryStore();
    const recovery = createRecovery(library, store);

    disk.failing = true;
    library.edit(library.getSnapshot().activeId, 'typed while offline');
    await recovery.flush();
    disk.failing = false;
    await recovery.flush();
    expect(store.kept).toEqual([]);
    expect(disk.read('a.md')).toBe('typed while offline');
  });

  it('is not touched by a flush that has nothing to keep', async () => {
    const library = open(memoryDisk({ 'a.md': 'one' }));
    await library.start('/notes');
    const store = memoryStore();
    const recovery = createRecovery(library, store);
    await recovery.flush();
    expect(store.saves).toBe(0);
  });

  it('comes back as a note of its own on the next start, and is then cleared', async () => {
    const disk = memoryDisk({ 'a.md': 'one' });
    const library = open(disk);
    const store = memoryStore([{ name: 'a.md', content: 'typed before the quit' }]);
    createRecovery(library, store);
    await library.start('/notes');
    await vi.advanceTimersByTimeAsync(0);
    await library.idle();
    await vi.advanceTimersByTimeAsync(0);

    expect(disk.read('Recovered a.md')).toBe('typed before the quit');
    expect(store.kept).toEqual([]);
  });

  it('is kept, along with anything new, while the folder still cannot be loaded', async () => {
    const disk = memoryDisk({ 'a.md': 'one' });
    disk.failing = true;
    const library = open(disk);
    const kept = [{ name: 'a.md', content: 'typed before the quit' }];
    const store = memoryStore(kept);
    const recovery = createRecovery(library, store);
    await library.start('/notes');
    await recovery.flush();
    expect(store.kept).toEqual(kept);

    disk.failing = false;
    await library.sync();
    await vi.advanceTimersByTimeAsync(0);
    await library.idle();
    await vi.advanceTimersByTimeAsync(0);
    expect(disk.read('Recovered a.md')).toBe('typed before the quit');
    expect(store.kept).toEqual([]);
  });
});

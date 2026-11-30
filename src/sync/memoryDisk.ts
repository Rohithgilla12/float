import { Disk, DiskText, FileStamp, NoteName, sameStamp } from './types';

export interface StoredFile {
  content: string;
  mtimeMs: number;
}

export type StoredFiles = Record<NoteName, StoredFile>;

export interface FileStore {
  load(): StoredFiles;
  save(files: StoredFiles): void;
}

function stampOf(file: StoredFile): FileStamp {
  return { mtimeMs: file.mtimeMs, size: file.content.length };
}

function textOf(file: StoredFile): DiskText {
  return { content: file.content, stamp: stampOf(file) };
}

/** A Disk over a flat name-to-text store. Every write gets an mtime later than the one it replaces. */
export function storeDisk(store: FileStore, clock: () => number): Disk {
  const put = (files: StoredFiles, name: NoteName, content: string): StoredFile => {
    const file = { content, mtimeMs: Math.max(clock(), (files[name]?.mtimeMs ?? 0) + 1) };
    files[name] = file;
    store.save(files);
    return file;
  };

  return {
    async scan(known) {
      return Object.entries(store.load()).map(([name, file]) => {
        const stamp = stampOf(file);
        return { name, stamp, content: sameStamp(known[name], stamp) ? null : file.content };
      });
    },
    async write(name, content, expected) {
      const files = store.load();
      const current = files[name];
      const matches = expected === null ? !current : !!current && sameStamp(stampOf(current), expected);
      if (!matches) return { ok: false, disk: current ? textOf(current) : null };
      return { ok: true, stamp: stampOf(put(files, name, content)) };
    },
    async rename(from, to) {
      const files = store.load();
      const file = files[from];
      if (!file) throw new Error(`${from} does not exist`);
      if (from === to) return stampOf(file);
      if (files[to]) throw new Error(`${to} already exists`);
      delete files[from];
      files[to] = file;
      store.save(files);
      return stampOf(file);
    },
    async trash(name) {
      const files = store.load();
      delete files[name];
      store.save(files);
    },
  };
}

export interface MemoryDisk extends Disk {
  read(name: NoteName): string | undefined;
  names(): NoteName[];
  /** The helpers below change files the way another app would, behind the engine's back. */
  externalWrite(name: NoteName, content: string): void;
  externalDelete(name: NoteName): void;
  externalRename(from: NoteName, to: NoteName): void;
  /** Changes the mtime and keeps the text, as a sync client or `touch` does. */
  touch(name: NoteName): void;
  /** While true every operation rejects, as an unmounted or read-only folder does. */
  failing: boolean;
  trashed: NoteName[];
}

export function memoryDisk(initial: Record<NoteName, string> = {}): MemoryDisk {
  let tick = 1000;
  const clock = () => ++tick;
  const files: StoredFiles = {};
  for (const [name, content] of Object.entries(initial)) files[name] = { content, mtimeMs: clock() };

  const inner = storeDisk({ load: () => files, save: () => {} }, clock);
  const guard = <A extends unknown[], R>(op: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      if (disk.failing) throw new Error('disk unavailable');
      return op(...args);
    };

  const disk: MemoryDisk = {
    scan: guard(inner.scan),
    write: guard(inner.write),
    rename: guard(inner.rename),
    trash: guard(async name => {
      await inner.trash(name);
      disk.trashed.push(name);
    }),
    read: name => files[name]?.content,
    names: () => Object.keys(files).sort(),
    externalWrite(name, content) {
      files[name] = { content, mtimeMs: clock() };
    },
    externalDelete(name) {
      delete files[name];
    },
    externalRename(from, to) {
      files[to] = files[from];
      delete files[from];
    },
    touch(name) {
      files[name] = { ...files[name], mtimeMs: clock() };
    },
    failing: false,
    trashed: [],
  };
  return disk;
}

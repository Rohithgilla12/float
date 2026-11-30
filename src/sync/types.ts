export type NoteName = string;

export interface FileStamp {
  mtimeMs: number;
  size: number;
}

export interface DiskEntry {
  name: NoteName;
  stamp: FileStamp;
  /** null when the stamp equals the one the caller already knows. */
  content: string | null;
}

export interface DiskText {
  content: string;
  stamp: FileStamp;
}

export type WriteResult = { ok: true; stamp: FileStamp } | { ok: false; disk: DiskText | null };

export interface Disk {
  scan(known: Record<NoteName, FileStamp>): Promise<DiskEntry[]>;
  /** Compare-and-swap: writes only while the file still has the expected stamp. null means the file must not exist. */
  write(name: NoteName, content: string, expected: FileStamp | null): Promise<WriteResult>;
  rename(from: NoteName, to: NoteName): Promise<FileStamp>;
  trash(name: NoteName): Promise<void>;
}

export interface NoteDoc {
  name: NoteName;
  /** The editor text. */
  content: string;
  /** The last text known to be on disk. */
  base: string;
  stamp: FileStamp;
}

export interface Tab {
  id: string;
  name: NoteName;
}

export interface Session {
  tabs: Tab[];
  activeId: string;
  /** Files Float created. They are the only ones it may rename to follow a title. */
  floatNamed: NoteName[];
}

export function sameStamp(a: FileStamp | undefined | null, b: FileStamp | undefined | null): boolean {
  return !!a && !!b && a.mtimeMs === b.mtimeMs && a.size === b.size;
}

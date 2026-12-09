export type NoteName = string;

export interface FileStamp {
  mtimeMs: number;
  size: number;
}

/** Why a file named like a note is not one Float can hold: over the size limit, or not UTF-8 text. */
export type SkipReason = 'tooLarge' | 'unreadable';

export interface DiskEntry {
  name: NoteName;
  stamp: FileStamp;
  /** null when the stamp equals the one the caller already knows, or when the file was skipped. */
  content: string | null;
  /** Set when the file exists but was not read. It still holds its name, and it is not a deleted note. */
  skipped?: SkipReason;
}

/** The stamp the caller last saw for each file it tracks. null: tracked, but not read yet. The size limit only applies to files that are not tracked. */
export type KnownFiles = Record<NoteName, FileStamp | null>;

export interface DiskText {
  content: string;
  stamp: FileStamp;
}

export type WriteResult = { ok: true; stamp: FileStamp } | { ok: false; disk: DiskText | null };

export interface Disk {
  scan(known: KnownFiles): Promise<DiskEntry[]>;
  /** Compare-and-swap: writes only while the file still has the expected stamp. null means the file must not exist. */
  write(name: NoteName, content: string, expected: FileStamp | null): Promise<WriteResult>;
  /** Renames only while the file still has the expected stamp, so a version nobody has read is never moved. */
  rename(from: NoteName, to: NoteName, expected: FileStamp): Promise<void>;
  /** Moves the file to the Trash only while it still has the expected stamp. A file that is already gone is not an error. */
  trash(name: NoteName, expected: FileStamp): Promise<void>;
}

export interface NoteDoc {
  name: NoteName;
  /** The editor text. */
  content: string;
  /** The last text known to be on disk. */
  base: string;
  stamp: FileStamp;
}

/** Text that did not reach the notes folder, kept with the name of the file it belongs to. */
export interface RecoveredNote {
  name: NoteName;
  content: string;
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

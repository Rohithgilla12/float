import { decide } from './decide';
import { LegacyData } from './legacy';
import { conflictStem, freeName, normaliseDir, numbered, sanitise, stemOf, titleOf } from './names';
import { Disk, DiskEntry, DiskText, FileStamp, KnownFiles, NoteDoc, NoteName, RecoveredNote, Session, Tab } from './types';

export const SESSION_KEY = 'float_session_v1';
export const MIGRATED_KEY = 'float_library_migrated_v1';

const WRITE_DEBOUNCE_MS = 300;
const RENAME_IDLE_MS = 1500;
const RESTORED_TABS = 3;
const NEW_NOTE_STEM = 'Untitled';
const NEW_NOTE_CONTENT = '# Untitled\n\n';
// A failed compare-and-swap is re-decided against the text it returned. Past this depth the next pass takes over.
const MAX_RECONCILE_DEPTH = 2;

export type LibraryEvent =
  | { type: 'conflict'; title: string }
  | { type: 'removed'; title: string }
  /** The note's file can no longer be read as text. The note stays open, showing what Float last read. */
  | { type: 'unreadable'; title: string }
  | { type: 'unavailable' };

export interface OpenNote {
  id: string;
  name: NoteName;
  title: string;
  content: string;
  modifiedMs: number;
}

export interface LibraryNote {
  name: NoteName;
  title: string;
  content: string;
  modifiedMs: number;
  tabId: string | null;
}

export interface LibrarySnapshot {
  loaded: boolean;
  tabs: OpenNote[];
  activeId: string;
  all: LibraryNote[];
  /** True while a note holds text that the folder refused to take. The text is only in memory until a later save succeeds. */
  unsaved: boolean;
  /** The folder and the reason it could not be read, until the first load succeeds. */
  loadError: string | null;
}

export interface LibraryDeps {
  openDisk(dir: string): Disk;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  /** Contents of the notes written into an empty folder on the very first run. */
  welcome: string[];
  legacy(): LegacyData | null;
  now?(): Date;
}

type Docs = Map<NoteName, NoteDoc>;

interface LoadedFolder {
  docs: Docs;
  session: Session;
  migrated: boolean;
  taken: Set<string>;
}

interface StoredSession {
  dir?: unknown;
  tabs?: unknown;
  activeId?: unknown;
  floatNamed?: unknown;
}

/** Where a folder's tabs are kept while another folder is in use. */
function folderSessionKey(dir: string): string {
  return `${SESSION_KEY}:${dir}`;
}

/** Lower-cased names held by files that are not notes. A new or renamed note must not take one. */
function takenNames(entries: DiskEntry[]): Set<string> {
  return new Set(entries.filter(entry => entry.skipped).map(entry => entry.name.toLowerCase()));
}

function emptySession(): Session {
  return { tabs: [], activeId: '', floatNamed: [] };
}

function isDirty(doc: NoteDoc): boolean {
  return doc.content !== doc.base;
}

/** macOS folders are case-insensitive, so two names that differ only in case are the same file. */
function findDoc(docs: Docs, name: NoteName): NoteDoc | undefined {
  const exact = docs.get(name);
  if (exact) return exact;
  const lower = name.toLowerCase();
  for (const doc of docs.values()) if (doc.name.toLowerCase() === lower) return doc;
  return undefined;
}

function byRecency(docs: Docs): NoteDoc[] {
  return [...docs.values()].sort((a, b) => b.stamp.mtimeMs - a.stamp.mtimeMs || a.name.localeCompare(b.name));
}

function addDoc(docs: Docs, name: NoteName, content: string, stamp: FileStamp): NoteDoc {
  const doc = { name, content, base: content, stamp };
  docs.set(name, doc);
  return doc;
}

/**
 * Puts the text in the first of "stem.md", "stem 2.md", ... that is free. Given `claimed`, a file
 * that already holds exactly this text counts as free unless an earlier call claimed it, so a step
 * that is run again after failing part-way creates nothing new.
 */
async function createDoc(disk: Disk, docs: Docs, stem: string, content: string, claimed?: Set<NoteDoc>): Promise<NoteDoc> {
  const claim = (doc: NoteDoc) => {
    claimed?.add(doc);
    return doc;
  };
  // A name can be free in memory and taken on disk by a file the last scan has not seen yet.
  const attempts = docs.size + 50;
  for (let n = 1; n <= attempts; n++) {
    const name = numbered(stem, n);
    const existing = findDoc(docs, name);
    if (existing) {
      if (claimed && !claimed.has(existing) && existing.content === content) return claim(existing);
      continue;
    }
    const result = await disk.write(name, content, null);
    if (result.ok) return claim(addDoc(docs, name, content, result.stamp));
    if (claimed && result.disk?.content === content) return claim(addDoc(docs, name, content, result.disk.stamp));
  }
  throw new Error(`No free file name for "${stem}"`);
}

export class Library {
  private disk: Disk | null = null;
  private dir: string | null = null;
  private docs: Docs = new Map();
  private session: Session = emptySession();
  private loaded = false;
  private reportedUnavailable = false;
  /** Notes whose last save failed. One stays here until a save of it succeeds. */
  private failed = new Set<NoteDoc>();
  /** Saved notes whose file has turned into something Float cannot read. Each still shows the text last read. */
  private unreadable = new Set<NoteDoc>();
  private taken = new Set<string>();
  private loadError: string | null = null;
  /** Set when a title rename was refused. The next pass reads the file again and then retries. */
  private renameRefused = false;

  private queue: Promise<unknown> = Promise.resolve();
  private syncing: Promise<void> | null = null;
  private writeTimer: ReturnType<typeof setTimeout> | undefined;
  private renameTimer: ReturnType<typeof setTimeout> | undefined;

  private snapshot: LibrarySnapshot | null = null;
  private listeners = new Set<() => void>();
  private eventListeners = new Set<(event: LibraryEvent) => void>();
  private tabSeq = 0;
  private persisted = '';

  constructor(private readonly deps: LibraryDeps) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): LibrarySnapshot => {
    this.snapshot ??= this.buildSnapshot();
    return this.snapshot;
  };

  onEvent(listener: (event: LibraryEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /** Points the library at its folder and loads it. Later calls are ignored: use switchFolder to move. */
  start(dir: string): Promise<void> {
    if (this.disk === null) {
      this.dir = normaliseDir(dir);
      this.disk = this.deps.openDisk(this.dir);
    }
    return this.sync();
  }

  /** Brings memory and the folder back in line. Concurrent calls share one pass. */
  sync(): Promise<void> {
    if (!this.disk) return Promise.resolve();
    if (!this.syncing) {
      const pass = this.enqueue(() => (this.loaded ? this.pass() : this.firstLoad())).then(() => {
        this.syncing = null;
      });
      this.syncing = pass;
    }
    return this.syncing;
  }

  edit(tabId: string, content: string): void {
    const doc = this.docOfTab(tabId);
    if (!doc || doc.content === content) return;
    doc.content = content;
    this.changed();
    clearTimeout(this.writeTimer);
    this.writeTimer = setTimeout(() => void this.flush(), WRITE_DEBOUNCE_MS);
    clearTimeout(this.renameTimer);
    this.renameTimer = setTimeout(() => void this.enqueue(() => this.followTitles()), RENAME_IDLE_MS);
  }

  /** Writes every unsaved note now. */
  flush(): Promise<void> {
    clearTimeout(this.writeTimer);
    return this.enqueue(() => this.writeDirty()).then(() => undefined);
  }

  /** Resolves once every queued disk operation has finished. */
  idle(): Promise<void> {
    return this.queue.then(() => undefined);
  }

  create(): Promise<boolean> {
    return this.enqueue(async () => {
      if (!this.disk || !this.loaded) return false;
      const doc = await createDoc(this.disk, this.docs, NEW_NOTE_STEM, NEW_NOTE_CONTENT);
      this.session.floatNamed.push(doc.name);
      this.addTab(doc.name);
      this.changed();
      return true;
    }).then(created => created === true);
  }

  activate(tabId: string): void {
    if (this.session.activeId === tabId || !this.session.tabs.some(tab => tab.id === tabId)) return;
    this.session.activeId = tabId;
    this.changed();
  }

  open(name: NoteName): void {
    if (!this.docs.has(name)) return;
    const existing = this.tabOf(name);
    if (existing) this.session.activeId = existing.id;
    else this.addTab(name);
    this.changed();
  }

  /** Shows the note in the active tab's place, so the number of open tabs stays the same. */
  openInPlace(name: NoteName): void {
    const index = this.session.tabs.findIndex(tab => tab.id === this.session.activeId);
    if (index === -1 || this.tabOf(name) || !this.docs.has(name)) {
      this.open(name);
      return;
    }
    void this.flush();
    const tab = this.newTab(name);
    this.session.tabs[index] = tab;
    this.session.activeId = tab.id;
    this.changed();
  }

  /** Closes the tab. The file stays in the folder. */
  close(tabId: string): void {
    const tab = this.session.tabs.find(candidate => candidate.id === tabId);
    if (!tab) return;
    void this.flush();
    this.removeTab(tabId);
    if (this.session.tabs.length === 0) {
      const recent = byRecency(this.docs);
      const next = recent.find(doc => doc.name !== tab.name) ?? recent[0];
      if (next) this.addTab(next.name);
    }
    this.changed();
  }

  /** Moves the tab's file to the Trash. Resolves false when the folder refused, leaving the note open. */
  remove(tabId: string): Promise<boolean> {
    return this.enqueue(async () => {
      const tab = this.session.tabs.find(candidate => candidate.id === tabId);
      const doc = tab && this.docs.get(tab.name);
      // The file under an unreadable note's name is one Float never read, so it is not Float's to throw away.
      if (!tab || !doc || !this.disk || this.unreadable.has(doc)) return false;
      await this.disk.trash(tab.name, doc.stamp);
      this.forget(tab.name);
      this.removeTab(tab.id);
      await this.ensureTab();
      this.changed();
      return true;
    }).then(removed => removed === true);
  }

  /**
   * Moves to another folder. Saved notes are never copied across. Text the old folder will not take
   * is: it goes into the new folder as files of its own, so a switch cannot drop it. Resolves false,
   * staying put, if the new folder cannot be read or written.
   */
  switchFolder(path: string): Promise<boolean> {
    const dir = normaliseDir(path);
    return this.enqueue(async () => {
      if (dir === this.dir) return true;
      const disk = this.deps.openDisk(dir);
      const folder = await this.loadFolder(disk, dir, !this.loaded);
      // Written after the read, so text typed while the new folder was loading is saved too.
      clearTimeout(this.writeTimer);
      await this.writeDirty();
      await this.carryUnsaved(disk, folder);
      clearTimeout(this.renameTimer);
      if (this.loaded && this.dir !== null) {
        try {
          this.deps.storage.setItem(folderSessionKey(this.dir), JSON.stringify({ dir: this.dir, ...this.session }));
        } catch (err) {
          console.error('Could not save the open tabs:', err);
        }
      }
      this.disk = disk;
      this.dir = dir;
      this.commit(folder);
      return true;
    }).then(switched => switched === true);
  }

  /** Text typed since the last successful save, with the file each piece belongs to. */
  unsavedNotes(): RecoveredNote[] {
    return [...this.docs.values()].filter(isDirty).map(doc => ({ name: doc.name, content: doc.content }));
  }

  /**
   * Puts text kept from an earlier run back into the folder, each piece as a "Recovered ..." note
   * of its own, so nothing it sits next to is overwritten. Text the folder already holds under its
   * own name is left out. Resolves false if the folder is not loaded or refused.
   */
  restore(notes: RecoveredNote[]): Promise<boolean> {
    return this.enqueue(async () => {
      if (!this.disk || !this.loaded) return false;
      const claimed = new Set<NoteDoc>();
      for (const note of notes) {
        if (findDoc(this.docs, note.name)?.content === note.content) continue;
        const doc = await createDoc(this.disk, this.docs, `Recovered ${stemOf(note.name)}`, note.content, claimed);
        this.open(doc.name);
      }
      return true;
    }).then(restored => restored === true);
  }

  private async carryUnsaved(disk: Disk, folder: LoadedFolder): Promise<void> {
    const carried = new Map<NoteDoc, NoteDoc>();
    const claimed = new Set<NoteDoc>();
    for (;;) {
      const doc = [...this.docs.values()].find(candidate => isDirty(candidate) && !carried.has(candidate));
      if (!doc) break;
      carried.set(doc, await createDoc(disk, folder.docs, stemOf(doc.name), doc.content, claimed));
    }
    // Nothing awaits from here to the commit, so a keystroke that landed during the writes above is picked up.
    const active = this.docOfTab(this.session.activeId);
    const shown = active && carried.has(active) ? active : carried.keys().next().value;
    for (const [old, copy] of carried) {
      copy.content = old.content;
      // A copy left by an earlier, failed switch may already have a tab.
      let tab = folder.session.tabs.find(candidate => candidate.name === copy.name);
      if (!tab) folder.session.tabs.push((tab = this.newTab(copy.name)));
      if (old === shown) folder.session.activeId = tab.id;
      if (this.session.floatNamed.includes(old.name) && !folder.session.floatNamed.includes(copy.name)) {
        folder.session.floatNamed.push(copy.name);
      }
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T | undefined> {
    const run = this.queue.then(task).catch((err: unknown): undefined => {
      console.error('Notes folder operation failed, will retry on the next sync:', err);
      return undefined;
    });
    this.queue = run;
    return run;
  }

  private changed(): void {
    this.snapshot = null;
    if (this.loaded && this.dir !== null) {
      try {
        const session = JSON.stringify({ dir: this.dir, ...this.session });
        if (session !== this.persisted) this.deps.storage.setItem(SESSION_KEY, session);
        this.persisted = session;
      } catch (err) {
        console.error('Could not save the open tabs:', err);
      }
    }
    for (const listener of [...this.listeners]) listener();
  }

  private emit(event: LibraryEvent): void {
    for (const listener of [...this.eventListeners]) listener(event);
  }

  private buildSnapshot(): LibrarySnapshot {
    const view = (doc: NoteDoc) => ({
      name: doc.name,
      title: titleOf(doc.content, doc.name),
      content: doc.content,
      modifiedMs: doc.stamp.mtimeMs,
    });
    const tabs = this.session.tabs.flatMap((tab): OpenNote[] => {
      const doc = this.docs.get(tab.name);
      return doc ? [{ id: tab.id, ...view(doc) }] : [];
    });
    return {
      loaded: this.loaded,
      tabs,
      activeId: this.session.activeId,
      all: byRecency(this.docs).map(doc => ({ ...view(doc), tabId: this.tabOf(doc.name)?.id ?? null })),
      unsaved: [...this.failed].some(isDirty),
      loadError: this.loadError,
    };
  }

  private tabOf(name: NoteName): Tab | undefined {
    return this.session.tabs.find(tab => tab.name === name);
  }

  private docOfTab(tabId: string): NoteDoc | undefined {
    const tab = this.session.tabs.find(candidate => candidate.id === tabId);
    return tab && this.docs.get(tab.name);
  }

  private newTab(name: NoteName): Tab {
    return { id: `tab-${Date.now().toString(36)}-${++this.tabSeq}`, name };
  }

  private addTab(name: NoteName): void {
    const tab = this.newTab(name);
    this.session.tabs.push(tab);
    this.session.activeId = tab.id;
  }

  private removeTab(tabId: string): void {
    const index = this.session.tabs.findIndex(tab => tab.id === tabId);
    if (index === -1) return;
    this.session.tabs.splice(index, 1);
    if (this.session.activeId === tabId) {
      this.session.activeId = this.session.tabs[Math.min(index, this.session.tabs.length - 1)]?.id ?? '';
    }
  }

  private forget(name: NoteName): void {
    const doc = this.docs.get(name);
    if (doc) {
      this.failed.delete(doc);
      this.unreadable.delete(doc);
    }
    this.docs.delete(name);
    this.session.floatNamed = this.session.floatNamed.filter(candidate => candidate !== name);
  }

  private async ensureTab(): Promise<void> {
    if (this.session.tabs.length > 0 || !this.disk) return;
    try {
      const recent = byRecency(this.docs)[0];
      if (recent) {
        this.addTab(recent.name);
        return;
      }
      const doc = await createDoc(this.disk, this.docs, NEW_NOTE_STEM, NEW_NOTE_CONTENT);
      this.session.floatNamed.push(doc.name);
      this.addTab(doc.name);
    } catch (err) {
      console.error('Could not open a note:', err);
    }
  }

  /** The tabs last open in this folder: the current session if it is for this folder, else the one put aside when the user switched away. */
  private storedSession(dir: string): StoredSession | null {
    for (const key of [SESSION_KEY, folderSessionKey(dir)]) {
      try {
        const parsed = JSON.parse(this.deps.storage.getItem(key) ?? 'null') as StoredSession | null;
        if (parsed && typeof parsed.dir === 'string' && normaliseDir(parsed.dir) === dir && Array.isArray(parsed.tabs)) return parsed;
      } catch {
        continue;
      }
    }
    return null;
  }

  private restoreSession(stored: StoredSession | null, docs: Docs): Session {
    if (!stored) return emptySession();
    const seen = new Set<string>();
    const tabs = (stored.tabs as { id?: unknown; name?: unknown }[]).flatMap((tab): Tab[] => {
      if (typeof tab?.id !== 'string' || typeof tab.name !== 'string') return [];
      if (seen.has(tab.id) || !docs.has(tab.name)) return [];
      seen.add(tab.id);
      return [{ id: tab.id, name: tab.name }];
    });
    const floatNamed = Array.isArray(stored.floatNamed)
      ? stored.floatNamed.filter((name): name is NoteName => typeof name === 'string' && docs.has(name))
      : [];
    return { tabs, activeId: typeof stored.activeId === 'string' ? stored.activeId : '', floatNamed };
  }

  private async firstLoad(): Promise<void> {
    try {
      this.commit(await this.loadFolder(this.disk!, this.dir!, true));
    } catch (err) {
      const loadError = `${this.dir}: ${err instanceof Error ? err.message : String(err)}`;
      if (loadError !== this.loadError) {
        this.loadError = loadError;
        this.changed();
      }
      if (!this.reportedUnavailable) {
        this.reportedUnavailable = true;
        this.emit({ type: 'unavailable' });
      }
      throw err;
    }
  }

  /** Reads a folder into a fresh library without touching the current one, so a failure part-way changes nothing. */
  private async loadFolder(disk: Disk, dir: string, initial: boolean): Promise<LoadedFolder> {
    const stored = this.storedSession(dir);
    // Naming the open tabs keeps a note over the size limit readable for as long as it stays open.
    const known: KnownFiles = {};
    for (const tab of (stored?.tabs ?? []) as { name?: unknown }[]) {
      if (typeof tab?.name === 'string') known[tab.name] = null;
    }
    const entries = await disk.scan(known);
    const docs: Docs = new Map();
    for (const entry of entries) {
      if (entry.content !== null) addDoc(docs, entry.name, entry.content, entry.stamp);
    }

    let session = this.restoreSession(stored, docs);
    const migrate = initial && !this.deps.storage.getItem(MIGRATED_KEY);
    if (migrate) session = (await this.migrate(disk, docs)) ?? session;

    if (initial && docs.size === 0) {
      for (const content of this.deps.welcome) {
        const doc = await createDoc(disk, docs, sanitise(titleOf(content, NEW_NOTE_STEM)), content);
        session.tabs.push(this.newTab(doc.name));
        session.floatNamed.push(doc.name);
      }
    }
    if (session.tabs.length === 0) {
      session.tabs = byRecency(docs)
        .slice(0, RESTORED_TABS)
        .map(doc => this.newTab(doc.name));
    }
    if (session.tabs.length === 0) {
      const doc = await createDoc(disk, docs, NEW_NOTE_STEM, NEW_NOTE_CONTENT);
      session.tabs.push(this.newTab(doc.name));
      session.floatNamed.push(doc.name);
    }
    if (!session.tabs.some(tab => tab.id === session.activeId)) session.activeId = session.tabs[0].id;
    return { docs, session, migrated: migrate, taken: takenNames(entries) };
  }

  private commit(folder: LoadedFolder): void {
    this.docs = folder.docs;
    this.session = folder.session;
    this.taken = folder.taken;
    this.failed.clear();
    this.unreadable.clear();
    this.loadError = null;
    this.loaded = true;
    if (folder.migrated) this.deps.storage.setItem(MIGRATED_KEY, '1');
    this.changed();
  }

  /**
   * Turns the notes Float used to keep in localStorage into files. Each note takes the first of
   * "Title.md", "Title 2.md", ... that is free or already holds its exact text, so a file with
   * different text is never overwritten and running this again creates nothing new.
   */
  private async migrate(disk: Disk, docs: Docs): Promise<Session | null> {
    const legacy = this.deps.legacy();
    if (!legacy) return null;

    const session = emptySession();
    const claimed = new Set<NoteDoc>();
    for (const note of legacy.notes) {
      const chosen = await createDoc(disk, docs, sanitise(note.title), note.content, claimed);
      const tab = this.newTab(chosen.name);
      session.tabs.push(tab);
      session.floatNamed.push(chosen.name);
      if (note.id === legacy.activeId) session.activeId = tab.id;
    }
    return session;
  }

  private async pass(): Promise<void> {
    const known: KnownFiles = {};
    for (const doc of this.docs.values()) known[doc.name] = doc.stamp;
    let entries: DiskEntry[];
    try {
      entries = await this.disk!.scan(known);
    } catch (err) {
      this.markFailed([...this.docs.values()].filter(isDirty));
      throw err;
    }
    const onDisk = new Map(entries.map(entry => [entry.name, entry]));
    this.taken = takenNames(entries);

    const missing: NoteDoc[] = [];
    for (const doc of [...this.docs.values()]) {
      const entry = onDisk.get(doc.name);
      if (entry?.skipped) {
        // The file is still there but is not a note any more, so it is neither dropped nor overwritten.
        // Unsaved text moves to a file of its own; a saved note waits for the file to be readable again.
        if (isDirty(doc)) await this.attempt(() => this.moveAside(doc), doc);
        else if (!this.unreadable.has(doc)) {
          this.unreadable.add(doc);
          this.emit({ type: 'unreadable', title: titleOf(doc.content, doc.name) });
        }
        continue;
      }
      this.unreadable.delete(doc);
      // An unchanged stamp means the scan skipped the read: the file still holds what we last saw.
      const disk = entry ? { content: entry.content ?? doc.base, stamp: entry.stamp } : null;
      if (decide({ base: doc.base, local: doc.content, disk: disk?.content ?? null }) === 'drop') missing.push(doc);
      else await this.attempt(() => this.reconcile(doc, disk), doc);
    }

    // From here to the last drop nothing awaits, so a keystroke cannot land on a note between the check and its removal.
    let structural = false;
    const dropped = missing.filter(doc => !isDirty(doc));
    for (const entry of entries) {
      if (entry.content === null || this.docs.has(entry.name)) continue;
      structural = true;
      const renamed = dropped.findIndex(doc => doc.base === entry.content && this.tabOf(doc.name));
      if (renamed !== -1) {
        const [old] = dropped.splice(renamed, 1);
        this.tabOf(old.name)!.name = entry.name;
        this.forget(old.name);
      }
      addDoc(this.docs, entry.name, entry.content, entry.stamp);
    }
    for (const doc of dropped) {
      structural = true;
      const tab = this.tabOf(doc.name);
      this.forget(doc.name);
      if (tab) {
        this.removeTab(tab.id);
        this.emit({ type: 'removed', title: titleOf(doc.content, doc.name) });
      }
    }

    for (const doc of missing.filter(isDirty)) await this.attempt(() => this.reconcile(doc, null), doc);
    if (this.session.tabs.length === 0) {
      structural = true;
      await this.ensureTab();
    }
    if (structural) this.changed();
    if (this.renameRefused) {
      this.renameRefused = false;
      await this.followTitles();
    }
  }

  /** Gives the note a file of its own, because the one under its name is no longer a note Float can write. */
  private async moveAside(doc: NoteDoc): Promise<void> {
    const copy = await createDoc(this.disk!, this.docs, stemOf(doc.name), doc.content);
    // Nothing awaits from here on, so a keystroke that landed during the write is carried over.
    copy.content = doc.content;
    for (const tab of this.session.tabs) if (tab.name === doc.name) tab.name = copy.name;
    const floatNamed = this.session.floatNamed.includes(doc.name);
    this.forget(doc.name);
    if (floatNamed) this.session.floatNamed.push(copy.name);
    this.changed();
    this.emit({ type: 'conflict', title: titleOf(copy.content, copy.name) });
  }

  /** Runs one step of a sync so that its failure does not stop the rest. `doc` is the note whose text the step was saving. */
  private async attempt(task: () => Promise<void>, doc?: NoteDoc): Promise<void> {
    try {
      await task();
      // A note can also come clean without a write, when the file turns out to hold the same text.
      if (doc && !isDirty(doc) && this.failed.delete(doc)) this.changed();
    } catch (err) {
      console.error('Could not sync a note, will retry on the next sync:', err);
      if (doc) this.markFailed([doc]);
    }
  }

  private markFailed(docs: NoteDoc[]): void {
    const before = this.failed.size;
    for (const doc of docs) this.failed.add(doc);
    if (this.failed.size !== before) this.changed();
  }

  /** Applies the decision table to one note, given what its file holds now (null when the file is missing). */
  private async reconcile(doc: NoteDoc, disk: DiskText | null, depth = 0): Promise<void> {
    switch (decide({ base: doc.base, local: doc.content, disk: disk?.content ?? null })) {
      case 'noop':
        if (disk) {
          doc.base = disk.content;
          doc.stamp = disk.stamp;
        }
        return;
      case 'adopt':
        doc.content = doc.base = disk!.content;
        doc.stamp = disk!.stamp;
        this.changed();
        return;
      case 'write':
        doc.stamp = disk!.stamp;
        return this.put(doc, disk!.stamp, depth);
      case 'recreate':
        return this.put(doc, null, depth);
      case 'conflict': {
        const at = this.deps.now?.() ?? new Date();
        await createDoc(this.disk!, this.docs, conflictStem(stemOf(doc.name), at), disk!.content);
        // The disk text is safe in its own file, so the note now only has an ordinary unsaved edit on top of it.
        doc.base = disk!.content;
        doc.stamp = disk!.stamp;
        this.changed();
        this.emit({ type: 'conflict', title: titleOf(doc.content, doc.name) });
        return this.put(doc, disk!.stamp, depth);
      }
      case 'drop':
        // Only a full pass drops a note, because only it can tell a delete from a rename.
        return;
    }
  }

  private async put(doc: NoteDoc, expected: FileStamp | null, depth = 0): Promise<void> {
    const local = doc.content;
    const result = await this.disk!.write(doc.name, local, expected);
    if (result.ok) {
      doc.base = local;
      doc.stamp = result.stamp;
      this.failed.delete(doc);
      this.changed();
    } else if (depth < MAX_RECONCILE_DEPTH) {
      await this.reconcile(doc, result.disk, depth + 1);
    }
  }

  private async writeDirty(): Promise<void> {
    if (!this.loaded) return;
    for (const doc of [...this.docs.values()]) {
      if (isDirty(doc)) await this.attempt(() => this.put(doc, doc.stamp), doc);
    }
  }

  /** Renames the files Float created so each follows its note's title. No other file is ever renamed. */
  private async followTitles(): Promise<void> {
    for (const name of [...this.session.floatNamed]) {
      const doc = this.docs.get(name);
      if (!doc || isDirty(doc)) continue;
      const stem = sanitise(titleOf(doc.content, doc.name));
      const target = freeName(stem, candidate => {
        const holder = findDoc(this.docs, candidate);
        return (!!holder && holder !== doc) || this.taken.has(candidate.toLowerCase());
      });
      if (target === doc.name) continue;
      await this.attempt(async () => {
        try {
          await this.disk!.rename(doc.name, target, doc.stamp);
        } catch (err) {
          this.renameRefused = true;
          throw err;
        }
        this.docs.delete(doc.name);
        for (const tab of this.session.tabs) if (tab.name === doc.name) tab.name = target;
        this.session.floatNamed = this.session.floatNamed.map(candidate => (candidate === doc.name ? target : candidate));
        doc.name = target;
        this.docs.set(target, doc);
        this.changed();
      });
    }
  }
}

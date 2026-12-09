import { Library } from './library';
import { RecoveredNote } from './types';

export interface RecoveryStore {
  load(): Promise<RecoveredNote[]>;
  /** Replaces what is kept. An empty list removes it. */
  save(notes: RecoveredNote[]): Promise<void>;
}

export interface Recovery {
  /** Saves every unsaved note, and leaves a copy of whatever the folder did not take. */
  flush(): Promise<void>;
}

/**
 * Keeps a copy, outside the notes folder, of text the folder has not taken, so that quitting or
 * relaunching cannot throw it away. The copy always matches what is unsaved right now. What an
 * earlier run left behind is put back as notes of its own as soon as the folder has loaded.
 */
export function createRecovery(lib: Library, store: RecoveryStore): Recovery {
  let earlier: RecoveredNote[] = [];
  let kept = '';
  let restoring = false;
  let chain = store.load().then(
    notes => {
      earlier = notes;
      kept = JSON.stringify(notes);
    },
    (err: unknown) => console.error('Could not read the recovery copy:', err)
  );

  const update = (): Promise<void> => {
    chain = chain
      .then(async () => {
        if (earlier.length > 0 && (await lib.restore(earlier))) earlier = [];
        const notes = [...earlier, ...lib.unsavedNotes()];
        const next = JSON.stringify(notes);
        if (next === kept || (notes.length === 0 && kept === '')) return;
        await store.save(notes);
        kept = next;
      })
      .catch((err: unknown) => console.error('Could not update the recovery copy:', err));
    return chain;
  };

  const restoreOnceLoaded = () => {
    if (restoring || earlier.length === 0 || !lib.getSnapshot().loaded) return;
    restoring = true;
    void update().finally(() => (restoring = false));
  };
  lib.subscribe(restoreOnceLoaded);
  void chain.then(restoreOnceLoaded);

  return {
    async flush() {
      // The copy goes first: a folder that never answers would otherwise hold it up until the app is gone.
      await update();
      await lib.flush();
      await update();
    },
  };
}

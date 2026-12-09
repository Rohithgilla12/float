import { RecoveryStore } from './recovery';
import { Disk, DiskEntry, DiskText, FileStamp, RecoveredNote, WriteResult } from './types';

interface WriteOutcome {
  ok: boolean;
  stamp: FileStamp | null;
  disk: DiskText | null;
}

async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(command, args);
}

export function tauriDisk(dir: string): Disk {
  return {
    scan: known => call<DiskEntry[]>('scan_notes', { dir, known }),
    async write(name, content, expected): Promise<WriteResult> {
      const outcome = await call<WriteOutcome>('write_note', { dir, name, content, expected });
      return outcome.ok && outcome.stamp ? { ok: true, stamp: outcome.stamp } : { ok: false, disk: outcome.disk };
    },
    rename: (from, to, expected) => call<void>('rename_note', { dir, from, to, expected }),
    trash: (name, expected) => call<void>('trash_note', { dir, name, expected }),
  };
}

/** The recovery copy lives in the app's own data folder, which stays reachable when the notes folder is not. */
export const tauriRecovery: RecoveryStore = {
  load: () => call<RecoveredNote[]>('load_recovery', {}),
  save: notes => call<void>('save_recovery', { notes }),
};

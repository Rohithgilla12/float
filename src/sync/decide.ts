export type Verdict = 'noop' | 'write' | 'adopt' | 'conflict' | 'drop' | 'recreate';

export interface Versions {
  /** The last text known to be on disk. */
  base: string;
  /** The editor text. */
  local: string;
  /** The file's text now, or null when the file is missing. */
  disk: string | null;
}

export function decide({ base, local, disk }: Versions): Verdict {
  const localChanged = local !== base;
  if (disk === null) return localChanged ? 'recreate' : 'drop';
  const diskChanged = disk !== base;
  if (!diskChanged) return localChanged ? 'write' : 'noop';
  if (!localChanged) return 'adopt';
  return local === disk ? 'noop' : 'conflict';
}

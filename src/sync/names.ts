import { NoteName } from './types';

const TITLE_MAX = 60;
// A file name holds 255 UTF-16 units on APFS. This leaves room for the conflict suffix, a number and ".md".
const CONFLICT_STEM_MAX = 200;

/** Cuts to at most `max` UTF-16 units without leaving half of a surrogate pair behind. */
function clip(text: string, max: number): string {
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return text.length > max && last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** One spelling per folder: the folder chooser returns paths that end in a slash, the default folder has none. */
export function normaliseDir(dir: string): string {
  return dir.replace(/\/+$/, '') || dir.slice(0, 1);
}

export function sanitise(title: string): string {
  return (
    title
      .replace(/[/\\?%*:|"<>]/g, '_')
      .trim()
      .replace(/^\.+/, '')
      .trim() || 'Untitled'
  );
}

export function stemOf(name: NoteName): string {
  return name.replace(/\.md$/i, '');
}

export function titleOf(content: string, name: NoteName): string {
  const firstLine = content.split('\n', 1)[0].trim();
  if (firstLine.startsWith('# ')) {
    const heading = clip(firstLine.slice(2).trim(), TITLE_MAX).trim();
    if (heading) return heading;
  }
  return stemOf(name);
}

export function numbered(stem: string, n: number): NoteName {
  return n === 1 ? `${stem}.md` : `${stem} ${n}.md`;
}

export function freeName(stem: string, taken: (name: NoteName) => boolean): NoteName {
  for (let n = 1; ; n++) {
    const name = numbered(stem, n);
    if (!taken(name)) return name;
  }
}

export function conflictStem(stem: string, at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  return `${clip(stem, CONFLICT_STEM_MAX).trim()} (conflict ${day} ${two(at.getHours())}${two(at.getMinutes())})`;
}

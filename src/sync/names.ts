import { NoteName } from './types';

const TITLE_MAX = 60;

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
    const heading = firstLine.slice(2).trim().slice(0, TITLE_MAX).trim();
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
  return `${stem} (conflict ${day} ${two(at.getHours())}${two(at.getMinutes())})`;
}

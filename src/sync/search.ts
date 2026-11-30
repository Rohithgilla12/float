import { NoteName } from './types';

const MAX_RESULTS = 20;
const SNIPPET_BEFORE = 30;
const SNIPPET_AFTER = 90;

export interface Searchable {
  name: NoteName;
  title: string;
  content: string;
  modifiedMs: number;
}

export interface SearchHit {
  name: NoteName;
  title: string;
  snippet: string;
}

function snippetAround(content: string, at: number): string {
  const start = Math.max(0, at - SNIPPET_BEFORE);
  const end = Math.min(content.length, at + SNIPPET_AFTER);
  const text = content.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${text}${end < content.length ? '…' : ''}`;
}

export function searchNotes(docs: readonly Searchable[], query: string): SearchHit[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];

  const matches = docs.flatMap(doc => {
    const title = doc.title.toLowerCase();
    const body = doc.content.toLowerCase();
    if (!terms.every(term => title.includes(term) || body.includes(term))) return [];
    const positions = terms.map(term => body.indexOf(term)).filter(at => at >= 0);
    return [
      {
        doc,
        inTitle: terms.every(term => title.includes(term)),
        snippet: snippetAround(doc.content, positions.length ? Math.min(...positions) : 0),
      },
    ];
  });

  return matches
    .sort((a, b) => Number(b.inTitle) - Number(a.inTitle) || b.doc.modifiedMs - a.doc.modifiedMs)
    .slice(0, MAX_RESULTS)
    .map(({ doc, snippet }) => ({ name: doc.name, title: doc.title, snippet }));
}

export const NOTES_CATEGORY = 'Notes';
export const DANGER_CATEGORY = 'Danger';

export interface Rankable {
  label: string;
  description: string;
  category: string;
}

// A description hit on these would put a paywall or a delete above what the user typed.
const LABEL_ONLY = new Set([DANGER_CATEGORY, 'Float Pro']);

const LABEL_PREFIX = 0;
const LABEL_OR_TITLE = 1;
const DESCRIPTION_OR_BODY = 2;
const DESTRUCTIVE = 3;

function matchTier(item: Rankable, query: string): number | null {
  const label = item.label.toLowerCase();
  if (item.category === NOTES_CATEGORY) {
    // searchNotes already matched every term against the title or the body.
    const terms = query.split(/\s+/).filter(Boolean);
    return terms.every(term => label.includes(term)) ? LABEL_OR_TITLE : DESCRIPTION_OR_BODY;
  }
  const tier = label.startsWith(query)
    ? LABEL_PREFIX
    : label.includes(query)
      ? LABEL_OR_TITLE
      : !LABEL_ONLY.has(item.category) && item.description.toLowerCase().includes(query)
        ? DESCRIPTION_OR_BODY
        : null;
  if (tier === null) return null;
  return item.category === DANGER_CATEGORY ? DESTRUCTIVE : tier;
}

/**
 * What the palette lists before anything is typed: every open tab but the active one, since the
 * header may hide some, then the most recent closed notes. `notes` comes newest first.
 */
export function browseNotes<T extends { tabId: string | null }>(notes: readonly T[], activeTabId: string, recentLimit: number): T[] {
  const tabs = notes.filter(note => note.tabId !== null && note.tabId !== activeTabId);
  const recent = notes.filter(note => note.tabId === null).slice(0, recentLimit);
  return [...tabs, ...recent];
}

export function rankPaletteItems<T extends Rankable>(actions: readonly T[], notes: readonly T[], search: string): T[] {
  const query = search.trim().toLowerCase();
  return [...actions, ...notes]
    .map((item, order) => ({ item, order, tier: matchTier(item, query) }))
    .filter((ranked): ranked is { item: T; order: number; tier: number } => ranked.tier !== null)
    .sort((a, b) => a.tier - b.tier || a.order - b.order)
    .map(ranked => ranked.item);
}

import { createNode, dailySection, dailyTemplate, markDaily, todaysNote, updateNode } from './library';
import { createFromTemplate, templateChoices } from './templates';
import type { NodeData } from './docs';

const longDate = (d: Date) => d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

/**
 * Today's daily note: the one made earlier today, or a new page in the daily notes section (from the
 * chosen template), titled with today's date.
 */
let making: Promise<NodeData> | null = null;

export function openDailyNote(now = new Date()): Promise<NodeData> {
  const existing = todaysNote(now);
  if (existing) return Promise.resolve(existing);
  // A second click while the first note is still being made gets that note.
  making ??= makeDailyNote(now).finally(() => (making = null));
  return making;
}

async function makeDailyNote(now: Date): Promise<NodeData> {
  const sec = dailySection();
  const tpl = dailyTemplate();
  let page: NodeData | null = null;
  if (tpl && templateChoices().some((t) => t.id === tpl)) page = await createFromTemplate(sec.id, tpl);
  if (!page) page = createNode('page', sec.id, longDate(now));
  else if (page.name !== longDate(now)) {
    updateNode(page.id, { name: longDate(now) });
    page = { ...page, name: longDate(now) };
  }
  markDaily(page.id, now);
  return page;
}

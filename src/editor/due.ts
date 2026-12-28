/** Due dates on to-dos are stored as local calendar dates, YYYY-MM-DD. */

export function isoDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function parseDue(due: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/** Today plus `days`, as YYYY-MM-DD. */
export function inDays(days: number, from = new Date()): string {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days);
  return isoDate(d);
}

/** The next Monday after today. */
export function nextMonday(from = new Date()): string {
  const add = ((8 - from.getDay()) % 7) || 7;
  return inDays(add, from);
}

/** Whole days from today to the due date (negative = overdue). */
export function daysUntil(due: string, now = new Date()): number | null {
  const d = parseDue(due);
  if (!d) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((d.getTime() - today.getTime()) / 86400_000);
}

export type DueState = 'overdue' | 'today' | 'soon' | 'later';

export function dueState(due: string, now = new Date()): DueState {
  const n = daysUntil(due, now) ?? 99;
  if (n < 0) return 'overdue';
  if (n === 0) return 'today';
  if (n <= 7) return 'soon';
  return 'later';
}

/** "Today", "Tomorrow", "Yesterday", "Mon 8 Dec", or with the year when it is not this year. */
export function dueLabel(due: string, now = new Date()): string {
  const d = parseDue(due);
  if (!d) return due;
  const n = daysUntil(due, now);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  const opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' };
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString(undefined, opts);
}

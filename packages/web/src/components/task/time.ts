import { parseDecimal } from '../../decimal.js';
import { repoKey } from '../repositories/repositories.js';

/** A period during which a task was tracked: In progress, open, neither paused nor blocked. */
export interface TrackedPeriod {
  /** ISO 8601. */
  readonly from: string;
  /** ISO 8601, null while it runs. */
  readonly to: string | null;
}

const HOUR_MS = 3_600_000;

/** Working hours, local time, like the server (`WORKDAY_START_HOUR`, `WORKDAY_END_HOUR`). */
export const WORKDAY_START_HOUR = 9;
export const WORKDAY_END_HOUR = 17;

/**
 * Milliseconds between `from` and `to` (epoch milliseconds) in working hours: Monday to Friday,
 * 09:00 to 17:00, in the browser's time zone.
 */
export function workingMs(from: number, to: number): number {
  let total = 0;
  const day = new Date(from);
  day.setHours(0, 0, 0, 0);
  while (day.getTime() < to) {
    const weekday = day.getDay();
    if (weekday !== 0 && weekday !== 6) {
      const start = new Date(day).setHours(WORKDAY_START_HOUR);
      const end = new Date(day).setHours(WORKDAY_END_HOUR);
      const a = Math.max(from, start);
      const b = Math.min(to, end);
      if (b > a) total += b - a;
    }
    day.setDate(day.getDate() + 1);
  }
  return total;
}

/** Working hours tracked over `periods`, a running one counted up to `now` (milliseconds). */
export function trackedHours(periods: readonly TrackedPeriod[], now: number): number {
  let total = 0;
  for (const period of periods) {
    const from = Date.parse(period.from);
    const to = period.to === null ? now : Date.parse(period.to);
    if (to > from) total += workingMs(from, to);
  }
  return total / HOUR_MS;
}

/** Hours as `3h 05m`, `45m` or `0m`, rounded to the minute. */
export function formatDuration(hours: number): string {
  const minutes = Math.round(hours * 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${String(m)}m`;
  return `${String(h)}h ${String(m).padStart(2, '0')}m`;
}

/** Hours as a duration, `-` when there are none. */
export function formatHoursOrDash(hours: number | null): string {
  return hours === null ? '-' : formatDuration(hours);
}

/**
 * Hours typed by the user: a non-negative decimal number, `.` or `,` as separator. Null for an
 * empty field, NaN for anything else (the server explains the refusal of a negative value).
 */
export function parseHoursInput(text: string): number | null {
  if (text.trim() === '') return null;
  return parseDecimal(text) ?? Number.NaN;
}

/** Hours as KanbAI writes them: rounded to 0.01, no trailing zeros (`12`, `7.5`). */
export function hoursText(hours: number): string {
  return String(Math.round(hours * 100) / 100);
}

/** What the effective hours are spread over: the hours of one task, and who spent them. */
export interface TimeShareTask {
  readonly repo: { readonly host: string; readonly path: string };
  readonly type: string | null;
  readonly assignee: string | null;
  readonly trackedHours: number;
}

/** Effective hours of one repository and type. */
export interface EffectiveGroup {
  readonly key: string;
  readonly repo: { readonly host: string; readonly path: string };
  readonly type: string | null;
  readonly trackedHours: number;
  /** Null when no assignee of the group has worked hours given. */
  readonly effectiveHours: number | null;
}

/**
 * Spreads the hours each user worked (`worked`, by lower-cased login) over the hours of their
 * tasks: a task gets `its hours × worked / the user's hours`, summed per repository and type, in
 * the order the groups first appear. The time of tasks without assignee, or of users without
 * worked hours, gets no share. Nothing is stored: the page computes it as the user types.
 */
export function spreadWorkedHours(
  tasks: readonly TimeShareTask[],
  worked: ReadonlyMap<string, number>,
): EffectiveGroup[] {
  const totals = new Map<string, number>();
  for (const task of tasks) {
    if (task.assignee === null) continue;
    const login = task.assignee.toLowerCase();
    totals.set(login, (totals.get(login) ?? 0) + task.trackedHours);
  }
  const groups = new Map<
    string,
    { repo: TimeShareTask['repo']; type: string | null; tracked: number; effective: number | null }
  >();
  for (const task of tasks) {
    if (!(task.trackedHours > 0)) continue;
    const key = repoKey(task.repo) + `:${task.type ?? ''}`;
    const group = groups.get(key) ?? {
      repo: task.repo,
      type: task.type,
      tracked: 0,
      effective: null,
    };
    group.tracked += task.trackedHours;
    const login = task.assignee?.toLowerCase();
    const hours = login === undefined ? undefined : worked.get(login);
    const total = login === undefined ? undefined : totals.get(login);
    if (hours !== undefined && total !== undefined && total > 0) {
      group.effective = (group.effective ?? 0) + (task.trackedHours * hours) / total;
    }
    groups.set(key, group);
  }
  const round = (hours: number) => Math.round(hours * 100) / 100;
  return [...groups.entries()].map(([key, group]) => ({
    key,
    repo: group.repo,
    type: group.type,
    trackedHours: round(group.tracked),
    effectiveHours: group.effective === null ? null : round(group.effective),
  }));
}

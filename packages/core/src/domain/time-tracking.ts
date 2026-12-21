/**
 * Time tracking, derived from the issue history: a task is tracked while it is open, is In
 * progress (`status:in-progress`, or a native status in the In progress category) and has neither
 * `paused` nor `blocked`. Only working hours count (Monday to Friday, 09:00 to 17:00 local time).
 * Nothing is stored for it: the label, state and native status events of the forge are the record.
 * See `docs/forge-conventions.md`, "Time tracking".
 */
import type { ForgeLabelEvent, ForgeStateEvent, ForgeStatusEvent } from '../forge/forge-client.js';
import { BLOCKED_LABEL, PAUSED_LABEL } from './labels.js';
import { isNativeInProgress, marksInProgress } from './native-status.js';
import { formatStoryPoints, parseStoryPoints } from './story-points.js';
import type { IssueSnapshot } from './types.js';

/** Milliseconds in an hour. */
export const HOUR_MS = 3_600_000;

/** Decimals kept when hours are written: 0.01 h, 36 seconds. */
export const HOURS_DECIMALS = 2;

/** Working hours, local time: only they count. */
export const WORKDAY_START_HOUR = 9;
export const WORKDAY_END_HOUR = 17;

/** A period during which the task was tracked. */
export interface TrackedInterval {
  /** ISO 8601. */
  readonly from: string;
  /** ISO 8601, null while the task is still tracked. */
  readonly to: string | null;
}

/** What the tracked periods are derived from. */
export interface TimeHistory {
  /** The issue now: its state, labels and native status are the end of the history. */
  readonly issue: Pick<IssueSnapshot, 'state' | 'labels' | 'status'>;
  readonly labelEvents: readonly ForgeLabelEvent[];
  readonly stateEvents: readonly ForgeStateEvent[];
  /** Native statuses set on the issue; left out where the forge has none. */
  readonly statusEvents?: readonly ForgeStatusEvent[];
}

/** Whether a task with this state, these labels and this native status is tracked now. */
export function isTracked(issue: Pick<IssueSnapshot, 'state' | 'labels' | 'status'>): boolean {
  return trackedState(issue.state === 'open', issue.labels, isNativeInProgress(issue.status));
}

function trackedState(
  open: boolean,
  labels: readonly string[],
  nativeInProgress: boolean,
): boolean {
  return (
    open &&
    marksInProgress(labels, nativeInProgress) &&
    !labels.includes(PAUSED_LABEL) &&
    !labels.includes(BLOCKED_LABEL)
  );
}

/**
 * The periods during which the task was tracked, oldest first, replayed from its label, state and
 * native status events: an issue starts open, without labels and without an In progress status. A
 * status whose category is unknown (renamed or deleted since) is not In progress. The issue as it
 * is now has the last word: a period the events leave open while the issue is not tracked any
 * more (an event the forge did not keep) ends at the last event. Pure.
 */
export function trackedIntervals(history: TimeHistory): TrackedInterval[] {
  type Step =
    | { readonly at: number; readonly createdAt: string; readonly label: ForgeLabelEvent }
    | { readonly at: number; readonly createdAt: string; readonly state: ForgeStateEvent }
    | { readonly at: number; readonly createdAt: string; readonly status: ForgeStatusEvent };
  const steps: Step[] = [
    ...history.labelEvents.map((label) => ({
      at: Date.parse(label.createdAt),
      createdAt: label.createdAt,
      label,
    })),
    ...history.stateEvents.map((state) => ({
      at: Date.parse(state.createdAt),
      createdAt: state.createdAt,
      state,
    })),
    ...(history.statusEvents ?? []).map((status) => ({
      at: Date.parse(status.createdAt),
      createdAt: status.createdAt,
      status,
    })),
  ]
    .filter((step) => !Number.isNaN(step.at))
    // Stable: label events, then state events, then status events, for the same instant.
    .sort((a, b) => a.at - b.at);

  const labels = new Set<string>();
  let open = true;
  let nativeInProgress = false;
  let since: string | null = null;
  const intervals: TrackedInterval[] = [];
  for (const [index, step] of steps.entries()) {
    if ('label' in step) {
      if (step.label.action === 'added') labels.add(step.label.label);
      else labels.delete(step.label.label);
    } else if ('state' in step) {
      open = step.state.action === 'reopened';
    } else {
      nativeInProgress = isNativeInProgress(step.status);
    }
    // The events of one instant are one change: a label removed when the status replaces it
    // leaves no gap.
    if (steps[index + 1]?.at === step.at) continue;
    const tracked = trackedState(open, [...labels], nativeInProgress);
    if (tracked && since === null) {
      since = step.createdAt;
    } else if (!tracked && since !== null) {
      if (Date.parse(step.createdAt) > Date.parse(since)) {
        intervals.push({ from: since, to: step.createdAt });
      }
      since = null;
    }
  }
  if (since !== null) {
    if (isTracked(history.issue)) {
      intervals.push({ from: since, to: null });
    } else {
      const last = steps[steps.length - 1]?.createdAt ?? since;
      if (Date.parse(last) > Date.parse(since)) intervals.push({ from: since, to: last });
    }
  }
  return intervals;
}

/**
 * Working milliseconds tracked between `from` (null: since the start) and `until` (ISO 8601). A
 * period still running counts up to `until`. Working hours are read in `timeZone` (an IANA name),
 * the system time zone when left out. Pure.
 */
export function trackedMs(
  intervals: readonly TrackedInterval[],
  from: string | null,
  until: string,
  timeZone?: string,
): number {
  const start = from === null ? -Infinity : Date.parse(from);
  const end = Date.parse(until);
  let total = 0;
  for (const interval of intervals) {
    const a = Math.max(Date.parse(interval.from), start);
    const b = Math.min(interval.to === null ? end : Date.parse(interval.to), end);
    if (b > a) total += workingMs(a, b, timeZone);
  }
  return total;
}

/**
 * Milliseconds between `from` and `to` (epoch milliseconds) that fall in working hours: Monday to
 * Friday, from `WORKDAY_START_HOUR` to `WORKDAY_END_HOUR`, in `timeZone` (the system time zone
 * when left out). Pure.
 */
export function workingMs(from: number, to: number, timeZone?: string): number {
  if (!(to > from)) return 0;
  const zone = zoneOf(timeZone);
  let { year, month, day } = zone.dateOf(from);
  let total = 0;
  for (;;) {
    const start = zone.instant(year, month, day, WORKDAY_START_HOUR);
    if (start >= to) break;
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      const end = zone.instant(year, month, day, WORKDAY_END_HOUR);
      const a = Math.max(from, start);
      const b = Math.min(to, end);
      if (b > a) total += b - a;
    }
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    year = next.getUTCFullYear();
    month = next.getUTCMonth() + 1;
    day = next.getUTCDate();
  }
  return total;
}

interface Zone {
  /** The local calendar date of an instant. */
  dateOf(at: number): { year: number; month: number; day: number };
  /** The instant of a local wall-clock hour. */
  instant(year: number, month: number, day: number, hour: number): number;
}

/** First possible working instant on a local calendar date written YYYY-MM-DD. */
export function workdayStart(date: string, timeZone?: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  const start = zoneOf(timeZone).instant(
    day.getUTCFullYear(),
    day.getUTCMonth() + 1,
    day.getUTCDate(),
    WORKDAY_START_HOUR,
  );
  return new Date(start).toISOString();
}

function zoneOf(timeZone: string | undefined): Zone {
  if (timeZone === undefined) {
    return {
      dateOf: (at) => {
        const date = new Date(at);
        return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
      },
      instant: (year, month, day, hour) => new Date(year, month - 1, day, hour).getTime(),
    };
  }
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const wall = (at: number): number => {
    const parts = Object.fromEntries(
      format.formatToParts(at).map((part) => [part.type, Number(part.value)]),
    );
    return Date.UTC(
      parts['year'] ?? 0,
      (parts['month'] ?? 1) - 1,
      parts['day'] ?? 1,
      parts['hour'] ?? 0,
      parts['minute'] ?? 0,
      parts['second'] ?? 0,
    );
  };
  return {
    dateOf: (at) => {
      const date = new Date(wall(at));
      return {
        year: date.getUTCFullYear(),
        month: date.getUTCMonth() + 1,
        day: date.getUTCDate(),
      };
    },
    instant: (year, month, day, hour) => {
      const target = Date.UTC(year, month - 1, day, hour);
      // The offset at the guess, then at the result, for the days the offset changes.
      const guess = target - (wall(target) - target);
      return target - (wall(guess) - guess);
    },
  };
}

/** Hours of `ms` milliseconds, rounded to 0.01 h. */
export function hoursOf(ms: number): number {
  return roundHours(ms / HOUR_MS);
}

/** Rounds hours to 0.01 h, so that float noise never shows. */
export function roundHours(hours: number): number {
  const factor = 10 ** HOURS_DECIMALS;
  return Math.round(hours * factor) / factor;
}

/** Whether these hours can be written in the canonical decimal format. */
export function isWritableHours(hours: number): boolean {
  return Number.isFinite(hours) && hours >= 0 && roundHours(hours) < 1e21;
}

/**
 * Canonical text of hours, as generated tables write them: rounded to 0.01, no trailing zeros
 * (`20`, `12.5`, `0.25`). Throws a `RangeError` for a negative, NaN or infinite value.
 */
export function formatHours(hours: number): string {
  if (!isWritableHours(hours)) {
    throw new RangeError(`Hours cannot be written in decimal format: ${String(hours)}.`);
  }
  return formatStoryPoints(roundHours(hours));
}

/** Hours written in the canonical format, null for any other text. */
export function parseHours(text: string): number | null {
  const value = parseStoryPoints(text);
  if (value === null) return null;
  return roundHours(value) === value ? value : null;
}

/**
 * The local calendar date (`YYYY-MM-DD`) of an ISO 8601 timestamp, in `timeZone` (an IANA name)
 * or in the system time zone when left out.
 */
export function localDate(timestamp: string, timeZone?: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) throw new RangeError(`Invalid timestamp: ${timestamp}.`);
  const parts = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...(timeZone === undefined ? {} : { timeZone }),
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((candidate) => candidate.type === type)?.value ?? '';
  return `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`;
}

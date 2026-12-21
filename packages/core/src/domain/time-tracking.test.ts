import { describe, expect, it } from 'vitest';
import type { ForgeLabelEvent, ForgeStateEvent, ForgeStatusEvent } from '../forge/forge-client.js';
import {
  formatHours,
  hoursOf,
  isTracked,
  localDate,
  parseHours,
  trackedIntervals,
  trackedMs,
  workingMs,
} from './time-tracking.js';

/** 2026-11-02 is a Monday. */
const at = (hour: number, day = 2): string => new Date(Date.UTC(2026, 10, day, hour)).toISOString();
const HOUR = 3_600_000;

const label = (
  name: string,
  action: 'added' | 'removed',
  hour: number,
  actor = 'alice',
): ForgeLabelEvent => ({ label: name, action, actor, createdAt: at(hour) });

const state = (action: 'closed' | 'reopened', hour: number): ForgeStateEvent => ({
  action,
  actor: 'alice',
  createdAt: at(hour),
});

const open = (...labels: string[]) => ({ state: 'open' as const, labels });
const closed = (...labels: string[]) => ({ state: 'closed' as const, labels });

describe('isTracked', () => {
  it('tracks an open in-progress task that is neither paused nor blocked', () => {
    expect(isTracked(open('status:in-progress'))).toBe(true);
    expect(isTracked(open('status:in-progress', 'paused'))).toBe(false);
    expect(isTracked(open('status:in-progress', 'blocked'))).toBe(false);
    expect(isTracked(open())).toBe(false);
    expect(isTracked(closed('status:in-progress'))).toBe(false);
  });
});

describe('trackedIntervals', () => {
  it('tracks from Start to Done', () => {
    expect(
      trackedIntervals({
        issue: closed(),
        labelEvents: [
          label('type:feature', 'added', 0),
          label('status:in-progress', 'added', 1),
          label('status:in-progress', 'removed', 5),
        ],
        stateEvents: [state('closed', 5)],
      }),
    ).toEqual([{ from: at(1), to: at(5) }]);
  });

  it('stops while paused and leaves the last period open while tracked', () => {
    expect(
      trackedIntervals({
        issue: open('status:in-progress'),
        labelEvents: [
          label('status:in-progress', 'added', 1),
          label('paused', 'added', 3),
          label('paused', 'removed', 6),
        ],
        stateEvents: [],
      }),
    ).toEqual([
      { from: at(1), to: at(3) },
      { from: at(6), to: null },
    ]);
  });

  it('stops while blocked', () => {
    expect(
      trackedIntervals({
        issue: open('status:in-progress'),
        labelEvents: [
          label('status:in-progress', 'added', 1),
          label('blocked', 'added', 2),
          label('blocked', 'removed', 5),
        ],
        stateEvents: [],
      }),
    ).toEqual([
      { from: at(1), to: at(2) },
      { from: at(5), to: null },
    ]);
  });

  it('stops when a merged pull request closes the issue, and resumes when it is reopened', () => {
    expect(
      trackedIntervals({
        issue: open('status:in-progress'),
        labelEvents: [label('status:in-progress', 'added', 1)],
        stateEvents: [state('closed', 4), state('reopened', 7)],
      }),
    ).toEqual([
      { from: at(1), to: at(4) },
      { from: at(7), to: null },
    ]);
  });

  it('ignores a pause on a task that is not in progress, and the order of the labels', () => {
    expect(
      trackedIntervals({
        issue: open('status:in-progress'),
        labelEvents: [
          label('paused', 'added', 1),
          label('status:in-progress', 'added', 2),
          label('paused', 'removed', 4),
        ],
        stateEvents: [],
      }),
    ).toEqual([{ from: at(4), to: null }]);
  });

  it('ends a period the events leave open at the last event when the issue is not tracked now', () => {
    // A closing the forge did not keep: the issue is closed, the events say it is open.
    expect(
      trackedIntervals({
        issue: closed('status:in-progress'),
        labelEvents: [label('status:in-progress', 'added', 1), label('ready', 'removed', 9)],
        stateEvents: [],
      }),
    ).toEqual([{ from: at(1), to: at(9) }]);
  });

  it('tracks nothing for a task never started', () => {
    expect(
      trackedIntervals({
        issue: open(),
        labelEvents: [label('type:feature', 'added', 0)],
        stateEvents: [],
      }),
    ).toEqual([]);
  });
});

describe('trackedMs', () => {
  const intervals = [
    { from: at(10), to: at(12) },
    { from: at(14), to: null },
  ];

  it('sums the periods, a running one up to now', () => {
    expect(trackedMs(intervals, null, at(16), 'UTC')).toBe(4 * HOUR);
  });

  it('counts only what falls between the window bounds', () => {
    expect(trackedMs(intervals, at(11), at(15), 'UTC')).toBe(2 * HOUR);
    expect(trackedMs(intervals, at(12), at(13), 'UTC')).toBe(0);
  });

  it('counts only working hours', () => {
    // From Monday 10:00 to Tuesday 10:00: 7 hours on Monday, 1 on Tuesday.
    expect(trackedMs([{ from: at(10), to: at(10, 3) }], null, at(12, 3), 'UTC')).toBe(8 * HOUR);
  });
});

describe('workingMs', () => {
  it('counts 09:00 to 17:00, Monday to Friday', () => {
    expect(workingMs(Date.parse(at(6)), Date.parse(at(20)), 'UTC')).toBe(8 * HOUR);
    // Friday 16:00 to Monday 10:00: 1 hour on Friday, none on the weekend, 1 on Monday.
    expect(workingMs(Date.parse(at(16, 6)), Date.parse(at(10, 9)), 'UTC')).toBe(2 * HOUR);
    // A whole week: 5 days of 8 hours.
    expect(workingMs(Date.parse(at(0, 2)), Date.parse(at(0, 9)), 'UTC')).toBe(40 * HOUR);
    expect(workingMs(Date.parse(at(12)), Date.parse(at(11)), 'UTC')).toBe(0);
  });

  it('reads the working hours in the time zone given', () => {
    // 07:00 to 17:00 UTC is 08:00 to 18:00 in Paris (UTC+1 in November): 09:00 to 17:00 counts.
    expect(workingMs(Date.parse(at(7)), Date.parse(at(17)), 'Europe/Paris')).toBe(8 * HOUR);
    // 08:00 to 16:00 UTC in Paris is 09:00 to 17:00.
    expect(workingMs(Date.parse(at(8)), Date.parse(at(12)), 'Europe/Paris')).toBe(4 * HOUR);
    expect(workingMs(Date.parse(at(16)), Date.parse(at(20)), 'Europe/Paris')).toBe(0);
  });

  it('keeps 8 hours on the day the clocks change', () => {
    // Monday 2026-03-30 follows the switch to summer time (UTC+2): 07:00 to 15:00 UTC.
    const day = (hour: number) => Date.UTC(2026, 2, 30, hour);
    expect(workingMs(Date.UTC(2026, 2, 27), day(23), 'Europe/Paris')).toBe(16 * HOUR);
    expect(workingMs(day(7), day(15), 'Europe/Paris')).toBe(8 * HOUR);
  });
});

describe('hours', () => {
  it('rounds to 0.01 h and writes the canonical format', () => {
    expect(hoursOf(90 * 60_000)).toBe(1.5);
    expect(hoursOf(20_000)).toBe(0.01);
    expect(formatHours(20)).toBe('20');
    expect(formatHours(12.5)).toBe('12.5');
    expect(formatHours(0.1 + 0.2)).toBe('0.3');
    expect(() => formatHours(-1)).toThrow(RangeError);
  });

  it('parses canonical hours only', () => {
    expect(parseHours('12.25')).toBe(12.25);
    expect(parseHours('0')).toBe(0);
    expect(parseHours('12.50')).toBeNull();
    expect(parseHours('1.234')).toBeNull();
    expect(parseHours('-1')).toBeNull();
  });
});

describe('native statuses', () => {
  const status = (
    name: string,
    category: ForgeStatusEvent['category'],
    hour: number,
  ): ForgeStatusEvent => ({ status: name, category, actor: 'alice', createdAt: at(hour) });
  const inDev = { id: 'gid://gitlab/WorkItems::Statuses::Status/3', name: 'In dev' };

  it('tracks an open task whose native status is In progress', () => {
    expect(isTracked({ ...open(), status: { ...inDev, category: 'in-progress' } })).toBe(true);
    expect(isTracked({ ...open('paused'), status: { ...inDev, category: 'in-progress' } })).toBe(
      false,
    );
    expect(isTracked({ ...open(), status: { ...inDev, category: 'to-do' } })).toBe(false);
    expect(isTracked({ ...open(), status: null })).toBe(false);
  });

  it('tracks between In progress statuses of any name, and not under an unknown one', () => {
    expect(
      trackedIntervals({
        issue: { ...open(), status: { ...inDev, category: 'to-do' } },
        labelEvents: [],
        stateEvents: [],
        statusEvents: [
          status('To do', 'to-do', 0),
          status('In dev', 'in-progress', 1),
          status('In review', 'in-progress', 3),
          status('Renamed since', null, 4),
          status('In dev', 'in-progress', 5),
          status('Done', 'done', 6),
        ],
      }),
    ).toEqual([
      { from: at(1), to: at(4) },
      { from: at(5), to: at(6) },
    ]);
  });

  it('stops while a task In progress by its status alone is paused or blocked', () => {
    expect(
      trackedIntervals({
        issue: { ...open(), status: { ...inDev, category: 'in-progress' } },
        labelEvents: [
          label('paused', 'added', 2),
          label('paused', 'removed', 3),
          label('blocked', 'added', 5),
          label('blocked', 'removed', 6),
        ],
        stateEvents: [],
        statusEvents: [status('In dev', 'in-progress', 1)],
      }),
    ).toEqual([
      { from: at(1), to: at(2) },
      { from: at(3), to: at(5) },
      { from: at(6), to: null },
    ]);
  });

  it('leaves no gap when the status replaces the label at the same instant', () => {
    expect(
      trackedIntervals({
        issue: { ...open(), status: { ...inDev, category: 'in-progress' } },
        labelEvents: [
          label('status:in-progress', 'added', 1),
          label('status:in-progress', 'removed', 2),
        ],
        stateEvents: [],
        statusEvents: [status('In dev', 'in-progress', 2)],
      }),
    ).toEqual([{ from: at(1), to: null }]);
  });
});

describe('localDate', () => {
  it('writes the calendar date of the time zone', () => {
    expect(localDate('2026-11-28T23:30:00.000Z', 'UTC')).toBe('2026-11-28');
    expect(localDate('2026-11-28T23:30:00.000Z', 'Europe/Paris')).toBe('2026-11-29');
    expect(localDate('2026-11-28T03:30:00.000Z', 'America/New_York')).toBe('2026-11-27');
  });

  it('rejects an invalid timestamp', () => {
    expect(() => localDate('yesterday')).toThrow(RangeError);
  });
});

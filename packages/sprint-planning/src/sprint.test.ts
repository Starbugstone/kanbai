import { describe, expect, it } from 'vitest';
import { averageCapacity, selectionBlockers, sprintTitle } from './sprint.js';

describe('sprint planning helpers', () => {
  it('names a sprint, with its team when it has one', () => {
    expect(sprintTitle(4)).toBe('Sprint 4');
    expect(sprintTitle(4, 'api')).toBe('Sprint 4 · api');
  });

  it('averages the planned Done SP of the closed sprints, to two decimals', () => {
    expect(averageCapacity([])).toBeNull();
    expect(
      averageCapacity([{ plannedDoneSp: 5 }, { plannedDoneSp: 3 }, { plannedDoneSp: 3 }]),
    ).toBe(3.67);
  });

  it('says why a task cannot start with the sprint', () => {
    const ready = { ready: true, readyReasons: [], missingStoryPoints: false };
    expect(selectionBlockers(ready)).toEqual([]);
    expect(
      selectionBlockers({
        ready: false,
        readyReasons: [{ message: 'The issue has no Definition of Done section.' }],
        missingStoryPoints: true,
        otherSprint: 'Sprint 3 · web',
      }),
    ).toEqual([
      'The task is in Sprint 3 · web, a sprint of another team that is still open.',
      'The issue has no Definition of Done section.',
      'The task has no estimate, and its type requires story points.',
    ]);
    expect(selectionBlockers({ ...ready, ready: false })).toEqual([
      'The task is not Ready for work.',
    ]);
  });
});

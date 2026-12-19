import { describe, expect, it } from 'vitest';
import { selectAnswer } from './select-answer.js';

describe('selectAnswer', () => {
  it('keeps what the query asks, under its aliases, without the fields left out by directives', () => {
    const query = `query Q($withLabels: Boolean!) {
      a0: project(fullPath: "x") {
        id
        labels @include(if: $withLabels) { nodes { title } }
        notes @skip(if: true) { nodes { body } }
        issues { nodes { ...Issue } }
      }
    }
    fragment Issue on Issue { iid milestone { title } }`;
    const data = {
      a0: {
        id: 'gid://gitlab/Project/7',
        fullPath: 'group/web',
        labels: { nodes: [{ title: 'bug', color: '#fff' }] },
        notes: { nodes: [] },
        issues: {
          nodes: [
            { iid: '1', title: 'Task', milestone: { title: 'Sprint 4', groupMilestone: true } },
          ],
        },
      },
      a1: { id: 'gid://gitlab/Project/8' },
    };

    expect(selectAnswer(query, { withLabels: false }, data)).toEqual({
      a0: {
        id: 'gid://gitlab/Project/7',
        issues: { nodes: [{ iid: '1', milestone: { title: 'Sprint 4' } }] },
      },
    });
    expect(selectAnswer(query, { withLabels: true }, data)).toMatchObject({
      a0: { labels: { nodes: [{ title: 'bug' }] } },
    });
  });
});

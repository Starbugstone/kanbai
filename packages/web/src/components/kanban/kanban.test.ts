import { describe, expect, it } from 'vitest';
import type { FollowedRepository } from '../repositories/repositories.js';
import { kanbanFilterGroups } from './kanban.js';

const REPOS: FollowedRepository[] = [
  {
    repo: { forge: 'github', host: 'github.com', path: 'acme/api' },
    name: 'API',
    rules: {
      status: 'ok',
      rules: {
        version: 1,
        types: { feature: { storyPoints: 'optional' }, bugfix: { storyPoints: 'optional' } },
      },
    },
  },
  {
    repo: { forge: 'gitlab', host: 'gitlab.example.com', path: 'group/web' },
    name: null,
    rules: {
      status: 'missing-rules',
      file: '.kanbai.yaml',
      defaultBranch: 'main',
      defaultRules: '',
    },
  },
];

describe('kanbanFilterGroups', () => {
  it('offers the repositories, the types of the rules and of the board, and the assignees', () => {
    const assignees = new Map([
      ['zoe', 'Zoe'],
      ['alice', 'Alice Martin (alice)'],
    ]);
    expect(kanbanFilterGroups(REPOS, assignees, new Set(['spike', 'bugfix']))).toEqual([
      {
        key: 'repo',
        title: 'Repository',
        choices: [
          { value: 'github.com/acme/api', label: 'API' },
          { value: 'gitlab.example.com/group/web', label: 'gitlab.example.com/group/web' },
        ],
      },
      {
        key: 'type',
        title: 'Type',
        choices: [
          { value: 'bugfix', label: 'bugfix' },
          { value: 'feature', label: 'feature' },
          { value: 'spike', label: 'spike' },
          { value: '', label: 'No type' },
        ],
      },
      {
        key: 'assignee',
        title: 'Assignee',
        choices: [
          { value: '', label: 'Unassigned' },
          { value: 'alice', label: 'Alice Martin (alice)' },
          { value: 'zoe', label: 'Zoe' },
        ],
      },
    ]);
  });
});

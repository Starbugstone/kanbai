import { describe, expect, it } from 'vitest';
import { REPO, SEED, TASKS, errorOf, jsonOf, testApi } from '../../test/api-harness.js';

describe('/api/team', () => {
  it('saves the team of the user, reads it back and removes it', async () => {
    const api = await testApi();
    expect(await jsonOf(await api.get('/api/team'))).toEqual({ team: null });

    const saved = await api.send('PUT', '/api/team', { team: 'api' });
    expect(saved.status).toBe(200);
    expect(await jsonOf(saved)).toEqual({ team: 'api' });
    expect(await jsonOf(await api.get('/api/team'))).toEqual({ team: 'api' });
    expect((await api.services.config.read()).team).toBe('api');

    expect(await jsonOf(await api.send('PUT', '/api/team', { team: null }))).toEqual({
      team: null,
    });
    expect((await api.services.config.read()).team).toBeUndefined();
  });

  it('lists the teams of the sprints of repositories without teams', async () => {
    const api = await testApi({
      seed: {
        ...SEED,
        repos: (SEED.repos ?? []).map((item) =>
          item.path === REPO.path
            ? {
                ...item,
                milestones: [
                  { title: 'Sprint 4' },
                  { title: 'Sprint 2 · web', state: 'closed' },
                  { title: 'Sprint 3 · api' },
                ],
              }
            : item,
        ),
      },
    });

    const response = await api.get('/api/team/sprint-teams');

    expect(response.status).toBe(200);
    expect(await jsonOf(response)).toEqual({
      teams: [
        { team: 'api', repos: [REPO] },
        { team: 'web', repos: [REPO] },
      ],
      warnings: [],
    });
  });

  it('refuses an invalid team key with 422 invalid-team', async () => {
    const api = await testApi();
    const response = await api.send('PUT', '/api/team', { team: 'API team' });
    expect(response.status).toBe(422);
    expect((await errorOf(response)).code).toBe('invalid-team');
  });
});

describe('PUT /api/tasks/…/team', () => {
  it('refuses a team the repository does not declare with 422 unknown-team', async () => {
    const api = await testApi();
    const response = await api.send('PUT', `${TASKS}/1/team`, { team: 'api' });
    expect(response.status).toBe(422);
    expect(await errorOf(response)).toMatchObject({
      code: 'unknown-team',
      details: { team: 'api', knownTeams: [] },
    });
  });
});

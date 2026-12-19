import {
  ForgeAuthError,
  ForgeError,
  ForgePermissionError,
  ForgeRateLimitError,
  LabelCaseConflictError,
  RefusalError,
  UserConfigError,
} from '@kanbai/core';
import { describe, expect, it } from 'vitest';
import { TokenError } from './auth/errors.js';
import { describeError, redactSecrets } from './errors.js';

const github = { forge: 'github', host: 'github.com' } as const;

describe('describeError', () => {
  it('keeps the code, message and details of a service refusal', () => {
    const error = new RefusalError({
      ok: false,
      code: 'not-blocked',
      message: 'acme/api#1 is not blocked.',
      details: { task: 1 },
    });
    expect(describeError(error)).toEqual({
      category: 'refusal',
      code: 'not-blocked',
      message: 'acme/api#1 is not blocked.',
      details: { task: 1 },
    });
  });

  it('gives the login command of a refused token, and of a host without login', () => {
    expect(
      describeError(new ForgeAuthError('Bad credentials.', { ...github, status: 401 })),
    ).toEqual({
      category: 'forge',
      code: 'forge-auth',
      message: 'Bad credentials.',
      details: { ...github, login: 'gh auth login --hostname github.com' },
    });
    const missing = describeError(
      new TokenError('not-logged-in', 'Log in with glab.', { forge: 'gitlab', host: 'gitlab.com' }),
    );
    expect(missing).toMatchObject({
      category: 'forge',
      code: 'forge-auth',
      details: { reason: 'not-logged-in', login: 'glab auth login --hostname gitlab.com' },
    });
  });

  it('describes a permission denied as forge-forbidden, without a login command', () => {
    expect(
      describeError(new ForgePermissionError('Not allowed.', { ...github, status: 403 })),
    ).toEqual({
      category: 'forge',
      code: 'forge-forbidden',
      message: 'Not allowed.',
      details: github,
    });
  });

  it('classifies forge errors, label conflicts and configuration errors', () => {
    const resetAt = '2026-11-29T10:00:00Z';
    expect(
      describeError(new ForgeRateLimitError('Slow down.', { ...github, status: 429, resetAt })),
    ).toMatchObject({ category: 'forge', code: 'forge-rate-limit', details: { resetAt } });
    expect(describeError(new ForgeError('502.', { ...github, status: 502 }))).toMatchObject({
      category: 'forge',
      code: 'forge-error',
    });
    expect(
      describeError(
        new LabelCaseConflictError('acme/api', { expected: 'ready', existing: 'Ready' }),
      ),
    ).toMatchObject({ category: 'refusal', code: 'label-case-conflict' });
    expect(describeError(new UserConfigError('Bad.', '/home/me/config.json'))).toEqual({
      category: 'config',
      code: 'invalid-config',
      message: expect.any(String) as string,
      details: { file: '/home/me/config.json' },
    });
  });

  it('answers null for an unexpected error', () => {
    expect(describeError(new Error('boom'))).toBeNull();
  });
});

describe('redactSecrets', () => {
  it('redacts GitHub and GitLab tokens and authorization headers', () => {
    expect(redactSecrets('ghp_abcdefghijklmnopqrstuvwxyz0123 and glpat-abcdefghijklmnop12')).toBe(
      '[redacted] and [redacted]',
    );
    expect(redactSecrets('Bearer abcdefghijklmnopqrstuvwxyz')).toBe('Bearer [redacted]');
  });
});

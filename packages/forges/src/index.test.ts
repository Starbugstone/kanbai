import { describe, expect, it } from 'vitest';
import * as forges from './index.js';

describe('@kanbai/forges', () => {
  it('exports only what the other packages use', () => {
    expect(Object.keys(forges).sort()).toEqual([
      'InvalidRepoUrlError',
      'TokenError',
      'createForgeProvider',
      'createServices',
      'createTokenProvider',
      'describeError',
      'fetchLatestRelease',
      'normalizeHost',
      'parseRepoUrl',
      'redactSecrets',
      'tokenEnvVarName',
    ]);
  });

  it('resolves a pasted repository URL to its host and path', () => {
    expect(forges.parseRepoUrl('git@github.com:acme/api.git')).toMatchObject({
      host: 'github.com',
      path: 'acme/api',
    });
  });
});

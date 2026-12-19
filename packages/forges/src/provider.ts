import type { ForgeClient, ForgeKind, ForgeProvider } from '@kanbai/core';
import { normalizeHost } from './auth/host.js';
import { createTokenProvider, type TokenProvider } from './auth/token.js';
import { createGitHubClient } from './github/client.js';
import type { FetchLike } from './forge-http.js';
import { createGitLabClient } from './gitlab/client.js';

export interface ForgeProviderOptions {
  /** Default: a new `createTokenProvider()` (`KANBAI_TOKEN_<HOST>`, else `gh` / `glab`). */
  readonly tokenProvider?: TokenProvider;
  /** Default: the global `fetch`. */
  readonly fetch?: FetchLike;
}

/**
 * The `ForgeProvider` of the real forges: one GitHub or GitLab client per forge kind and host,
 * created on first use and kept for the life of the provider, so their caches (milestones, user
 * ids) are shared. Tokens are read through the token provider before every request.
 */
export function createForgeProvider(options: ForgeProviderOptions = {}): ForgeProvider {
  const tokens = options.tokenProvider ?? createTokenProvider();
  const clients = new Map<string, ForgeClient>();

  return (forge: ForgeKind, rawHost: string): ForgeClient => {
    const host = normalizeHost(rawHost);
    const key = `${forge} ${host}`;
    let client = clients.get(key);
    if (client === undefined) {
      const getToken = (): Promise<string> => tokens.getToken(forge, host);
      const fetch = options.fetch === undefined ? {} : { fetch: options.fetch };
      client =
        forge === 'github'
          ? createGitHubClient({ host, token: getToken, ...fetch })
          : createGitLabClient({ host, token: getToken, ...fetch });
      clients.set(key, client);
    }
    return client;
  };
}

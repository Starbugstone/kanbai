import { invalidHostMessage, isForgeHost, type ForgeKind } from '@kanbai/core';

/** API base URLs of a forge host. */
export interface ForgeEndpoints {
  /** REST API base, without a trailing slash. */
  restBaseUrl: string;
  /** GraphQL endpoint. */
  graphqlUrl: string;
}

/**
 * Normalizes a host as typed by a user or read from a URL: trimmed, lower-cased, without a
 * trailing slash. A port is kept (`gitlab.example.com:8443`).
 */
export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/\/+$/, '');
}

/** Resolves the API base URLs for a forge host, public or self-hosted. */
export function resolveHost(forge: ForgeKind, host: string): ForgeEndpoints {
  const normalized = normalizeHost(host);
  if (normalized === '') {
    throw new Error('The forge host is empty.');
  }
  // A host with user info or a path would send the token to another origin.
  if (!isForgeHost(normalized)) {
    throw new Error(invalidHostMessage(normalized));
  }
  if (forge === 'gitlab') {
    return {
      restBaseUrl: `https://${normalized}/api/v4`,
      graphqlUrl: `https://${normalized}/api/graphql`,
    };
  }
  if (normalized === 'github.com') {
    return {
      restBaseUrl: 'https://api.github.com',
      graphqlUrl: 'https://api.github.com/graphql',
    };
  }
  // GitHub Enterprise Server.
  return {
    restBaseUrl: `https://${normalized}/api/v3`,
    graphqlUrl: `https://${normalized}/api/graphql`,
  };
}

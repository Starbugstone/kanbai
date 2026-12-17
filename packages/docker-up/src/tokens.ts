import type { ForgeKind, UserConfig } from '@kanbai/core';
import { ForgeAuthError, normalizeHost, tokenEnvVarName, type TokenProvider } from '@kanbai/forges';

export interface ForgeTokens {
  readonly variables: ReadonlyMap<string, string>;
  readonly warnings: readonly string[];
}

const FIRST_START_HOST = 'github.com';

export async function collectForgeTokens(
  config: UserConfig,
  provider: TokenProvider,
): Promise<ForgeTokens> {
  const targets = new Map<string, { forge: ForgeKind; host: string; followed: boolean }>([
    [
      tokenEnvVarName(FIRST_START_HOST),
      { forge: 'github', host: FIRST_START_HOST, followed: false },
    ],
  ]);
  for (const { forge, host } of config.repos) {
    const name = tokenEnvVarName(host);
    const previous = targets.get(name);
    if (previous && normalizeHost(previous.host) !== normalizeHost(host)) {
      throw new Error(
        `${previous.host} and ${host} both use ${name}. Docker cannot give them separate tokens.`,
      );
    }
    if (!previous?.followed) targets.set(name, { forge, host, followed: true });
  }

  const variables = new Map<string, string>();
  const warnings: string[] = [];
  for (const [name, { forge, host, followed }] of targets) {
    try {
      variables.set(name, await provider.getToken(forge, host));
    } catch (error) {
      if (!(error instanceof ForgeAuthError)) throw error;
      if (followed) warnings.push(error.message);
    }
  }
  return { variables, warnings };
}

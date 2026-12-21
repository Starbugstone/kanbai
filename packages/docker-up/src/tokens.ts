import type { ForgeKind, UserConfig } from '@kanbai/core';
import { TokenError, normalizeHost, tokenEnvVarName, type TokenProvider } from '@kanbai/forges';

export interface ForgeTokens {
  readonly variables: ReadonlyMap<string, string>;
  readonly warnings: readonly string[];
}

const FIRST_START_HOST = 'github.com';
const TOKEN_VARIABLE = /^KANBAI_TOKEN_[A-Z0-9_]+$/;

/**
 * The tokens of github.com and of each followed host, then every other `KANBAI_TOKEN_<HOST>` set in
 * `env`: a host that no repository follows yet can be followed from the container.
 */
export async function collectForgeTokens(
  config: UserConfig,
  provider: TokenProvider,
  env: Readonly<Record<string, string | undefined>>,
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
      if (!(error instanceof TokenError)) throw error;
      if (followed) warnings.push(error.message);
    }
  }
  for (const [name, value] of Object.entries(env)) {
    const token = value?.trim();
    if (TOKEN_VARIABLE.test(name) && token && !variables.has(name)) variables.set(name, token);
  }
  return { variables, warnings };
}

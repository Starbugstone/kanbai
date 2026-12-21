import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readUserConfig } from '@kanbai/core';
import type { TokenProvider } from '@kanbai/forges';
import { resolveConfigMount } from './config-dir.js';
import { portFromEnv, resolvePublicUrl, type AddressSources } from './public-url.js';
import { collectForgeTokens, type ForgeTokens } from './tokens.js';

export interface DockerUpOptions {
  readonly composeFile: string;
  readonly stateDir: string;
}

export interface DockerUpRuntime extends AddressSources {
  readonly homeDir: string;
  readonly tokenProvider: TokenProvider;
  readonly docker: (
    args: readonly string[],
    env: Record<string, string | undefined>,
  ) => Promise<number>;
  readonly log: (line: string) => void;
  readonly warn: (line: string) => void;
}

export async function dockerUp(
  options: DockerUpOptions,
  runtime: DockerUpRuntime,
): Promise<number> {
  const { env } = runtime;
  const kanbaiPort = portFromEnv(env, 'KANBAI_PORT', 4242);
  const pokerPort = portFromEnv(env, 'POKER_PORT', 4343);
  const config = resolveConfigMount({ env, platform: runtime.platform, homeDir: runtime.homeDir });
  const publicUrl = await resolvePublicUrl(runtime, pokerPort);

  const realForge = (env.KANBAI_FORGE?.trim() || 'real') === 'real';
  const tokens: ForgeTokens = realForge
    ? await collectForgeTokens(await readUserConfig(config.file), runtime.tokenProvider, env)
    : { variables: new Map(), warnings: [] };
  for (const warning of tokens.warnings) runtime.warn(`warning: ${warning}`);

  await mkdir(config.directory, { recursive: true });
  await mkdir(options.stateDir, { recursive: true });
  const tokenFile = path.join(options.stateDir, 'compose.tokens.yaml');
  // JSON is YAML.
  const override = { services: { kanbai: { environment: [...tokens.variables.keys()] } } };
  await writeFile(tokenFile, `${JSON.stringify(override, null, 2)}\n`);

  const status = await runtime.docker(
    ['compose', '-f', options.composeFile, '-f', tokenFile, 'up', '-d', '--build'],
    {
      ...env,
      ...Object.fromEntries(tokens.variables),
      KANBAI_CONFIG_DIR: config.directory,
      KANBAI_POKER_URL: `http://localhost:${String(pokerPort)}`,
      POKER_HOST_KEY: randomBytes(32).toString('base64url'),
      POKER_PUBLIC_URL: publicUrl,
    },
  );
  if (status !== 0) return status;

  runtime.log('');
  runtime.log(`KanbAI:            http://localhost:${String(kanbaiPort)}`);
  runtime.log(`Scrum poker (LAN): ${publicUrl}`);
  runtime.log(`Configuration:     ${config.directory}`);
  runtime.log('Open Scrum poker from KanbAI and copy the team invitation there.');
  return 0;
}

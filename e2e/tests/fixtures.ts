import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { test as base, expect, type Page } from '@playwright/test';
import type { FakeForgeSeed, ForgeKind } from '@kanbai/core';
import { BACKLOG_SEED, HOST, REPO } from './seeds.js';

/** The CLI built by `pnpm build`, with the web app in `dist/web`. */
const BIN = fileURLToPath(new URL('../../packages/cli/dist/bin.js', import.meta.url));
const POKER_MAIN = fileURLToPath(
  new URL('../../packages/poker-server/dist/main.js', import.meta.url),
);
const START_TIMEOUT_MS = 20_000;

/** A running `kanbai serve` on the fake forge of one test. */
export interface Kanbai {
  readonly url: string;
  readonly pokerUrl: string | null;
  /** Changes the labels of an issue of `REPO` as `user`, through the test-only fake route. */
  editLabels(
    issue: number,
    user: string,
    labels: { readonly add?: readonly string[]; readonly remove?: readonly string[] },
  ): Promise<void>;
}

/** A followed repository on another forge or host than the seed's. */
export interface FollowedRepo {
  readonly forge: ForgeKind;
  readonly host: string;
  readonly path: string;
}

interface Options {
  /** Seed of the fake forge. Default `BACKLOG_SEED`. */
  readonly seed: FakeForgeSeed;
  /** Repositories in the configuration file, on the seed's host. Default: `REPO`. */
  readonly followed: readonly string[];
  /**
   * More repositories in the configuration file, on other hosts: the fake forge of another host
   * is empty. Default: none.
   */
  readonly followedElsewhere: readonly FollowedRepo[];
  /** Forge kind of the followed repositories, on the seed's host. Default `github`. */
  readonly forge: ForgeKind;
  readonly poker: boolean;
}

export const test = base.extend<Options & { kanbai: Kanbai }>({
  seed: [BACKLOG_SEED, { option: true }],
  followed: [[REPO], { option: true }],
  followedElsewhere: [[], { option: true }],
  forge: ['github', { option: true }],
  poker: [false, { option: true }],

  kanbai: async ({ seed, followed, followedElsewhere, forge, poker }, use, testInfo) => {
    const host = seed.host ?? HOST;
    const seedFile = testInfo.outputPath('seed.json');
    const configFile = testInfo.outputPath('config.json');
    await writeFile(seedFile, JSON.stringify(seed));
    await writeFile(
      configFile,
      JSON.stringify({
        version: 1,
        repos: [...followed.map((path) => ({ forge, host, path })), ...followedElsewhere],
      }),
    );
    const hostKey = randomBytes(32).toString('hex');
    const pokerUrl = poker ? `http://127.0.0.1:${String(await freePort())}` : null;

    const started: Started[] = [];
    try {
      const serve = launch('kanbai serve', [BIN, 'serve', '--no-open', '--port', '0'], {
        TZ: 'UTC',
        KANBAI_FORGE: 'fake',
        KANBAI_FAKE_SEED: seedFile,
        KANBAI_CONFIG: configFile,
        KANBAI_POKER_URL: pokerUrl ?? '',
        POKER_HOST_KEY: pokerUrl === null ? '' : hostKey,
      });
      started.push(serve);
      const url = await printed(serve, /http:\/\/127\.0\.0\.1:\d+/);
      if (pokerUrl !== null) {
        const room = launch('poker room', [POKER_MAIN], {
          KANBAI_URL: url,
          POKER_PORT: new URL(pokerUrl).port,
          POKER_BIND: '127.0.0.1',
          POKER_HOST_KEY: hostKey,
          POKER_PUBLIC_URL: pokerUrl,
        });
        started.push(room);
        await printed(room, /Scrum poker on port \d+/);
      }
      await use({
        url,
        pokerUrl,
        async editLabels(issue, user, labels) {
          const response = await fetch(
            `${url}/api/fake/tasks/${host}/${REPO}/${String(issue)}/labels`,
            {
              method: 'POST',
              headers: { origin: url, 'content-type': 'application/json' },
              body: JSON.stringify({ user, ...labels }),
            },
          );
          expect(response.status, await response.text()).toBe(200);
        },
      });
    } finally {
      for (const { child } of started) child.kill();
      if (testInfo.status !== testInfo.expectedStatus) {
        for (const { name, output } of started) {
          await testInfo.attach(`${name} output`, { body: output.join('') });
        }
      }
    }
  },

  baseURL: async ({ kanbai }, use) => {
    await use(kanbai.url);
  },
  timezoneId: 'UTC',
});

export { expect };

interface Started {
  readonly name: string;
  readonly child: ChildProcess;
  readonly output: string[];
}

function launch(name: string, args: readonly string[], env: Record<string, string>): Started {
  const child = spawn(process.execPath, args, {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const output: string[] = [];
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (chunk: Buffer) => output.push(chunk.toString()));
  }
  return { name, child, output };
}

function printed({ name, child, output }: Started, pattern: RegExp): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${name} did not start:\n${output.join('')}`));
    }, START_TIMEOUT_MS);
    const check = () => {
      const match = pattern.exec(output.join(''));
      if (match === null) return;
      clearTimeout(timer);
      child.stdout?.off('data', check);
      resolve(match[0]);
    };
    child.stdout?.on('data', check);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`${name} exited with ${String(code)}:\n${output.join('')}`));
    });
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (typeof address !== 'object' || address === null) {
        server.close(() => reject(new Error('The port finder listened without a TCP address.')));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

/** The backlog row of an issue of `REPO`. */
export function backlogRow(page: Page, issue: number) {
  return page.locator(`[data-testid="backlog-row"][data-ref="${REPO}#${String(issue)}"]`);
}

/** Opens the task screen of an issue of `REPO`. */
export async function openTask(page: Page, issue: number): Promise<void> {
  await page.goto(`/tasks/${REPO}${encodeURIComponent('#')}${String(issue)}`);
  await expect(page.getByTestId('task-title')).toBeVisible();
}

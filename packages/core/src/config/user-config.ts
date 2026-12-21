import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { isForgeHost } from '../domain/host.js';
import { FORGE_KINDS, type RepoRef } from '../domain/types.js';
import { TEAM_KEY_PATTERN } from './repo-rules.js';

/*
 * The user configuration: the only local state of KanbAI, the list of followed repositories and
 * the team of the user.
 *
 * ```json
 * { "version": 1, "team": "api", "repos": [{ "forge": "github", "host": "github.com", "path": "acme/api", "name": "API" }] }
 * ```
 *
 * `name` is optional: what the screens show instead of `host/path`. `team` is optional: the team
 * whose tasks and sprints the user works on, in repositories shared by several teams.
 */

const repoEntrySchema = z.strictObject({
  forge: z.enum(FORGE_KINDS),
  host: z.string().trim().refine(isForgeHost, {
    error: 'expected a host name with an optional port (gitlab.example.com:8443)',
  }),
  path: z.string().trim().min(1),
  name: z.string().trim().min(1).optional(),
});

/** A team key as the configuration accepts it. */
const teamKeySchema = z.string().regex(TEAM_KEY_PATTERN, {
  error: 'expected a lowercase kebab-case team key (a-z, 0-9 and single hyphens)',
});

const userConfigSchema = z.strictObject({
  version: z.literal(1),
  team: teamKeySchema.optional(),
  repos: z.array(repoEntrySchema),
});

/** Content of the user configuration file. */
export interface UserConfig {
  readonly version: 1;
  readonly repos: readonly RepoRef[];
  /** Display names of repositories, by `repoNameKey`. Kept on the repository entries in the file. */
  readonly names?: Readonly<Record<string, string>>;
  /**
   * Team of the user (a team key of the `teams` of a `.kanbai.yaml`, or one found in the sprint
   * milestones of repositories without `teams`), absent when the user has none.
   */
  readonly team?: string;
}

/** The team of the user, null when they have none. */
export function userTeam(config: UserConfig): string | null {
  return config.team ?? null;
}

/** Key of `UserConfig.names`: `host/path`, lowercased (hosts and paths are case-insensitive). */
export function repoNameKey(repo: Pick<RepoRef, 'host' | 'path'>): string {
  return `${repo.host}/${repo.path}`.toLowerCase();
}

/** The display name of `repo`, null when it has none. */
export function repoName(config: UserConfig, repo: Pick<RepoRef, 'host' | 'path'>): string | null {
  return config.names?.[repoNameKey(repo)] ?? null;
}

/** Configuration used when the file does not exist yet: no followed repository. */
export function emptyUserConfig(): UserConfig {
  return { version: 1, repos: [] };
}

/** The configuration file cannot be read: invalid JSON, invalid content, or a file system error. */
export class UserConfigError extends Error {
  override readonly name: string = 'UserConfigError';
  /** Absolute path of the configuration file. */
  readonly filePath: string;

  constructor(message: string, filePath: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.filePath = filePath;
  }
}

/** What `resolveUserConfigPath` reads from the process. Every field defaults to the real one. */
export interface UserConfigPathContext {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly homeDir?: string;
}

/**
 * Path of the configuration file: `KANBAI_CONFIG` when set; on Windows
 * `%APPDATA%\kanbai\config.json`; elsewhere `$XDG_CONFIG_HOME/kanbai/config.json`, else
 * `~/.config/kanbai/config.json`. A relative `XDG_CONFIG_HOME` is ignored, as the XDG
 * specification requires.
 */
export function resolveUserConfigPath(context: UserConfigPathContext = {}): string {
  const env = context.env ?? process.env;
  const platform = context.platform ?? process.platform;
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const home = context.homeDir ?? homedir();

  const override = env.KANBAI_CONFIG?.trim();
  if (override) {
    return pathApi.resolve(override);
  }
  if (platform === 'win32') {
    const appData = env.APPDATA?.trim() || pathApi.join(home, 'AppData', 'Roaming');
    return pathApi.join(appData, 'kanbai', 'config.json');
  }
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const configHome = xdg && pathApi.isAbsolute(xdg) ? xdg : pathApi.join(home, '.config');
  return pathApi.join(configHome, 'kanbai', 'config.json');
}

/**
 * Reads the configuration file. A missing file is an empty configuration. Throws
 * `UserConfigError`, whose message names the file, when it is not valid JSON or not a valid
 * configuration.
 */
export async function readUserConfig(filePath: string): Promise<UserConfig> {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      return emptyUserConfig();
    }
    throw new UserConfigError(
      `Cannot read the KanbAI configuration file ${filePath}: ${errorMessage(error)}`,
      filePath,
      error,
    );
  }

  let data: unknown;
  try {
    data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (error) {
    throw new UserConfigError(
      `The KanbAI configuration file ${filePath} is not valid JSON: ${errorMessage(error)}. Fix or delete it.`,
      filePath,
      error,
    );
  }

  const result = userConfigSchema.safeParse(data);
  if (!result.success) {
    const problems = result.error.issues
      .map(
        (issue) => `${issue.path.length === 0 ? '(root)' : issue.path.join('.')}: ${issue.message}`,
      )
      .join('; ');
    throw new UserConfigError(
      `The KanbAI configuration file ${filePath} is invalid: ${problems}. Fix or delete it.`,
      filePath,
    );
  }
  const names: Record<string, string> = {};
  const repos = result.data.repos.map(({ name, ...repo }) => {
    if (name !== undefined) names[repoNameKey(repo)] = name;
    return repo;
  });
  const { team } = result.data;
  return {
    version: 1,
    repos,
    ...(Object.keys(names).length === 0 ? {} : { names }),
    ...(team === undefined ? {} : { team }),
  };
}

/**
 * Writes the configuration file atomically: the content goes to a temporary file next to it,
 * which is then renamed over the file, so a reader never sees a partial file. Creates the
 * directory when it is missing.
 */
export async function writeUserConfig(filePath: string, config: UserConfig): Promise<void> {
  const file = {
    version: config.version,
    ...(config.team === undefined ? {} : { team: config.team }),
    repos: config.repos.map((repo) => {
      const name = repoName(config, repo);
      return name === null ? repo : { ...repo, name };
    }),
  };
  const content = `${JSON.stringify(userConfigSchema.parse(file), null, 2)}\n`;
  const directory = path.dirname(filePath);
  const tempPath = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(tempPath, content, { encoding: 'utf8', flag: 'wx' });
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true });
    throw new UserConfigError(
      `Cannot write the KanbAI configuration file ${filePath}: ${errorMessage(error)}`,
      filePath,
      error,
    );
  }
}

/** Where the services read and write the user configuration. */
export interface UserConfigStore {
  read(): Promise<UserConfig>;
  write(config: UserConfig): Promise<void>;
  /**
   * Runs `task` (a read-modify-write of the configuration) while no other process runs one on
   * the same configuration. Absent from stores that live in one process (tests, the dev seed).
   */
  exclusive?<T>(task: () => Promise<T>): Promise<T>;
}

/**
 * A store backed by the configuration file at `filePath` (see `resolveUserConfigPath`). Its
 * `exclusive` holds the lock file `<filePath>.lock`, so that CLI commands and the local server
 * running at the same time never overwrite each other's changes.
 */
export function createFileUserConfigStore(
  filePath: string,
  options: ConfigLockOptions = {},
): UserConfigStore {
  const lock = {
    staleMs: LOCK_STALE_MS,
    timeoutMs: options.lockTimeoutMs ?? LOCK_TIMEOUT_MS,
  };
  return {
    read: () => readUserConfig(filePath),
    write: (config) => writeUserConfig(filePath, config),
    exclusive: (task) => withConfigLock(filePath, lock, task),
  };
}

/** Delays of the lock of the file store. The defaults suit every caller but tests. */
export interface ConfigLockOptions {
  /** How long an update waits for the lock before it fails. Default 15 s. */
  readonly lockTimeoutMs?: number;
}

interface LockDelays {
  readonly staleMs: number;
  readonly timeoutMs: number;
}

/** Age after which a lock is removed as left by a stopped process. */
const LOCK_STALE_MS = 10_000;
const LOCK_TIMEOUT_MS = 15_000;

/**
 * Runs `task` while holding `<filePath>.lock`, created exclusively (`wx`) with the pid of the
 * process. A lock whose process no longer runs, or older than `staleMs` (an update holds it for
 * milliseconds), is removed. Throws `UserConfigError` when the lock cannot be taken in
 * `timeoutMs`.
 */
async function withConfigLock<T>(
  filePath: string,
  delays: LockDelays,
  task: () => Promise<T>,
): Promise<T> {
  const lockPath = `${filePath}.lock`;
  const token = `${process.pid} ${randomBytes(6).toString('hex')}`;
  await acquireLock(filePath, lockPath, token, delays);
  try {
    return await task();
  } finally {
    await releaseLock(lockPath, token);
  }
}

async function acquireLock(
  filePath: string,
  lockPath: string,
  token: string,
  delays: LockDelays,
): Promise<void> {
  const deadline = Date.now() + delays.timeoutMs;
  for (;;) {
    try {
      await mkdir(path.dirname(lockPath), { recursive: true });
      await writeFile(lockPath, token, { encoding: 'utf8', flag: 'wx' });
      return;
    } catch (error) {
      if (!isErrnoException(error) || error.code !== 'EEXIST') {
        throw new UserConfigError(
          `Cannot lock the KanbAI configuration file ${filePath}: ${errorMessage(error)}`,
          filePath,
          error,
        );
      }
    }
    if (await isStaleLock(lockPath, delays.staleMs)) {
      await rm(lockPath, { force: true });
      continue;
    }
    if (Date.now() > deadline) {
      throw new UserConfigError(
        `The KanbAI configuration file ${filePath} is locked by another KanbAI process. Delete ${lockPath} if no KanbAI command is running.`,
        filePath,
      );
    }
    await delay(5 + Math.random() * 20);
  }
}

/** Whether the lock at `lockPath` was left by a stopped process. False when it is gone already. */
async function isStaleLock(lockPath: string, staleMs: number): Promise<boolean> {
  let content: string;
  let modified: number;
  try {
    [content, modified] = await Promise.all([
      readFile(lockPath, 'utf8'),
      stat(lockPath).then((stats) => stats.mtimeMs),
    ]);
  } catch {
    // Released meanwhile (or not readable yet): the next attempt tells.
    return false;
  }
  if (Date.now() - modified > staleMs) return true;
  const pid = Number(content.split(' ')[0]);
  // An empty file is a lock being written: its creator runs.
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // EPERM: the process runs under another user.
    return isErrnoException(error) && error.code === 'ESRCH';
  }
}

/** Removes the lock when it is still the one this update took. */
async function releaseLock(lockPath: string, token: string): Promise<void> {
  try {
    if ((await readFile(lockPath, 'utf8')) === token) {
      await rm(lockPath, { force: true });
    }
  } catch {
    // Already removed as stale: nothing to release.
  }
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

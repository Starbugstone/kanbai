#!/usr/bin/env node
// Launch, check, drive and stop a disposable `kanbai serve` on the fake forge, keeping evidence.
// With `launch --poker`, a scrum poker room runs next to it, writing estimates through it.
// With `launch --docker`, both run in the Docker stack of compose.yaml instead, on the fake forge.
// Usage: see ../SKILL.md. Every subcommand except `launch` needs --run <id> (or KANBAI_VERIFY_RUN).

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const BIN = join(REPO_ROOT, 'packages/cli/dist/bin.js');
const WEB_INDEX = join(REPO_ROOT, 'packages/cli/dist/web/index.html');
const BASIC_SEED = join(REPO_ROOT, 'packages/core/test/fixtures/basic-seed.json');
const E2E_SEEDS = join(REPO_ROOT, 'e2e/tests/seeds.ts');
const SOURCE_DIRS = ['core', 'forges', 'server', 'web', 'cli'].map((name) =>
  join(REPO_ROOT, 'packages', name, 'src'),
);
const POKER_MAIN = join(REPO_ROOT, 'packages/poker-server/dist/main.js');
const POKER_WEB_INDEX = join(REPO_ROOT, 'packages/poker-web/dist/index.html');
const POKER_SERVER_SRC = join(REPO_ROOT, 'packages/poker-server/src');
const POKER_WEB_SRC = join(REPO_ROOT, 'packages/poker-web/src');
const COMPOSE_FILE = join(REPO_ROOT, 'compose.yaml');
const DOCKER_TIMEOUT_MS = 15 * 60_000;
const ROOT = resolve(process.env.KANBAI_VERIFY_ROOT ?? join(tmpdir(), 'kanbai-verify'));
const START_TIMEOUT_MS = 20_000;

const [command, ...rest] = process.argv.slice(2);
const commands = { launch, doctor, journey, cli, cleanup, list };
if (command === undefined || !(command in commands)) {
  console.error(`usage: verify-kanbai.js <${Object.keys(commands).join('|')}> [options]`);
  process.exit(2);
}
process.exitCode = await commands[command](rest);

function option(args, name) {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (value === undefined) fail(`${name} needs a value`);
  args.splice(index, 2);
  return value;
}

function optionList(args, name) {
  const values = [];
  for (let value = option(args, name); value !== undefined; value = option(args, name)) {
    values.push(...value.split(',').filter(Boolean));
  }
  return values;
}

function fail(message) {
  console.error(`verify-kanbai: ${message}`);
  process.exit(2);
}

function paths(run) {
  return {
    run: join(ROOT, 'runs', run),
    evidence: join(ROOT, 'evidence', run),
    state: join(ROOT, 'runs', run, 'state.json'),
  };
}

/** A run id names one folder under runs/ and evidence/: `.` and `..` would name their parents. */
function checkRunId(run) {
  if (!/^[\w.-]+$/.test(run) || /^\.+$/.test(run)) fail(`invalid run id ${run}`);
  return run;
}

function runId(args) {
  const run = option(args, '--run') ?? process.env.KANBAI_VERIFY_RUN;
  if (run === undefined) fail('pass --run <id> (printed by launch) or set KANBAI_VERIFY_RUN');
  return checkRunId(run);
}

function readState(run) {
  const file = paths(run).state;
  if (!existsSync(file)) fail(`no running instance for run ${run} (${file} is missing)`);
  return JSON.parse(readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function nextIndex(dir, prefix) {
  return readdirSync(dir).filter((name) => name.startsWith(prefix)).length + 1;
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function git(...args) {
  const result = spawnSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

function stop(pid, signal) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F']);
  } else {
    process.kill(-pid, signal);
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function loadSeed(spec) {
  if (spec === undefined || spec === 'basic') {
    return { name: 'basic', seed: JSON.parse(readFileSync(BASIC_SEED, 'utf8')) };
  }
  if (spec.startsWith('e2e:')) {
    const name = spec.slice(4);
    const module = await import(pathToFileURL(E2E_SEEDS).href);
    const seed = module[name];
    if (seed === undefined || typeof seed !== 'object') {
      const names = Object.keys(module).filter((key) => key.endsWith('_SEED'));
      fail(`unknown e2e seed ${name}; known: ${names.join(', ')}`);
    }
    return { name: spec, seed };
  }
  return { name: resolve(spec), seed: JSON.parse(readFileSync(resolve(spec), 'utf8')) };
}

function newestSourceChange(dirs = SOURCE_DIRS) {
  let newest = { file: null, mtimeMs: 0 };
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (!entry.name.includes('.test.')) {
        const { mtimeMs } = statSync(file);
        if (mtimeMs > newest.mtimeMs) newest = { file, mtimeMs };
      }
    }
  };
  dirs.forEach(walk);
  return newest;
}

async function getJson(url, path, headers = {}) {
  const response = await fetch(`${url}${path}`, { headers });
  return { status: response.status, body: await response.text() };
}

/** A port free right now on the loopback, so `kanbai serve` can link the room before it starts. */
function freePort() {
  return new Promise((done, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

/** Waits until `log` matches `pattern`, the process dies, or the start timeout runs out. */
async function waitForLog(log, pid, pattern) {
  const started = Date.now();
  while (Date.now() - started < START_TIMEOUT_MS) {
    const match = pattern.exec(readFileSync(log, 'utf8'));
    if (match !== null) return match;
    if (!alive(pid)) return null;
    await new Promise((done) => setTimeout(done, 200));
  }
  return null;
}

function spawnDetached(args, env, log) {
  const out = openSync(log, 'a');
  const child = spawn(process.execPath, args, {
    env: { ...process.env, TZ: 'UTC', ...env },
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true,
  });
  child.unref();
  return child;
}

/** The first IPv4 address of this machine that is not the loopback: what a LAN player would type. */
function lanAddress() {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address;
    }
  }
  return null;
}

/** Runs `docker compose` on the run's project: compose.yaml, then the run's override. */
function compose(docker, args, log) {
  const result = spawnSync(
    'docker',
    [
      'compose',
      '--project-name',
      docker.project,
      '--env-file',
      docker.envFile,
      '-f',
      COMPOSE_FILE,
      '-f',
      docker.override,
      ...args,
    ],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: DOCKER_TIMEOUT_MS,
      // Compose gives the shell priority over --env-file. Only use this run's settings.
      env: Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !/^(?:KANBAI_|POKER_)/.test(key)),
      ),
    },
  );
  if (log !== undefined) {
    writeFileSync(log, `$ docker compose ${args.join(' ')}\n${result.stdout}${result.stderr}\n`, {
      flag: 'a',
    });
  }
  return result;
}

/**
 * The Docker stack of compose.yaml on the fake forge, under names of its own: its own compose
 * project, containers and image tag, so the user's `kanbai` containers and `kanbai:local` image
 * are left alone. KanbAI publishes on the loopback, the poker room on every interface, as for
 * `docker-up.sh` (not used: it reads the real forge tokens).
 */
async function launchDocker({ run, dirs, seedFile, repoPaths, forge, host }) {
  if (spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status !== 0) {
    fail('`docker compose` is not available');
  }
  const configDir = join(dirs.run, 'config');
  const configFile = join(configDir, 'config.json');
  writeJson(configFile, { version: 1, repos: repoPaths.map((path) => ({ forge, host, path })) });
  const kanbaiPort = await freePort();
  const pokerPort = await freePort();
  const hostKey = randomBytes(32).toString('hex');
  const lanIp = lanAddress();
  const name = `kanbai-verify-${run.toLowerCase().replace(/[^a-z0-9_-]/g, '-')}`;
  const docker = {
    project: name,
    image: `${name}:latest`,
    containers: [`${name}-kanbai`, `${name}-poker`],
    envFile: join(dirs.run, 'docker.env'),
    override: join(dirs.run, 'compose.override.yaml'),
    log: join(dirs.run, 'docker.log'),
    lanIp,
  };
  const url = `http://127.0.0.1:${kanbaiPort}`;
  const pokerUrl = `http://127.0.0.1:${pokerPort}`;
  const env = {
    KANBAI_PORT: kanbaiPort,
    POKER_PORT: pokerPort,
    KANBAI_FORGE: 'fake',
    KANBAI_FAKE_SEED: '/seed/seed.json',
    KANBAI_CONFIG_DIR: configDir,
    KANBAI_POKER_URL: pokerUrl,
    POKER_HOST_KEY: hostKey,
    POKER_PUBLIC_URL: lanIp === null ? pokerUrl : `http://${lanIp}:${pokerPort}`,
  };
  writeFileSync(
    docker.envFile,
    Object.entries(env)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(''),
    { mode: 0o600 },
  );
  const service = (container) =>
    `    image: ${docker.image}\n    container_name: ${container}\n    restart: 'no'\n`;
  writeFileSync(
    docker.override,
    `services:\n  kanbai:\n${service(docker.containers[0])}    volumes:\n` +
      `      - ${JSON.stringify(`${seedFile}:/seed/seed.json:ro`)}\n` +
      `  poker:\n${service(docker.containers[1])}`,
  );

  const builtAt = Date.now();
  const up = compose(docker, ['up', '--detach', '--build', '--wait'], docker.log);
  if (up.status !== 0) {
    compose(docker, ['down', '--rmi', 'all', '--remove-orphans'], docker.log);
    console.error(readFileSync(docker.log, 'utf8').slice(-4000));
    rmSync(dirs.run, { recursive: true, force: true });
    fail('the Docker stack did not start (log above)');
  }
  return {
    pid: null,
    url,
    port: kanbaiPort,
    forge: 'fake',
    configFile,
    log: docker.log,
    poker: { pid: null, url: pokerUrl, log: docker.log },
    docker: { ...docker, ports: { kanbai: kanbaiPort, poker: pokerPort }, builtAt },
  };
}

async function launch(args) {
  const seedSpec = option(args, '--seed');
  const followed = optionList(args, '--follow');
  const withPoker = args.includes('--poker');
  if (withPoker) args.splice(args.indexOf('--poker'), 1);
  const withDocker = args.includes('--docker');
  if (withDocker) args.splice(args.indexOf('--docker'), 1);
  if (withPoker && withDocker) fail('--docker already runs the poker room: drop --poker');
  const run = checkRunId(
    option(args, '--run') ??
      `${new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}-${randomBytes(2).toString('hex')}`,
  );
  if (args.length > 0) fail(`unknown arguments: ${args.join(' ')}`);
  if (!withDocker && (!existsSync(BIN) || !existsSync(WEB_INDEX))) {
    fail('the build is missing: run `pnpm build` at the repository root first');
  }
  if (withPoker && (!existsSync(POKER_MAIN) || !existsSync(POKER_WEB_INDEX))) {
    fail('the poker build is missing: run `pnpm build` at the repository root first');
  }
  const dirs = paths(run);
  if (existsSync(dirs.state)) fail(`run ${run} already has an instance; pick another --run`);
  mkdirSync(dirs.run, { recursive: true });
  mkdirSync(dirs.evidence, { recursive: true });

  const { name: seedName, seed } = await loadSeed(seedSpec);
  const host = seed.host ?? 'github.com';
  const forge = seed.forge ?? 'github';
  const repoPaths =
    followed.length === 0
      ? seed.repos.map((repo) => repo.path)
      : followed.includes('none')
        ? []
        : followed;
  const seedFile = join(dirs.run, 'seed.json');
  writeJson(seedFile, seed);
  const common = {
    run,
    seed: seedName,
    host,
    followed: repoPaths,
    seedFile,
    evidence: dirs.evidence,
    commit: git('rev-parse', '--short', 'HEAD'),
    dirty: (git('status', '--porcelain') ?? '') !== '',
  };
  if (withDocker) {
    const docker = await launchDocker({ run, dirs, seedFile, repoPaths, forge, host });
    return saveLaunch(dirs, { ...common, ...docker, startedAt: new Date().toISOString() });
  }
  const configFile = join(dirs.run, 'config.json');
  writeJson(configFile, { version: 1, repos: repoPaths.map((path) => ({ forge, host, path })) });

  const hostKey = randomBytes(32).toString('hex');
  const pokerPort = withPoker ? await freePort() : null;
  const pokerUrl = pokerPort === null ? null : `http://127.0.0.1:${pokerPort}`;

  const log = join(dirs.run, 'serve.log');
  const child = spawnDetached(
    [BIN, 'serve', '--no-open', '--port', '0', '--json'],
    {
      KANBAI_FORGE: 'fake',
      KANBAI_FAKE_SEED: seedFile,
      KANBAI_CONFIG: configFile,
      KANBAI_POKER_URL: pokerUrl ?? '',
      POKER_HOST_KEY: withPoker ? hostKey : '',
    },
    log,
  );
  const served = await waitForLog(log, child.pid, /\{[^{}]*"url"[^{}]*\}/s);
  if (served === null) {
    if (alive(child.pid)) stop(child.pid, 'SIGTERM');
    console.error(readFileSync(log, 'utf8'));
    rmSync(dirs.run, { recursive: true, force: true });
    fail('kanbai serve did not print its URL');
  }
  const serveOutput = JSON.parse(served[0]);

  let poker = null;
  if (pokerUrl !== null) {
    const pokerLog = join(dirs.run, 'poker.log');
    const pokerChild = spawnDetached(
      [POKER_MAIN],
      {
        KANBAI_URL: serveOutput.url,
        POKER_PORT: String(pokerPort),
        POKER_BIND: '127.0.0.1',
        POKER_HOST_KEY: hostKey,
        POKER_PUBLIC_URL: pokerUrl,
      },
      pokerLog,
    );
    if ((await waitForLog(pokerLog, pokerChild.pid, /Scrum poker on port \d+/)) === null) {
      for (const pid of [pokerChild.pid, child.pid]) if (alive(pid)) stop(pid, 'SIGTERM');
      console.error(readFileSync(pokerLog, 'utf8'));
      rmSync(dirs.run, { recursive: true, force: true });
      fail('the poker room did not start');
    }
    poker = { pid: pokerChild.pid, url: pokerUrl, log: pokerLog };
  }

  return saveLaunch(dirs, {
    ...common,
    pid: child.pid,
    url: serveOutput.url,
    port: serveOutput.port,
    forge: serveOutput.forge,
    configFile,
    log,
    poker,
    startedAt: new Date().toISOString(),
  });
}

function saveLaunch(dirs, state) {
  writeJson(dirs.state, state);
  writeJson(join(dirs.evidence, 'launch.json'), state);
  console.log(JSON.stringify(state, null, 2));
  return 0;
}

async function doctor(args) {
  const run = runId(args);
  const state = readState(run);
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });

  if (state.docker) checkContainers(state.docker, check);
  else check('process alive', alive(state.pid), `pid ${state.pid}`);
  try {
    const health = await getJson(state.url, '/api/health');
    const mode = health.status === 200 ? JSON.parse(health.body).mode : undefined;
    check('api health in fake mode', mode === 'fake', `${health.status} ${health.body}`);
    const me = await getJson(state.url, '/api/me');
    const users = (JSON.parse(me.body).hosts ?? []).map(
      (entry) => entry.user?.login ?? `error:${entry.error?.code}`,
    );
    check(
      'current user',
      me.status === 200 &&
        (state.followed.length === 0 || users.every((login) => login === 'alice')),
      `${me.status} hosts=${JSON.stringify(users)}`,
    );
    const page = await fetch(`${state.url}/backlog`, { headers: { accept: 'text/html' } });
    const html = await page.text();
    check(
      'web app served',
      page.status === 200 && html.includes('<div id="app">'),
      `${page.status}`,
    );
  } catch (error) {
    check('reachable', false, String(error));
  }
  if (state.poker) await doctorPoker(state, check);
  if (state.docker) {
    await checkLan(state, check);
  } else {
    const built = statSync(BIN).mtimeMs;
    const newest = newestSourceChange();
    check(
      'build fresh',
      newest.mtimeMs <= built,
      newest.mtimeMs <= built
        ? `dist built ${new Date(built).toISOString()}`
        : `${newest.file} changed after the build: run pnpm build, then launch a new run`,
    );
  }
  const head = git('rev-parse', '--short', 'HEAD');
  check('same commit as launch', head === state.commit, `launch ${state.commit}, now ${head}`);

  const report = {
    run,
    url: state.url,
    ok: checks.every((item) => item.ok),
    checks,
    at: new Date().toISOString(),
  };
  writeJson(
    join(state.evidence, `doctor-${pad(nextIndex(state.evidence, 'doctor-'))}.json`),
    report,
  );
  for (const item of checks)
    console.log(`${item.ok ? 'ok  ' : 'FAIL'} ${item.name}: ${item.detail}`);
  console.log(report.ok ? `healthy: ${state.url}` : 'not healthy: do not drive this instance');
  return report.ok ? 0 : 1;
}

async function doctorPoker(state, check) {
  const { poker } = state;
  if (!state.docker) check('poker process alive', alive(poker.pid), `pid ${poker.pid}`);
  try {
    const health = await getJson(poker.url, '/api/health');
    check('poker api health', health.status === 200, `${health.status} ${health.body}`);
    // Never exchange a ticket here. A new session would sign out the browser under test.
    const launch = await fetch(state.url + '/api/poker/launch', {
      method: 'POST',
      headers: { origin: state.url },
      redirect: 'manual',
    });
    check(
      'local facilitator launch',
      launch.status === 303 &&
        launch.headers.get('location')?.startsWith(poker.url + '/#launch=') === true,
      String(launch.status),
    );
    const guest = await getJson(poker.url, '/api/host/session');
    check(
      'anonymous visitor has no host access',
      guest.status === 200 && JSON.parse(guest.body).host === false,
      String(guest.status),
    );
    const page = await fetch(`${poker.url}/`, { headers: { accept: 'text/html' } });
    const html = await page.text();
    check(
      'poker web app served',
      page.status === 200 && html.includes('<div id="app">'),
      `${page.status}`,
    );
    const kanbai = await getJson(state.url, '/api/health');
    const linked = kanbai.status === 200 ? JSON.parse(kanbai.body).pokerUrl : undefined;
    check('kanbai links the room', linked === poker.url, `pokerUrl=${String(linked)}`);
  } catch (error) {
    check('poker reachable', false, String(error));
  }
  if (state.docker) return;
  // The web app is built from its own sources and the server's protocol; the server from its own.
  const serverBuilt = statSync(POKER_MAIN).mtimeMs;
  const webBuilt = statSync(POKER_WEB_INDEX).mtimeMs;
  const stale = [
    { newest: newestSourceChange([POKER_SERVER_SRC]), built: Math.min(serverBuilt, webBuilt) },
    { newest: newestSourceChange([POKER_WEB_SRC]), built: webBuilt },
  ].find(({ newest, built }) => newest.mtimeMs > built);
  check(
    'poker build fresh',
    stale === undefined,
    stale === undefined
      ? `poker dist built ${new Date(Math.min(serverBuilt, webBuilt)).toISOString()}`
      : `${stale.newest.file} changed after the build: run pnpm build, then launch a new run`,
  );
}

/** Both containers of the run's stack are running, KanbAI's healthy; its image is fresh. */
function checkContainers(docker, check) {
  for (const container of docker.containers) {
    const inspect = spawnSync(
      'docker',
      [
        'inspect',
        '--format',
        '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}',
        container,
      ],
      { encoding: 'utf8' },
    );
    const status = inspect.status === 0 ? inspect.stdout.trim() : 'missing';
    const ok = status === 'running' || status === 'running healthy';
    check(`container ${container}`, ok, status);
  }
  // The image copied the checkout when the run was launched: a later change is not in it.
  const sources = [...SOURCE_DIRS, POKER_SERVER_SRC, POKER_WEB_SRC];
  const newest = newestSourceChange(sources);
  check(
    'image fresh',
    newest.mtimeMs <= docker.builtAt,
    newest.mtimeMs <= docker.builtAt
      ? `${docker.image} built from the checkout at ${new Date(docker.builtAt).toISOString()}`
      : `${newest.file} changed after the image was built: launch a new run`,
  );
}

/** From this machine's LAN address, the poker room answers and KanbAI does not. */
async function checkLan(state, check) {
  const { lanIp, ports } = state.docker;
  if (lanIp === null) {
    check('lan address', false, 'this machine has no IPv4 address other than the loopback');
    return;
  }
  const answer = (port) =>
    fetch(`http://${lanIp}:${port}/api/health`, { signal: AbortSignal.timeout(4000) }).then(
      (response) => String(response.status),
      (error) => `no answer (${error.cause?.code ?? error.name})`,
    );
  const poker = await answer(ports.poker);
  check(`lan: poker room on ${lanIp}:${ports.poker}`, poker === '200', poker);
  const kanbai = await answer(ports.kanbai);
  check(`lan: no kanbai on ${lanIp}:${ports.kanbai}`, kanbai.startsWith('no answer'), kanbai);
}

function playwright() {
  const require = createRequire(join(REPO_ROOT, 'e2e/package.json'));
  return require('@playwright/test');
}

async function journey(args) {
  const run = runId(args);
  const headed = args.includes('--headed');
  const file = args.find((arg) => !arg.startsWith('--'));
  if (file === undefined) fail('journey needs a journey file');
  const state = readState(run);
  const name = file.replace(/^.*\//, '').replace(/\.m?js$/, '');
  const out = join(
    state.evidence,
    `journey-${name}-${pad(nextIndex(state.evidence, `journey-${name}-`))}`,
  );
  mkdirSync(out, { recursive: true });

  const { chromium, expect } = playwright();
  const browser = await chromium.launch({ headless: !headed });
  const blockedExternal = [];
  const origins = [state.url, ...(state.poker ? [state.poker.url] : [])];
  const local = (url) =>
    origins.includes(new URL(url).origin) || url.startsWith('data:') || url.startsWith('blob:');
  const consoleErrors = [];
  const apiCalls = [];
  const pageNames = new Map();

  /** A page in a context of its own: its own cookies and storage, so its own poker player. */
  const openPage = async (name, baseURL) => {
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 1280, height: 860 },
      colorScheme: 'light',
      timezoneId: 'UTC',
    });
    await context.route(
      (url) => !local(url.href),
      (route) => {
        blockedExternal.push(route.request().url());
        return route.abort('blockedbyclient');
      },
    );
    return observe(await context.newPage(), name);
  };
  const observe = (opened, name) => {
    pageNames.set(opened, name);
    opened.on('console', (message) => {
      if (message.type() !== 'error') return;
      const source = message.location().url;
      if (source !== '' && !local(source)) return;
      consoleErrors.push(name === 'main' ? message.text() : `${name}: ${message.text()}`);
    });
    opened.on('pageerror', (error) =>
      consoleErrors.push(name === 'main' ? String(error) : `${name}: ${String(error)}`),
    );
    opened.on('response', (response) => {
      const url = new URL(response.url());
      if (url.pathname.startsWith('/api/')) {
        apiCalls.push({
          ...(name === 'main' ? {} : { page: name }),
          ...(url.origin === new URL(state.url).origin ? {} : { origin: url.origin }),
          method: response.request().method(),
          path: url.pathname + url.search,
          status: response.status(),
        });
      }
    });
    return opened;
  };
  const page = await openPage('main', state.url);

  const steps = [];
  const capture = async (label, { page: target = page } = {}) => {
    const name = pageNames.get(target) ?? 'page';
    const slug = (name === 'main' ? label : `${name}-${label}`).replace(/[^\w-]+/g, '-');
    const base = join(out, `${pad(steps.length + 1)}-${slug}`);
    await target.screenshot({ path: `${base}.png`, fullPage: true });
    writeFileSync(`${base}.aria.yml`, await target.locator('body').ariaSnapshot());
    steps.push({
      label,
      ...(name === 'main' ? {} : { page: name }),
      url: target.url().split('#')[0],
      screenshot: `${base}.png`,
      aria: `${base}.aria.yml`,
    });
  };
  const notes = [];
  const kit = {
    page,
    expect,
    url: state.url,
    state,
    poker: state.poker
      ? {
          url: state.poker.url,
          async openFacilitator(name) {
            await page.goto('/backlog');
            // The form's redirect happens before the new tab has a Page event.
            const [opened, launch] = await Promise.all([
              page.context().waitForEvent('page', { timeout: 15000 }),
              page
                .context()
                .waitForEvent('response', (r) => r.url() === state.url + '/api/poker/launch'),
              page.getByRole('button', { name: 'Scrum poker' }).click(),
            ]);
            apiCalls.push({
              method: launch.request().method(),
              path: '/api/poker/launch',
              status: launch.status(),
            });
            expect(launch.status()).toBe(303);
            const facilitator = observe(opened, name);
            await expect(
              facilitator.getByRole('heading', { name: 'Open the table' }),
            ).toBeVisible();
            return facilitator;
          },
          async invite(facilitator, player) {
            const [info] = await Promise.all([
              facilitator.waitForResponse((r) => r.url() === state.poker.url + '/api/host/info'),
              facilitator.getByRole('button', { name: 'Copy team link' }).click(),
            ]);
            const { teamUrl } = await info.json();
            // The Docker invitation points at the LAN. Keep browser traffic on loopback.
            const { hash } = new URL(teamUrl);
            if (!hash.startsWith('#invite=')) throw new Error('Missing team invitation');
            await player.goto('/' + hash);
            await expect(player).toHaveURL(state.poker.url + '/');
          },
        }
      : null,
    newPage: (name, { baseURL } = {}) => {
      if (!/^\w[\w-]*$/.test(name) || name === 'main' || [...pageNames.values()].includes(name)) {
        throw new Error(`newPage needs a new name of letters, digits and -, got ${name}`);
      }
      return openPage(name, baseURL ?? state.poker?.url ?? state.url);
    },
    step: capture,
    note: (key, value) => notes.push({ key, value }),
    unique: (text) => `${text} (${Date.now().toString(36)})`,
    readConfig: () => JSON.parse(readFileSync(state.configFile, 'utf8')),
  };

  let error = null;
  try {
    const module = await import(pathToFileURL(resolve(file)).href);
    await module.default(kit);
  } catch (caught) {
    error = caught;
    for (const opened of pageNames.keys()) {
      await capture('failure', { page: opened }).catch(() => {});
    }
  }
  await browser.close();

  const result = {
    journey: resolve(file),
    run,
    url: state.url,
    seed: state.seed,
    commit: state.commit,
    passed: error === null,
    error: error === null ? null : String(error?.stack ?? error),
    steps,
    notes,
    consoleErrors,
    failedApiCalls: apiCalls.filter((call) => call.status >= 400),
    blockedExternal: [...new Set(blockedExternal)],
    apiCalls,
    at: new Date().toISOString(),
  };
  // Playwright may include a navigation URL in an exception or console error.
  const redact = (text) => text.replace(/#(?:launch|invite)=[A-Za-z0-9._-]+/g, '#redacted');
  if (result.error) result.error = redact(result.error);
  result.consoleErrors = result.consoleErrors.map(redact);
  result.blockedExternal = result.blockedExternal.map(redact);
  writeJson(join(out, 'result.json'), result);
  console.log(`${result.passed ? 'PASSED' : 'FAILED'} ${name}: evidence in ${out}`);
  if (error !== null) console.error(result.error);
  if (consoleErrors.length > 0)
    console.log(`console errors: ${consoleErrors.length} (see result.json)`);
  return result.passed ? 0 : 1;
}

async function cli(args) {
  const run = runId(args);
  const separator = args.indexOf('--');
  const argv = separator === -1 ? args : args.slice(separator + 1);
  const state = readState(run);
  const result = spawnSync(process.execPath, [BIN, ...argv], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      TZ: 'UTC',
      KANBAI_FORGE: 'fake',
      KANBAI_FAKE_SEED: state.seedFile,
      KANBAI_CONFIG: state.configFile,
    },
  });
  const transcript = {
    argv: ['kanbai', ...argv],
    exitCode: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    seed: state.seed,
    at: new Date().toISOString(),
  };
  const file = join(state.evidence, `cli-${pad(nextIndex(state.evidence, 'cli-'))}.json`);
  writeJson(file, transcript);
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  console.error(`[exit ${result.status}] transcript: ${file}`);
  return result.status ?? 1;
}

async function cleanup(args) {
  const run = runId(args);
  const dirs = paths(run);
  if (!existsSync(dirs.state)) {
    console.log(`run ${run}: no instance left to stop`);
  } else {
    const state = readState(run);
    if (state.docker) {
      await cleanupDocker(state);
      rmSync(dirs.run, { recursive: true, force: true });
      const kept = existsSync(dirs.evidence) ? readdirSync(dirs.evidence) : [];
      console.log(`evidence kept in ${dirs.evidence}: ${kept.length} entries`);
      return 0;
    }
    const processes = [...(state.poker ? [state.poker] : []), state];
    for (const { pid, url } of processes) {
      if (alive(pid)) {
        stop(pid, 'SIGTERM');
        for (let i = 0; i < 50 && alive(pid); i++)
          await new Promise((done) => setTimeout(done, 100));
        if (alive(pid)) stop(pid, 'SIGKILL');
      }
      const stillAnswers = await fetch(`${url}/api/health`).then(
        () => true,
        () => false,
      );
      if (stillAnswers) fail(`${url} still answers after stopping pid ${pid}`);
      console.log(`stopped pid ${pid} (${url})`);
    }
  }
  rmSync(dirs.run, { recursive: true, force: true });
  const kept = existsSync(dirs.evidence) ? readdirSync(dirs.evidence) : [];
  console.log(`evidence kept in ${dirs.evidence}: ${kept.length} entries`);
  return 0;
}

async function cleanupDocker(state) {
  const { docker } = state;
  const down = compose(docker, ['down', '--rmi', 'all', '--remove-orphans'], docker.log);
  if (down.status !== 0) fail(`docker compose down failed:\n${down.stdout}${down.stderr}`);
  const left = spawnSync(
    'docker',
    ['ps', '--all', '--quiet', '--filter', `label=com.docker.compose.project=${docker.project}`],
    { encoding: 'utf8' },
  ).stdout.trim();
  if (left !== '') fail(`containers of ${docker.project} are left: ${left}`);
  if (spawnSync('docker', ['image', 'inspect', docker.image]).status === 0) {
    fail(`the image ${docker.image} is left`);
  }
  for (const url of [state.url, state.poker.url]) {
    const stillAnswers = await fetch(`${url}/api/health`).then(
      () => true,
      () => false,
    );
    if (stillAnswers) fail(`${url} still answers after docker compose down`);
  }
  console.log(`removed ${docker.containers.join(', ')} and the image ${docker.image}`);
}

function dockerState(docker) {
  const result = spawnSync(
    'docker',
    ['inspect', '--format', '{{.State.Status}}', docker.containers[0]],
    { encoding: 'utf8' },
  );
  return result.status === 0 ? result.stdout.trim() : 'missing';
}

async function list() {
  const runs = join(ROOT, 'runs');
  if (!existsSync(runs)) return 0;
  for (const run of readdirSync(runs)) {
    const file = paths(run).state;
    if (!existsSync(file)) continue;
    const state = JSON.parse(readFileSync(file, 'utf8'));
    if (state.docker) {
      console.log(
        `${run}\tdocker ${dockerState(state.docker)}\t${state.url}\t${state.seed}\tpoker ${state.poker.url}`,
      );
      continue;
    }
    const poker = state.poker
      ? `\tpoker ${alive(state.poker.pid) ? 'alive' : 'dead'} ${state.poker.url}`
      : '';
    console.log(
      `${run}\t${alive(state.pid) ? 'alive' : 'dead'}\t${state.url}\t${state.seed}${poker}`,
    );
  }
  return 0;
}

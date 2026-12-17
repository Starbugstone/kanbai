import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { processStatus, readIdentity, stopProcess } from './processes.js';

const PID = 4242;
const BOOT = 'boot-1';
const SERVE = '/usr/bin/node /repo/packages/cli/dist/bin.js serve --no-open --port 0 --json';

function fakeLinux({ processes = {}, onSignal = () => {}, onSleep = () => {} } = {}) {
  const table = new Map(Object.entries(processes).map(([pid, entry]) => [Number(pid), entry]));
  const signals = [];
  const system = {
    platform: 'linux',
    table,
    signals,
    exists: (pid) => table.has(pid),
    readFile(path) {
      if (path === '/proc/sys/kernel/random/boot_id') return `${BOOT}\n`;
      const [, pid, file] = /^\/proc\/(\d+)\/(stat|cmdline)$/.exec(path) ?? [];
      const entry = table.get(Number(pid));
      if (entry === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      if (entry.unreadable) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      if (file === 'cmdline') return `${entry.command.split(' ').join('\0')}\0`;
      return `${pid} (${entry.name ?? 'node'}) S 1 ${pid} ${pid} 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 1 0 ${entry.ticks} 1000 10`;
    },
    run: () => assert.fail('Linux reads /proc, not a command'),
    signalGroup(pid, signal) {
      signals.push([pid, signal]);
      onSignal(system, pid, signal);
    },
    sleep: async () => onSleep(system),
  };
  return system;
}

const ours = { ticks: 1000, command: SERVE };
const recorded = { startedAt: `${BOOT}:1000`, command: SERVE };

test('reads the start time after a command name holding spaces and parentheses', () => {
  const system = fakeLinux({ processes: { [PID]: { ...ours, name: 'node (x) y' } } });
  assert.deepEqual(readIdentity(PID, system), recorded);
});

test('stops the process the run started with SIGTERM', async () => {
  const system = fakeLinux({
    processes: { [PID]: ours },
    onSignal: (sys, pid) => sys.table.delete(pid),
  });
  assert.deepEqual(await stopProcess({ pid: PID, identity: recorded }, { system }), {
    state: 'stopped',
  });
  assert.deepEqual(system.signals, [[PID, 'SIGTERM']]);
});

test('sends SIGKILL when the same process outlives the wait', async () => {
  const system = fakeLinux({ processes: { [PID]: ours } });
  const result = await stopProcess({ pid: PID, identity: recorded }, { system, attempts: 3 });
  assert.deepEqual(result, { state: 'killed' });
  assert.deepEqual(system.signals, [
    [PID, 'SIGTERM'],
    [PID, 'SIGKILL'],
  ]);
});

test('signals nothing when another process has taken the pid', async () => {
  const system = fakeLinux({
    processes: { [PID]: { ticks: 99999, command: 'node client --token private' } },
  });
  const result = await stopProcess({ pid: PID, identity: recorded }, { system });
  assert.equal(result.state, 'replaced');
  assert.match(result.detail, /not signaled/);
  assert.doesNotMatch(result.detail, /private/);
  assert.deepEqual(system.signals, []);
});

test('signals nothing when the same command restarted under the same pid', async () => {
  const system = fakeLinux({ processes: { [PID]: { ...ours, ticks: 2000 } } });
  assert.equal((await stopProcess({ pid: PID, identity: recorded }, { system })).state, 'replaced');
  assert.deepEqual(system.signals, []);
});

test('does not escalate when the pid is reused during the wait', async () => {
  const system = fakeLinux({
    processes: { [PID]: ours },
    onSignal: (sys, pid) => sys.table.set(pid, { ticks: 5000, command: '/usr/bin/sshd' }),
  });
  const result = await stopProcess({ pid: PID, identity: recorded }, { system });
  assert.deepEqual(result, { state: 'stopped' });
  assert.deepEqual(system.signals, [[PID, 'SIGTERM']]);
});

test('signals nothing for a state written by an older version, without identity', async () => {
  const system = fakeLinux({ processes: { [PID]: ours } });
  const result = await stopProcess({ pid: PID }, { system });
  assert.equal(result.state, 'unverifiable');
  assert.match(result.detail, /older verify-kanbai.*not signaled/);
  assert.deepEqual(system.signals, []);
  assert.deepEqual(await stopProcess({ pid: PID + 1 }, { system }), { state: 'gone' });
});

test('signals nothing when the identity cannot be read', async () => {
  const system = fakeLinux({ processes: { [PID]: { ...ours, unreadable: true } } });
  const result = await stopProcess({ pid: PID, identity: recorded }, { system });
  assert.equal(result.state, 'unverifiable');
  assert.match(result.detail, /cannot be read; not signaled/);
  assert.deepEqual(system.signals, []);
});

test('does not send SIGKILL once the identity can no longer be read', async () => {
  const system = fakeLinux({
    processes: { [PID]: ours },
    onSignal: (sys, pid) => sys.table.set(pid, { ...ours, unreadable: true }),
  });
  const result = await stopProcess({ pid: PID, identity: recorded }, { system });
  assert.equal(result.state, 'unverifiable');
  assert.match(result.detail, /after SIGTERM.*not sent SIGKILL/);
  assert.deepEqual(system.signals, [[PID, 'SIGTERM']]);
});

test('never signals pid 0, 1, a negative pid or none', async () => {
  const system = fakeLinux({ processes: { 0: ours, 1: ours, [-PID]: ours } });
  for (const pid of [0, 1, -PID, null, undefined, '4242']) {
    assert.equal(
      (await stopProcess({ pid, identity: recorded }, { system })).state,
      'unverifiable',
    );
  }
  assert.deepEqual(system.signals, []);
});

function fakeCommand(platform, output) {
  const signals = [];
  return {
    platform,
    signals,
    exists: () => true,
    readFile: () => assert.fail('only Linux reads /proc'),
    run: (command, args) => output(command, args),
    signalGroup: (pid, signal) => signals.push([pid, signal]),
    sleep: async () => {},
  };
}

test('on Windows, stops the tree only while PowerShell reports the same creation time', async () => {
  let creation = '2026-12-17T09:00:00.0000000Z';
  const system = fakeCommand('win32', (command) => {
    assert.equal(command, 'powershell.exe');
    return { status: 0, stdout: `${creation}\r\nnode.exe bin.js serve\r\n` };
  });
  const identity = readIdentity(PID, system);
  assert.deepEqual(identity, { startedAt: creation, command: 'node.exe bin.js serve' });

  creation = '2026-12-18T07:00:00.0000000Z';
  assert.equal((await stopProcess({ pid: PID, identity }, { system })).state, 'replaced');
  assert.deepEqual(system.signals, []);

  const empty = fakeCommand('win32', () => ({ status: 0, stdout: '' }));
  assert.equal(
    (await stopProcess({ pid: PID, identity }, { system: empty })).state,
    'unverifiable',
  );
  assert.deepEqual(empty.signals, []);
});

test('on macOS, compares ps start time and command', async () => {
  const fields = { lstart: 'Thu Dec 17 09:00:00 2026', command: 'node bin.js serve' };
  const system = fakeCommand('darwin', (command, args) => {
    assert.equal(command, 'ps');
    return { status: 0, stdout: `${fields[args.at(-1).slice(0, -1)]}\n` };
  });
  const identity = readIdentity(PID, system);
  assert.deepEqual(identity, { startedAt: fields.lstart, command: fields.command });
  assert.equal(processStatus(PID, identity, system).state, 'running');
  fields.command = 'bash';
  assert.equal(processStatus(PID, identity, system).state, 'replaced');
});

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'verify-kanbai.js');

function closedPort() {
  return new Promise((done) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

async function cleanupForeignPid(identity) {
  const root = mkdtempSync(join(tmpdir(), 'kanbai-verify-test-'));
  const bystander = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], {
    detached: true,
    stdio: 'ignore',
  });
  try {
    const state = join(root, 'runs', 'old', 'state.json');
    mkdirSync(dirname(state), { recursive: true });
    const url = `http://127.0.0.1:${await closedPort()}`;
    writeFileSync(state, JSON.stringify({ pid: bystander.pid, url, ...identity }));
    const result = spawnSync(process.execPath, [SCRIPT, 'cleanup', '--run', 'old'], {
      encoding: 'utf8',
      env: { ...process.env, KANBAI_VERIFY_ROOT: root },
    });
    assert.equal(result.status, 0, result.stderr);
    await new Promise((done) => setTimeout(done, 300));
    assert.deepEqual([bystander.exitCode, bystander.signalCode], [null, null]);
    assert.equal(existsSync(state), false);
    return result.stdout;
  } finally {
    bystander.kill('SIGKILL');
    rmSync(root, { recursive: true, force: true });
  }
}

test('cleanup leaves a live pid alone when the state has no identity', async () => {
  assert.match(await cleanupForeignPid({}), /unverifiable, no identity recorded.*not signaled/);
});

test('cleanup leaves a live pid alone when its identity differs', async () => {
  const stdout = await cleanupForeignPid({ identity: { startedAt: 'never', command: 'kanbai' } });
  assert.match(stdout, /replaced, .*not signaled/);
});

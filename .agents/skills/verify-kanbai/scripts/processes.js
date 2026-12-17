// A PID alone can name another process once ours has exited (after a reboot, say), so each one is
// recorded with its start time and command line, and checked again before every signal.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export const nodeSystem = {
  platform: process.platform,
  exists(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error.code === 'EPERM';
    }
  },
  readFile: (path) => readFileSync(path, 'utf8'),
  run: (command, args) =>
    spawnSync(command, args, {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
      timeout: 15_000,
      windowsHide: true,
    }),
  signalGroup(pid, signal) {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
      return;
    }
    try {
      process.kill(-pid, signal);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  },
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
};

/** `kill(-pid)` with 0 or 1 would signal our own group or every process we may signal. */
function validPid(pid) {
  return Number.isSafeInteger(pid) && pid > 1;
}

export function readIdentity(pid, system = nodeSystem) {
  if (!validPid(pid)) return null;
  if (system.platform === 'linux') return linuxIdentity(pid, system);
  if (system.platform === 'win32') return windowsIdentity(pid, system);
  return psIdentity(pid, system);
}

/** Start time in clock ticks since boot, prefixed with the boot id: both reset on reboot. */
function linuxIdentity(pid, system) {
  try {
    const stat = system.readFile(`/proc/${pid}/stat`);
    // Fields after the command name, which may hold spaces and parentheses: starttime is field 22.
    const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    const command = system.readFile(`/proc/${pid}/cmdline`).split('\0').filter(Boolean).join(' ');
    const boot = system.readFile('/proc/sys/kernel/random/boot_id').trim();
    if (!ticks || command === '') return null;
    return { startedAt: `${boot}:${ticks}`, command };
  } catch {
    return null;
  }
}

function windowsIdentity(pid, system) {
  const script =
    `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; ` +
    `if ($p) { $p.CreationDate.ToUniversalTime().ToString('o'); $p.CommandLine }`;
  const result = system.run('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    script,
  ]);
  if (result.status !== 0) return null;
  const [startedAt, ...command] = result.stdout.trim().split(/\r?\n/);
  if (!startedAt || command.length === 0) return null;
  return { startedAt, command: command.join('\n') };
}

function psIdentity(pid, system) {
  const field = (name) => {
    const result = system.run('ps', ['-p', String(pid), '-o', `${name}=`]);
    return result.status === 0 ? result.stdout.trim() : '';
  };
  const startedAt = field('lstart');
  const command = field('command');
  return startedAt && command ? { startedAt, command } : null;
}

export function processStatus(pid, recorded, system = nodeSystem) {
  if (!validPid(pid)) return { state: 'unverifiable', detail: `invalid pid ${String(pid)}` };
  if (!system.exists(pid)) return { state: 'gone' };
  if (!recorded) {
    return {
      state: 'unverifiable',
      detail: 'no identity recorded at launch (state written by an older verify-kanbai)',
    };
  }
  const current = readIdentity(pid, system);
  if (current === null) {
    return system.exists(pid)
      ? { state: 'unverifiable', detail: 'its start time or command line cannot be read' }
      : { state: 'gone' };
  }
  if (current.startedAt === recorded.startedAt && current.command === recorded.command) {
    return { state: 'running' };
  }
  return {
    state: 'replaced',
    detail: `pid belongs to another process started at ${current.startedAt}`,
  };
}

export async function stopProcess(
  { pid, identity },
  { system = nodeSystem, attempts = 50, interval = 100 } = {},
) {
  const before = processStatus(pid, identity, system);
  if (before.state === 'gone') return before;
  if (before.state !== 'running') return { ...before, detail: `${before.detail}; not signaled` };
  system.signalGroup(pid, 'SIGTERM');
  let status = before;
  for (let i = 0; i < attempts && status.state === 'running'; i++) {
    await system.sleep(interval);
    status = processStatus(pid, identity, system);
  }
  if (status.state === 'running') {
    system.signalGroup(pid, 'SIGKILL');
    return { state: 'killed' };
  }
  // A new process can only take the pid once ours has exited.
  if (status.state === 'gone' || status.state === 'replaced') return { state: 'stopped' };
  return { ...status, detail: `after SIGTERM, ${status.detail}; not sent SIGKILL` };
}

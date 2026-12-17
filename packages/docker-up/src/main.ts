import { execFile, spawn } from 'node:child_process';
import { homedir, networkInterfaces } from 'node:os';
import { parseArgs } from 'node:util';
import { createTokenProvider, redactSecrets } from '@kanbai/forges';
import { dockerUp } from './docker-up.js';

const WINDOWS_LAN_ADDRESS =
  '(Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -ne $null -and $_.NetAdapter.Status -eq "Up" } | Select-Object -First 1).IPv4Address.IPAddress';

function windowsLanAddress(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_LAN_ADDRESS],
      { timeout: 15_000, windowsHide: true, encoding: 'utf8' },
      (error, stdout) => resolve(error ? null : stdout.trim() || null),
    );
  });
}

function docker(args: readonly string[], env: Record<string, string | undefined>): Promise<number> {
  return new Promise((resolve, reject) => {
    spawn('docker', args, { env, stdio: 'inherit' })
      .on('error', reject)
      .on('exit', (code) => resolve(code ?? 1));
  });
}

try {
  const { values } = parseArgs({
    options: { 'compose-file': { type: 'string' }, 'state-dir': { type: 'string' } },
  });
  const composeFile = values['compose-file'];
  const stateDir = values['state-dir'];
  if (composeFile === undefined || stateDir === undefined) {
    throw new Error('Usage: docker-up.mjs --compose-file <compose.yaml> --state-dir <folder>');
  }
  process.exitCode = await dockerUp(
    { composeFile, stateDir },
    {
      env: process.env,
      platform: process.platform,
      homeDir: homedir(),
      networkInterfaces,
      windowsLanAddress,
      tokenProvider: createTokenProvider(),
      docker,
      log: (line) => console.log(line),
      warn: (line) => console.error(line),
    },
  );
} catch (error) {
  console.error(
    `docker-up: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
  );
  process.exitCode = 1;
}

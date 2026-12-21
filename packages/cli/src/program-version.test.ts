import { describe, expect, it, vi } from 'vitest';
import { runCli } from './program.js';

// A dist/bin.js copied without its package.json: the manifest cannot be read.
vi.mock('./version.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./version.js')>()),
  readVersion: () => {
    throw new Error('ENOENT: no such file or directory, open package.json');
  },
}));

describe('a kanbai without its package.json', () => {
  it('still runs, with the version unknown', async () => {
    let stdout = '';
    let stderr = '';
    const code = await runCli(['--version'], {
      stdout: (text) => (stdout += text),
      stderr: (text) => (stderr += text),
      env: {},
      cwd: process.cwd(),
    });
    expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: 'unknown\n', stderr: '' });
  });
});

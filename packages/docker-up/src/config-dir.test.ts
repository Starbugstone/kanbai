import { describe, expect, it } from 'vitest';
import { resolveConfigMount } from './config-dir.js';

const linux = { platform: 'linux', homeDir: '/home/ada' } as const;
const windows = { platform: 'win32', homeDir: 'C:\\Users\\ada' } as const;

describe('resolveConfigMount', () => {
  it('mounts ~/.config/kanbai by default', () => {
    expect(resolveConfigMount({ ...linux, env: {} })).toEqual({
      directory: '/home/ada/.config/kanbai',
      file: '/home/ada/.config/kanbai/config.json',
    });
  });

  it('follows an absolute XDG_CONFIG_HOME, as kanbai does', () => {
    expect(resolveConfigMount({ ...linux, env: { XDG_CONFIG_HOME: '/home/ada/.cfg' } })).toEqual({
      directory: '/home/ada/.cfg/kanbai',
      file: '/home/ada/.cfg/kanbai/config.json',
    });
  });

  it('ignores a relative XDG_CONFIG_HOME, as kanbai does', () => {
    expect(resolveConfigMount({ ...linux, env: { XDG_CONFIG_HOME: 'cfg' } }).directory).toBe(
      '/home/ada/.config/kanbai',
    );
  });

  it('mounts %APPDATA%\\kanbai on Windows', () => {
    const env = { APPDATA: 'C:\\Users\\ada\\AppData\\Roaming', XDG_CONFIG_HOME: '/c/xdg' };
    expect(resolveConfigMount({ ...windows, env })).toEqual({
      directory: 'C:\\Users\\ada\\AppData\\Roaming\\kanbai',
      file: 'C:\\Users\\ada\\AppData\\Roaming\\kanbai\\config.json',
    });
  });

  it('prefers KANBAI_CONFIG_DIR, and reads config.json there', () => {
    const env = { KANBAI_CONFIG_DIR: '/srv/demo/', XDG_CONFIG_HOME: '/home/ada/.cfg' };
    expect(resolveConfigMount({ ...linux, env })).toEqual({
      directory: '/srv/demo',
      file: '/srv/demo/config.json',
    });
  });

  it('mounts the folder of KANBAI_CONFIG when KANBAI_CONFIG_DIR names it too', () => {
    const env = { KANBAI_CONFIG: '/srv/k/other.json', KANBAI_CONFIG_DIR: '/srv/k' };
    expect(resolveConfigMount({ ...linux, env }).file).toBe('/srv/k/config.json');
  });

  it('refuses KANBAI_CONFIG alone rather than mount the folder around it', () => {
    expect(() =>
      resolveConfigMount({ ...linux, env: { KANBAI_CONFIG: '/home/ada/kanbai.json' } }),
    ).toThrow(
      'KANBAI_CONFIG points at /home/ada/kanbai.json, but Docker mounts a whole folder and reads config.json in it. Set KANBAI_CONFIG_DIR',
    );
  });
});

import type { NetworkInterfaceInfo } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { portFromEnv, resolvePublicUrl, type AddressSources } from './public-url.js';

function ipv4(address: string, internal = false): NetworkInterfaceInfo {
  return {
    address,
    netmask: '255.255.255.0',
    family: 'IPv4',
    mac: '00:00:00:00:00:00',
    internal,
    cidr: `${address}/24`,
  };
}

const ipv6: NetworkInterfaceInfo = {
  address: 'fe80::1',
  netmask: 'ffff:ffff:ffff:ffff::',
  family: 'IPv6',
  mac: '00:00:00:00:00:00',
  internal: false,
  cidr: 'fe80::1/64',
  scopeid: 2,
};

function sources(overrides: Partial<AddressSources> = {}): AddressSources {
  return {
    env: {},
    platform: 'linux',
    networkInterfaces: () => ({}),
    windowsLanAddress: vi.fn(() => Promise.reject(new Error('not on Windows'))),
    ...overrides,
  };
}

describe('resolvePublicUrl', () => {
  it('keeps an explicit POKER_PUBLIC_URL, as its origin', async () => {
    const networkInterfaces = vi.fn(() => ({}));
    const url = await resolvePublicUrl(
      sources({ env: { POKER_PUBLIC_URL: ' https://poker.example.com/ ' }, networkInterfaces }),
      4343,
    );
    expect(url).toBe('https://poker.example.com');
    expect(networkInterfaces).not.toHaveBeenCalled();
  });

  it.each([
    '192.168.1.20:4343',
    'ftp://192.168.1.20',
    'http://u:p@host:4343',
    'http://host/room',
    'https://host/#invite=private',
    'http://',
  ])('refuses the malformed POKER_PUBLIC_URL %s', async (value) => {
    await expect(
      resolvePublicUrl(sources({ env: { POKER_PUBLIC_URL: value } }), 4343),
    ).rejects.toThrow(
      new Error(
        'POKER_PUBLIC_URL must be an HTTP or HTTPS origin, such as http://192.168.1.20:4343.',
      ),
    );
  });

  it('uses the only LAN address, past loopback, IPv6, link-local and Docker bridges', async () => {
    const networkInterfaces = () => ({
      lo: [ipv4('127.0.0.1', true)],
      docker0: [ipv4('172.17.0.1')],
      'br-0a1b2c': [ipv4('172.18.0.1')],
      veth12: [ipv4('169.254.3.4')],
      en0: [ipv6, ipv4('192.168.1.20')],
      en5: [ipv4('169.254.10.10')],
      utun3: [ipv4('10.8.0.2')],
    });
    await expect(resolvePublicUrl(sources({ networkInterfaces }), 4343)).resolves.toBe(
      'http://192.168.1.20:4343',
    );
  });

  it('asks for POKER_PUBLIC_URL when no LAN address is found', async () => {
    const networkInterfaces = () => ({
      lo: [ipv4('127.0.0.1', true)],
      docker0: [ipv4('172.17.0.1')],
    });
    await expect(resolvePublicUrl(sources({ networkInterfaces }), 4343)).rejects.toThrow(
      'No LAN address of this machine was found. Set POKER_PUBLIC_URL to the origin the team opens, e.g. POKER_PUBLIC_URL=http://192.168.1.20:4343 ./docker-up.sh',
    );
  });

  it('asks for POKER_PUBLIC_URL rather than pick one of several addresses', async () => {
    const networkInterfaces = () => ({ en0: [ipv4('192.168.1.20')], en1: [ipv4('10.0.0.7')] });
    await expect(resolvePublicUrl(sources({ networkInterfaces }), 5000)).rejects.toThrow(
      'This machine has several LAN addresses (192.168.1.20, 10.0.0.7). Set POKER_PUBLIC_URL to the origin the team opens, e.g. POKER_PUBLIC_URL=http://192.168.1.20:5000 ./docker-up.sh',
    );
  });

  it.each([
    ['WSL', { platform: 'linux', env: { WSL_DISTRO_NAME: 'Ubuntu' } }],
    ['Windows', { platform: 'win32', env: {} }],
  ] as const)('asks Windows for its LAN address on %s', async (_name, host) => {
    const networkInterfaces = vi.fn(() => ({ eth0: [ipv4('172.29.80.2')] }));
    const url = await resolvePublicUrl(
      sources({
        ...host,
        networkInterfaces,
        windowsLanAddress: () => Promise.resolve('192.168.1.162'),
      }),
      4343,
    );
    expect(url).toBe('http://192.168.1.162:4343');
    expect(networkInterfaces).not.toHaveBeenCalled();
  });

  it.each([null, 'Get-NetIPConfiguration : not recognized', ''])(
    'asks for POKER_PUBLIC_URL when PowerShell gives no address on WSL (%j)',
    async (answer) => {
      await expect(
        resolvePublicUrl(
          sources({
            env: { WSL_DISTRO_NAME: 'Ubuntu' },
            networkInterfaces: () => ({ eth0: [ipv4('172.29.80.2')] }),
            windowsLanAddress: () => Promise.resolve(answer),
          }),
          4343,
        ),
      ).rejects.toThrow(
        'No LAN address of this machine was found through Windows PowerShell. Set POKER_PUBLIC_URL',
      );
    },
  );
});

describe('portFromEnv', () => {
  it('defaults, and refuses what compose could not publish', () => {
    expect(portFromEnv({}, 'POKER_PORT', 4343)).toBe(4343);
    expect(portFromEnv({ POKER_PORT: ' 5000 ' }, 'POKER_PORT', 4343)).toBe(5000);
    for (const value of ['0', '65536', '4343x', '-1']) {
      expect(() => portFromEnv({ POKER_PORT: value }, 'POKER_PORT', 4343)).toThrow(
        `POKER_PORT must be a port from 1 to 65535, got "${value}".`,
      );
    }
  });
});

import { describe, expect, it } from 'vitest';
import { createIpAllowlist, parseCidr } from './ipAllowlist';

describe('parseCidr', () => {
  it('parses IPv4 and IPv6 ranges', () => {
    expect(parseCidr('192.168.0.0/16')).toEqual({
      address: '192.168.0.0',
      prefix: 16,
      family: 'ipv4',
    });
    expect(parseCidr('fc00::/7')).toEqual({ address: 'fc00::', prefix: 7, family: 'ipv6' });
  });

  it('treats a bare address as a single host', () => {
    expect(parseCidr('10.1.2.3').prefix).toBe(32);
    expect(parseCidr('::1').prefix).toBe(128);
  });

  it.each(['nonsense', '192.168.0.0/33', '192.168.0.0/', '192.168.0.0/16/1', '10.0.0.0/8x'])(
    'rejects %s',
    (value) => {
      expect(() => parseCidr(value)).toThrow(/Invalid network/);
    },
  );
});

describe('createIpAllowlist', () => {
  const isAllowed = createIpAllowlist(['192.168.1.0/24']);

  it('allows addresses inside the configured range', () => {
    expect(isAllowed('192.168.1.42')).toBe(true);
  });

  it('allows IPv4-mapped IPv6 addresses', () => {
    expect(isAllowed('::ffff:192.168.1.42')).toBe(true);
  });

  it('always allows loopback for health checks', () => {
    expect(isAllowed('127.0.0.1')).toBe(true);
    expect(isAllowed('::1')).toBe(true);
  });

  it('rejects addresses outside the range and invalid input', () => {
    expect(isAllowed('192.168.2.1')).toBe(false);
    expect(isAllowed('8.8.8.8')).toBe(false);
    expect(isAllowed('not-an-ip')).toBe(false);
  });
});

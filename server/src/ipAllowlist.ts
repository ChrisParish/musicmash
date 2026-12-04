import { BlockList, isIP } from 'node:net';

const LOOPBACK_NETWORKS = ['127.0.0.0/8', '::1/128'];

export interface Cidr {
  address: string;
  prefix: number;
  family: 'ipv4' | 'ipv6';
}

export function parseCidr(entry: string): Cidr {
  const [address = '', prefixText, ...rest] = entry.split('/');
  const version = isIP(address);
  const maxPrefix = version === 4 ? 32 : 128;
  const prefix = prefixText === undefined ? maxPrefix : Number(prefixText);

  if (
    version === 0 ||
    rest.length > 0 ||
    (prefixText !== undefined && !/^\d+$/.test(prefixText)) ||
    prefix > maxPrefix
  ) {
    throw new Error(`Invalid network "${entry}"; expected an IP address or CIDR range`);
  }

  return { address, prefix, family: version === 4 ? 'ipv4' : 'ipv6' };
}

export function createIpAllowlist(networks: string[]): (ip: string) => boolean {
  const list = new BlockList();
  for (const network of [...LOOPBACK_NETWORKS, ...networks]) {
    const { address, prefix, family } = parseCidr(network);
    list.addSubnet(address, prefix, family);
  }

  return (ip) => {
    const mapped = ip.toLowerCase().startsWith('::ffff:') ? ip.slice(7) : ip;
    const candidate = isIP(mapped) === 4 ? mapped : ip;
    const version = isIP(candidate);
    if (version === 0) return false;
    return list.check(candidate, version === 4 ? 'ipv4' : 'ipv6');
  };
}

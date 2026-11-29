/**
 * Whether an IP address is on the public internet. The server fetches pages
 * a model asks for, so an address that reaches the server's own network
 * (loopback, private, link-local, carrier-grade NAT, unique local, multicast
 * or reserved) is never one it may request. Anything that is not plainly a
 * public unicast address is refused.
 */
export function isPublicAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return isPublicV4(mapped[1]!);
  return address.includes(':') ? isPublicV6(address) : isPublicV4(address);
}

function isPublicV4(address: string): boolean {
  const parts = address.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part)))
    return false;
  const [a, b, c] = parts.map(Number) as [number, number, number, number];
  if (parts.some((part) => Number(part) > 255)) return false;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // documentation
  if (a === 203 && b === 0 && c === 113) return false; // documentation
  return a < 224; // multicast and reserved
}

function isPublicV6(address: string): boolean {
  const text = address.toLowerCase().split('%')[0]!;
  if (!/^[0-9a-f:]+$/.test(text)) return false;
  const [head = '', tail = ''] = text.split('::');
  if (text.split('::').length > 2) return false;
  const left = head === '' ? [] : head.split(':');
  const right = tail === '' ? [] : tail.split(':');
  const groups = text.includes('::')
    ? [
        ...left,
        ...Array<string>(8 - left.length - right.length).fill('0'),
        ...right,
      ]
    : left;
  if (groups.length !== 8 || groups.some((g) => g.length === 0 || g.length > 4))
    return false;
  const first = parseInt(groups[0]!, 16);
  // Only global unicast (2000::/3) is public; the documentation prefix is not.
  if ((first & 0xe000) !== 0x2000) return false;
  return !(first === 0x2001 && parseInt(groups[1]!, 16) === 0x0db8);
}

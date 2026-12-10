// CDP may bind either loopback family even when Electron was passed an IPv4
// debugging address. Never use DNS, wildcard or IPv4-mapped IPv6 addresses.
export const CDP_LOOPBACK_ADDRESSES = Object.freeze(["127.0.0.1", "::1"]);

export function isExactCdpLoopback(address) {
  return CDP_LOOPBACK_ADDRESSES.includes(address);
}

export function cdpLoopbackOrigins(port) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new TypeError("CDP port must be an integer from 1024 through 65535");
  }
  return [`http://127.0.0.1:${port}`, `http://[::1]:${port}`];
}

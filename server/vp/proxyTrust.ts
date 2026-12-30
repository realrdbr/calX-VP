import dns from 'node:dns/promises';
import fs from 'node:fs';
import { isIP } from 'node:net';

const DNS_REFRESH_MS = 30_000;
const DNS_MAX_STALE_MS = 60_000;
const DNS_RETRY_MS = 5_000;
let cachedHosts = new Set<string>();
let hostsConfig: string[] = [];
let refreshAt = 0;
let validUntil = 0;
let refreshing = false;

export function docker_gateways(route: string): Set<string> {
  const result = new Set<string>();
  for (const line of route.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 4 || fields[1] !== '00000000' || !/^[0-9a-f]{8}$/i.test(fields[2]) || !(parseInt(fields[3], 16) & 2)) continue;
    const octets = fields[2].match(/../g)!.reverse().map(pair => parseInt(pair, 16));
    result.add(octets.join('.'));
  }
  return result;
}

export function extra_trusted_addresses(): Set<string> {
  const result = new Set<string>();
  if (process.env.TRUST_DOCKER_GATEWAY === 'true' && fs.existsSync('/.dockerenv')) {
    try { docker_gateways(fs.readFileSync('/proc/net/route', 'utf8')).forEach(value => result.add(value)); } catch { /* Ignore unavailable route table. */ }
  }
  const hosts = (process.env.TRUSTED_PROXY_HOSTS ?? '').split(',').map(value => value.trim()).filter(Boolean);
  if (JSON.stringify(hosts) !== JSON.stringify(hostsConfig)) {
    hostsConfig = hosts;
    cachedHosts = new Set();
    refreshAt = 0;
    validUntil = 0;
  }
  const now = performance.now();
  if (hosts.length && now >= refreshAt && !refreshing) {
    refreshing = true;
    void refresh_proxy_hosts(hosts);
  }
  if (now < validUntil) cachedHosts.forEach(value => result.add(value));
  return result;
}

export async function refresh_proxy_hosts(hosts: string[] = hostsConfig, lookup: (hostname: string) => Promise<string[]> = async hostname => {
  const entries = await dns.lookup(hostname, { all: true });
  return entries.map(entry => entry.address);
}): Promise<void> {
  let success = true;
  const resolved = new Set<string>();
  for (const host of hosts) {
    try { (await lookup(host)).forEach(value => resolved.add(normalize_ip(value))); }
    catch { success = false; }
  }
  const now = performance.now();
  if (success) {
    cachedHosts = resolved;
    refreshAt = now + DNS_REFRESH_MS;
    validUntil = resolved.size ? now + DNS_MAX_STALE_MS : now;
  } else {
    refreshAt = now + DNS_RETRY_MS;
    if (now >= validUntil) cachedHosts = new Set();
  }
  refreshing = false;
}

export function client_ip(peer: string, forwarded: string | null | undefined, trusted: (address: string) => boolean): string {
  let normalizedPeer: string;
  let chain: string[];
  try {
    normalizedPeer = normalize_ip(peer);
    if (!trusted(normalizedPeer) || !forwarded) return normalizedPeer;
    chain = forwarded.split(',').map(value => normalize_ip(value.trim()));
  } catch { return isIP(peer) ? normalize_ip(peer) : peer; }
  let current = normalizedPeer;
  for (const candidate of chain.reverse()) {
    if (!trusted(current)) break;
    current = candidate;
  }
  return current;
}

function normalize_ip(address: string): string {
  if (!isIP(address)) throw new TypeError('Invalid IP address');
  if (isIP(address) === 4) return address;
  const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1).toLowerCase();
  const mapped = /^::ffff:(?:(\d{1,3}(?:\.\d{1,3}){3})|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(canonical);
  if (!mapped) return canonical;
  if (mapped[1]) return mapped[1];
  const high = parseInt(mapped[2], 16), low = parseInt(mapped[3], 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

export function reset_proxy_dns_cache(): void {
  cachedHosts = new Set(); hostsConfig = []; refreshAt = 0; validUntil = 0; refreshing = false;
}

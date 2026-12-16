// VpMobil is reachable through several mirrors. Schools that use a "Zusatzserver"
// publish their files under /schulen/ on z1-z3 instead of www.
const DEFAULT_SERVERS = [
  'https://stundenplan24.de/',
  'https://www.stundenplan24.de/',
  'https://z1.stundenplan24.de/schulen/',
  'https://z2.stundenplan24.de/schulen/',
  'https://z3.stundenplan24.de/schulen/',
];

function normalizeBase(value: string): string {
  return value.trim().replace(/\/+$/, '') + '/';
}

/** Ordered list of base URLs that may host the VpMobil files. */
export function vpmobilServers(): string[] {
  const configured = (process.env.VPMOBIL_SERVERS ?? '').trim();
  if (configured) {
    const list = configured.split(',').map(normalizeBase).filter(Boolean);
    if (list.length) return [...new Set(list)];
  }
  return DEFAULT_SERVERS.map(normalizeBase);
}

/** Put the last working server first so dead mirrors are tried only once. */
export function orderServers(preferred: string | null | undefined): string[] {
  const servers = vpmobilServers();
  const normalized = preferred ? normalizeBase(preferred) : null;
  if (!normalized || !servers.includes(normalized)) return servers;
  return [normalized, ...servers.filter(server => server !== normalized)];
}

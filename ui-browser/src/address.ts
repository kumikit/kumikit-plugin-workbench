/** Address parsing and localhost port-proxy URL rewriting for kumikit.ui-browser. */

export const MAX_URL_LENGTH = 8192;

/** Kumikit's own app hosts on WebView2; never loadable inside a plugin webview. */
const APP_HOST = /(^|\.)(kumikit-app|kumikit-plugin|ipc|tauri|asset)\.localhost\.?$/i;

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export interface ParsedAddress {
  ok: true;
  /** Normalized `http:` or `https:` URL. */
  url: string;
  /** Present when the target is a loopback host and should go through `ctx.ui.openPort`. */
  localhostPort?: number;
}

export interface InvalidAddress {
  ok: false;
  error: string;
}

export type AddressResult = ParsedAddress | InvalidAddress;

function parsePort(raw: string): number | undefined {
  if (!/^\d{1,5}$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : undefined;
}

function isValidIpv4(host: string): boolean {
  const m = IPV4_RE.exec(host);
  if (!m) return false;
  return m.slice(1).every((part) => {
    const n = Number(part);
    return n >= 0 && n <= 255 && String(n) === part;
  });
}

/** Whether `hostname` (as returned by `URL.hostname`) targets the loopback interface. */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

function finalizeUrl(rawUrl: string): AddressResult {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return { ok: false, error: 'Enter a valid URL, hostname, or localhost port.' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, error: 'Only http and https URLs are supported.' };
  }
  if (!u.hostname) {
    return { ok: false, error: 'URL must include a hostname.' };
  }
  if (APP_HOST.test(u.hostname)) {
    return { ok: false, error: 'Kumikit internal hosts cannot be opened in the Browser view.' };
  }
  if (u.port !== '') {
    const port = parsePort(u.port);
    if (port === undefined) {
      return { ok: false, error: `Invalid port: ${u.port}` };
    }
  }
  if (isLoopbackHost(u.hostname)) {
    const port = u.port !== '' ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    return { ok: true, url: u.href, localhostPort: port };
  }
  return { ok: true, url: u.href };
}

/**
 * Parses a user- or agent-supplied browser address into a normalized `http(s)` URL.
 *
 * Accepts:
 * - Full `http://` or `https://` URLs
 * - Bare ports (`5173`, `:5173`, `:5173/app`) -> `http://localhost:<port>/...`
 * - Localhost / loopback hosts (`localhost:3000`, `127.0.0.1:8080/api`, `[::1]:3000`) -> `http://...`
 * - Bare hostnames (`example.com`, `docs.kumikit.dev/spec`, `192.168.1.5:3000`)
 */
export function parseAddress(raw: string): AddressResult {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Address must be a string.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a URL, hostname, or localhost port.' };
  }
  if (trimmed.length > MAX_URL_LENGTH) {
    return { ok: false, error: `Address exceeds ${MAX_URL_LENGTH} characters.` };
  }
  if (/\s/.test(trimmed)) {
    return { ok: false, error: 'Address must not contain spaces.' };
  }

  // 1. Explicit http:// or https://
  if (/^https?:\/\//i.test(trimmed)) {
    // Reject explicit `:0` port before `URL` normalizes or fails ambiguously.
    const explicitPortMatch = /^https?:\/\/(?:\[[^\]]+\]|[^/:?#]+):(\d+)(?:$|[/?#])/i.exec(trimmed);
    if (explicitPortMatch && parsePort(explicitPortMatch[1]) === undefined) {
      return { ok: false, error: `Invalid port: ${explicitPortMatch[1]}` };
    }
    return finalizeUrl(trimmed);
  }

  // 2. Bare port: `5173`, `:5173`, `5173/path`, `:5173?q=1`
  const barePort = /^:?(\d+)($|[/?#].*)$/.exec(trimmed);
  if (barePort) {
    const port = parsePort(barePort[1]);
    if (port === undefined) {
      return { ok: false, error: `Port must be between 1 and 65535 (got ${barePort[1]}).` };
    }
    return finalizeUrl(`http://localhost:${port}${barePort[2] || '/'}`);
  }

  // 3. IPv6 loopback without scheme: `[::1]`, `[::1]:3000/path`
  const ipv6Loopback = /^\[::1\](?::(\d+))?($|[/?#].*)$/i.exec(trimmed);
  if (ipv6Loopback) {
    if (ipv6Loopback[1] !== undefined && parsePort(ipv6Loopback[1]) === undefined) {
      return { ok: false, error: `Invalid port: ${ipv6Loopback[1]}` };
    }
    const suffix = ipv6Loopback[1] ? `:${ipv6Loopback[1]}` : '';
    return finalizeUrl(`http://[::1]${suffix}${ipv6Loopback[2] || '/'}`);
  }

  // 4. `localhost` with optional port and path
  const localhost = /^localhost(?::(\d+))?($|[/?#].*)$/i.exec(trimmed);
  if (localhost) {
    if (localhost[1] !== undefined && parsePort(localhost[1]) === undefined) {
      return { ok: false, error: `Invalid port: ${localhost[1]}` };
    }
    const suffix = localhost[1] ? `:${localhost[1]}` : '';
    return finalizeUrl(`http://localhost${suffix}${localhost[2] || '/'}`);
  }

  // 5. Bare host with dot (domain or IPv4), optional port and path:
  // Checked before unknown-scheme rejection so `example.com:8443` and `127.0.0.1:8080` work.
  const hostWithDot = /^([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)(?::(\d+))?($|[/?#].*)$/.exec(trimmed);
  if (hostWithDot) {
    const host = hostWithDot[1];
    const portStr = hostWithDot[2];
    const rest = hostWithDot[3] || '/';
    if (portStr !== undefined && parsePort(portStr) === undefined) {
      return { ok: false, error: `Invalid port: ${portStr}` };
    }
    const portSuffix = portStr ? `:${portStr}` : '';
    if (IPV4_RE.test(host)) {
      if (!isValidIpv4(host)) {
        return { ok: false, error: `Invalid IPv4 address: ${host}` };
      }
      return finalizeUrl(`http://${host}${portSuffix}${rest}`);
    }
    // Reject trailing-label all-numeric pseudo-hostnames like `foo.123` that are not IPv4.
    const labels = host.split('.');
    if (labels.some((l) => l.startsWith('-') || l.endsWith('-'))) {
      return { ok: false, error: `Invalid hostname: ${host}` };
    }
    return finalizeUrl(`https://${host}${portSuffix}${rest}`);
  }

  // 6. Any other scheme (`javascript:`, `file:`, `data:`, `ftp:`, `about:`, etc.)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return { ok: false, error: 'Only http and https URLs are supported.' };
  }

  return { ok: false, error: 'Enter a valid URL, hostname, or localhost port.' };
}

/**
 * Rewrites `targetUrl`'s host and port to the port proxy's address while keeping
 * its protocol, path, query string, and hash.
 */
export function applyPortProxy(targetUrl: string, proxyUrl: string): string {
  const target = new URL(targetUrl);
  const proxy = new URL(proxyUrl);
  target.hostname = proxy.hostname;
  target.port = proxy.port;
  return target.href;
}

export interface ProxyMapping {
  /** The local tunnel URL returned by `ctx.ui.openPort`, e.g. `http://127.0.0.1:53817/`. */
  proxyUrl: string;
  /** The logical host:port the user/agent asked for, e.g. `localhost:5173`. */
  logicalHost: string;
}

/**
 * Maps a proxied webview URL back to its logical localhost host when it still points
 * at the active port proxy; otherwise returns `actualUrl` unchanged.
 */
export function toDisplayUrl(actualUrl: string, mapping?: ProxyMapping): string {
  if (!mapping) return actualUrl;
  try {
    const actual = new URL(actualUrl);
    const proxy = new URL(mapping.proxyUrl);
    if (actual.hostname === proxy.hostname && actual.port === proxy.port) {
      actual.host = mapping.logicalHost;
      return actual.href;
    }
  } catch {
    // Return as-is if not a parseable URL.
  }
  return actualUrl;
}

/** Short human-friendly label for a tab title derived from a URL. */
export function titleFromUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.host || 'Browser';
  } catch {
    return 'Browser';
  }
}

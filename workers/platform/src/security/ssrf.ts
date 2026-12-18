// SSRF guard: the one way the Worker fetches a URL a user (or a partner) gave us (link previews,
// webhook deliveries from sdk-webhooks). Rules: https only, port 443, no credentials, no private,
// loopback, link-local, metadata or internal names, redirects followed by hand (max 3) with the
// same checks on every hop, a timeout, and a byte cap on the body.
// Note: Workers can't resolve DNS themselves. Cloudflare's network refuses to connect a Worker
// to private addresses, so a name that resolves to one fails there; this list stops the literal
// and well-known cases before any request leaves (docs/research/owasp-review.md, A10).
import { ApiException } from "../lib/errors";

const BLOCKED_NAMES = [
  /^localhost$/i,
  /\.localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /\.lan$/i,
  /\.home\.arpa$/i,
  /^metadata\.google\.internal$/i,
  /^metadata$/i,
];

/** IPv4 as four numbers, or null when `host` isn't a dotted quad (the URL parser normalises 0x7f.1, 2130706433 ...). */
function ipv4(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

function privateV4([a, b]: number[] & [number, number]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local and cloud metadata (169.254.169.254)
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) || // IETF protocol assignments, TEST-NET-1
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast, reserved, broadcast
  );
}

function privateV6(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "::" || h === "::1") return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
  if (mapped) {
    const v4 = ipv4(mapped[1] as string);
    return !v4 || privateV4(v4 as number[] & [number, number]);
  }
  // ::ffff:7f00:1 style (hex groups) and any other IPv4-mapped/compatible form: refuse.
  if (/^::ffff:/.test(h) || /^64:ff9b:/.test(h)) return true;
  return /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || /^ff/.test(h); // unique-local, link-local, multicast
}

/** Throws a 400 unless `raw` is a public https URL. Returns the parsed URL. */
export function assertPublicHttpsUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ApiException("bad_request", "That link isn't allowed");
  }
  const bad = (): never => {
    throw new ApiException("bad_request", "That link isn't allowed");
  };
  if (url.protocol !== "https:") bad();
  if (url.username || url.password) bad();
  if (url.port && url.port !== "443") bad();
  const host = url.hostname;
  if (!host) bad();
  if (host.startsWith("[")) {
    if (privateV6(host)) bad();
    return url;
  }
  const v4 = ipv4(host);
  if (v4) {
    if (privateV4(v4 as number[] & [number, number])) bad();
    return url;
  }
  if (!host.includes(".")) bad(); // single-label names are internal
  if (BLOCKED_NAMES.some((re) => re.test(host))) bad();
  // A name made only of digits and dots that isn't a clean dotted quad is an obfuscated address.
  if (/^[\d.]+$/.test(host)) bad();
  return url;
}

export interface SafeFetchOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** Test seam; defaults to the global fetch. */
  fetcher?: typeof fetch;
}

/** Fetch a user-supplied URL through the guard. Redirects are checked hop by hop. */
export async function safeFetch(
  raw: string,
  opts: SafeFetchOptions = {},
): Promise<{ status: number; headers: Headers; body: Uint8Array; url: string }> {
  const fetcher = opts.fetcher ?? fetch;
  const maxBytes = opts.maxBytes ?? 256 * 1024;
  let url = assertPublicHttpsUrl(raw);
  for (let hop = 0; hop <= (opts.maxRedirects ?? 3); hop++) {
    const res = await fetcher(url.toString(), {
      method: opts.method ?? "GET",
      headers: opts.headers,
      body: opts.body,
      redirect: "manual",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 4000),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new ApiException("bad_request", "That link isn't allowed");
      url = assertPublicHttpsUrl(new URL(loc, url).toString());
      continue;
    }
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ApiException("bad_request", "That page is too large");
      }
      chunks.push(value);
    }
    const body = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      body.set(c, at);
      at += c.byteLength;
    }
    return { status: res.status, headers: res.headers, body, url: url.toString() };
  }
  throw new ApiException("bad_request", "Too many redirects");
}

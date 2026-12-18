// Owned by workstream: sdk-webhooks. Which URLs we are willing to POST to. Checked when an endpoint
// is made or changed and again right before every send. See docs/research/webhook-delivery.md.
import { WEBHOOK_LIMITS } from "@safecrack/shared/webhooks";

export type UrlCheck = { ok: true; url: string } | { ok: false; reason: string };

/** Names that are never a public site, whatever DNS says. */
const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".lan",
  ".home",
  ".home.arpa",
  ".corp",
  ".intranet",
  ".workers.dev",
  ".pages.dev",
];

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * A DNS name made of letters, digits and dashes with a letter-only last label (a real TLD).
 * That alone rules out every IP spelling: `127.0.0.1`, `2130706433`, `0x7f.1`, `017700000001`,
 * `[::1]` and `::ffff:10.0.0.1` all end in a digit or contain a colon.
 */
function isPublicDnsName(host: string): boolean {
  if (host.length > 253 || host.endsWith(".")) return false;
  const labels = host.split(".");
  if (labels.length < 2) return false;
  if (!labels.every((l) => LABEL.test(l))) return false;
  return /^[a-z]{2,}$|^xn--[a-z0-9-]+$/.test(labels[labels.length - 1] as string);
}

export function checkWebhookUrl(raw: string): UrlCheck {
  if (raw.length > WEBHOOK_LIMITS.maxUrlLength) return { ok: false, reason: "URL is too long" };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: "Not a valid URL" };
  }
  if (u.protocol !== "https:") return { ok: false, reason: "Only https:// URLs are allowed" };
  if (u.username || u.password)
    return { ok: false, reason: "The URL must not contain a user name or password" };
  if (u.port && u.port !== "443") return { ok: false, reason: "Only port 443 is allowed" };
  if (u.hash) return { ok: false, reason: "The URL must not contain a #fragment" };
  // URL lowercases and punycode-encodes the host, so this is the name the connection would use.
  const host = u.hostname;
  if (host.startsWith("["))
    return { ok: false, reason: "IP addresses are not allowed, use a host name" };
  if (host === "localhost" || BLOCKED_SUFFIXES.some((s) => host.endsWith(s)))
    return { ok: false, reason: "That host name is not public" };
  if (!isPublicDnsName(host))
    return { ok: false, reason: "Use a public host name (IP addresses are not allowed)" };
  return { ok: true, url: u.toString() };
}

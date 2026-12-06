// Structured logger for the crank. It must never print a key: anything that looks like a secret is
// redacted before it leaves (ADR 0022 decision 8). A base58 string of 80+ characters is a 64-byte key
// or a full signature (both 87 to 88 characters), so both are cut. Log signatures as `sig.slice(0, 12)`.
type Level = "debug" | "info" | "warn" | "error";

const LONG_BASE58 = /[1-9A-HJ-NP-Za-km-z]{80,}/g;
/** A JSON array of 64 small integers: the keypair file format. */
const KEY_ARRAY = /\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/g;

export function redact(text: string): string {
  return text.replace(KEY_ARRAY, "[redacted key]").replace(LONG_BASE58, "[redacted]");
}

export function log(level: Level, msg: string, fields: Record<string, unknown> = {}): void {
  const line = redact(JSON.stringify({ level, msg, ts: new Date().toISOString(), ...fields }));
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

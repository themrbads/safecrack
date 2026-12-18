// The Worker error reporter: redaction, the per-minute cap, dedupe, and which sink gets what.
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/lib/env";
import {
  admit,
  clean,
  fingerprint,
  parseDsn,
  REPORTS_PER_MINUTE,
  redact,
  reportError,
  resetReporter,
  sinkFor,
} from "../src/observability/report";

const wallet = "4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti";
const on = (extra: Partial<Env> = {}): Env =>
  ({ ...env, FEATURE_ERROR_REPORTING: "on", ...extra }) as Env;

beforeEach(() => resetReporter());

describe("redact", () => {
  it("removes wallets, signatures, emails, tokens and query strings", () => {
    const text = `fail for ${wallet} sig ${"5".repeat(88)} mail a.b@c.io Bearer abcdefgh12345 https://x.test/p?api-key=SECRET&a=1 token=hunter2`;
    const out = redact(text);
    expect(out).not.toContain(wallet);
    expect(out).not.toContain("a.b@c.io");
    expect(out).not.toContain("abcdefgh12345");
    expect(out).not.toContain("SECRET");
    expect(out).not.toContain("hunter2");
    expect(out).toContain("https://x.test/p?<redacted>");
  });

  it("clean() redacts the message, the stack and the tags", () => {
    const e = clean(new Error(`owner ${wallet}`), { route: "/x", who: wallet, skip: undefined });
    expect(e.message).not.toContain(wallet);
    expect(e.tags.who).not.toContain(wallet);
    expect("skip" in e.tags).toBe(false);
  });
});

describe("fingerprint, cap and dedupe", () => {
  it("groups the same error, whatever its numbers", () => {
    const a = fingerprint(new Error("row 12 missing"), { job: "x" });
    const b = fingerprint(new Error("row 99 missing"), { job: "x" });
    const c = fingerprint(new Error("row 99 missing"), { job: "y" });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("lets at most 20 distinct reports out a minute, then resumes", () => {
    const t = 1_000_000;
    let sent = 0;
    for (let i = 0; i < 50; i++) if (admit(`fp${i}`, t)) sent++;
    expect(sent).toBe(REPORTS_PER_MINUTE);
    expect(admit("fresh", t + 61_000)).toBe(true);
  });

  it("sends the same fingerprint once a minute", () => {
    expect(admit("same", 5_000)).toBe(true);
    expect(admit("same", 6_000)).toBe(false);
    expect(admit("same", 70_000)).toBe(true);
  });
});

describe("sinks", () => {
  it("off flag: nothing is sent", async () => {
    const fetcher = vi.fn();
    await reportError(
      { ...env, SENTRY_DSN: "https://k@s.test/1" } as Env,
      undefined,
      new Error("x"),
      {},
      { fetcher },
    );
    expect(fetcher).not.toHaveBeenCalled();
    expect(sinkFor(env as Env)).toBe("log");
  });

  it("Sentry wins when a DSN is set", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("ok"));
    const e = on({ SENTRY_DSN: "https://pubkey@o1.ingest.test/42", POSTHOG_KEY: "phc_x" });
    await reportError(
      e,
      undefined,
      new Error(`bad ${wallet}`),
      { route: "/api/v1/x" },
      { fetcher },
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://o1.ingest.test/api/42/envelope/?sentry_key=pubkey&sentry_version=7");
    expect(String(init.body)).not.toContain(wallet);
    expect(String(init.body)).toContain('"type":"event"');
  });

  it("PostHog gets an $exception when there is no DSN", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("ok"));
    await reportError(
      on({ POSTHOG_KEY: "phc_x" }),
      undefined,
      new Error("boom"),
      { job: "j" },
      { fetcher },
    );
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://us.i.posthog.com/capture/");
    const body = JSON.parse(String(init.body));
    expect(body.event).toBe("$exception");
    expect(body.api_key).toBe("phc_x");
    expect(body.properties.job).toBe("j");
  });

  it("neither configured: log only, no request", async () => {
    const fetcher = vi.fn();
    await reportError(on(), undefined, new Error("boom"), {}, { fetcher });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("a failing send never throws", async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error("network"));
    await expect(
      reportError(on({ POSTHOG_KEY: "phc_x" }), undefined, new Error("boom"), {}, { fetcher }),
    ).resolves.toBeUndefined();
  });

  it("rejects a DSN that is not https", () => {
    expect(parseDsn("http://k@s.test/1")).toBeNull();
    expect(parseDsn("nonsense")).toBeNull();
    expect(parseDsn(undefined)).toBeNull();
  });
});

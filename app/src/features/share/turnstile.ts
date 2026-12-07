// Cloudflare Turnstile (free bot check) for the referral claim. The Worker verifies the token for
// action "referral" (src/routes/share.ts). With no site key in the build there is no widget and no
// token: staging and dev still work, and production's Worker refuses (fails closed) until both
// TURNSTILE_SECRET and VITE_TURNSTILE_SITE_KEY are set (HUMAN-NEEDED H-W2S).

// When the turnstile-widget branch lands (the faucet's widget in lib/turnstile.ts), this should
// become that module's token call with action "referral" instead of a second widget.
import "./share.css";

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const TIMEOUT_MS = 30_000;

interface TurnstileApi {
  render(
    el: HTMLElement,
    opts: {
      sitekey: string;
      action: string;
      appearance: "interaction-only";
      callback: (token: string) => void;
      "error-callback": () => void;
      "timeout-callback": () => void;
    },
  ): string;
  remove(id: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | undefined;

function loadScript(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SCRIPT;
    s.async = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile missing")));
    s.onerror = () => reject(new Error("turnstile blocked"));
    document.head.append(s);
  }).catch((e) => {
    loading = undefined; // let a later sign-in try again
    throw e;
  });
  return loading;
}

/**
 * A fresh human-check token for the referral claim, or undefined when this build has no site key.
 * Rejects when the check can't run (blocked script, failed or timed-out challenge), so the caller
 * keeps the invite code and tries again at the next sign-in.
 */
export async function referralHumanToken(
  siteKey: string | undefined = import.meta.env.VITE_TURNSTILE_SITE_KEY,
): Promise<string | undefined> {
  if (!siteKey) return undefined;
  const api = await loadScript();
  const host = document.createElement("div");
  // Invisible unless Cloudflare needs the player to interact. Position and layer are tokens in share.css.
  host.className = "share-human-check";
  document.body.append(host);
  let id: string | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("human check timed out")), TIMEOUT_MS);
      const fail = () => {
        clearTimeout(timer);
        reject(new Error("human check failed"));
      };
      id = api.render(host, {
        sitekey: siteKey,
        action: "referral",
        appearance: "interaction-only",
        callback: (token) => {
          clearTimeout(timer);
          resolve(token);
        },
        "error-callback": fail,
        "timeout-callback": fail,
      });
    });
  } finally {
    if (id !== undefined) api.remove(id);
    host.remove();
  }
}

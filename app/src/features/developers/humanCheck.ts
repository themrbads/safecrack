// The human check for registering as a developer: Cloudflare Turnstile, action "developer_register",
// which is what POST /developer/register verifies. Off when the build has no VITE_TURNSTILE_SITE_KEY
// (staging, local): then no script loads, no token is sent, and the Worker (which only demands one
// when its secret is set) lets the request through.
// The faucet has its own helper in lib/turnstile.ts (branch turnstile-widget, not on main yet). This
// one stays local to the portal so the two can merge in either order; fold them into one once both
// are on main by giving that helper an `action` argument.

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
export const REGISTER_ACTION = "developer_register";
export const HUMAN_CHECK_FAILED = "The human check didn't finish. Check your connection and try again.";
const CHECK_MS = 90_000;

export interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string | undefined;
  remove(widgetId: string): void;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const siteKey = (): string => {
  const v = (import.meta.env as Record<string, string | undefined>).VITE_TURNSTILE_SITE_KEY;
  return v ?? "";
};
/** Does registering need a token in this build? */
export const humanCheckOn = () => siteKey() !== "";

let loading: Promise<TurnstileApi> | null = null;
function loadScript(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const el = document.createElement("script");
    el.src = SCRIPT;
    el.async = true;
    el.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error(HUMAN_CHECK_FAILED)));
    el.onerror = () => {
      el.remove();
      reject(new Error(HUMAN_CHECK_FAILED));
    };
    document.head.appendChild(el);
  }).catch((e) => {
    loading = null; // an ad blocker or a bad connection: the next try loads it again
    throw e;
  });
  return loading;
}

/**
 * A fresh single-use token, drawn inside `host`. Cloudflare only shows something when it needs a tap.
 * Resolves with "" when the build has no site key. Rejects with plain words.
 */
export async function getRegisterToken(host: HTMLElement, theme: "light" | "dark" = "light"): Promise<string> {
  const key = siteKey();
  if (!key) return "";
  const api = await loadScript();
  return new Promise<string>((resolve, reject) => {
    let id: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const end = (done: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Removed on the next tick: a callback may run inside render() before the id is known.
      setTimeout(() => id && api.remove(id), 0);
      done();
    };
    const fail = () => {
      end(() => reject(new Error(HUMAN_CHECK_FAILED)));
      return true; // handled: Turnstile need not log it
    };
    try {
      id = api.render(host, {
        sitekey: key,
        action: REGISTER_ACTION,
        theme,
        appearance: "interaction-only",
        size: "flexible",
        retry: "never",
        "refresh-expired": "never",
        callback: (token: string) => end(() => resolve(token)),
        "error-callback": fail,
        "timeout-callback": fail,
        "expired-callback": fail,
      });
    } catch {
      fail();
      return;
    }
    if (settled) return;
    if (!id) fail();
    else timer = setTimeout(fail, CHECK_MS);
  });
}

// Cloudflare Turnstile in the browser: the human check the Worker demands before the faucet.
// Off unless the build has VITE_TURNSTILE_SITE_KEY and the "turnstile" flag is on; then nothing
// is loaded and no call goes to Cloudflare. The script loads once, only when a token is needed.
// Tokens are single-use and last 300 s, so every faucet attempt asks for a fresh one.

import { create } from "zustand";
import { isFlagOn } from "./analytics";
import { getTheme } from "./theme";

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
/** The widget's action; the Worker checks the token was made for the action it expects. */
const ACTION = "faucet";
/** Registering as a developer (POST /developer/register verifies this action). */
/** The actions a token can be made for (the Worker checks each). */
export type HumanAction = "faucet" | "referral" | "developer_register" | "assistant";
export const REGISTER_ACTION = "developer_register";
const SLOT_WAIT_MS = 5_000;
const CHECK_MS = 90_000;

export const HUMAN_CHECK_FAILED = "The human check didn't finish. Check your connection and try again.";
/** What the Worker says when the token is missing or was refused: worth one fresh check. */
export const needsFreshCheck = (message: string) => /complete the human check|human check failed/i.test(message);

export interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string | undefined;
  remove(widgetId: string): void;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const siteKey = () => import.meta.env.VITE_TURNSTILE_SITE_KEY || "";
/** Is the check required here? Staging and local builds have no key and skip it entirely. */
export const humanCheckOn = () => !!siteKey() && isFlagOn("turnstile");

/** "checking": running quietly. "needs-you": Cloudflare wants a tap, so the widget is showing. */
export type HumanPhase = "idle" | "checking" | "needs-you";
export const useHumanCheck = create<{ phase: HumanPhase }>(() => ({ phase: "idle" }));
const setPhase = (phase: HumanPhase) => useHumanCheck.setState({ phase });

// ---------- where the widget draws ----------
let slot: HTMLElement | null = null;
let slotWaiters: ((el: HTMLElement) => void)[] = [];
/** The HumanCheck component hands over its container here (null when it unmounts). */
export function setHumanSlot(el: HTMLElement | null) {
  slot = el;
  if (el) {
    const waiting = slotWaiters;
    slotWaiters = [];
    waiting.forEach((fn) => fn(el));
  }
}
function waitForSlot(): Promise<HTMLElement> {
  if (slot) return Promise.resolve(slot);
  return new Promise((resolve, reject) => {
    const fn = (el: HTMLElement) => {
      clearTimeout(t);
      resolve(el);
    };
    const t = setTimeout(() => {
      slotWaiters = slotWaiters.filter((w) => w !== fn);
      reject(new Error(HUMAN_CHECK_FAILED));
    }, SLOT_WAIT_MS);
    slotWaiters.push(fn);
  });
}

// ---------- the script, once ----------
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

// ---------- a token ----------
const inflight = new Map<HumanAction, Promise<string>>();

/**
 * A fresh single-use token for `action` (the faucet's by default). Two callers asking for the same
 * action at once share one check. Rejects with plain words.
 */
export function getHumanToken(action: HumanAction = ACTION): Promise<string> {
  let p = inflight.get(action);
  if (!p) {
    p = run(action).finally(() => {
      inflight.delete(action);
      if (inflight.size === 0) setPhase("idle");
    });
    inflight.set(action, p);
  }
  return p;
}

async function run(action: HumanAction): Promise<string> {
  setPhase("checking");
  const api = await loadScript();
  const host = await waitForSlot();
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
        sitekey: siteKey(),
        action,
        theme: getTheme(),
        appearance: "interaction-only",
        size: "flexible",
        retry: "never",
        "refresh-expired": "never",
        callback: (token: string) => end(() => resolve(token)),
        "error-callback": fail,
        "timeout-callback": fail,
        "expired-callback": fail,
        "before-interactive-callback": () => setPhase("needs-you"),
        "after-interactive-callback": () => setPhase("checking"),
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

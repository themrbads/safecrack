// Web Push in the browser: the permission prompt only after a tap, the subscription, and the
// states a screen has to explain. docs/research/web-push-vapid.md covers the protocol.
import { useCallback, useEffect, useState } from "react";
import { readText, writeText } from "../../lib/storage";
import { dropPushSubscription, getPushKey, savePushSubscription } from "./api";

export type PushState =
  | "checking"
  | "unsupported" // this browser has no Web Push
  | "needs-install" // iPhone and iPad only push from an installed web app
  | "unavailable" // the server has push off, or no signed-in session
  | "blocked" // the player said no in the browser; only browser settings can undo it
  | "off" // ready: nothing subscribed yet
  | "on"
  | "expired"; // we subscribed before, the browser lost it; offer again

export function urlBase64ToUint8Array(s: string): Uint8Array<ArrayBuffer> {
  const clean = s.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(clean + "=".repeat((4 - (clean.length % 4)) % 4));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const isInstalled = () =>
  matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

export const SUBSCRIBED_KEY = "safecrack.push.subscribed";

/** Pure: the state from what the browser and server say. */
export function pushStateFrom(i: {
  supported: boolean;
  ios: boolean;
  installed: boolean;
  serverOn: boolean;
  permission: NotificationPermission;
  subscribed: boolean;
  hadSubscription: boolean;
}): PushState {
  if (i.ios && !i.installed) return "needs-install";
  if (!i.supported) return "unsupported";
  if (!i.serverOn) return "unavailable";
  if (i.permission === "denied") return "blocked";
  if (i.subscribed && i.permission === "granted") return "on";
  return i.hadSubscription ? "expired" : "off";
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

export function usePush() {
  const [state, setState] = useState<PushState>("checking");
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const refresh = useCallback(async () => {
    const supported = pushSupported();
    const ios = isIos();
    const installed = isInstalled();
    if (ios && !installed) return setState("needs-install");
    if (!supported) return setState("unsupported");
    let serverOn = false;
    try {
      serverOn = (await getPushKey()).enabled;
    } catch {
      serverOn = false;
    }
    const sub = await currentSubscription().catch(() => null);
    setState(
      pushStateFrom({
        supported,
        ios,
        installed,
        serverOn,
        permission: Notification.permission,
        subscribed: !!sub,
        hadSubscription: readText(SUBSCRIBED_KEY) === "1",
      }),
    );
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Called from a tap on "Turn on alerts", never on page load. */
  const enable = useCallback(async () => {
    setWorking(true);
    setError(null);
    try {
      const { enabled, publicKey } = await getPushKey();
      if (!enabled || !publicKey) throw new Error("Alerts aren't switched on yet.");
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? "blocked" : "off");
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const sub =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) }));
      const j = sub.toJSON();
      if (!j.endpoint || !j.keys?.p256dh || !j.keys.auth) throw new Error("This browser gave an incomplete subscription.");
      await savePushSubscription({ endpoint: j.endpoint, keys: { p256dh: j.keys.p256dh, auth: j.keys.auth } });
      writeText(SUBSCRIBED_KEY, "1");
      setState("on");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  }, []);

  const disable = useCallback(async () => {
    setWorking(true);
    setError(null);
    try {
      const sub = await currentSubscription();
      if (sub) {
        await dropPushSubscription(sub.endpoint).catch(() => {});
        await sub.unsubscribe();
      }
      writeText(SUBSCRIBED_KEY, null);
      setState("off");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  }, []);

  return { state, error, working, enable, disable };
}

/** Sign-out hook: the Worker has no server-side sign-out hook, so the client removes this device. */
export async function dropThisDevice(): Promise<void> {
  if (!pushSupported() || readText(SUBSCRIBED_KEY) !== "1") return;
  const gone = (async () => {
    const sub = await currentSubscription();
    if (sub) await dropPushSubscription(sub.endpoint);
  })().catch(() => {});
  // Never hold up signing out: a stuck service worker or a slow network gives up after 2 s.
  await Promise.race([gone, new Promise((r) => setTimeout(r, 2000))]);
  writeText(SUBSCRIBED_KEY, null);
}

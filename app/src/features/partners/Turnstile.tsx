// Cloudflare Turnstile (free human check) for the apply form. Renders only when the build has a
// site key; without one the form sends no token, which the Worker accepts only where it has no
// TURNSTILE_SECRET (dev and staging) and refuses in production (fails closed).
import { useEffect, useRef } from "react";

declare global {
  interface Window {
    turnstile?: {
      render(
        el: HTMLElement,
        o: { sitekey: string; action: string; callback: (t: string) => void; "expired-callback": () => void },
      ): string;
      remove(id: string): void;
    };
  }
}

const SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY;

function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const found = document.querySelector<HTMLScriptElement>(`script[src="${SRC}"]`);
    const s = found ?? Object.assign(document.createElement("script"), { src: SRC, async: true });
    s.addEventListener("load", () => resolve());
    s.addEventListener("error", () => reject(new Error("Turnstile did not load")));
    if (!found) document.head.append(s);
  });
}

export const turnstileOn = () => !!SITE_KEY;

export function Turnstile({ onToken }: { onToken: (token: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!SITE_KEY || !box.current) return;
    let id: string | undefined;
    let gone = false;
    loadScript()
      .then(() => {
        if (gone || !box.current || !window.turnstile) return;
        id = window.turnstile.render(box.current, {
          sitekey: SITE_KEY,
          action: "partner_apply",
          callback: onToken,
          "expired-callback": () => onToken(""),
        });
      })
      .catch(() => onToken(""));
    return () => {
      gone = true;
      if (id) window.turnstile?.remove(id);
    };
  }, [onToken]);
  if (!SITE_KEY) return null;
  return <div ref={box} />;
}

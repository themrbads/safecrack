// What kind of device the page is on, as three separate facts rather than one guessed name:
//   form:   "phone" | "tablet" | "desktop", from the viewport width (follows rotation and resizing)
//   input:  "touch" | "mouse", from the primary pointer (follows a mouse being plugged in)
//   mobile: a hint for wording only ("tap" or "click"), never for layout or features
// The user agent string is not used: iPad Safari and iPhone "desktop site" both claim to be a Mac.
// Each fact is mirrored on <html> as data-form / data-input for CSS that needs it.

import { useEffect, useState } from "react";

const Q = {
  phone: "(max-width: 639px)",
  desktop: "(min-width: 1024px)",
  touch: "(pointer: coarse)",
};

export interface Device {
  form: "phone" | "tablet" | "desktop";
  input: "touch" | "mouse";
  mobile: boolean;
}

export function readDevice(): Device {
  const m = (q: string) => matchMedia(q).matches;
  const form = m(Q.desktop) ? "desktop" : m(Q.phone) ? "phone" : "tablet";
  const input = m(Q.touch) ? "touch" : "mouse";
  const hint = (navigator as Navigator & { userAgentData?: { mobile: boolean } }).userAgentData?.mobile;
  const mobile = hint ?? (navigator.maxTouchPoints > 1 && Math.min(screen.width, screen.height) < 600);
  return { form, input, mobile };
}

function mirror(d: Device) {
  document.documentElement.dataset.form = d.form;
  document.documentElement.dataset.input = d.input;
}

export function useDevice() {
  const [d, setD] = useState(() => {
    const now = readDevice();
    mirror(now);
    return now;
  });
  useEffect(() => {
    const lists = Object.values(Q).map((q) => matchMedia(q));
    const on = () => {
      const next = readDevice();
      mirror(next);
      setD((prev) => (prev.form === next.form && prev.input === next.input && prev.mobile === next.mobile ? prev : next));
    };
    lists.forEach((l) => l.addEventListener("change", on));
    return () => lists.forEach((l) => l.removeEventListener("change", on));
  }, []);
  return d;
}

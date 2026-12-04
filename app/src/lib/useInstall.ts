// The browser's own install offer (Chrome, Edge, Android). iPhone Safari has none, so we explain instead.
// The offer arrives once per page load, so it is kept here for every screen that shows Install.

import { create } from "zustand";
import { track } from "./analytics";

type InstallPrompt = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

const useOffer = create<{ offer: InstallPrompt | null }>(() => ({ offer: null }));

addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  useOffer.setState({ offer: e as InstallPrompt });
});
addEventListener("appinstalled", () => {
  useOffer.setState({ offer: null });
  track("installed");
});

async function install() {
  const { offer } = useOffer.getState();
  if (!offer) return;
  track("install_prompted");
  offer.prompt();
  await offer.userChoice;
  useOffer.setState({ offer: null });
}

export function useInstall() {
  const offer = useOffer((o) => o.offer);
  const installed =
    matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  return {
    canInstall: !!offer && !installed,
    iosHint: ios && !installed,
    install,
  };
}

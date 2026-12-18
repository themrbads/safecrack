// Sharing (flag "sharing"): one sheet for every share in the app. A screen calls
// useShare().open({kind, ...}); the sheet offers X, Telegram, Discord (copy text + link),
// the phone's share sheet and copy link, and tracks share_clicked with the kind and channel.
// Links and texts come from @safecrack/shared/share, the same code the Worker's preview tags use.

import { intentUrl, pasteText, type ShareChannel, type ShareInput, type ShareTarget, shareTarget } from "@safecrack/shared/share";
import { create } from "zustand";
import { track } from "../../lib/analytics";
import { API } from "../../lib/api";
import { accountBase } from "../../lib/auth";
import { useFlag } from "../../lib/flags";
import { useUi } from "../../state/ui";

/** Origin plus the build's base path (GitHub Pages serves the app under /safecrack/). */
export const shareOrigin = () => location.origin + import.meta.env.BASE_URL.replace(/\/$/, "");

/** Card previews exist only where the Worker serves the app (same origin as /api/v1). */
export function cardUrl(t: Pick<ShareTarget, "cardId">): string | null {
  const base = accountBase(API);
  if (!base || new URL(base, location.href).origin !== location.origin) return null;
  return `${location.origin}/og/${t.cardId}.png`;
}

interface SheetState {
  target: ShareTarget | null;
  show(t: ShareTarget): void;
  close(): void;
}

export const useShareSheet = create<SheetState>((set) => ({
  target: null,
  show: (target) => set({ target }),
  close: () => set({ target: null }),
}));

/** Which channels this browser can use, in the order the sheet shows them. */
export function channels(nav: Navigator = navigator): ShareChannel[] {
  const list: ShareChannel[] = [];
  if (typeof nav.share === "function") list.push("native");
  list.push("x", "telegram", "discord", "copy");
  return list;
}

export async function shareTo(channel: ShareChannel, t: ShareTarget): Promise<void> {
  track("share_clicked", { kind: t.kind, channel });
  const say = useUi.getState().say;
  const intent = intentUrl(channel, t);
  if (intent) {
    window.open(intent, "_blank", "noopener,noreferrer");
    return;
  }
  if (channel === "native") {
    try {
      await navigator.share({ title: t.title, text: t.text, url: t.url });
    } catch {
      /* the share sheet was dismissed */
    }
    return;
  }
  try {
    await navigator.clipboard.writeText(channel === "discord" ? pasteText(t) : t.url);
    say(channel === "discord" ? "Text and link copied. Paste them in Discord." : "Link copied.");
  } catch {
    say("Couldn't copy. Select the link in the box and copy it.", "bad");
  }
}

/** `enabled` is the sharing flag; `open` shows the sheet for a share input. */
export function useShare() {
  const enabled = useFlag("sharing");
  const show = useShareSheet((s) => s.show);
  return { enabled, open: (input: ShareInput) => show(shareTarget(shareOrigin(), input)) };
}

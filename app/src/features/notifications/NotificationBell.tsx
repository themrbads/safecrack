import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";
import { Icon } from "../../components/Icon";
import { useFlag } from "../../lib/flags";
import { getUnread, notifyBase } from "./api";

export const UNREAD_KEY = ["notifications", "unread"] as const;
const POLL_MS = 60_000;

/** "99+" past 99; the server counts to 100. */
export const badge = (n: number) => (n > 99 ? "99+" : String(n));

/** The header bell. Hidden until the `notifications` flag is on and the build has an account server. */
export function NotificationBell() {
  const on = useFlag("notifications");
  const enabled = on && !!notifyBase();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { data } = useQuery({
    queryKey: UNREAD_KEY,
    queryFn: getUnread,
    enabled,
    refetchInterval: () => (document.visibilityState === "visible" ? POLL_MS : false),
    refetchOnWindowFocus: true,
    staleTime: 15_000,
    retry: false,
  });
  if (!enabled) return null;
  const count = data?.count ?? 0;
  return (
    <button
      type="button"
      className={`icon-btn bell${pathname === "/notifications" ? " is-here" : ""}`}
      onClick={() => navigate("/notifications")}
      aria-label={count ? `Notifications, ${badge(count)} unread` : "Notifications"}
      title="Notifications"
    >
      <Icon name="Bell" />
      {count > 0 && (
        <span className="bell-badge" aria-hidden="true">
          {badge(count)}
        </span>
      )}
    </button>
  );
}

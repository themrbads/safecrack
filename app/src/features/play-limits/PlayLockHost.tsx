import { type ReactNode, useEffect, useState } from "react";
import { useLocation } from "react-router";
import { useRefusal } from "../../lib/play-refusal";
import { useSecurityConfig } from "../legal/security";
import { useLimits } from "./api";
import { PlayLock } from "./PlayLock";
import { activeLock } from "./rules";

/** Screens where a ticket is bought. Everything else (wallet, chat, settings) keeps working in a cool-off. */
export const isPlayPath = (path: string) => path === "/" || path === "/tail" || path === "/modes" || path.startsWith("/modes/");

/**
 * Wraps the routed screen: while a cool-off or daily limit is in force, the play screens show the
 * lock screen instead. The server stays the judge; this only explains what it will refuse.
 */
export function PlayLockHost({ children }: { children: ReactNode }) {
  const on = useSecurityConfig().data?.playLimits === true;
  const state = useLimits(on).data;
  const refusal = useRefusal((r) => r.refusal);
  const { pathname } = useLocation();
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30_000);
    return () => clearInterval(id);
  }, []);
  const lock = on ? activeLock(state, refusal, now) : null;
  return lock && isPlayPath(pathname) ? <PlayLock lock={lock} /> : children;
}

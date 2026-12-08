// What the Worker says is switched on (GET /api/v1/security/config), and the age-gate answer kept
// in this browser. Everything fails closed: no answer, an error or a non-JSON reply means "off".
import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { LEGAL_VERSION, type LegalStatus, type SecurityConfig } from "../../../../packages/shared/src/security";
import { signInListeners } from "../../lib/auth";
import { readText, writeText } from "../../lib/storage";
import { sapi } from "../safety/api";

export const GATE_KEY = "sc_age_gate";

export async function fetchSecurityConfig(): Promise<SecurityConfig> {
  const closed = { ageGate: false, playLimits: false, legalVersion: LEGAL_VERSION };
  try {
    const c = await sapi<Partial<SecurityConfig>>("/security/config");
    return {
      ageGate: c.ageGate === true,
      playLimits: c.playLimits === true,
      legalVersion: typeof c.legalVersion === "string" && c.legalVersion ? c.legalVersion : LEGAL_VERSION,
    };
  } catch {
    return closed;
  }
}

/** The switches. `data` is undefined while loading; a failed load resolves to everything off. */
export function useSecurityConfig() {
  return useQuery({ queryKey: ["security", "config"], queryFn: fetchSecurityConfig, staleTime: 5 * 60_000, retry: false });
}

export type GateAnswer = { kind: "ok"; version: string } | { kind: "declined" } | null;

export function readGateAnswer(): GateAnswer {
  const raw = readText(GATE_KEY);
  if (raw === "declined") return { kind: "declined" };
  if (raw?.startsWith("ok:")) return { kind: "ok", version: raw.slice(3) };
  return null;
}

// A tiny store so the gate, the exit screen and the app shell see the same answer.
const listeners = new Set<() => void>();
let answer: GateAnswer = readGateAnswer();
export function setGateAnswer(next: GateAnswer) {
  answer = next;
  writeText(GATE_KEY, next === null ? null : next.kind === "ok" ? `ok:${next.version}` : "declined");
  for (const fn of listeners) fn();
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const useGateAnswer = () => useSyncExternalStore(subscribe, () => answer);

/** For tests: forget what this module read from storage. */
export function resetGateAnswer() {
  answer = readGateAnswer();
  for (const fn of listeners) fn();
}

export type GateStatus = "pending" | "ask" | "declined" | "open";

/**
 * pending: the switches have not arrived yet (hold wallet setup). ask: show the dialog.
 * declined: show the exit screen. open: the gate is off, or this version was confirmed.
 */
export function useGateStatus(): GateStatus {
  const cfg = useSecurityConfig();
  const a = useGateAnswer();
  if (cfg.isPending) return "pending";
  if (!cfg.data?.ageGate) return "open";
  if (a?.kind === "declined") return "declined";
  if (a?.kind === "ok" && a.version === cfg.data.legalVersion) return "open";
  return "ask";
}

/** Records the player's acceptance once they are signed in (and again after each sign-in). */
export async function syncAcceptance(): Promise<void> {
  const a = readGateAnswer();
  if (a?.kind !== "ok") return;
  try {
    const st = await sapi<LegalStatus>("/legal/status");
    if (!st.enabled || st.accepted) return;
    await sapi("/legal/accept", "POST", { version: st.version, over18: true });
  } catch {
    /* signed out (401) or the Worker is off: nothing to record yet */
  }
}

export function onSignedIn(fn: () => void) {
  signInListeners.add(fn);
  return () => void signInListeners.delete(fn);
}

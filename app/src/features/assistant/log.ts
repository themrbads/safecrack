// The conversation lives in this tab only (sessionStorage). Nothing about it is sent anywhere
// except the question being asked.

import type { AskReply } from "./api";

export type Message =
  | { id: string; role: "you"; text: string }
  | { id: string; role: "assistant"; reply: AskReply }
  | { id: string; role: "problem"; text: string };

const KEY = "safecrack.assistant.log";
const KEEP = 24;

export function loadLog(): Message[] {
  try {
    const raw = sessionStorage.getItem(KEY);
    const v: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? (v as Message[]).slice(-KEEP) : [];
  } catch {
    return [];
  }
}

export function saveLog(log: readonly Message[]) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(log.slice(-KEEP)));
  } catch {
    /* storage blocked: the conversation just won't survive a reload */
  }
}

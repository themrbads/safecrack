// Owned by workstream: profiles-stats. Profile sections that later workstreams fill.
// Each provider is one line in `sectionProviders`, e.g. progression adds level and achievements,
// tournaments adds tournament history. Until then the profile shows each section's empty state.
import type { Env } from "../lib/env";

/** One piece of on-chain evidence for an achievement (a transaction signature). */
export interface Evidence {
  signature: string;
  /** What the transaction shows, e.g. "perfect ticket in vault 1234". */
  label?: string;
}

export interface Achievement {
  id: string;
  name: string;
  description?: string;
  earnedAt: number;
  /** No signature, no "verified" label (brief item 6, F4.3.07). */
  evidence: Evidence[];
}

export interface HistoryEntry {
  id: string;
  name: string;
  at: number;
  /** Place, score or result in plain words. */
  result?: string;
}

export interface ProfileSections {
  level: { level: number; xp: number; nextLevelXp: number | null } | null;
  achievements: Achievement[];
  tournaments: HistoryEntry[];
  competitions: HistoryEntry[];
  communities: HistoryEntry[];
  challenges: HistoryEntry[];
}

export type SectionProvider = (env: Env, wallet: string) => Promise<Partial<ProfileSections>>;

/** Keep sorted by owner; one line per workstream. A provider that throws is skipped. */
export const sectionProviders: { owner: string; load: SectionProvider }[] = [];

export const emptySections = (): ProfileSections => ({
  level: null,
  achievements: [],
  tournaments: [],
  competitions: [],
  communities: [],
  challenges: [],
});

export type ServedSections = Omit<ProfileSections, "achievements"> & {
  achievements: (Achievement & { verified: boolean })[];
};

/** Sections as served: achievements get `verified` only when they carry a signature. */
export async function loadSections(
  env: Env,
  wallet: string,
  providers = sectionProviders,
): Promise<ServedSections> {
  const out = emptySections();
  for (const p of providers) {
    try {
      Object.assign(out, await p.load(env, wallet));
    } catch {
      // A broken section must not take the profile down; it shows its empty state.
    }
  }
  return {
    ...out,
    achievements: out.achievements.map((a) => ({
      ...a,
      evidence: a.evidence.filter((e) => typeof e.signature === "string" && e.signature.length > 0),
      verified: a.evidence.some((e) => typeof e.signature === "string" && e.signature.length > 0),
    })),
  };
}

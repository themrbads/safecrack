// Owned by workstream: ai-market-community. Trending topics without a model (F7.4.03): count
// normalised words and two-word phrases across a day's posts, once per post, and keep the top few.
import { cleanPostText } from "./sanitize";

const STOP = new Set(
  `a about above after again all also am an and any are as at be because been before being but by
  can could did do does doing done down for from get got had has have he her here him his how i if
  in into is it its just like me more most my no not of off on one only or other our out over really
  she so some such than that the their them then there these they this those to too up us very was
  we were what when where which while who why will with would you your yours yeah yes ok okay lol
  thanks thank please im ive dont cant didnt thats its still even much many lot new now people
  think know want need going back time today round vault vaults pot call calls ticket tickets
  anyone someone good great nice best well will make made way see`.split(/\s+/),
);

const MAX_TERM_CHARS = 24;

/** Lowercase words of 3 to 20 letters or digits (keeps tickers like "sol" and "btc"). */
export function wordsOf(text: string): string[] {
  return (
    cleanPostText(text, 600)
      .toLowerCase()
      .match(/[a-z0-9][a-z0-9']{1,19}/g) ?? []
  )
    .map((w) => w.replace(/'/g, ""))
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w));
}

/** Terms in one post (unigrams and bigrams, stop words dropped), each counted once. */
export function termsOf(text: string): Set<string> {
  const words = wordsOf(text);
  const out = new Set<string>();
  words.forEach((w, i) => {
    if (!STOP.has(w)) out.add(w);
    const next = words[i + 1];
    if (next && !STOP.has(w) && !STOP.has(next)) out.add(`${w} ${next}`);
  });
  return out;
}

export interface TermCount {
  term: string;
  posts: number;
}

/**
 * The top `limit` terms that at least `minPosts` different posts used. A bigram beats its own
 * words when it is as common ("dip buyers" drops "dip" and "buyers" if they only occur together).
 */
export function topTerms(texts: string[], limit = 10, minPosts = 2): TermCount[] {
  const counts = new Map<string, number>();
  for (const t of texts) {
    for (const term of termsOf(t)) counts.set(term, (counts.get(term) ?? 0) + 1);
  }
  const all = [...counts]
    .filter(([term, n]) => n >= minPosts && term.length <= MAX_TERM_CHARS)
    .map(([term, posts]) => ({ term, posts }));
  const bigrams = all.filter((c) => c.term.includes(" "));
  const kept = all.filter((c) => {
    if (c.term.includes(" ")) return true;
    return !bigrams.some((b) => b.posts >= c.posts && b.term.split(" ").includes(c.term));
  });
  return kept.sort((a, b) => b.posts - a.posts || (a.term < b.term ? -1 : 1)).slice(0, limit);
}

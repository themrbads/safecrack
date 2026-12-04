// The app was called Potshot before it became Safecrack. Saved data under the old
// "potshot." keys moves to "safecrack." once, so players keep their wallet, tickets
// and settings. Imported first by both pages, before anything reads localStorage.

try {
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith("potshot.")) continue;
    const next = "safecrack." + key.slice("potshot.".length);
    const value = localStorage.getItem(key);
    if (value !== null && localStorage.getItem(next) === null) localStorage.setItem(next, value);
    localStorage.removeItem(key);
  }
} catch {
  /* storage blocked: nothing to move */
}

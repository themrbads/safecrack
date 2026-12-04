// Money figures: the value snaps to its new text (no rolling digits, no count-up), so the
// number on screen is always the real one. Screen readers get the same plain text.

export function renderRoll(el: HTMLElement, text: string) {
  if (el.textContent === text) return;
  el.textContent = text;
  el.setAttribute("aria-label", text);
}

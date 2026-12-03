// Tote-board numbers: every digit is a 0–9 strip that slides to its value,
// so a growing pot visibly rolls up. Screen readers get the plain text.

const STRIP = Array.from({ length: 10 }, (_, d) => `<span>${d}</span>`).join("");

export function renderRoll(el, text) {
  el.setAttribute("aria-label", text);
  let box = el.querySelector(".roll");
  if (!box || box.dataset.shape !== shape(text)) {
    el.innerHTML = `<span class="roll" aria-hidden="true" data-shape="${shape(text)}">${[...text]
      .map((c) => (/\d/.test(c) ? `<span class="roll-digit"><span class="roll-strip">${STRIP}</span></span>` : `<span class="roll-static">${c}</span>`))
      .join("")}</span>`;
    box = el.querySelector(".roll");
    // Start from zero and roll on the next frame, so the first value also rolls in.
    requestAnimationFrame(() => requestAnimationFrame(() => place(box, text)));
    return;
  }
  place(box, text);
}

const shape = (text) => text.replace(/\d/g, "0");

function place(box, text) {
  const strips = box.querySelectorAll(".roll-strip");
  let i = 0;
  for (const c of text) if (/\d/.test(c)) strips[i++].style.transform = `translateY(-${Number(c)}em)`;
}

// Sound and touch feedback for the tumblers. Sounds are made on the fly with Web Audio
// (no files to download). Sound and vibration are separate switches, both on unless the
// player turns them off, and every call is a no-op where the browser can't do it. Browsers keep audio silent until the first tap
// anyway, and every sound here answers a tap or a result, so nothing plays out of nowhere.

import { readText, writeText } from "./storage";

const KEY = "safecrack.sound.v1";
// Vibration had no key of its own when one switch covered both, so it starts where sound was.
const BUZZ_KEY = "safecrack.vibrate.v1";
let ctx: AudioContext | null = null;
let on = readText(KEY) !== "0";
let buzzOn = (readText(BUZZ_KEY) ?? readText(KEY)) !== "0";

export const soundOn = () => on;
export const vibrationOn = () => buzzOn;
export function setSound(v: boolean) {
  on = v;
  writeText(KEY, v ? "1" : "0");
  if (v) click(0, { freq: 2800 });
}
export function setVibration(v: boolean) {
  buzzOn = v;
  writeText(BUZZ_KEY, v ? "1" : "0");
  if (v) buzz(8);
}

// Before the player's first tap the browser blocks audio and vibration anyway (and logs
// a warning for each try), so stay silent until then.
const active = () => (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive !== false;

function audio() {
  if (!on || !active()) return null;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

// A short filtered noise burst: the click of a tumbler pin dropping.
function click(at: number, { freq = 2400, gain = 0.25, len = 0.035 } = {}) {
  const a = audio();
  if (!a) return;
  const t = a.currentTime + at;
  const buf = a.createBuffer(1, Math.ceil(a.sampleRate * len), a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 3;
  const src = a.createBufferSource();
  src.buffer = buf;
  const bp = a.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = freq;
  bp.Q.value = 3;
  const g = a.createGain();
  g.gain.value = gain;
  src.connect(bp).connect(g).connect(a.destination);
  src.start(t);
}

function tone(at: number, freq: number, len: number, { type = "sine" as OscillatorType, gain = 0.12 } = {}) {
  const a = audio();
  if (!a) return;
  const t = a.currentTime + at;
  const o = a.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  const g = a.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  o.connect(g).connect(a.destination);
  o.start(t);
  o.stop(t + len + 0.02);
}

const buzz = (pattern: number | number[]) => {
  if (!buzzOn || !active()) return;
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* not supported */
  }
};

/** A tumbler set by the player. */
export function tick(yes = true) {
  click(0, { freq: yes ? 2800 : 1900 });
  buzz(8);
}

/** One tumbler resolving in a reveal. `hit` says whether it matched the player's pick. */
export function resolve(hit: boolean) {
  click(0, { freq: 1400, gain: 0.35, len: 0.05 });
  if (hit) tone(0.02, 880, 0.18, { gain: 0.06 });
  buzz(hit ? 14 : 6);
}

/** The heavy door: the vault held. */
export function thud() {
  tone(0, 70, 0.45, { type: "triangle", gain: 0.3 });
  click(0, { freq: 300, gain: 0.4, len: 0.12 });
  buzz([30, 40, 30]);
}

/** The door swings open. */
export function fanfare() {
  [523, 659, 784, 1047].forEach((f, i) => tone(i * 0.09, f, 0.5, { type: "triangle", gain: 0.09 }));
  buzz([20, 50, 20, 50, 60]);
}

/** A ticket went in. */
export function lockIn() {
  click(0, { freq: 1100, gain: 0.35, len: 0.06 });
  click(0.09, { freq: 2200, gain: 0.25 });
  buzz([10, 40, 18]);
}

// Morse ident: codes, near-miss letters, display text and tone timing. Pure.

// ITU letters only.
export const MORSE = {
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---',
  K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-',
  U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
};
const LETTER = Object.fromEntries(Object.entries(MORSE).map(([k, v]) => [v, k]));

// Every code one edit away: one symbol substituted, deleted or inserted, or two adjacent symbols swapped.
function edits(code) {
  const out = new Set();
  for (let i = 0; i < code.length; i++) {
    out.add(code.slice(0, i) + (code[i] === '.' ? '-' : '.') + code.slice(i + 1));
    out.add(code.slice(0, i) + code.slice(i + 1));
    if (i + 1 < code.length && code[i] !== code[i + 1]) out.add(code.slice(0, i) + code[i + 1] + code[i] + code.slice(i + 2));
  }
  for (let i = 0; i <= code.length; i++) for (const c of '.-') out.add(code.slice(0, i) + c + code.slice(i));
  return out;
}

// Letters whose code is one edit away (V ...- → F ..-. by a swap; A .- → U ..- by an insert).
export function nearLetters(letter) {
  return [...edits(MORSE[letter])].map((c) => LETTER[c]).filter((l) => l && l !== letter).sort();
}

// Tone schedule at wpm (PARIS timing): dot 1u, dash 3u, 1u between symbols, 3u between letters; u = 1.2 / wpm s.
export function schedule(ident, wpm = 7) {
  const u = 1.2 / wpm;
  const tones = [];
  let t = 0;
  for (const [i, ch] of [...ident].entries()) {
    if (i) t += 2 * u;
    for (const sym of MORSE[ch]) {
      const dur = sym === '.' ? u : 3 * u;
      tones.push({ at: t, dur });
      t += dur + u;
    }
  }
  return { tones, total: t - u };
}

export const codeText = (ident) => [...ident].map((c) => MORSE[c].replace(/\./g, '·').replace(/-/g, '−')).join('   ');

// Screen-reader text for codeText output: '−··· ···− ·−' → 'dah-di-di-dit, di-di-di-dah, di-dah'.
export const spokenCode = (text) => text.split(/\s+/).filter(Boolean)
  .map((g) => [...g].map((c, i) => (c === '−' ? 'dah' : i === g.length - 1 ? 'dit' : 'di')).join('-')).join(', ');

export function gradeIdent(want, got) {
  const g = String(got ?? '').trim().toUpperCase();
  if (!g) return 'missing ident';
  if (g === want) return null;
  if (g.length !== want.length || !/^[A-Z]+$/.test(g)) return `ident has ${want.length} letters`; // letters only: no stray comma in a label
  const i = [...want].findIndex((c, k) => c !== g[k]);
  return `letter ${i + 1} misheard (${g[i]} for ${want[i]})`;
}

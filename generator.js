// Scenarios, questions and distractors. Pure: all randomness comes from `rng`.
import {
  norm, sdiff, fmt, interception, interceptText, holding, holdText,
  ENTRIES, EITHER_PAIRS, entryInitial, cdiReading,
  mirrorRadial, READ_MISTAKES, readableNeedle, gradeRadial, gradeFlag, gradeFreeInput,
  eitherZone, timeToGo, turnAfterMinute, gradeTime, gradeTurn,
} from './rules.js';
import { defaults } from './store.js';
import { nearLetters, codeText, gradeIdent } from './morse.js';

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1)); // inclusive
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
function shuffle(rng, arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// |Δ| ranges per band, keeping 2° away from 15/30/70 and away from 0/180.
export const BANDS = {
  correction: [2, 12],
  '45': [17, 28],
  '90/45': [32, 68],
  overstation: [72, 175],
};

const DEFAULT_FILTERS = defaults().settings.filters;
const INBOUND_BANDS = ['correction', '45', '90/45']; // inbound has no over-station band
const only = (all, chosen) => all.filter((x) => chosen.includes(x)); // keeps the canonical draw order
const bandsFor = (dir, bands) => only(dir === 'inbound' ? INBOUND_BANDS : Object.keys(BANDS), bands);
const filtersOf = (settings) => ({ ...DEFAULT_FILTERS, ...settings.filters });

const CDI = ['hsi', 'dicdi', 'vor']; // displays with a course needle and a TO/FROM flag

const KEY_KIND = { holding: 'hold', radial: 'radial', chain: 'chain', morse: 'morse' }; // other stat keys are interception bands

// Chains intercept inbound (correction / 45 / 90-45) or outbound over-station (decision), then hold.
const chainBands = (dir, bands) => only(dir === 'inbound' ? INBOUND_BANDS : ['overstation'], bands);

// Exam-style extra parts, in the order the reference questions ask them. Every eligible question asks
// every ticked extra (decision). [] = a v2 question.
function asksFor(settings, kind, display) {
  const ex = settings.extras ?? [];
  const a = [];
  if (kind === 'radial' || (ex.includes('radial') && display !== 'numbers')) a.push('radial');
  // Interactive OBS: the flag follows the user's OBS, so it is never asked (decision).
  if (ex.includes('flag') && CDI.includes(display) && settings.cdiMode !== 'interactive') a.push('flag');
  if (ex.includes('arrival') && kind === 'hold') a.push('time');
  if (ex.includes('arrival') && (kind === 'hold' || kind === 'chain')) a.push('turn'); // chains: turn only (decision)
  return a;
}

// A reading part needs an exact answer: P sits on the card's 5° ticks, or (deflected) the OBS does and
// the needle is whole dots off. Interactive keeps a random starting OBS; P is still on the grid.
function readable(rng, settings, display, flag) {
  const mode = settings.cdiMode ?? 'centered';
  const cdi = CDI.includes(display);
  if (cdi && mode === 'deflected') {
    const obs = 5 * int(rng, 0, 71);
    const dev = (rng() < 0.5 ? -1 : 1) * pick(rng, [2, 4, 6, 8]);
    return { obs, P: flag === 'FROM' ? norm(obs - dev) : norm(obs + dev + 180) }; // cdiReading inverted
  }
  const P = 5 * int(rng, 0, 71);
  return cdi && mode === 'interactive' ? { P, obs: int(rng, 0, 359) } : { P };
}

// Interception fields. P === null: v1 draw order (radial first). Otherwise the radial is built around P.
function interceptFields(rng, f, bandsOf, P) {
  const dir = pick(rng, only(['inbound', 'outbound'], f.dirs).filter((d) => bandsOf(d).length));
  const [lo, hi] = BANDS[pick(rng, bandsOf(dir))];
  const radial0 = P === null ? int(rng, 0, 359) : null;
  const off = (rng() < 0.5 ? -1 : 1) * int(rng, lo, hi);
  return {
    radial: P === null ? radial0 : norm(P - off),
    dir,
    pos: P === null ? norm(radial0 + off) : P,
    phrasing: pick(rng, only(['radial', 'q'], f.phrasings)),
    dist: int(rng, 30, 120) / 10,
    hdg: int(rng, 0, 359),
    gs: pick(rng, [90, 100, 110, 120, 140]),
  };
}

// Holding angle d: ~20% (or ~80% with boundaryFocus) inside a ±5° either zone. Arrival questions are
// never in one (either pairs turn different ways after one minute), so they redraw until clear.
function drawD(rng, f, arrival) {
  if (!arrival) return rng() < (f.boundaryFocus ? 0.8 : 0.2) ? pick(rng, [110, 180, 290]) + int(rng, -5, 5) : int(rng, 0, 359);
  let d;
  do d = int(rng, 0, 359); while (eitherZone(d));
  return d;
}

// Holding fields. trk === null: v1 draw order (inbound first). Otherwise inbound is built around trk.
function holdFields(rng, f, { trk = null, arrival = false } = {}) {
  const inbound0 = trk === null ? int(rng, 0, 359) : null;
  const turn = pick(rng, only(['std', 'nonstd'], f.turns));
  const sgn = turn === 'std' ? 1 : -1;
  const d = drawD(rng, f, arrival);
  return trk === null
    ? { inbound: inbound0, turn, trk: norm(inbound0 + sgn * d) }
    : { inbound: norm(trk - sgn * d), turn, trk };
}

// Station arrival: GS and a whole half-minute; dist is rounded to 0.1 NM and the answer recomputed from it.
function arrival(rng) {
  const gs = pick(rng, [90, 120, 150, 180]);
  const t = int(rng, 1, 8) / 2;
  return { dist: Math.round((gs * t) / 6) / 10, gs };
}

const randomIdent = (rng) => Array.from({ length: 3 }, () => String.fromCharCode(65 + int(rng, 0, 25))).join('');

// settings: { types, display, instruments, filters?, extras?, cdiMode? } — see store.js defaults().
export function makeScenario(rng, settings, id, stats = null) {
  const f = filtersOf(settings);
  const types = settings.display === 'numbers' ? settings.types.filter((t) => t !== 'radial') : settings.types;
  // Adaptive: pick the stat key first (weighted toward weak spots), then build a scenario for it.
  const key = settings.adaptive && stats ? pickWeighted(rng, eligibleKeys(settings), stats) : null;
  const kind = key ? KEY_KIND[key] ?? 'intercept' : pick(rng, types);
  if (kind === 'morse') return { id, kind, display: 'numbers', ident: randomIdent(rng) };
  const bands = key && !KEY_KIND[key] ? [key] : f.bands;
  // HSI, DI+CDI and VOR only show VOR holds, so NDB-only holds stay on the RMI or numbers.
  const vorOk = kind !== 'hold' || f.navs.includes('VOR');
  const display = kind === 'radial'
    ? pick(rng, settings.instruments)
    : pickDisplay(rng, vorOk ? settings : { ...settings, instruments: only(['rmi'], settings.instruments) });
  const flag = pick(rng, ['TO', 'FROM']);
  const asks = asksFor(settings, kind, display);
  const { P = null, obs } = asks.includes('radial') ? readable(rng, settings, display, flag) : {};
  const s = { id, kind, display, flag };
  if (kind === 'radial') {
    Object.assign(s, { pos: P, hdg: int(rng, 0, 359) });
  } else if (kind === 'hold') {
    Object.assign(s, holdFields(rng, f, { trk: P === null ? null : norm(P + 180), arrival: asks.includes('time') }));
    s.nav = display === 'rmi' || display === 'numbers' ? pick(rng, only(['NDB', 'VOR'], f.navs)) : 'VOR';
    s.hdg = s.trk;
    if (asks.includes('time')) Object.assign(s, arrival(rng));
  } else {
    Object.assign(s, interceptFields(rng, f, (d) => (kind === 'chain' ? chainBands(d, bands) : bandsFor(d, bands)), P));
    if (kind === 'chain') {
      // Track to the fix: the inbound track once established, or QDM K for over-station.
      const T = s.dir === 'inbound' ? norm(s.radial + 180) : norm(s.pos + 180);
      const { inbound, turn } = holdFields(rng, f, { trk: T, arrival: asks.includes('turn') });
      s.hold = { inbound, turn };
    }
  }
  if (asks.length) s.asks = asks;
  if (P !== null) {
    if (obs !== undefined) s.obs = obs;
    return s;
  }
  return withObs(rng, settings, s);
}

// cdiMode on HSI / DI+CDI / VOR: 'deflected' sets the OBS 1–4 whole dots (2° each) off your radial (FROM)
// or QDM (TO), keeping the flag; 'interactive' starts from a random OBS the user turns to centre.
function withObs(rng, settings, s) {
  const mode = settings.cdiMode ?? 'centered';
  if (mode === 'centered' || !CDI.includes(s.display)) return s;
  const { P, qdm } = instrumentState(s);
  s.obs = mode === 'interactive'
    ? int(rng, 0, 359)
    : norm((s.flag === 'FROM' ? P : qdm) + (rng() < 0.5 ? -1 : 1) * pick(rng, [2, 4, 6, 8]));
  return s;
}

function pickDisplay(rng, { display, instruments }) {
  if (display === 'numbers' || instruments.length === 0) return 'numbers';
  if (display === 'instruments') return pick(rng, instruments);
  return pick(rng, ['numbers', ...instruments]);
}

// Why the current settings cannot start a session ('' when they can).
export function setupError(s) {
  const f = filtersOf(s);
  if (s.types.length === 0) return 'Pick at least one exercise.';
  if (s.display !== 'numbers' && s.instruments.length === 0 && !s.types.every((t) => t === 'morse')) return 'Pick at least one instrument, or switch to Numbers.';
  if (s.types.length === 1 && s.types[0] === 'radial' && s.display === 'numbers') return 'Radial reading needs an instrument display.';
  if (s.types.includes('intercept')) {
    if (!f.bands.length) return 'Pick at least one interception band.';
    if (!f.dirs.length) return 'Pick inbound, outbound or both.';
    if (!f.phrasings.length) return 'Pick at least one phrasing (radial or QDM / QDR).';
    if (!f.dirs.some((d) => bandsFor(d, f.bands).length)) return 'Inbound interception has no over-station band.';
  }
  if (s.types.includes('hold')) {
    if (!f.turns.length) return 'Pick STD, Non-STD or both.';
    if (!f.navs.length) return 'Pick VOR, NDB or both.';
    if (s.display === 'instruments' && !f.navs.includes('VOR') && !s.instruments.includes('rmi')) {
      return 'NDB holdings require RMI or Numbers display.';
    }
  }
  if (s.types.includes('chain')) {
    if (!f.turns.length) return 'Pick STD, Non-STD or both.';
    if (!f.phrasings.length) return 'Pick at least one phrasing (radial or QDM / QDR).';
    if (!f.dirs.some((d) => chainBands(d, f.bands).length)) return 'Chained questions need inbound or over-station interception.';
  }
  return '';
}

// Stat keys (see buildQuestion's statKey) that the current types and filters can produce.
export function eligibleKeys(settings) {
  const f = filtersOf(settings);
  const keys = settings.types.includes('intercept')
    ? ['correction', '45', '90/45', 'overstation'].filter((b) => f.bands.includes(b) && f.dirs.some((d) => bandsFor(d, [b]).length))
    : [];
  if (settings.types.includes('hold')) keys.push('holding');
  if (settings.types.includes('chain') && f.dirs.some((d) => chainBands(d, f.bands).length)) keys.push('chain');
  if (settings.types.includes('radial') && settings.display !== 'numbers') keys.push('radial');
  if (settings.types.includes('morse')) keys.push('morse');
  return keys;
}

// How much to drill a stat key: unseen first, then by error rate and slowness; never below 0.5.
export function statWeight(st) {
  if (!st || !(st.total > 0)) return 3;
  const acc = st.correct / st.total; // 0..1
  const avgSec = st.ms / st.total / 1000;
  const errorTerm = (1 - acc) * 4; // 0..4
  const speedTerm = Math.min(avgSec / 30, 1.5); // 0..1.5
  return 0.5 + errorTerm + speedTerm;
}

// All-time totals; weakest = the answered key the adaptive drill would weight most.
export function summarize(stats) {
  const seen = Object.entries(stats).filter(([, v]) => v && v.total > 0);
  const t = { correct: 0, total: 0, ms: 0 };
  for (const [, v] of seen) { t.correct += v.correct; t.total += v.total; t.ms += v.ms; }
  const weakest = seen.length ? seen.reduce((a, b) => (statWeight(b[1]) > statWeight(a[1]) ? b : a))[0] : null;
  return { ...t, weakest };
}

export function pickWeighted(rng, keys, stats) {
  const w = keys.map((k) => statWeight(stats[k]));
  let x = rng() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < keys.length; i++) if ((x -= w[i]) < 0) return keys[i];
  return keys.at(-1);
}

export function solve(s) {
  if (s.kind === 'intercept') return interception({ radial: s.radial, dir: s.dir, pos: s.pos });
  if (s.kind === 'radial') return { kind: 'radial', radial: norm(s.pos), steps: [] };
  if (s.kind === 'morse') {
    return { kind: 'morse', ident: s.ident, steps: [`Ident ${s.ident}: ${[...s.ident].map((c) => `${c} ${codeText(c)}`).join(' · ')}`] };
  }
  if (s.kind === 'hold') return holding({ inbound: s.inbound, turn: s.turn, trk: s.trk });
  // chain: once established the track to the fix is the inbound track; over-station it is QDM K.
  const intercept = interception({ radial: s.radial, dir: s.dir, pos: s.pos });
  const trk = intercept.type === 'overstation' ? intercept.initial : intercept.track;
  const hold = holding({ inbound: s.hold.inbound, turn: s.hold.turn, trk });
  const how = intercept.type === 'overstation'
    ? `Over the station: track to the fix = QDM ${fmt(trk)}°`
    : `Established inbound: track to the fix = ${fmt(trk)}°`;
  return { kind: 'chain', intercept, hold, steps: [...intercept.steps, how, ...hold.steps] };
}

// ---------- question text ----------

// The stand-alone VOR shows no heading, so its questions state it (spec §1).
const hdgNote = (s) => (s.display === 'vor' ? ` Aircraft HDG is ${fmt(s.hdg)}°.` : '');

const ASK_TEXT = { radial: 'actual radial', flag: 'TO/FROM flag', time: 'time to go' };
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
// "What is …" over the reading parts asked, then the task's own items. lead: the v2 article.
function question(s, lead, task) {
  const read = (s.asks ?? []).filter((p) => p in ASK_TEXT).map((p) => ASK_TEXT[p]);
  return `What is ${read.length ? 'the' : lead} ${list([...read, ...task])}`;
}

const turnQ = (s) => ((s.asks ?? []).includes('turn') ? '; when one minute has elapsed after passing the station, what is the direction of the turn' : '');

function interceptAsk(s) {
  const target = s.phrasing === 'q'
    ? (s.dir === 'inbound' ? `QDM ${fmt(s.radial + 180)}°` : `QDR ${fmt(s.radial)}°`)
    : `radial ${fmt(s.radial)}° flying ${s.dir}`;
  const where = s.display === 'numbers'
    ? (s.phrasing === 'q' ? `Your QDM is ${fmt(s.pos + 180)}°, ` : `You are on radial ${fmt(s.pos)}°, `)
    : 'You are at the position shown, ';
  return `${where}${s.dist.toFixed(1)} NM from the station, HDG ${fmt(s.hdg)}°, GS ${s.gs} kt. ` +
    `You have to intercept ${target}. ${question(s, 'the', ['type of interception', 'initial track', 'interception track'])}?`;
}

export function promptText(s) {
  if (s.kind === 'intercept') return `${interceptAsk(s)} (No wind)`;
  if (s.kind === 'radial') return `${hdgNote(s).trim()} ${question(s, 'the', [])}?`.trim();
  if (s.kind === 'morse') return 'Which morse code do you hear?';
  const turnWord = (t) => (t === 'std' ? 'STD' : 'Non-STD');
  if (s.kind === 'chain') {
    const join = s.dir === 'inbound' ? 'Once established inbound you are' : 'Over the station you are instead';
    return `${interceptAsk(s)} ${join} required to join a ${turnWord(s.hold.turn)} holding, inbound TRK ${fmt(s.hold.inbound)}°. ` +
      `What is the type of entry and initial track after passing the station${turnQ(s)}? (No wind)`;
  }
  const where = s.display === 'numbers' ? ` Your track to the ${s.nav} is ${fmt(s.trk)}°.` : '';
  const near = s.gs ? `You are ${s.dist.toFixed(1)} NM from the station${s.display === 'numbers' ? '' : ' at the given radial'}, GS ${s.gs} kt. ` : '';
  return `${near}You have to join a ${turnWord(s.turn)} holding over the ${s.nav}, inbound track ${fmt(s.inbound)}°.` +
    `${where}${hdgNote(s)} ${question(s, 'your', ['entry type', 'initial track'])}${turnQ(s)}? (No wind)`;
}

// ---------- distractors ----------

const READ_BACK = 'TO/FROM (needle head/tail) read backwards';

function interceptPool(s, correct) {
  const P = s.pos;
  const pool = [];
  const add = (text, mistake) => pool.push({ text, mistake });
  const T = s.dir === 'inbound' ? norm(s.radial + 180) : s.radial;
  const k0 = Math.sign(sdiff(T, correct.intercept)) || 1; // side the correct answer turns to
  const a = Math.abs(sdiff(s.radial, P));
  const corrAngle = Math.min(2 * a, 30);
  const offs = { correction: [corrAngle, corrAngle], '45': [45, 45], '90/45': [90, 45] };
  for (const base of [T, norm(T + 180)]) {
    for (const k of [k0, -k0]) {
      for (const type of ['correction', '45', '90/45']) {
        const [i, x] = offs[type];
        const opt = { type, initial: norm(base + k * i), intercept: norm(base + k * x) };
        const m = [];
        if (base !== T) m.push('reciprocal (radial ↔ QDM mix-up)');
        if (k !== k0 && correct.type !== 'overstation') m.push('wrong side of the radial');
        if (type !== correct.type) m.push('wrong interception type');
        add(interceptText(opt), m.join(', ') || 'wrong side of the radial');
      }
    }
  }
  if (correct.type === 'correction') {
    const t = norm(T + k0 * a);
    add(interceptText({ type: 'correction', initial: t, intercept: t }), 'correction angle not doubled');
  }
  if (correct.type === 'overstation') {
    const wrong = norm(2 * s.radial - correct.intercept);
    add(interceptText({ ...correct, intercept: wrong }), 'over-station interception on the wrong side');
  }
  if (s.display !== 'numbers') {
    const flipped = { ...s, pos: norm(P + 180) };
    try {
      add(interceptText(interception(flipped)), READ_BACK);
    } catch { /* flipped position is out of scope for inbound; skip */ }
  }
  return pool;
}

function holdPool(s, correct) {
  const pool = [];
  const add = (text, mistake) => pool.push({ text, mistake });
  const O = norm(s.inbound + 180);
  if (correct.entry === 'teardrop') {
    add(holdText({ ...correct, initial: norm(s.turn === 'std' ? O + 30 : O - 30) }), 'teardrop on the wrong side');
  }
  for (const turn of ['std', 'nonstd']) {
    const mirrored = turn !== s.turn;
    const h = holding({ inbound: s.inbound, turn, trk: s.trk });
    if (mirrored) add(holdText(h), 'STD / Non-STD mirrored');
    for (const entry of ENTRIES) {
      const initial = entryInitial(entry, { inbound: s.inbound, turn, trk: s.trk });
      const m = [];
      if (correct.either && !mirrored && correct.either.includes(entry)) m.push('inside ±5° of a sector boundary the answer is "Either …" — not a single entry');
      else if (entry !== correct.entry) m.push('wrong sector');
      if (mirrored) m.push('STD / Non-STD mirrored');
      add(holdText({ entry, turn, initial, trk: s.trk, outbound: O }), m.join(', ') || 'wrong sector');
    }
  }
  if (s.display !== 'numbers') {
    add(holdText(holding({ inbound: s.inbound, turn: s.turn, trk: norm(s.trk + 180) })), READ_BACK);
  }
  for (const pair of EITHER_PAIRS) add(holdText({ either: pair }), correct.either ? 'wrong boundary' : 'not near a sector boundary (±5°)');
  return pool;
}

// A chain's options: errors in one half with the other half right, plus the hold solved from where you are now.
function chainPool(s, r) {
  const iText = interceptText(r.intercept);
  const hText = holdText(r.hold);
  const hs = { ...s.hold, trk: r.hold.trk, display: s.display };
  const pool = [
    ...interceptPool(s, r.intercept).map((o) => ({ text: `${o.text}; then ${hText}`, mistake: o.mistake })),
    ...holdPool(hs, r.hold).filter((o) => o.mistake !== READ_BACK)
      .map((o) => ({ text: `${iText}; then ${o.text}`, mistake: o.mistake })),
  ];
  const here = holding({ ...s.hold, trk: norm(s.pos + 180) });
  pool.push({ text: `${iText}; then ${holdText(here)}`, mistake: 'holding solved from the present position — not the intercepted track' });
  return pool;
}

function morsePool(s) {
  const pool = [];
  [...s.ident].forEach((c, i) => {
    for (const n of nearLetters(c)) {
      pool.push({ text: codeText(s.ident.slice(0, i) + n + s.ident.slice(i + 1)), mistake: `letter ${i + 1} misheard (${n} for ${c})` });
    }
  });
  return pool;
}

const TASK_PARTS = { intercept: ['intercept'], hold: ['hold'], radial: [], chain: ['intercept', 'hold'], morse: ['ident'] };

// Answer parts in the order the exam asks them: readings and time to go, the task(s), turn after one minute.
export function partsOf(s) {
  const a = s.asks ?? [];
  return [...a.filter((p) => p !== 'turn'), ...TASK_PARTS[s.kind], ...a.filter((p) => p === 'turn')];
}

const HDG_DISPLAYS = ['hsi', 'rmi']; // the heading is on the card, so "heading read as the radial" is a real slip
const flipFlag = (f) => (f === 'TO' ? 'FROM' : 'TO');

const holdOf = (r) => (r.kind === 'chain' ? r.hold : r);

// Correct values of the non-task parts (undefined / null where a part does not apply).
function truth(s, r) {
  const st = s.kind === 'morse' ? null : instrumentState(s);
  const h = holdOf(r);
  return {
    radial: st?.P,
    flag: st?.flag,
    time: s.kind === 'hold' && s.gs ? timeToGo(s.dist, s.gs) : null,
    turn: h.kind === 'hold' && h.entry ? turnAfterMinute(h) : null,
  };
}

function taskText(r) {
  if (r.kind === 'intercept') return interceptText(r);
  if (r.kind === 'hold') return holdText(r);
  if (r.kind === 'chain') return `${interceptText(r.intercept)}; then ${holdText(r.hold)}`;
  if (r.kind === 'morse') return codeText(r.ident);
  return ''; // radial drill: no task
}

const fmtMin = (x) => (x < 0.1 ? x.toFixed(2) : x.toFixed(1));

// One option label, part by part. v2 questions: just the task text. A chain's two tasks are one text.
function answerText(s, a) {
  return partsOf(s).filter((p) => !(p === 'hold' && s.kind === 'chain')).map((p) => {
    if (p === 'radial') return s.kind === 'radial' ? `R${fmt(a.radial)}°` : `Actual radial: ${fmt(a.radial)}°`;
    if (p === 'flag') return `flag: ${a.flag}`;
    if (p === 'time') return `time to go: ${fmtMin(a.time)} min`;
    if (p === 'turn') return `turn after 1 min: ${a.turn}`;
    return a.task;
  }).join(', ');
}

// Wrong readings of the instrument: { P, flip (the flag is misread with it), mistake }.
function misreads(s) {
  const st = instrumentState(s);
  if (s.display === 'rmi') return [{ P: norm(st.P + 180), flip: false, mistake: READ_MISTAKES.headTail }];
  const out = [{ P: norm(st.P + 180), flip: true, mistake: READ_MISTAKES.reciprocal }];
  if (readableNeedle(st)) {
    out.push({ P: mirrorRadial(st, st.P), flip: false, mistake: READ_MISTAKES.wrongSide });
  }
  return out;
}

// The scenario as solved by someone who read radial P.
const atRadial = (s, P) => (s.kind === 'hold' ? { ...s, trk: norm(P + 180), hdg: norm(P + 180) } : { ...s, pos: P });

// Every distractor as { text, mistake, part }; part = an error in a reading / arrival part (offered first).
function answerPool(s, r, t) {
  const parts = partsOf(s);
  const base = { ...t, task: taskText(r) };
  const pool = [];
  const add = (over, mistake, part = false) => pool.push({ text: answerText(s, { ...base, ...over }), mistake, part });
  const taskPool = { intercept: interceptPool, hold: holdPool, chain: chainPool, morse: morsePool }[s.kind];
  for (const o of taskPool ? taskPool(s, r) : []) {
    if (parts.includes('turn') && /(^|; then )Either /.test(o.text)) continue; // an Either pair turns opposite ways: no single turn fits
    if (parts.includes('radial') && o.mistake === READ_BACK) continue; // replaced by the consistent misreads below
    // Flag asked: read backwards = one consistent flag misread, so it takes the flag label the typed grader gives.
    const backFlag = parts.includes('flag') && o.mistake === READ_BACK;
    add({ task: o.text, ...(backFlag && { flag: flipFlag(t.flag) }) }, backFlag ? READ_MISTAKES.flag : o.mistake);
  }
  if (parts.includes('radial')) {
    for (const m of misreads(s)) {
      const flag = m.flip ? flipFlag(t.flag) : t.flag;
      add({ radial: m.P, flag }, m.mistake, true); // misread, tracks still right (as the exam offers)
      if (s.kind === 'radial') continue;
      try {
        const r2 = solve(atRadial(s, m.P));
        const h2 = holdOf(r2);
        if (s.kind === 'chain' && s.dir === 'outbound' && r2.intercept.type !== 'overstation') continue; // an outbound chain stays over-station
        if (parts.includes('turn') && h2.kind === 'hold' && !h2.entry) continue; // an Either pair turns opposite ways: no single turn fits
        add({ radial: m.P, flag, task: taskText(r2), turn: h2.entry ? turnAfterMinute(h2) : t.turn }, m.mistake, true); // misread solved consistently
      } catch { /* the misread position is out of scope (inbound Δ > 70°) */ }
    }
  }
  if (parts.includes('flag')) add({ flag: flipFlag(t.flag) }, READ_MISTAKES.flag, true);
  if (parts.includes('time')) add({ time: t.time / 60 }, 'time in hours not minutes', true);
  if (parts.includes('turn')) {
    const other = t.turn === 'left' ? 'right' : 'left';
    add({ turn: other }, gradeTurn(t.turn, other, holdOf(r).entry), true);
  }
  if (s.kind === 'radial') {
    const st = instrumentState(s);
    if (s.display !== 'rmi' && readableNeedle(st)) {
      add({ radial: norm(mirrorRadial(st, st.P) + 180), flag: flipFlag(t.flag) }, `${READ_MISTAKES.reciprocal}, ${READ_MISTAKES.wrongSide}`);
    }
    const far = (x) => Math.abs(sdiff(x, t.radial)) > 5 && Math.abs(sdiff(x, t.radial + 180)) > 5;
    if (HDG_DISPLAYS.includes(s.display) && far(s.hdg) && gradeRadial(t.radial, s.hdg, s.display === 'rmi' ? null : st, s.hdg) === READ_MISTAKES.heading) {
      add({ radial: s.hdg }, READ_MISTAKES.heading);
    }
  }
  return pool;
}

// Build a multiple-choice question from a scenario. Options are shuffled by `rng`.
export function buildQuestion(s, rng) {
  const result = solve(s);
  const t = truth(s, result);
  const correctText = answerText(s, { ...t, task: taskText(result) });
  const seen = new Set([correctText]);
  const distinct = [];
  for (const o of answerPool(s, result, t)) {
    if (seen.has(o.text)) continue;
    seen.add(o.text);
    distinct.push(o);
  }
  // Up to two reading / arrival errors first (the point of an exam-style question), then single-mistake
  // options (most instructive), then the rest, randomised within each group. Without reading parts
  // `lead` is empty and the shuffles consume the RNG exactly as v2 did.
  const lead = shuffle(rng, distinct.filter((o) => o.part && !o.mistake.includes(',')));
  const single = shuffle(rng, distinct.filter((o) => !o.part && !o.mistake.includes(',')));
  const multi = shuffle(rng, distinct.filter((o) => o.mistake.includes(',')));
  const distractors = [...lead.slice(0, 2), ...single, ...lead.slice(2), ...multi].slice(0, 4);
  if (s.kind === 'radial') { // ±10° / ±20° (a wrong card label) when the misreads give fewer than four
    for (const dx of [10, -10, 20, -20]) {
      const cand = norm(t.radial + dx);
      const cdi = s.display === 'rmi' ? null : instrumentState(s);
      if (gradeRadial(t.radial, cand, cdi, HDG_DISPLAYS.includes(s.display) ? s.hdg : null) !== `radial off by ${Math.abs(dx)}°`) continue; // the typed grader would name another error
      const text = answerText(s, { ...t, radial: cand });
      if (distractors.length < 4 && !seen.has(text)) { seen.add(text); distractors.push({ text, mistake: `radial off by ${Math.abs(dx)}°` }); }
    }
  }
  const options = shuffle(rng, [{ text: correctText, mistake: null }, ...distractors.map(({ text, mistake }) => ({ text, mistake }))]);
  return {
    scenario: s,
    prompt: promptText(s),
    options,
    correctIndex: options.findIndex((o) => o.mistake === null),
    steps: [...readingSteps(s), ...result.steps],
    statKey: s.kind === 'intercept' ? result.type : s.kind === 'hold' ? 'holding' : s.kind,
    result,
    parts: partsOf(s),
  };
}

// Typed answers, one value per part: { radial, flag, time, turn, intercept: { type, initial, intercept },
// hold: { entry, eitherPair, initial }, ident }. correct = every part right; mistake = the first failing part's label.
export function gradeParts(q, input) {
  const s = q.scenario;
  const r = q.result;
  const t = truth(s, r);
  const grade = {
    radial: () => gradeRadial(t.radial, input.radial, s.display === 'rmi' ? null : instrumentState(s), HDG_DISPLAYS.includes(s.display) ? s.hdg : null),
    flag: () => gradeFlag(t.flag, input.flag),
    intercept: () => gradeFreeInput(r.kind === 'chain' ? r.intercept : r, input.intercept).mistake,
    time: () => gradeTime(t.time, input.time),
    turn: () => gradeTurn(t.turn, input.turn, holdOf(r).entry),
    hold: () => gradeFreeInput(holdOf(r), input.hold).mistake,
    ident: () => gradeIdent(s.ident, input.ident),
  };
  const parts = q.parts.map((part) => {
    const mistake = grade[part]();
    return { part, correct: mistake === null, mistake };
  });
  const bad = parts.find((p) => !p.correct);
  return { correct: !bad, mistake: bad ? bad.mistake : null, parts };
}

// What the instruments show for a scenario. P = your radial.
// Without s.obs the CDI is centred on the scenario's flag (v1); with s.obs it reads cdiReading.
export function instrumentState(s) {
  const P = s.kind === 'hold' ? norm(s.trk + 180) : s.pos;
  const qdm = norm(P + 180);
  const centred = s.obs == null;
  const obs = centred ? (s.flag === 'FROM' ? P : qdm) : norm(s.obs);
  const { flag, deflection } = centred ? { flag: s.flag, deflection: 0 } : cdiReading(obs, P);
  return { P, hdg: s.hdg, qdm, obs, flag, deflection, nav: s.kind === 'hold' ? s.nav : 'VOR' };
}

// First worked step in instrument modes: what the instrument says.
export function readingSteps(s) {
  if (s.display === 'numbers') return [];
  const { P, qdm, obs, flag, deflection } = instrumentState(s);
  if (s.display === 'rmi') {
    return [`RMI: heading ${fmt(s.hdg)}°, needle head QDM ${fmt(qdm)}°, tail QDR ${fmt(P)}° → you are on R-${fmt(P)}`];
  }
  const what = { hsi: 'HSI', dicdi: 'CDI', vor: 'VOR' }[s.display];
  const you = `you are on R-${fmt(P)}, heading ${fmt(s.hdg)}°`;
  if (flag === 'OFF' || Math.abs(deflection) > 10) {
    return [`${what}: ${flag === 'OFF' ? 'OFF flag' : 'needle full scale'} at OBS ${fmt(obs)}° → ` +
      `turn the OBS until the needle centres: FROM ${fmt(P)}° or TO ${fmt(qdm)}° → ${you}`];
  }
  if (deflection !== 0) {
    const dots = Math.abs(deflection) / 2;
    const needle = `needle ${dots} dot${dots === 1 ? '' : 's'} ${deflection > 0 ? 'right' : 'left'} (${deflection > 0 ? '+' : '−'}${Math.abs(deflection)}°)`;
    return [flag === 'FROM'
      ? `${what}: OBS ${fmt(obs)}° with FROM flag, ${needle} → ${you}`
      : `${what}: OBS ${fmt(obs)}° with TO flag, ${needle} → QDM ${fmt(qdm)}°, ${you}`];
  }
  return [flag === 'FROM'
    ? `${what}: course ${fmt(obs)}° centred with FROM flag → ${you}`
    : `${what}: course ${fmt(obs)}° centred with TO flag → QDM ${fmt(obs)}°, ${you}`];
}

// Option label → [{ text, bold }]: the leading phrase (up to the first comma or bracket) and every
// 3-digit track are bold. The app renders these as DOM nodes, never as HTML.
export function emphasisParts(text) {
  const cut = text.search(/[,(]/);
  const lead = cut === -1 ? text : text.slice(0, cut);
  const rest = cut === -1 ? '' : text.slice(cut);
  const parts = [{ text: lead, bold: true }];
  let last = 0;
  for (const m of rest.matchAll(/\b\d{3}°/g)) {
    if (m.index > last) parts.push({ text: rest.slice(last, m.index), bold: false });
    parts.push({ text: m[0], bold: true });
    last = m.index + m[0].length;
  }
  if (last < rest.length) parts.push({ text: rest.slice(last), bold: false });
  return parts;
}

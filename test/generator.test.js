import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mulberry32, makeScenario, buildQuestion, solve, gradeParts, partsOf, promptText, BANDS, emphasisParts, readingSteps, instrumentState, setupError, statWeight, pickWeighted, eligibleKeys, summarize } from '../generator.js';
import { sdiff, interceptBand, holding, cdiReading, READ_MISTAKES } from '../rules.js';
import { defaults } from '../store.js';
import { MORSE, codeText } from '../morse.js';
import { renderInstrument } from '../instruments/index.js';

const ALL = { types: ['intercept', 'hold'], display: 'mixed', instruments: ['rmi', 'hsi', 'dicdi'] };

test('mulberry32 is deterministic', () => {
  const a = mulberry32(42), b = mulberry32(42);
  for (let i = 0; i < 5; i++) assert.equal(a(), b());
});

test('same seed → same question', () => {
  const q1 = buildQuestion(makeScenario(mulberry32(7), ALL, 'x'), mulberry32(8));
  const q2 = buildQuestion(makeScenario(mulberry32(7), ALL, 'x'), mulberry32(8));
  assert.deepEqual(q1, q2);
  const s = makeScenario(mulberry32(7), ALL, 'x');
  assert.deepEqual(buildQuestion(JSON.parse(JSON.stringify(s)), mulberry32(8)), buildQuestion(s, mulberry32(8)));
});

test('10,000 questions: one correct answer, 4–5 distinct options, labelled distractors', () => {
  const rng = mulberry32(1);
  for (let i = 0; i < 10000; i++) {
    const q = buildQuestion(makeScenario(rng, ALL, String(i)), rng);
    const texts = q.options.map((o) => o.text);
    assert.equal(new Set(texts).size, texts.length, `duplicate options: ${texts}`);
    assert.ok(q.options.length >= 4 && q.options.length <= 5, `option count ${q.options.length}`);
    assert.equal(q.options.filter((o) => o.mistake === null).length, 1);
    assert.equal(q.options[q.correctIndex].mistake, null);
    for (const o of q.options) if (o.mistake !== null) assert.ok(o.mistake.length > 0);
    assert.ok(q.steps.length >= 3);
  }
});

test('interception Δ never within 2° of a threshold, and inbound never beyond 70°', () => {
  const rng = mulberry32(2);
  for (let i = 0; i < 10000; i++) {
    const s = makeScenario(rng, { ...ALL, types: ['intercept'] }, String(i));
    const a = Math.abs(sdiff(s.radial, s.pos));
    for (const t of [15, 30, 70]) assert.ok(Math.abs(a - t) > 1, `Δ=${a}`);
    if (s.dir === 'inbound') assert.ok(a <= 68);
    assert.ok(a >= BANDS.correction[0]);
  }
});

test('about 20% of holding questions are "either" questions', () => {
  const rng = mulberry32(3);
  let either = 0;
  const n = 5000;
  for (let i = 0; i < n; i++) {
    const q = buildQuestion(makeScenario(rng, { ...ALL, types: ['hold'] }, String(i)), rng);
    if (q.options[q.correctIndex].text.startsWith('Either')) either++;
  }
  // 20% targeted + ~6% of uniform draws landing in a zone
  assert.ok(either / n > 0.18 && either / n < 0.35, `either share ${either / n}`);
});

test('numbers mode never shows instrument readings', () => {
  const rng = mulberry32(4);
  for (let i = 0; i < 200; i++) {
    const q = buildQuestion(makeScenario(rng, { ...ALL, display: 'numbers' }, String(i)), rng);
    assert.equal(q.scenario.display, 'numbers');
    assert.ok(!q.steps[0].startsWith('RMI') && !q.steps[0].startsWith('HSI'));
  }
});

test('either-zone: single entries from the pair are labelled with the ±5° rule', () => {
  const s = { id: 'z', kind: 'hold', display: 'numbers', flag: 'TO', inbound: 0, turn: 'std', trk: 112, nav: 'VOR', hdg: 112 };
  let seen = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const q = buildQuestion(s, mulberry32(seed));
    assert.equal(q.options[q.correctIndex].text, 'Either Special direct or Teardrop');
    for (const o of q.options) {
      if (o.text.startsWith('Teardrop') || o.text.startsWith('Special direct')) {
        seen++;
        assert.match(o.mistake, /±5°/);
      }
    }
  }
  assert.ok(seen > 0, 'no Teardrop/Special direct single option appeared');
});

test('holding instruments show heading = track to fix; HSI/DI+CDI never show an NDB', () => {
  const rng = mulberry32(7);
  const set = { types: ['hold'], display: 'instruments', instruments: ['rmi', 'hsi', 'dicdi'] };
  for (let i = 0; i < 2000; i++) {
    const s = makeScenario(rng, set, `h${i}`);
    assert.equal(s.hdg, s.trk);
    if (s.display === 'hsi' || s.display === 'dicdi') assert.equal(s.nav, 'VOR');
  }
});

test('emphasisParts bolds the leading phrase and every 3-digit track, and keeps the text', () => {
  const t = '90°/45°, initial track 260°, interception track 215°';
  const p = emphasisParts(t);
  assert.equal(p.map((x) => x.text).join(''), t);
  assert.deepEqual(p.filter((x) => x.bold).map((x) => x.text), ['90°/45°', '260°', '215°']);
  assert.deepEqual(emphasisParts('Either Teardrop or Parallel'), [{ text: 'Either Teardrop or Parallel', bold: true }]);
  const o = emphasisParts('Track to station (270°), then over-station interception track 170°');
  assert.deepEqual(o.filter((x) => x.bold).map((x) => x.text), ['Track to station ', '270°', '170°']);
  // Every generated option survives the split unchanged.
  const rng = mulberry32(9);
  for (let i = 0; i < 2000; i++) {
    for (const opt of buildQuestion(makeScenario(rng, ALL, String(i)), rng).options) {
      assert.equal(emphasisParts(opt.text).map((x) => x.text).join(''), opt.text);
    }
  }
});

const F = defaults().settings.filters;
const subsets = (xs) => Array.from({ length: 2 ** xs.length - 1 }, (_, m) => xs.filter((_, i) => ((m + 1) >> i) & 1));

test('omitted filters behave exactly like the defaults (v1 seeds unchanged)', () => {
  for (let i = 0; i < 300; i++) {
    assert.deepEqual(makeScenario(mulberry32(i), ALL, 'x'), makeScenario(mulberry32(i), { ...ALL, filters: F }, 'x'));
  }
});

test('interception filters: every valid combination yields only matching scenarios', () => {
  const rng = mulberry32(31);
  let combos = 0;
  for (const bands of subsets(F.bands)) for (const dirs of subsets(F.dirs)) for (const phrasings of subsets(F.phrasings)) {
    const settings = { ...ALL, types: ['intercept'], filters: { ...F, bands, dirs, phrasings } };
    if (setupError(settings)) continue;
    combos++;
    for (let i = 0; i < 300; i++) {
      const s = makeScenario(rng, settings, String(i));
      assert.ok(bands.includes(interceptBand(Math.abs(sdiff(s.radial, s.pos)))), `${bands} got Δ ${sdiff(s.radial, s.pos)}`);
      assert.ok(dirs.includes(s.dir));
      assert.ok(phrasings.includes(s.phrasing));
    }
  }
  assert.equal(combos, 15 * 3 * 3 - 3); // only inbound-only + over-station-only is impossible (× 3 phrasings)
});

test('holding filters: turns and navaids respected; NDB holds stay on the RMI or numbers', () => {
  const rng = mulberry32(32);
  for (const turns of subsets(F.turns)) for (const navs of subsets(F.navs)) for (const boundaryFocus of [false, true]) {
    const settings = { types: ['hold'], display: 'mixed', instruments: ['rmi', 'hsi', 'dicdi'], filters: { ...F, turns, navs, boundaryFocus } };
    assert.equal(setupError(settings), '');
    for (let i = 0; i < 2000; i++) {
      const s = makeScenario(rng, settings, String(i));
      assert.ok(turns.includes(s.turn));
      assert.ok(navs.includes(s.nav), `${navs} got ${s.nav}`);
      if (s.nav === 'NDB') assert.ok(s.display === 'rmi' || s.display === 'numbers', s.display);
      assert.equal(s.hdg, s.trk);
    }
  }
});

test('boundaryFocus puts about 80% of holds in a ±5° either zone', () => {
  const rng = mulberry32(33);
  const settings = { types: ['hold'], display: 'numbers', instruments: [], filters: { ...F, boundaryFocus: true } };
  let either = 0;
  const n = 4000;
  for (let i = 0; i < n; i++) if (holding(makeScenario(rng, settings, String(i))).either) either++;
  assert.ok(either / n > 0.76 && either / n < 0.88, `either share ${either / n}`);
});

test('setupError covers empty and impossible filter choices', () => {
  assert.equal(setupError(ALL), '');
  assert.equal(setupError({ ...ALL, filters: { ...F, dirs: ['inbound'], bands: ['overstation'] } }), 'Inbound interception has no over-station band.');
  assert.match(setupError({ ...ALL, filters: { ...F, bands: [] } }), /band/);
  assert.match(setupError({ ...ALL, filters: { ...F, dirs: [] } }), /inbound/i);
  assert.match(setupError({ ...ALL, filters: { ...F, phrasings: [] } }), /phrasing/);
  assert.equal(setupError({ ...ALL, types: ['hold'], filters: { ...F, bands: [] } }), ''); // interception off → its filters ignored
  assert.match(setupError({ ...ALL, types: ['hold'], filters: { ...F, turns: [] } }), /STD/);
  assert.match(setupError({ ...ALL, types: ['hold'], filters: { ...F, navs: [] } }), /VOR/);
  assert.equal(
    setupError({ types: ['hold'], display: 'instruments', instruments: ['hsi', 'dicdi'], filters: { ...F, navs: ['NDB'] } }),
    'NDB holdings require RMI or Numbers display.');
  assert.equal(setupError({ types: ['hold'], display: 'instruments', instruments: ['rmi', 'hsi'], filters: { ...F, navs: ['NDB'] } }), '');
  assert.equal(setupError({ ...ALL, types: [] }), 'Pick at least one exercise.');
});

test('statWeight: unseen 3, mastered near the 0.5 floor, errors and slowness raise it', () => {
  assert.equal(statWeight(undefined), 3);
  assert.equal(statWeight({ correct: 0, total: 0, ms: 0 }), 3);
  const mastered = statWeight({ correct: 10, total: 10, ms: 30000 }); // 3 s each
  assert.ok(Math.abs(mastered - 0.6) < 1e-9);
  assert.ok(statWeight({ correct: 0, total: 10, ms: 30000 }) > statWeight({ correct: 5, total: 10, ms: 30000 }));
  assert.ok(statWeight({ correct: 10, total: 10, ms: 600000 }) > mastered);
  assert.ok(statWeight({ correct: 10, total: 10, ms: 0 }) >= 0.5);
});

test('pickWeighted favours weak keys but every key still appears', () => {
  const rng = mulberry32(41);
  const keys = ['correction', '45', 'holding'];
  const stats = { correction: { correct: 0, total: 10, ms: 100000 }, '45': { correct: 10, total: 10, ms: 30000 }, holding: { correct: 10, total: 10, ms: 30000 } };
  const n = {};
  for (let i = 0; i < 10000; i++) { const k = pickWeighted(rng, keys, stats); n[k] = (n[k] ?? 0) + 1; }
  assert.ok(n.correction > n['45'] * 3);
  assert.ok(n['45'] > 0 && n.holding > 0);
});

test('eligibleKeys follow types and filters', () => {
  assert.deepEqual(eligibleKeys(ALL), ['correction', '45', '90/45', 'overstation', 'holding']);
  assert.deepEqual(eligibleKeys({ ...ALL, types: ['hold'] }), ['holding']);
  assert.deepEqual(eligibleKeys({ ...ALL, types: ['intercept'], filters: { ...F, bands: ['45', 'overstation'], dirs: ['inbound'] } }), ['45']);
});

test('adaptive makeScenario drills the weakest key and respects filters', () => {
  const rng = mulberry32(42);
  const good = { correct: 10, total: 10, ms: 100000 };
  const stats = { correction: good, '45': good, '90/45': good, holding: good, overstation: { correct: 0, total: 10, ms: 100000 } };
  const settings = { ...ALL, adaptive: true };
  let over = 0;
  for (let i = 0; i < 3000; i++) {
    const s = makeScenario(rng, settings, String(i), stats);
    if (s.kind === 'intercept' && interceptBand(Math.abs(sdiff(s.radial, s.pos))) === 'overstation') {
      over++;
      assert.equal(s.dir, 'outbound');
    }
  }
  assert.ok(over / 3000 > 0.45, `over-station share ${over / 3000}`);
  const only45 = { ...settings, filters: { ...F, bands: ['45'] } };
  for (let i = 0; i < 500; i++) {
    const s = makeScenario(rng, only45, String(i), stats);
    if (s.kind === 'intercept') assert.equal(interceptBand(Math.abs(sdiff(s.radial, s.pos))), '45');
  }
});

test('summarize totals all stats and names the weakest seen key', () => {
  assert.deepEqual(summarize({}), { correct: 0, total: 0, ms: 0, weakest: null });
  const s = summarize({
    '45': { correct: 9, total: 10, ms: 50000 },
    holding: { correct: 2, total: 10, ms: 50000 },
    correction: { correct: 0, total: 0, ms: 0 },
  });
  assert.deepEqual(s, { correct: 11, total: 20, ms: 100000, weakest: 'holding' });
});

test('v1 golden scenarios: default settings still draw exactly what v1 drew', () => {
  // Generated once from the v1 generator (commit eccbda5); never regenerate from current code.
  const mixed = [
    { id: 'g0', kind: 'intercept', display: 'rmi', flag: 'TO', radial: 351, dir: 'inbound', pos: 18, phrasing: 'q', dist: 6.1, hdg: 56, gs: 90 },
    { id: 'g1', kind: 'hold', display: 'hsi', flag: 'FROM', inbound: 244, turn: 'nonstd', trk: 323, nav: 'VOR', hdg: 323 },
    { id: 'g2', kind: 'hold', display: 'hsi', flag: 'FROM', inbound: 100, turn: 'nonstd', trk: 77, nav: 'VOR', hdg: 77 },
    { id: 'g3', kind: 'intercept', display: 'dicdi', flag: 'FROM', radial: 288, dir: 'outbound', pos: 335, phrasing: 'q', dist: 3.6, hdg: 181, gs: 110 },
    { id: 'g4', kind: 'intercept', display: 'rmi', flag: 'TO', radial: 356, dir: 'outbound', pos: 332, phrasing: 'q', dist: 8.7, hdg: 345, gs: 90 },
  ];
  const holds = [
    { id: 'g0', kind: 'hold', display: 'numbers', flag: 'FROM', inbound: 305, turn: 'std', trk: 255, nav: 'NDB', hdg: 255 },
    { id: 'g1', kind: 'hold', display: 'numbers', flag: 'FROM', inbound: 47, turn: 'nonstd', trk: 224, nav: 'VOR', hdg: 224 },
    { id: 'g2', kind: 'hold', display: 'numbers', flag: 'TO', inbound: 261, turn: 'std', trk: 149, nav: 'VOR', hdg: 149 },
    { id: 'g3', kind: 'hold', display: 'numbers', flag: 'TO', inbound: 181, turn: 'std', trk: 290, nav: 'VOR', hdg: 290 },
    { id: 'g4', kind: 'hold', display: 'numbers', flag: 'TO', inbound: 261, turn: 'std', trk: 132, nav: 'NDB', hdg: 132 },
  ];
  for (const [seed, set, want] of [
    [1001, { types: ['intercept', 'hold'], display: 'mixed', instruments: ['rmi', 'hsi', 'dicdi'] }, mixed],
    [2002, { types: ['hold'], display: 'numbers', instruments: [] }, holds],
  ]) {
    const rng = mulberry32(seed);
    assert.deepEqual(want.map((_, i) => makeScenario(rng, set, 'g' + i)), want);
  }
});

test('cdiMode deflected: HSI/DI+CDI get an OBS 1–4 dots off with the flag kept; others none', () => {
  const rng = mulberry32(51);
  const settings = { ...ALL, cdiMode: 'deflected' };
  for (let i = 0; i < 3000; i++) {
    const s = makeScenario(rng, settings, String(i));
    const st = instrumentState(s);
    if (s.display === 'hsi' || s.display === 'dicdi') {
      assert.ok([2, 4, 6, 8].includes(Math.abs(st.deflection)), `deflection ${st.deflection}`);
      assert.equal(st.flag, s.flag);
    } else {
      assert.equal(s.obs, undefined);
    }
  }
});

test('cdiMode interactive: random starting OBS; centred mode adds nothing', () => {
  const rng = mulberry32(52);
  for (let i = 0; i < 1000; i++) {
    const s = makeScenario(rng, { ...ALL, cdiMode: 'interactive' }, String(i));
    if (s.display === 'hsi' || s.display === 'dicdi') assert.ok(Number.isInteger(s.obs) && s.obs >= 0 && s.obs < 360);
    const c = makeScenario(rng, { ...ALL, cdiMode: 'centered' }, String(i));
    assert.equal(c.obs, undefined);
    assert.equal(instrumentState(c).deflection, 0);
  }
});

test('readingSteps explain the dot math when the needle is off centre', () => {
  const s = { id: 'r', kind: 'intercept', display: 'hsi', flag: 'FROM', radial: 0, dir: 'outbound', pos: 95, phrasing: 'radial', dist: 5, hdg: 140, gs: 100 };
  assert.equal(readingSteps({ ...s, obs: 90 })[0], 'HSI: OBS 090° with FROM flag, needle 2.5 dots left (−5°) → you are on R-095, heading 140°');
  assert.equal(readingSteps({ ...s, obs: 270 })[0], 'HSI: OBS 270° with TO flag, needle 2.5 dots right (+5°) → QDM 275°, you are on R-095, heading 140°');
  assert.equal(readingSteps({ ...s, display: 'dicdi', obs: 93 })[0], 'CDI: OBS 093° with FROM flag, needle 1 dot left (−2°) → you are on R-095, heading 140°');
  assert.equal(readingSteps({ ...s, obs: 30 })[0], 'HSI: needle full scale at OBS 030° → turn the OBS until the needle centres: FROM 095° or TO 275° → you are on R-095, heading 140°');
  assert.equal(readingSteps({ ...s, obs: 5 })[0], 'HSI: OFF flag at OBS 005° → turn the OBS until the needle centres: FROM 095° or TO 275° → you are on R-095, heading 140°');
  assert.equal(readingSteps(s)[0], 'HSI: course 095° centred with FROM flag → you are on R-095, heading 140°'); // v1 text unchanged
});

test('readingSteps labels the stand-alone CDI "VOR"', () => {
  const s = { id: 'r', kind: 'hold', display: 'vor', flag: 'TO', inbound: 294, turn: 'nonstd', trk: 65, nav: 'VOR', hdg: 65 };
  assert.equal(readingSteps(s)[0], 'VOR: course 065° centred with TO flag → QDM 065°, you are on R-245, heading 065°');
});

const READ = { types: ['intercept', 'hold'], display: 'instruments', instruments: ['rmi', 'hsi', 'dicdi', 'vor'] };

test('radial asked: P on a 5° grid, deflection reproduced, band / sector as drawn', () => {
  const rng = mulberry32(61);
  for (const cdiMode of ['centered', 'deflected', 'interactive']) {
    const settings = { ...READ, extras: ['radial', 'flag'], cdiMode };
    for (let i = 0; i < 2000; i++) {
      const s = makeScenario(rng, settings, String(i));
      assert.equal(s.asks[0], 'radial');
      assert.equal(s.asks.includes('flag'), s.display !== 'rmi' && cdiMode !== 'interactive');
      const st = instrumentState(s);
      if (cdiMode === 'deflected' && s.display !== 'rmi') {
        assert.equal(s.obs % 5, 0);
        assert.ok([2, 4, 6, 8].includes(Math.abs(st.deflection)));
        assert.equal(st.flag, s.flag);
        assert.deepEqual(cdiReading(s.obs, st.P), { flag: st.flag, deflection: st.deflection });
      } else {
        assert.equal(st.P % 5, 0);
      }
      if (s.kind === 'intercept') {
        const a = Math.abs(sdiff(s.radial, s.pos));
        for (const t of [15, 30, 70]) assert.ok(Math.abs(a - t) > 1, `Δ=${a}`);
      } else {
        assert.equal(s.hdg, s.trk);
      }
    }
  }
});

test('no extras: scenarios carry no asks field (v2 scenarios unchanged)', () => {
  const rng = mulberry32(62);
  for (let i = 0; i < 500; i++) assert.equal(makeScenario(rng, READ, String(i)).asks, undefined);
});

const ref302 = { id: 'r302', kind: 'intercept', display: 'hsi', flag: 'TO', obs: 280, radial: 142, dir: 'outbound', pos: 108, phrasing: 'radial', dist: 5, hdg: 270, gs: 120, asks: ['radial'] };
const ref322 = { id: 'r322', kind: 'intercept', display: 'hsi', flag: 'TO', obs: 340, radial: 105, dir: 'inbound', pos: 156, phrasing: 'radial', dist: 5, hdg: 330, gs: 120, asks: ['radial', 'flag'] };
// Every distractor text → label seen over many option shuffles (only 4 make it into one question).
const allLeads = (s) => {
  const got = new Map();
  for (let seed = 1; seed < 60; seed++) for (const o of buildQuestion(s, mulberry32(seed)).options) if (o.mistake) got.set(o.text, o.mistake);
  return got;
};

test('101302 golden: R-108, 90/45 232 / 187; R-092 is the wrong-side misread', () => {
  const q = buildQuestion(ref302, mulberry32(1));
  assert.equal(q.options[q.correctIndex].text, 'Actual radial: 108°, 90°/45°, initial track 232°, interception track 187°');
  const got = allLeads(ref302);
  assert.equal(got.get('Actual radial: 092°, 90°/45°, initial track 232°, interception track 187°'), 'deflection read on the wrong side');
  assert.equal(got.get('Actual radial: 288°, Track to station (108°), then over-station interception track 153°'), 'reciprocal radial (TO/FROM read backwards)');
});

test('101322 golden: R-156 TO, 90/45 015 / 330; R-164, R-336 and the flag misread offered', () => {
  const q = buildQuestion(ref322, mulberry32(1));
  assert.deepEqual(q.parts, ['radial', 'flag', 'intercept']);
  assert.equal(q.options[q.correctIndex].text, 'Actual radial: 156°, flag: TO, 90°/45°, initial track 015°, interception track 330°');
  assert.match(q.prompt, /What is the actual radial, TO\/FROM flag, type of interception, initial track and interception track\? \(No wind\)$/);
  const got = allLeads(ref322);
  assert.equal(got.get('Actual radial: 164°, flag: TO, 90°/45°, initial track 015°, interception track 330°'), 'deflection read on the wrong side');
  assert.equal(got.get('Actual radial: 336°, flag: FROM, 90°/45°, initial track 015°, interception track 330°'), 'reciprocal radial (TO/FROM read backwards)');
  assert.equal(got.get('Actual radial: 156°, flag: FROM, 90°/45°, initial track 015°, interception track 330°'), 'TO/FROM flag misread');
  const ok = gradeParts(q, { radial: 157, flag: 'TO', intercept: { type: '90/45', initial: 15, intercept: 330 } });
  assert.equal(ok.correct, true);
  const bad = gradeParts(q, { radial: 164, flag: 'TO', intercept: { type: '90/45', initial: 15, intercept: 330 } });
  assert.deepEqual([bad.correct, bad.mistake, bad.parts.map((p) => p.correct)], [false, 'deflection read on the wrong side', [false, true, true]]);
});

test('v2 prompts and option texts are unchanged without extras', () => {
  const ic = { id: 't', kind: 'intercept', display: 'numbers', flag: 'TO', radial: 350, dir: 'inbound', pos: 35, phrasing: 'radial', dist: 8, hdg: 0, gs: 100 };
  assert.equal(promptText(ic), 'You are on radial 035°, 8.0 NM from the station, HDG 000°, GS 100 kt. You have to intercept radial 350° flying inbound. What is the type of interception, initial track and interception track? (No wind)');
  const hd = { id: 't', kind: 'hold', display: 'numbers', flag: 'TO', inbound: 100, turn: 'std', trk: 200, nav: 'VOR', hdg: 200 };
  assert.equal(promptText(hd), 'You have to join a STD holding over the VOR, inbound track 100°. Your track to the VOR is 200°. What is your entry type and initial track? (No wind)');
  assert.deepEqual(partsOf(ic), ['intercept']);
  const q = buildQuestion(ic, mulberry32(1));
  assert.equal(q.options[q.correctIndex].text, '90°/45°, initial track 260°, interception track 215°');
});

// Each phase widens V3_SWEEP to include its own types and extras.
const V3_SWEEP = { types: ['intercept', 'hold', 'radial', 'chain', 'morse'], display: 'mixed', instruments: ['rmi', 'hsi', 'dicdi', 'vor'], extras: ['radial', 'flag', 'arrival'] };
test('every v3 question: one correct, 4–5 distinct options, JSON round-trip, exact answer has no NaN', () => {
  for (const cdiMode of ['centered', 'deflected', 'interactive']) {
    const rng = mulberry32(70);
    for (let i = 0; i < 4000; i++) {
      const q = buildQuestion(makeScenario(rng, { ...V3_SWEEP, cdiMode }, String(i)), rng);
      const texts = q.options.map((o) => o.text);
      assert.equal(new Set(texts).size, texts.length, texts.join(' | '));
      assert.ok(q.options.length >= 4 && q.options.length <= 5, `${q.scenario.kind} ${q.options.length}`);
      assert.equal(q.options.filter((o) => o.mistake === null).length, 1);
      assert.ok(!/NaN|undefined/.test(texts.join(' ')), texts.join(' | '));
      assert.deepEqual(buildQuestion(JSON.parse(JSON.stringify(q.scenario)), mulberry32(3)), buildQuestion(q.scenario, mulberry32(3)));
    }
  }
});

test('radial drill: never numbers, only the radial asked, R### options', () => {
  const rng = mulberry32(95);
  for (let i = 0; i < 2000; i++) {
    const q = buildQuestion(makeScenario(rng, { types: ['radial'], display: 'mixed', instruments: ['rmi', 'hsi', 'dicdi', 'vor'], cdiMode: 'deflected' }, String(i)), rng);
    assert.notEqual(q.scenario.display, 'numbers');
    assert.deepEqual(q.parts, ['radial']);
    assert.ok(q.prompt.endsWith('What is the actual radial?'));
    assert.match(q.options[q.correctIndex].text, /^R\d{3}°$/);
    assert.equal(q.statKey, 'radial');
  }
});

test('101333 golden: R156 with R164 / R344 / R336 offered', () => {
  const q = buildQuestion({ id: 'x', kind: 'radial', display: 'hsi', flag: 'TO', obs: 340, pos: 156, hdg: 330, asks: ['radial'] }, mulberry32(2));
  assert.deepEqual(Object.fromEntries(q.options.map((o) => [o.text, o.mistake])), {
    'R156°': null,
    'R164°': 'deflection read on the wrong side',
    'R336°': 'reciprocal radial (TO/FROM read backwards)',
    'R344°': 'reciprocal radial (TO/FROM read backwards), deflection read on the wrong side',
    'R330°': 'heading read as the radial',
  });
});

test('radial: setupError and eligible keys', () => {
  assert.equal(setupError({ types: ['radial'], display: 'numbers', instruments: ['rmi'] }), 'Radial reading needs an instrument display.');
  assert.equal(setupError({ types: ['radial', 'hold'], display: 'numbers', instruments: ['rmi'] }), '');
  assert.deepEqual(eligibleKeys({ types: ['radial'], display: 'numbers', instruments: ['rmi'] }), []);
  assert.deepEqual(eligibleKeys({ types: ['radial'], display: 'mixed', instruments: ['rmi'] }), ['radial']);
});

test('reading distractors never grade correct, and radial-drill labels match gradeRadial', () => {
  const cdiModes = ['centered', 'deflected', 'interactive'];
  const extrasSets = [['radial', 'flag'], ['radial'], ['flag']];
  const rng = mulberry32(31);
  let n = 0;
  for (const cdiMode of cdiModes) for (const asks of extrasSets) for (let i = 0; i < 1000; i++) {
    const st = { types: ['intercept', 'hold', 'radial'], display: 'mixed', instruments: ['rmi', 'hsi', 'dicdi', 'vor'], cdiMode, extras: asks };
    const s = makeScenario(rng, st, String(i));
    const q = buildQuestion(s, rng);
    const t = instrumentState(s);
    const correct = q.options[q.correctIndex].text;
    const readAnswer = (text) => {
      const radial = text.match(/(?:R|Actual radial: )(\d{3})°/);
      const flag = text.match(/flag: (TO|FROM)/);
      return { radial: radial ? Number(radial[1]) : undefined, flag: flag ? flag[1] : undefined };
    };
    for (const o of q.options) {
      if (o.mistake === null) continue;
      const got = readAnswer(o.text);
      const stripped = (x) => x.replace(/(?:R\d{3}°|Actual radial: \d{3}°)/, '').replace(/flag: (TO|FROM)/, '');
      if (stripped(o.text) !== stripped(correct)) continue; // task differs: not a pure reading distractor
      n++;
      const input = { radial: got.radial ?? t.P, flag: got.flag ?? t.flag };
      const g = gradeParts({ ...q, parts: q.parts.filter((p) => p === 'radial' || p === 'flag') }, input);
      assert.equal(g.correct, false, `${JSON.stringify(s)} ${o.text} (${o.mistake}) grades correct`);
      if (s.kind === 'radial') assert.equal(g.mistake, o.mistake, `${JSON.stringify(s)} ${o.text}`);
    }
  }
  assert.ok(n > 1000);
});

test('reading distractor regressions: 1° needle, padding next to the mirror, READ_BACK with only the flag asked', () => {
  const a = { id: 'x', kind: 'radial', display: 'hsi', flag: 'FROM', pos: 100, hdg: 121, asks: ['radial'], obs: 99 };
  const qa = buildQuestion(a, mulberry32(1));
  assert.ok(!qa.options.some((o) => o.mistake === 'deflection read on the wrong side'));
  const b = { id: 'x', kind: 'radial', display: 'vor', flag: 'FROM', pos: 151, hdg: 36, asks: ['radial'], obs: 155 };
  const qb = buildQuestion(b, mulberry32(1));
  for (const o of qb.options.filter((o) => o.mistake)) assert.equal(gradeParts(qb, { radial: Number(o.text.slice(1, 4)) }).mistake, o.mistake);
  const s = makeScenario(mulberry32(5), { types: ['intercept'], display: 'instruments', instruments: ['hsi'], cdiMode: 'centered', extras: ['flag'] }, 'x');
  const q = buildQuestion(s, mulberry32(6));
  const flag = q.options[q.correctIndex].text.match(/flag: (TO|FROM)/)[1];
  for (const o of q.options.filter((o) => o.mistake && o.mistake.startsWith('TO/FROM (needle'))) assert.ok(!o.text.includes(`flag: ${flag}`));
});

test('101216 / 101236 golden: R-245, 1.0 min, parallel 114 right / teardrop 053 right', () => {
  const base = { kind: 'hold', display: 'vor', flag: 'TO', trk: 65, nav: 'VOR', hdg: 65, asks: ['radial', 'time', 'turn'] };
  for (const [s, text] of [
    [{ ...base, id: 'a', inbound: 294, turn: 'nonstd', dist: 2, gs: 120 }, 'Actual radial: 245°, time to go: 1.0 min, Parallel, initial track 114°, turn after 1 min: right'],
    [{ ...base, id: 'b', inbound: 263, turn: 'std', dist: 3, gs: 180 }, 'Actual radial: 245°, time to go: 1.0 min, Teardrop, initial track 053°, turn after 1 min: right'],
  ]) {
    const q = buildQuestion(s, mulberry32(1));
    assert.equal(q.options[q.correctIndex].text, text);
    assert.deepEqual(q.parts, ['radial', 'time', 'hold', 'turn']);
    assert.match(q.prompt, /^You are \d\.0 NM from the station at the given radial, GS \d+ kt\. .*what is the direction of the turn\? \(No wind\)$/);
    assert.equal(gradeParts(q, { radial: 245, time: 1, hold: { entry: q.result.entry, initial: q.result.initial }, turn: 'right' }).correct, true);
    assert.equal(gradeParts(q, { radial: 245, time: 1, hold: { entry: q.result.entry, initial: q.result.initial }, turn: 'left' }).mistake.startsWith('turn direction mirrored'), true);
  }
});

test('arrival questions never land in an either zone, even with boundaryFocus', () => {
  const rng = mulberry32(80);
  const settings = { types: ['hold'], display: 'mixed', instruments: ['rmi', 'vor'], extras: ['arrival'], filters: { ...defaults().settings.filters, boundaryFocus: true } };
  for (let i = 0; i < 3000; i++) {
    const q = buildQuestion(makeScenario(rng, settings, String(i)), rng);
    assert.equal(q.result.either, null);
    assert.deepEqual(q.scenario.asks, ['time', 'turn']);
    assert.ok([90, 120, 150, 180].includes(q.scenario.gs));
    assert.equal(q.scenario.dist, Math.round(q.scenario.dist * 10) / 10); // 0.1 NM steps
  }
});

test('arrival options never pair an Either answer with a single turn direction', () => {
  const rng = mulberry32(81);
  const settings = { types: ['hold'], display: 'instruments', instruments: ['rmi', 'hsi'], cdiMode: 'deflected', extras: ['radial', 'arrival'], filters: { ...defaults().settings.filters, boundaryFocus: true } };
  for (let i = 0; i < 2000; i++) {
    const q = buildQuestion(makeScenario(rng, settings, String(i)), rng);
    for (const o of q.options) assert.ok(!(o.text.includes('Either') && o.text.includes('turn after 1 min')), o.text);
  }
  const s = { id: '4-123', kind: 'hold', display: 'rmi', flag: 'FROM', inbound: 95, turn: 'nonstd', trk: 100, nav: 'VOR', hdg: 100, dist: 10.5, gs: 180, asks: ['radial', 'time', 'turn'] };
  for (const o of buildQuestion(s, mulberry32(1)).options) assert.ok(!(o.text.includes('Either') && o.text.includes('turn after 1 min')), o.text);
});

test('101316 golden chain: R-080 inbound → 90/45 350 / 305, then Non-STD 037 teardrop 247', () => {
  const s = { id: 'c', kind: 'chain', display: 'hsi', flag: 'FROM', radial: 80, dir: 'inbound', pos: 125, phrasing: 'radial', dist: 6, hdg: 125, gs: 120, hold: { inbound: 37, turn: 'nonstd' } };
  const r = solve(s);
  assert.deepEqual([r.intercept.type, r.intercept.initial, r.intercept.intercept, r.hold.trk, r.hold.entry, r.hold.initial], ['90/45', 350, 305, 260, 'teardrop', 247]);
  assert.ok(r.steps.includes('Established inbound: track to the fix = 260°'));
  const q = buildQuestion(s, mulberry32(1));
  assert.deepEqual(q.parts, ['intercept', 'hold']);
  assert.equal(q.options[q.correctIndex].text, '90°/45°, initial track 350°, interception track 305°; then Teardrop, initial track 247°');
  assert.match(q.prompt, /Once established inbound you are required to join a Non-STD holding, inbound TRK 037°\. What is the type of entry and initial track after passing the station\? \(No wind\)$/);
  assert.equal(allLeads(s).get('90°/45°, initial track 350°, interception track 305°; then Special direct, hold 305° for 15 s, then turn left to TRK 217°'),
    'holding solved from the present position — not the intercepted track');
  assert.equal(gradeParts(q, { intercept: { type: '90/45', initial: 350, intercept: 305 }, hold: { entry: 'teardrop', initial: 247 } }).correct, true);
  assert.equal(q.statKey, 'chain');
});

test('chain over-station: track to the fix = QDM K; filters, setupError and keys', () => {
  const s = { id: 'o', kind: 'chain', display: 'numbers', flag: 'TO', radial: 161, dir: 'outbound', pos: 77, phrasing: 'radial', dist: 6, hdg: 0, gs: 120, hold: { inbound: 300, turn: 'std' } };
  assert.equal(solve(s).hold.trk, 257);
  const f = defaults().settings.filters;
  assert.equal(setupError({ types: ['chain'], display: 'numbers', instruments: [], filters: { ...f, dirs: ['outbound'], bands: ['45'] } }), 'Chained questions need inbound or over-station interception.');
  assert.equal(setupError({ types: ['chain'], display: 'numbers', instruments: [], filters: { ...f, dirs: ['outbound'] } }), '');
  assert.equal(setupError({ types: ['chain'], display: 'numbers', instruments: [], filters: { ...f, turns: [] } }), 'Pick STD, Non-STD or both.');
  assert.deepEqual(eligibleKeys({ types: ['chain', 'radial'], display: 'mixed', instruments: ['rmi'] }), ['chain', 'radial']);
  const rng = mulberry32(90);
  for (let i = 0; i < 2000; i++) {
    const q = buildQuestion(makeScenario(rng, { types: ['chain'], display: 'mixed', instruments: ['rmi', 'hsi'], extras: ['arrival'] }, String(i)), rng);
    assert.equal(q.scenario.dir === 'inbound', q.result.intercept.type !== 'overstation');
    assert.equal(q.result.hold.either, null);
    assert.deepEqual(q.scenario.asks, ['turn']);
  }
});

test('chain questions with arrival never pair an Either hold with a turn direction', () => {
  const rng = mulberry32(91);
  const settings = { types: ['chain'], display: 'instruments', instruments: ['rmi', 'hsi'], cdiMode: 'deflected', extras: ['radial', 'arrival'], filters: { ...defaults().settings.filters, boundaryFocus: true } };
  for (let i = 0; i < 2000; i++) {
    const q = buildQuestion(makeScenario(rng, settings, String(i)), rng);
    for (const o of q.options) assert.ok(!(o.text.includes('Either') && o.text.includes('turn after 1 min')), o.text);
  }
});

test('chain with no phrasing ticked is a setup error', () => {
  assert.equal(setupError({ types: ['chain'], display: 'numbers', instruments: [], filters: { ...defaults().settings.filters, phrasings: [] } }), 'Pick at least one phrasing (radial or QDM / QDR).');
});

test('outbound chain reading misreads that change the tracks stay over-station', () => {
  const rng = mulberry32(92);
  const settings = { types: ['chain'], display: 'instruments', instruments: ['rmi', 'hsi', 'dicdi', 'vor'], cdiMode: 'deflected', extras: ['radial', 'arrival'], filters: { ...defaults().settings.filters, dirs: ['outbound'] } };
  const reads = Object.values(READ_MISTAKES);
  const tracks = (text) => text.replace(/^Actual radial: \d{3}°, /, '').replace(/, turn after 1 min: \w+$/, '');
  let n = 0;
  for (let i = 0; i < 2000; i++) {
    const q = buildQuestion(makeScenario(rng, settings, String(i)), rng);
    const correct = tracks(q.options[q.correctIndex].text);
    for (const o of q.options) {
      if (!reads.some((m) => o.mistake?.includes(m)) || tracks(o.text) === correct) continue;
      n++;
      assert.ok(tracks(o.text).split('; then ')[0].includes('Track to station'), o.text);
    }
  }
  assert.ok(n > 0);
  const s = { id: 'os-6', kind: 'chain', display: 'rmi', flag: 'TO', radial: 70, dir: 'outbound', pos: 285, phrasing: 'q', dist: 7.3, hdg: 151, gs: 90, hold: { inbound: 59, turn: 'nonstd' }, asks: ['radial', 'turn'] };
  for (const o of buildQuestion(s, mulberry32(1)).options) assert.ok(!o.mistake || !/^Actual radial: 105°/.test(o.text) || tracks(o.text) === tracks(buildQuestion(s, mulberry32(1)).options.find((x) => x.mistake === null).text), o.text);
});

test('morse questions: 3-letter ident, 5 options each one letter off, nothing drawn', () => {
  const rng = mulberry32(99);
  for (let i = 0; i < 500; i++) {
    const q = buildQuestion(makeScenario(rng, { types: ['morse'], display: 'numbers', instruments: [] }, String(i)), rng);
    assert.match(q.scenario.ident, /^[A-Z]{3}$/);
    assert.equal(q.prompt, 'Which morse code do you hear?');
    assert.equal(q.options.length, 5);
    for (const o of q.options) {
      const id = o.text.split('   ').map((g) => Object.keys(MORSE).find((k) => codeText(k) === g)).join('');
      assert.equal([...id].filter((c, k) => c !== q.scenario.ident[k]).length, o.mistake ? 1 : 0);
      if (o.mistake) assert.match(o.mistake, /^letter [123] misheard \([A-Z] for [A-Z]\)$/);
    }
    assert.equal(renderInstrument(q.scenario, q.result), '');
    assert.equal(gradeParts(q, { ident: q.scenario.ident.toLowerCase() }).correct, true);
    assert.equal(q.statKey, 'morse');
  }
  assert.deepEqual(eligibleKeys({ types: ['morse'], display: 'numbers', instruments: [] }), ['morse']);
});

test('flag asked alone: the read-backwards option carries the flag label the typed grader gives', () => {
  const s = { id: 'x329', kind: 'intercept', display: 'dicdi', flag: 'TO', radial: 26, dir: 'outbound', pos: 7, phrasing: 'q', dist: 6.8, hdg: 207, gs: 120, asks: ['flag'], obs: 189 };
  const rng = mulberry32(1);
  for (let i = 0; i < 50; i++) {
    const q = buildQuestion(s, rng);
    for (const o of q.options) assert.ok(!/read backwards/.test(o.mistake ?? ''), o.mistake);
  }
  for (let i = 0; i < 2000; i++) {
    const q = buildQuestion(makeScenario(rng, { types: ['intercept', 'hold', 'chain'], display: 'instruments', instruments: ['hsi', 'dicdi', 'vor'], extras: ['flag'] }, String(i)), rng);
    if (q.parts.includes('flag') && !q.parts.includes('radial')) for (const o of q.options) assert.ok(!/read backwards/.test(o.mistake ?? ''), o.mistake);
  }
});

test('morse only needs no instrument', () => {
  assert.equal(setupError({ types: ['morse'], display: 'instruments', instruments: [] }), '');
  assert.match(setupError({ types: ['morse', 'hold'], display: 'instruments', instruments: [] }), /instrument/);
});

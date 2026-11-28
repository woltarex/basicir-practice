import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mulberry32, makeScenario, instrumentState, promptText } from '../generator.js';
import { renderInstrument } from '../instruments/index.js';
import { hsi } from '../instruments/hsi.js';
import { dicdi, vor } from '../instruments/dicdi.js';
import { norm } from '../rules.js';

// Read the rotation angle of the element with the given id back out of the SVG.
function rot(svg, id) {
  const m = svg.match(new RegExp(`id="${id}" transform="rotate\\((-?\\d+) 100 100\\)"`));
  assert.ok(m, `no rotation for #${id}`);
  return Number(m[1]);
}
const flagOf = (svg) => svg.match(/data-flag="(TO|FROM|OFF)"/)[1];

function scenarios(display, n = 500) {
  const rng = mulberry32(11);
  return Array.from({ length: n }, (_, i) =>
    makeScenario(rng, { types: ['intercept', 'hold'], display: 'instruments', instruments: [display] }, String(i)));
}

test('RMI: card shows heading at top, needle head points to QDM', () => {
  for (const s of scenarios('rmi')) {
    const svg = renderInstrument(s);
    const st = instrumentState(s);
    const hdgAtTop = norm(-rot(svg, 'card'));
    assert.equal(hdgAtTop, s.hdg);
    assert.equal(norm(hdgAtTop + rot(svg, 'needle')), st.qdm); // needle angle is relative to the top
    assert.equal(norm(st.qdm + 180), st.P); // tail = your radial
  }
});

test('HSI: course pointer at OBS, flag consistent with your radial', () => {
  for (const s of scenarios('hsi')) {
    const svg = renderInstrument(s);
    const st = instrumentState(s);
    const hdg = norm(-rot(svg, 'card'));
    const obs = norm(hdg + rot(svg, 'course'));
    const flag = flagOf(svg);
    assert.equal(hdg, s.hdg);
    // Reading back: FROM → radial = OBS, TO → radial = OBS + 180
    assert.equal(flag === 'FROM' ? obs : norm(obs + 180), st.P);
  }
});

test('DI+CDI: DI shows heading, CDI card has OBS at top, flag consistent', () => {
  for (const s of scenarios('dicdi')) {
    const svg = renderInstrument(s);
    const st = instrumentState(s);
    assert.equal(norm(-rot(svg, 'card')), s.hdg);
    const obs = norm(-rot(svg, 'obs'));
    assert.equal(flagOf(svg) === 'FROM' ? obs : norm(obs + 180), st.P);
  }
});

test('numbers mode renders nothing', () => {
  assert.equal(renderInstrument({ display: 'numbers' }), '');
});

const cdiDx = (svg) => Number(svg.match(/id="cdi"[^>]*transform="translate\((-?[\d.]+) 0\)"/)[1]); // HSI bar
// VOR / DI+CDI needle: the deflection it shows and its swing about the pivot.
const cdiDev = (svg) => Number(svg.match(/id="cdi" data-deflection="(-?[\d.]+)"/)[1]);
const cdiSwing = (svg) => Number(svg.match(/id="cdi"[^>]*transform="rotate\((-?[\d.]+) 100 30\)"/)[1]);
function deflected(display, n = 500) {
  const rng = mulberry32(12);
  return Array.from({ length: n }, (_, i) => makeScenario(rng,
    { types: ['intercept', 'hold'], display: 'instruments', instruments: [display], cdiMode: 'deflected' }, String(i)));
}

test('deflected HSI: needle moves 4 units per degree and reads back to your radial', () => {
  for (const s of deflected('hsi')) {
    const svg = renderInstrument(s);
    const st = instrumentState(s);
    const hdg = norm(-rot(svg, 'card'));
    const obs = norm(hdg + rot(svg, 'course'));
    const dev = cdiDx(svg) / 4;
    assert.ok([2, 4, 6, 8].includes(Math.abs(dev)), `dev ${dev}`);
    assert.equal(flagOf(svg), s.flag);
    assert.equal(flagOf(svg) === 'FROM' ? norm(obs - dev) : norm(obs + 180 + dev), st.P);
  }
});

test('deflected DI+CDI: same reading on the VOR card', () => {
  for (const s of deflected('dicdi')) {
    const svg = renderInstrument(s);
    const st = instrumentState(s);
    const obs = norm(-rot(svg, 'obs'));
    const dev = cdiDev(svg);
    assert.ok([2, 4, 6, 8].includes(Math.abs(dev)));
    assert.ok(Math.abs(cdiSwing(svg) + dev * 2.4) < 0.01); // 4.8° of swing per 2° dot; + deflection swings the tip right
    assert.equal(flagOf(svg) === 'FROM' ? norm(obs - dev) : norm(obs + 180 + dev), st.P);
  }
});

test('needle is centred without a cdiMode, clamped at full scale, OFF flag drawn', () => {
  for (const s of scenarios('hsi', 50)) assert.equal(cdiDx(renderInstrument(s)), 0);
  assert.equal(cdiDx(hsi({ hdg: 0, obs: 0, flag: 'FROM', deflection: 25 })), 40);
  assert.equal(cdiDev(dicdi({ hdg: 0, obs: 0, flag: 'FROM', deflection: -25 })), -10);
  assert.equal(cdiSwing(vor({ obs: 0, flag: 'FROM', deflection: 25 })), -24);
  assert.equal(flagOf(hsi({ hdg: 0, obs: 0, flag: 'OFF', deflection: 0 })), 'OFF');
  assert.equal(flagOf(dicdi({ hdg: 0, obs: 0, flag: 'OFF', deflection: 0 })), 'OFF');
});

test('CDI dots: 5 per side on an arc about the needle pivot, inside the card numerals', () => {
  const svg = vor({ obs: 0, flag: 'TO', deflection: 0 });
  const dots = [...svg.matchAll(/<circle class="dot" cx="([\d.]+)" cy="([\d.]+)"/g)].map((m) => [Number(m[1]), Number(m[2])]);
  assert.equal(dots.length, 10);
  for (const [x, y] of dots) {
    assert.ok(Math.abs(Math.hypot(x - 100, y - 30) - 100) < 0.2, `dot ${x},${y} off the arc`);
    assert.ok(Math.hypot(x - 100, y - 100) < 56, `dot ${x},${y} reaches the numerals`);
  }
  const xs = dots.map(([x]) => +(x - 100).toFixed(1));
  assert.deepEqual(xs.slice(0, 5).map((x) => -x).reverse(), xs.slice(5)); // symmetric
  // Full-scale needle tip lands on the last dot.
  const a = (24 * Math.PI) / 180;
  assert.ok(Math.abs(100 + 100 * Math.sin(a) - (100 + xs[9])) < 0.2);
});

test('RMI and DI: fixed 45° reference marks that do not turn with the card', () => {
  const marks = (svg) => [...svg.match(/<g id="ref45">(.*?)<\/g>/)[1].matchAll(/rotate\((\d+) 100 100\)/g)].map((m) => Number(m[1]));
  for (const display of ['rmi', 'dicdi']) {
    for (const s of scenarios(display, 50)) {
      const out = renderInstrument(s);
      assert.deepEqual(marks(out), [45, 90, 135, 180, 225, 270, 315]);
    }
  }
  assert.ok(!hsi({ hdg: 10, obs: 20, flag: 'TO' }).includes('ref45'));
});

test('VOR: stand-alone CDI equals the CDI half of DI+CDI; deflected like the HSI', () => {
  const rng = mulberry32(11);
  for (let i = 0; i < 300; i++) {
    const s = makeScenario(rng, { types: ['intercept', 'hold'], display: 'instruments', instruments: ['vor'], cdiMode: 'deflected' }, String(i));
    assert.equal(s.display, 'vor');
    const st = instrumentState(s);
    assert.ok(dicdi(st).endsWith(vor(st) + '</div>'));
    assert.equal(renderInstrument(s), vor(st));
    assert.equal(norm(-rot(vor(st), 'obs')), st.obs);
    assert.equal(flagOf(vor(st)), st.flag);
    assert.ok([2, 4, 6, 8].includes(Math.abs(st.deflection)));
    if (s.kind === 'hold') assert.match(promptText(s), new RegExp(`Aircraft HDG is ${String(s.hdg).padStart(3, '0')}°\\.`));
  }
});

test('CDI flag window: ▲ for TO, ▼ for FR, red for OFF; inside the numerals, drawn under the needle', () => {
  for (const [flag, tri] of [['TO', 'M139 85 l-6 10 h12 z'], ['FROM', 'M139 104 l-6 -10 h12 z'], ['OFF', null]]) {
    const svg = vor({ obs: 90, flag, deflection: 0 });
    assert.equal(flagOf(svg), flag);
    if (tri) assert.ok(svg.includes(`d="${tri}"`), `${flag} triangle`);
    else assert.ok(svg.includes('fill="#c0392b"'));
    const [, x, y, w, h] = svg.match(/<g id="flag"[^>]*>.*?<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)"/).map(Number);
    for (const cy of [y, y + h]) assert.ok(Math.hypot(x + w - 100, cy - 100) < 56, `${flag} corner inside the numerals`);
    assert.ok(svg.indexOf('id="flag"') < svg.indexOf('id="cdi"'), 'flag drawn under the needle');
  }
});

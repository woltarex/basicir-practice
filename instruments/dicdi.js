import { card, bezel, lubber, refMarks, svg } from './card.js';

// Needle geometry: it hangs from a pivot under the OBS index and its tip swings along an arc of dots.
export const PIVOT = [100, 30];
export const ARC_R = 100; // pivot → dot arc (lowest point y = 130; the end dots sit at radius ~46, inside the numerals)
export const DEG_PER_DOT = 4.8; // needle swing per dot (2° of deflection), so full scale (±10°) is ±24°

const arcPt = (a) => {
  const r = (a * Math.PI) / 180;
  return [+(PIVOT[0] + ARC_R * Math.sin(r)).toFixed(1), +(PIVOT[1] + ARC_R * Math.cos(r)).toFixed(1)];
};

// TO / FROM window on the right, inside radius 56 (far corners (148,84) and (148,105) → ~51) so it never covers
// the card numerals, which start at radius 58. The needle clears it up to ±8°; only a pegged full-scale needle clips its corner. One triangle shows in the window: up for TO, down for FROM;
// OFF is a red striped window. Drawn before #cdi so the needle passes over it, never under.
function flagWindow(flag) {
  const tri = { TO: 'M139 85 l-6 10 h12 z', FROM: 'M139 104 l-6 -10 h12 z' }[flag];
  const window = flag === 'OFF'
    ? `<rect x="130" y="84" width="18" height="21" fill="#c0392b"/><path d="M130 99 l10 -15 M136 105 l12 -18" stroke="#fff" stroke-width="2"/>`
    : `<rect x="130" y="84" width="18" height="21" fill="#000" stroke="#555"/><path d="${tri}" fill="#fff"/>`;
  return `<g id="flag" data-flag="${flag}">` +
    `<text x="139" y="80" text-anchor="middle" font-size="9" font-weight="700" fill="#eee">To</text>${window}` +
    `<text x="139" y="114" text-anchor="middle" font-size="9" font-weight="700" fill="#eee">Fr</text></g>`;
}

// Stand-alone VOR CDI (no heading information). OBS at the top of the card.
// deflection: degrees, + = needle tip right; 2° per dot, 5 dots per side, clamped at ±10° (full scale).
export function vor({ obs, flag, deflection = 0 }, extra = '') {
  const dev = Math.max(-10, Math.min(10, deflection));
  const dots = [-5, -4, -3, -2, -1, 1, 2, 3, 4, 5]
    .map((k) => { const [x, y] = arcPt(k * DEG_PER_DOT); return `<circle class="dot" cx="${x}" cy="${y}" r="2.5" fill="#eee"/>`; }).join('');
  const [bx, by] = arcPt(0);
  // Fixed rings: the centre circle the needle passes through on course, and the arc's centre mark.
  const rings = `<circle cx="100" cy="100" r="6" fill="none" stroke="#eee" stroke-width="2"/>` +
    `<circle cx="${bx}" cy="${by}" r="3.5" fill="none" stroke="#eee" stroke-width="1.5"/>`;
  // + deflection swings the tip right, i.e. an anticlockwise rotation about the pivot (SVG rotate is clockwise).
  const needle = `<g id="cdi" data-deflection="${dev}" transform="rotate(${+(-dev * DEG_PER_DOT / 2).toFixed(2)} ${PIVOT[0]} ${PIVOT[1]})">` +
    `<line x1="${PIVOT[0]}" y1="${PIVOT[1]}" x2="${bx}" y2="${by + 4}" stroke="#fff" stroke-width="3.5" stroke-linecap="round"/></g>`;
  const knob = `<g aria-hidden="true"><circle cx="20" cy="180" r="13" fill="#2a2a2a" stroke="#c9a06a" stroke-width="2"/>` +
    `<text x="20" y="183" text-anchor="middle" font-size="8" font-weight="700" fill="#e9c08a" transform="rotate(-45 20 180)">OBS</text></g>`;
  return svg(
    bezel('VOR') + card('obs', obs) + dots + rings + flagWindow(flag) + needle +
      extra + `<path d="M100 18 l-6 10 h12 z" fill="#f2d200"/>` + knob,
    'VOR CDI',
  );
}

// Heading indicator + VOR CDI side by side.
export function dicdi(st, extra = '') {
  const plane = `<path d="M100 70 v60 M70 98 h60 M88 124 h24" stroke="#f08a24" stroke-width="5" fill="none" stroke-linecap="round"/>`;
  const di = svg(bezel('HDG') + card('card', st.hdg) + refMarks + plane + lubber, 'Heading indicator');
  return `<div class="pair">${di}${vor(st, extra)}</div>`;
}

import { instrumentState } from '../generator.js';
import { rmi } from './rmi.js';
import { hsi } from './hsi.js';
import { dicdi, vor } from './dicdi.js';
import { card, bezel, svg } from './card.js';
import { overlay } from './overlay.js';

// Without a result: the question's instrument (nothing in numbers mode).
// With a result: the same instrument with the solution drawn on it; numbers mode — or northUp — gets a
// north-up compass rose with the solution instead.
export function renderInstrument(s, result = null, { northUp = false } = {}) {
  if (s.kind === 'morse') return ''; // audio question: the app draws the play button
  if (s.display === 'numbers' || (northUp && result)) {
    return result ? svg(bezel('SOLUTION') + card('card', 0) + overlay(s, result, 0).svg, 'Solution diagram') : '';
  }
  const st = instrumentState(s);
  const up = s.display === 'dicdi' || s.display === 'vor' ? st.obs : st.hdg; // CDI: draw on the VOR card
  return { rmi, hsi, dicdi, vor }[s.display](st, result ? overlay(s, result, up).svg : '');
}

export { overlay };

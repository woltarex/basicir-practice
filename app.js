import { mulberry32, makeScenario, buildQuestion, emphasisParts, setupError, summarize, instrumentState, gradeParts } from './generator.js';
import { renderInstrument, overlay } from './instruments/index.js';
import { sectorDiagram } from './instruments/overlay.js';
import { norm, fmt, parseMinutes, EITHER_PAIRS } from './rules.js';
import { schedule, spokenCode, codeText } from './morse.js';
import { load, save, record, recordSession, clearMistakes, resetStats, historyAverage } from './store.js';

const $ = (id) => document.getElementById(id);
const form = $('setup');
const LABEL = { correction: 'Correction', '45': '45° intercept', '90/45': '90°/45° intercept', overstation: 'Over station', holding: 'Holding', radial: 'Radial reading', chain: 'Interception → holding', morse: 'Morse ident' };

function applyTheme() {
  const t = data.settings.theme;
  if (t === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}

// Grey out controls that do nothing for the current choice.
function syncSetup() {
  $('instrumentsSet').disabled = data.settings.display === 'numbers';
  $('cdiSet').disabled = data.settings.display === 'numbers';
}

const data = load();
let session = null; // { rng, review, queue, i, n, log: [], q, startedAt, deadline, answered }

// ---------- setup ----------

function fillSetup() {
  const s = data.settings;
  form.querySelectorAll('[name=types]').forEach((el) => (el.checked = s.types.includes(el.value)));
  form.querySelectorAll('[name=instruments]').forEach((el) => (el.checked = s.instruments.includes(el.value)));
  form.querySelectorAll('[name=extras]').forEach((el) => (el.checked = s.extras.includes(el.value)));
  form.querySelectorAll('[name=display]').forEach((el) => (el.checked = el.value === s.display));
  form.querySelectorAll('[name=cdiMode]').forEach((el) => (el.checked = el.value === s.cdiMode));
  form.querySelectorAll('[name=answerMode]').forEach((el) => (el.checked = el.value === s.answerMode));
  form.querySelectorAll('[name=length]').forEach((el) => (el.checked = Number(el.value) === s.length));
  form.querySelectorAll('[name=timerPreset]').forEach((el) => (el.checked = Number(el.value) === s.timer));
  form.querySelector('[name=timer]').value = s.timer;
  $('review').textContent = `Review mistakes (${data.mistakes.length})`;
  $('review').disabled = data.mistakes.length === 0;
  for (const k of ['bands', 'dirs', 'phrasings', 'turns', 'navs']) {
    form.querySelectorAll(`[name=${k}]`).forEach((el) => (el.checked = s.filters[k].includes(el.value)));
  }
  form.querySelector('[name=boundaryFocus]').checked = s.filters.boundaryFocus;
  form.querySelector('[name=adaptive]').checked = s.adaptive;
  form.querySelector('[name=theme]').value = s.theme;
  applyTheme();
  syncSetup();
  renderSummary();
}

function readSetup() {
  const checked = (name) => [...form.querySelectorAll(`[name=${name}]:checked`)].map((el) => el.value);
  const timer = Math.max(0, Math.min(600, Number(form.querySelector('[name=timer]').value) || 0));
  data.settings = {
    ...data.settings,
    types: checked('types'),
    instruments: checked('instruments'),
    extras: checked('extras'),
    display: checked('display')[0] ?? 'numbers',
    cdiMode: checked('cdiMode')[0] ?? 'centered',
    answerMode: checked('answerMode')[0] ?? 'mc',
    length: Number(checked('length')[0] ?? 20),
    timer,
    theme: form.querySelector('[name=theme]').value,
    adaptive: form.querySelector('[name=adaptive]').checked,
    filters: {
      bands: checked('bands'),
      dirs: checked('dirs'),
      phrasings: checked('phrasings'),
      turns: checked('turns'),
      navs: checked('navs'),
      boundaryFocus: form.querySelector('[name=boundaryFocus]').checked,
    },
  };
  save(data);
  applyTheme();
  syncSetup();
}

form.addEventListener('change', (e) => {
  if (e.target.name === 'timerPreset') form.querySelector('[name=timer]').value = e.target.value;
  if (e.target.name === 'timer') form.querySelectorAll('[name=timerPreset]').forEach((el) => (el.checked = el.value === e.target.value));
  readSetup();
});

function show(id) {
  for (const sec of ['setup', 'quiz', 'end']) $(sec).hidden = sec !== id;
  if (id !== 'quiz') document.querySelector('main').classList.remove('wide');
}

// Two columns on wide screens whenever there is a drawing to show.
function layout() {
  const hasDrawing = $('instrument').innerHTML !== '';
  $('qgrid').classList.toggle('two', hasDrawing);
  document.querySelector('main').classList.toggle('wide', hasDrawing);
}

// Two-click guard: the first click arms `btn` for 3 s, the second runs `action`.
// `needsConfirm()` returning false runs `action` on the first click.
function twoClick(btn, confirmText, action, needsConfirm = () => true) {
  const label = btn.textContent;
  let timer = null;
  const disarm = () => { clearTimeout(timer); timer = null; btn.textContent = label; };
  btn.addEventListener('click', (e) => {
    if (timer !== null && e.detail > 1) return; // a fast double-click must not arm and confirm in one gesture
    if (timer === null && needsConfirm()) {
      btn.textContent = confirmText;
      timer = setTimeout(disarm, 3000);
      return;
    }
    disarm();
    action();
  });
  return disarm;
}

function optionButton(o, idx) {
  const b = document.createElement('button');
  b.className = 'opt';
  if (session.q.scenario.kind === 'morse') b.setAttribute('aria-label', `${idx + 1}: ${spokenCode(o.text)}`);
  const key = document.createElement('kbd');
  key.textContent = String(idx + 1);
  const label = document.createElement('span');
  for (const p of emphasisParts(o.text)) {
    if (!p.bold) { label.append(p.text); continue; }
    const strong = document.createElement('strong');
    strong.textContent = p.text;
    label.append(strong);
  }
  b.append(key, label);
  b.addEventListener('click', () => answer(idx));
  return b;
}

// ---------- session ----------

function start(review) {
  document.activeElement?.blur(); // a hidden radio left focused by Enter-to-start would swallow the first 1-5 key
  disarmEnd();
  readSetup();
  const err = review ? '' : setupError(data.settings);
  $('setupError').hidden = !err;
  $('setupError').textContent = err;
  if (err) return;
  const seed = Date.now() >>> 0;
  const queue = review ? [...data.mistakes] : null;
  session = { seed, mode: data.settings.answerMode, rng: mulberry32(seed), review, queue, i: 0, n: review ? queue.length : data.settings.length, log: [], view: { overlay: true, northUp: false } };
  show('quiz');
  nextQuestion();
}

function nextQuestion() {
  if (session.n && session.i >= session.n) return endSession();
  const s = session.review
    ? session.queue[session.i]
    : makeScenario(session.rng, data.settings, `${session.seed}-${session.i}`, data.stats);
  const q = buildQuestion(s, session.rng);
  session.q = q;
  // Reviewed interactive scenarios keep their stored OBS: give the control back if it is unreadable as stored.
  const st = s.obs != null ? instrumentState(s) : null;
  // An asked flag is graded as stored, so it never gets an OBS control that would change it (the generator never asks it interactively).
  const interactive = st != null && !s.asks?.includes('flag') &&
    (data.settings.cdiMode === 'interactive' || st.flag === 'OFF' || Math.abs(st.deflection) > 10);
  session.liveObs = interactive ? s.obs : null;
  $('obsBar').hidden = !interactive;
  if (interactive) $('obsValue').textContent = `OBS ${fmt(s.obs)}°`;
  session.answered = false;
  session.i++;

  $('progress').textContent = session.n ? `${session.i} / ${session.n}` : `#${session.i}`;
  const morse = s.kind === 'morse';
  $('prompt').textContent = morse && !hasAudio() ? writtenIdent(s) : q.prompt;
  $('instrument').innerHTML = instrumentHtml();
  layout();
  $('feedback').hidden = true;
  $('options').classList.toggle('morse', morse);
  $('options').replaceChildren(...q.options.map(optionButton));
  const typed = session.mode === 'input';
  $('options').hidden = typed;
  $('freeInput').hidden = !typed;
  if (typed) setupFree();
  $('legend').replaceChildren();
  $('viewToggles').replaceChildren();

  session.paused = false;
  $('qgrid').classList.remove('paused');
  $('resume').hidden = true;
  $('pause').textContent = 'Pause';
  session.startedAt = performance.now();
  session.deadline = data.settings.timer ? session.startedAt + data.settings.timer * 1000 : null;
  $('bar').hidden = session.deadline === null;
  $('clock').textContent = '';
  $('pause').disabled = session.deadline === null;
  $('timebar').style.background = '';
  stopIdent();
  if (morse) playIdent(); // before tick(): a timeout inside it must find the ident already stopped
  tick();
}

// The question's drawing: the instrument, or the play button for a morse ident.
function instrumentHtml(result = null, opts = {}) {
  const s = liveScenario();
  if (s.kind === 'morse') return hasAudio() ? '<button id="playIdent" type="button" class="play">▶ Play ident (R)</button>' : '';
  return renderInstrument(s, result, opts);
}

// ---------- morse audio ----------

let audioFailed = false; // Web Audio threw or was refused once: write the ident out from then on
const hasAudio = () => !audioFailed && typeof globalThis.AudioContext === 'function';

// No audio: MC asks letters → code; typed asks code → letters (showing the letters would give the answer away).
const writtenIdent = (s) => (session.mode === 'input' ? `Which ident is ${codeText(s.ident)}?` : `Which morse code is ${s.ident}?`);

// Fall back to the written ident and drop the dead play button.
function audioFallback(s) {
  audioFailed = true;
  if (session?.q.scenario !== s) return; // a refusal that arrives after the question moved on
  $('prompt').textContent = writtenIdent(s);
  $('instrument').innerHTML = ''; // morse draws nothing else there
  layout();
}
let audio = null; // created on the first ident, always inside a click / key press (autoplay policy)
let tone = null; // the oscillator playing now

// One 1020 Hz sine per playback; 5 ms ramps on every tone so there are no clicks.
function playIdent() {
  const s = session?.q.scenario;
  if (s?.kind !== 'morse' || session.paused || !hasAudio()) return;
  stopIdent();
  try {
    audio ??= new AudioContext();
    audio.resume()?.catch(() => audioFallback(s));
    const { tones, total } = schedule(s.ident, 7);
    const t0 = audio.currentTime + 0.05;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = 1020;
    gain.gain.setValueAtTime(0, t0);
    for (const { at, dur } of tones) {
      gain.gain.setValueAtTime(0, t0 + at);
      gain.gain.linearRampToValueAtTime(0.3, t0 + at + 0.005);
      gain.gain.setValueAtTime(0.3, t0 + at + dur - 0.005);
      gain.gain.linearRampToValueAtTime(0, t0 + at + dur);
    }
    osc.connect(gain).connect(audio.destination);
    osc.start(t0);
    osc.stop(t0 + total + 0.05);
    tone = osc;
  } catch {
    audioFallback(s); // Web Audio failed: the drill still works from the written ident
  }
}

function stopIdent() {
  try { tone?.stop(); } catch { /* already stopped */ }
  tone = null;
}

// The scenario as currently shown: in interactive mode the user's OBS replaces the generated one.
function liveScenario() {
  const s = session.q.scenario;
  return session.liveObs == null ? s : { ...s, obs: session.liveObs };
}

// Re-renders only the instrument; the timer keeps running.
function turnObs(delta) {
  if (session?.liveObs == null || session.paused) return;
  session.liveObs = norm(session.liveObs + delta);
  $('obsValue').textContent = `OBS ${fmt(session.liveObs)}°`;
  if (session.answered) drawSolution();
  else { $('instrument').innerHTML = instrumentHtml(); layout(); }
}

function drawSolution() {
  const q = session.q, v = session.view;
  const numbers = q.scenario.display === 'numbers'; // the rose is the only drawing there: overlay/frame choices do not apply
  $('instrument').innerHTML = instrumentHtml(v.overlay || numbers ? q.result : null, { northUp: v.northUp });
  $('legend').hidden = !v.overlay && !numbers;
  $('obsBar').hidden = session.liveObs == null || (session.answered && v.northUp && v.overlay); // north-up frame: OBS no longer changes the drawing
  layout();
}

// Overlay On/Off and Instrument/North-up pills under the instrument (instrument questions only).
function renderToggles() {
  const box = $('viewToggles');
  const v = session.view;
  if (session.q.scenario.display === 'numbers') return box.replaceChildren();
  const pill = (text, pressed, disabled, onClick) => {
    const b = document.createElement('button');
    b.className = 'mini secondary pill';
    b.textContent = text;
    b.disabled = disabled;
    b.setAttribute('aria-pressed', String(pressed));
    b.addEventListener('click', onClick);
    return b;
  };
  box.replaceChildren(
    pill(`Overlay: ${v.overlay ? 'On' : 'Off'}`, v.overlay, false, () => { v.overlay = !v.overlay; drawSolution(); renderToggles(); $('next').focus(); }),
    pill(`Frame: ${v.northUp ? 'North-up' : 'Instrument'}`, v.northUp, !v.overlay, () => { v.northUp = !v.northUp; drawSolution(); renderToggles(); $('next').focus(); }),
  );
}

function tick() {
  if (!session || session.answered || session.paused || session.deadline === null) return;
  const left = session.deadline - performance.now();
  if (left <= 0) return answer(null);
  const total = data.settings.timer * 1000;
  $('clock').textContent = `⏱ ${Math.ceil(left / 1000)} s`;
  const bar = $('timebar');
  bar.style.width = `${(left / total) * 100}%`;
  bar.style.background = left <= 5000 ? 'var(--bad)' : left <= total / 4 ? 'var(--warn)' : '';
  cancelAnimationFrame(session.raf);
  session.raf = requestAnimationFrame(tick);
}

// Pausing hides the question so the clock cannot be dodged; answer time excludes the pause.
function setPaused(on) {
  if (!session || session.answered || session.deadline === null || session.paused === on) return;
  cancelAnimationFrame(session.raf);
  const now = performance.now();
  if (on) {
    session.remainingMs = session.deadline - now;
    session.pausedAt = now;
  } else {
    session.deadline = now + session.remainingMs;
    session.startedAt += now - session.pausedAt;
  }
  session.paused = on;
  $('qgrid').classList.toggle('paused', on);
  $('resume').hidden = !on;
  $('pause').textContent = on ? 'Resume' : 'Pause';
  if (on) stopIdent(); else { tick(); focusNext(); playIdent(); }
}

const CHOICES = {
  intercept: [['correction', 'Correction'], ['45', '45°'], ['90/45', '90°/45°'], ['overstation', 'Over-station']],
  hold: [['direct', 'Direct'], ['special', 'Special direct'], ['teardrop', 'Teardrop'], ['parallel', 'Parallel'], ['either', 'Either …']],
};
const PAIR_NAME = { direct: 'Direct', special: 'Special direct', teardrop: 'Teardrop', parallel: 'Parallel' };
const PART_NAME = { radial: 'Radial', flag: 'Flag', intercept: 'Interception', hold: 'Entry', time: 'Time', turn: 'Turn', ident: 'Ident' };

function segButtons(box, items, selected, onPick, keyed) {
  box.replaceChildren(...items.map(([value, text], i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'mini secondary';
    b.setAttribute('aria-pressed', String(value === selected));
    if (keyed) { const k = document.createElement('kbd'); k.textContent = String(i + 1); b.append(k, ' '); }
    b.append(text);
    b.addEventListener('click', () => onPick(value));
    return b;
  }));
}

// A segmented choice. Number keys pick inside the group that has focus (see keydown).
function segGroup(label, items, onPick) {
  const box = document.createElement('div');
  box.className = 'tools seg';
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', label);
  const g = { box, items, value: null };
  g.render = () => segButtons(box, items, g.value, g.pick, true);
  g.pick = (v) => {
    if (session.answered || session.paused) return;
    g.value = v;
    $('fiHint').hidden = true;
    g.render();
    onPick(v);
  };
  g.render();
  return g;
}

// A labelled text field that only takes the characters `allow` matches. Fields without letters get
// data-digits: P and the OBS bracket keys keep working from inside them.
function field(text, { allow = /[0-9]/, maxLength = 3, mode = 'numeric' } = {}) {
  const row = document.createElement('label');
  const span = document.createElement('span');
  span.textContent = text;
  const input = document.createElement('input');
  input.inputMode = mode;
  input.maxLength = maxLength;
  input.size = maxLength + 1;
  if (mode !== 'text') input.dataset.digits = '';
  input.addEventListener('keydown', (e) => {
    if (e.key.length === 1 && (session?.paused || !allow.test(e.key)) && !(e.ctrlKey || e.metaKey || e.altKey)) e.preventDefault();
  });
  row.append(span, input);
  return { row, span, input };
}
const num = (input) => (input.value.trim() === '' ? NaN : Number(input.value));

// A captioned choice row (flag, turn).
function choiceRow(caption, items, key) {
  const g = segGroup(caption, items, focusNext);
  const el = document.createElement('div');
  el.className = 'part';
  const cap = document.createElement('span');
  cap.textContent = caption;
  el.append(cap, g.box);
  return { el, groups: [g], done: () => g.value !== null, read: () => ({ [key]: g.value }) };
}

// The v2 answer block for one task: type / entry, the either pair, and the track fields it needs.
function taskBlock(kind) {
  const el = document.createElement('div');
  el.className = 'task';
  const initial = field('Initial track');
  const intercept = field('Interception track');
  const pair = segGroup('Either pair', EITHER_PAIRS.map((p) => [p.join('|'), p.map((e) => PAIR_NAME[e]).join(' / ')]), focusNext);
  const type = segGroup(kind === 'intercept' ? 'Interception type' : 'Holding entry', CHOICES[kind], (v) => {
    if (v !== 'either') pair.value = null;
    sync();
    focusNext();
  });
  function sync() {
    const choice = type.value;
    const two = choice === '90/45' || choice === 'overstation';
    pair.box.hidden = choice !== 'either';
    pair.render();
    initial.row.hidden = kind === 'intercept' ? !two : choice === null || choice === 'either';
    intercept.row.hidden = kind !== 'intercept' || choice === null;
    initial.span.textContent = kind === 'intercept'
      ? (choice === 'overstation' ? 'Track to station' : 'Initial track')
      : (choice === 'special' ? 'Outbound track after 15 s' : 'Initial track');
    intercept.span.textContent = two ? 'Interception track' : 'Track (initial = interception)';
  }
  el.append(type.box, pair.box, initial.row, intercept.row);
  sync();
  return {
    el, task: true, groups: [type, pair],
    done: () => type.value !== null,
    read: () => (kind === 'intercept'
      ? { intercept: { type: type.value, initial: num(initial.input), intercept: num(intercept.input) } }
      : { hold: { entry: type.value, eitherPair: pair.value?.split('|') ?? null, initial: num(initial.input) } }),
  };
}

// One row builder per answer part (generator.js partsOf), in the order the question asks.
const ROWS = {
  radial: () => { const f = field('Actual radial'); return { el: f.row, groups: [], done: () => true, read: () => ({ radial: num(f.input) }) }; },
  flag: () => choiceRow('TO/FROM flag', [['TO', 'TO'], ['FROM', 'FROM']], 'flag'),
  time: () => {
    const f = field('Time to go (min)', { allow: /[0-9.,:]/, maxLength: 5, mode: 'decimal' });
    return { el: f.row, groups: [], done: () => true, read: () => ({ time: parseMinutes(f.input.value) }) };
  },
  intercept: () => taskBlock('intercept'),
  hold: () => taskBlock('hold'),
  turn: () => choiceRow('Turn after one minute', [['left', 'Left'], ['right', 'Right']], 'turn'),
  ident: () => {
    const f = field('Ident', { allow: /[a-z]/i, maxLength: 3, mode: 'text' });
    f.input.autocapitalize = 'characters';
    return { el: f.row, groups: [], done: () => true, read: () => ({ ident: f.input.value }) };
  },
};

// Focus the first part still unanswered (nothing picked, or an empty visible field), else Check answer.
// Also used after a pause or the Rules dialog: Chrome blurs a hidden field, and the next digit must be typed.
function focusNext() {
  if (session?.mode !== 'input' || session.answered || session.paused || $('quiz').hidden) return;
  for (const el of $('fiRows').querySelectorAll('input, [role=group]')) {
    if (el.closest('[hidden]')) continue;
    if (el.matches('input') ? el.value === '' : !el.querySelector('[aria-pressed=true]')) {
      (el.matches('input') ? el : el.querySelector('button')).focus();
      return;
    }
  }
  $('fiSubmit').focus();
}

function setupFree() {
  const rows = session.q.parts.map((p) => ROWS[p]());
  const groups = rows.flatMap((r) => r.groups);
  // Number keys outside the form pick in the first task's type group (or the first group at all).
  session.free = { rows, groups, keyGroup: rows.find((r) => r.task)?.groups[0] ?? groups[0] ?? null };
  $('fiRows').replaceChildren(...rows.map((r) => r.el));
  $('fiHint').hidden = true;
  $('fiSubmit').disabled = false;
  focusNext();
}

function submitFree() {
  if (session.answered || session.paused) return;
  if (!session.free.rows.every((r) => r.done())) { $('fiHint').hidden = false; return; }
  const g = gradeParts(session.q, Object.assign({}, ...session.free.rows.map((r) => r.read())));
  resolve(g.correct, g.mistake, null, g.parts);
}

function answer(idx) {
  const q = session.q;
  resolve(idx === q.correctIndex, idx === null ? 'ran out of time' : q.options[idx].mistake, idx);
}

// Shared by multiple choice (idx = option, or null on timeout) and typed answers (idx = null, parts = gradeParts).
function resolve(correct, mistake, idx, parts = null) {
  if (session.answered || session.paused) return;
  session.answered = true;
  stopIdent();
  session.answeredAt = performance.now();
  session.timedOut = mistake === 'ran out of time';
  $('fiHint').hidden = true; // an earlier "Answer every part." must not linger after a timeout
  $('pause').disabled = true;
  const q = session.q;
  const ms = Math.round(performance.now() - session.startedAt);
  record(data, { statKey: q.statKey, correct, ms, scenario: q.scenario });
  save(data);
  session.log.push({ statKey: q.statKey, correct, ms, mistake });

  [...$('options').children].forEach((b, i) => {
    b.disabled = true;
    if (i === q.correctIndex) b.classList.add('correct');
    if (i === idx && !correct) b.classList.add('wrong');
  });
  for (const el of $('freeInput').elements) el.disabled = true;
  const v = $('verdict');
  v.className = `verdict ${correct ? 'ok' : 'bad'}`;
  const shown = q.scenario.kind === 'morse' ? q.scenario.ident : q.options[q.correctIndex].text; // typed morse: the letters typed
  const answerText = session.mode === 'input' && !correct ? ` — answer: ${shown}` : '';
  v.textContent = correct
    ? `✓ Correct (${(ms / 1000).toFixed(1)} s)`
    : mistake === 'ran out of time'
      ? `✗ Time is up${answerText}`
      : `✗ ${mistake} (${(ms / 1000).toFixed(1)} s)${answerText}`;
  $('partsVerdict').hidden = !(parts && parts.length > 1);
  if (parts) $('partsVerdict').textContent = parts.map((p) => `${PART_NAME[p.part]} ${p.correct ? '✓' : '✗'}`).join(' · ');
  // Redraw the instrument (or a compass rose in numbers mode) with the solution on it.
  drawSolution();
  renderToggles();
  $('legend').replaceChildren(...overlay(q.scenario, q.result, 0).legend.map(({ color, text }) => {
    const li = document.createElement('li');
    const sw = document.createElement('span');
    sw.className = 'swatch';
    sw.style.background = color;
    li.append(sw, text);
    return li;
  }));
  $('steps').innerHTML = '';
  for (const step of q.steps) {
    const li = document.createElement('li');
    li.textContent = step;
    $('steps').append(li);
  }
  $('feedback').hidden = false;
  $('next').focus();
}

function fillTable(table, rows) {
  table.replaceChildren(...rows.map((cells) => {
    const tr = document.createElement('tr');
    for (const c of cells) {
      const td = document.createElement('td');
      td.textContent = c;
      tr.append(td);
    }
    return tr;
  }));
}

// Stored stats limited to keys we know, so a tampered key like "constructor" never renders.
const knownStats = () => Object.fromEntries(Object.entries(data.stats).filter(([k]) => Object.hasOwn(LABEL, k)));

function alltimeRows() {
  return Object.entries(knownStats())
    .filter(([, v]) => v && Number(v.total) > 0)
    .map(([k, v]) => [LABEL[k] ?? k, `${Math.round((100 * v.correct) / v.total)}% of ${v.total} · ${(v.ms / v.total / 1000).toFixed(1)} s`]);
}

function renderSummary() {
  const sum = summarize(knownStats());
  $('summary').hidden = sum.total === 0;
  if (!sum.total) return;
  $('summaryLine').textContent = `Overall ${Math.round((100 * sum.correct) / sum.total)}% (${sum.correct} / ${sum.total}) · ` +
    `average ${(sum.ms / sum.total / 1000).toFixed(1)} s · weakest: ${LABEL[sum.weakest] ?? sum.weakest}`;
  fillTable($('setupAlltime'), alltimeRows());
  fillTable($('historyTable'), data.history.slice(-10).reverse().map((h) => [
    new Date(h.at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) + (h.review ? ' (review)' : ''),
    `${h.right} / ${h.total}`,
    `${(h.avgMs / 1000).toFixed(1)} s`,
  ]));
}

function endSession() {
  stopIdent();
  const { log, review } = session;
  session = null;
  const right = log.filter((l) => l.correct).length;
  const avgMs = log.length ? log.reduce((a, l) => a + l.ms, 0) / log.length : 0;
  const prev = historyAverage(data.history.filter((h) => !h.review));
  recordSession(data, { at: Date.now(), right, total: log.length, avgMs: Math.round(avgMs), review });
  save(data);
  $('score').textContent = `Score ${right} / ${log.length} · average ${(avgMs / 1000).toFixed(1)} s`;
  $('delta').hidden = !prev;
  if (prev) {
    const dAcc = Math.round(100 * (right / log.length - prev.acc));
    const dSec = (avgMs - prev.avgMs) / 1000;
    const secText = Math.abs(dSec).toFixed(1);
    const sign = (zero, d) => (zero ? '±' : d >= 0 ? '+' : '−');
    $('delta').textContent = `vs your average: accuracy ${sign(dAcc === 0, dAcc)}${Math.abs(dAcc)} points · time ${sign(secText === '0.0', dSec)}${secText} s`;
  }

  const per = {};
  for (const l of log) {
    per[l.statKey] ??= { correct: 0, total: 0 };
    per[l.statKey].total++;
    if (l.correct) per[l.statKey].correct++;
  }
  fillTable($('breakdown'), Object.entries(per).map(([k, v]) => [LABEL[k] ?? k, `${v.correct} / ${v.total}`]));

  const counts = {};
  for (const l of log) if (!l.correct) { const m = l.mistake.replace(/\d+°/, 'N°').replace(/^letter \d+ misheard.*/, 'letter misheard'); counts[m] = (counts[m] ?? 0) + 1; }
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  $('topMistake').textContent = top ? `Most common mistake: ${top[0]} (×${top[1]})` : 'No mistakes 🎉';

  fillTable($('alltime'), alltimeRows());
  show('end');
}

// ---------- wiring ----------

$('start').addEventListener('click', () => start(false));
$('review').addEventListener('click', () => start(true));
// A timeout steals focus to Next; an Enter the user was already pressing must not skip the "Time is up" feedback.
function goNext() {
  if (session.timedOut && performance.now() - session.answeredAt < 600) return;
  nextQuestion();
}
$('next').addEventListener('click', goNext);
$('instrument').addEventListener('click', (e) => { if (e.target.closest('#playIdent')) playIdent(); });
const disarmEnd = twoClick($('finish'), 'Confirm end?',
  () => (session.log.length ? endSession() : (stopIdent(), session = null, fillSetup(), show('setup'))),
  () => session.log.length > 0);
twoClick($('clearMistakes'), 'Click again to confirm', () => { clearMistakes(data); save(data); fillSetup(); });
twoClick($('resetStats'), 'Click again to confirm', () => { resetStats(data); save(data); fillSetup(); });
$('obsBar').addEventListener('click', (e) => {
  const d = e.target.closest('button')?.dataset.d;
  if (d) turnObs(Number(d));
  if (d && session?.answered) $('next').focus(); // Enter must advance, not turn the OBS again
});
$('freeInput').addEventListener('submit', (e) => { e.preventDefault(); submitFree(); });
$('pause').addEventListener('click', () => setPaused(!session.paused));
$('resume').addEventListener('click', () => setPaused(false));
$('again').addEventListener('click', () => { fillSetup(); show('setup'); });
$('refSectors').innerHTML = sectorDiagram('std') + sectorDiagram('nonstd'); // trusted SVG from our renderer
$('rulesSetup').addEventListener('click', () => $('refDialog').showModal());
// Opening the sheet mid-question pauses the timer (no-op when answered or untimed); resume with P.
$('rulesQuiz').addEventListener('click', () => { setPaused(true); stopIdent(); $('refDialog').showModal(); });
let downOnBackdrop = false; // a drag that starts inside the sheet and ends on the backdrop must not close it
$('refDialog').addEventListener('mousedown', (e) => { downOnBackdrop = e.target === $('refDialog'); });
$('refDialog').addEventListener('click', (e) => { if (e.target === $('refDialog') && downOnBackdrop) $('refDialog').close(); });
// Focus returns to the Rules button on close; on an answered question hand it to Next so Enter advances.
$('refDialog').addEventListener('close', () => { if (session?.answered && !$('quiz').hidden) $('next').focus(); else focusNext(); });

document.addEventListener('keydown', (e) => {
  if ($('refDialog').open) return;
  if (!$('setup').hidden) {
    if (e.key === 'Enter' && !e.target.closest('button, summary, select')) {
      e.preventDefault();
      start(false);
    }
    return;
  }
  if (!session || $('quiz').hidden) return;
  if (e.target.matches('input, select, textarea')) {
    // P and the OBS bracket keys still work from inside a track field (it never accepts those characters).
    const hot = e.target.matches('[data-digits]') && !(e.ctrlKey || e.metaKey || e.altKey)
      && (e.key === 'p' || e.key === 'P' || e.code === 'BracketLeft' || e.code === 'BracketRight');
    if (!hot) return;
  }
  if (e.key === ' ' && !e.target.closest('button, summary')) e.preventDefault(); // no page scroll
  if ((e.key === 'p' || e.key === 'P') && !(e.ctrlKey || e.metaKey || e.altKey)) { e.preventDefault(); setPaused(!session.paused); return; } // preventDefault: a refocus on resume must not also type the p
  if (session.paused) return;
  if ((e.key === 'r' || e.key === 'R') && !(e.ctrlKey || e.metaKey || e.altKey) && session.q.scenario.kind === 'morse') {
    e.preventDefault();
    playIdent();
    return;
  }
  if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
    e.preventDefault();
    turnObs((e.code === 'BracketRight' ? 1 : -1) * (e.shiftKey ? 10 : 1));
    return;
  }
  if (!session.answered && /^[1-5]$/.test(e.key)) {
    const idx = Number(e.key) - 1;
    if (session.mode === 'input') {
      const f = session.free;
      const g = f.groups.find((x) => !x.box.hidden && x.box.contains(document.activeElement)) ?? f.keyGroup;
      const item = g?.items[idx];
      if (item) {
        e.preventDefault(); // the focus jump must not also type this digit into the field
        g.pick(item[0]);
      }
    } else if (idx < session.q.options.length) answer(idx);
  } else if (session.answered && (e.key === 'Enter' || e.key === ' ') && !e.target.closest('button, summary')) {
    e.preventDefault();
    goNext();
  }
});

fillSetup();

// Commit under the title: the latest master commit, which is what GitHub Pages serves. Hidden offline.
fetch('https://api.github.com/repos/woltarex/basicir-practice/commits/master', { headers: { Accept: 'application/vnd.github.sha' } })
  .then((r) => (r.ok ? r.text() : Promise.reject()))
  .then((sha) => {
    if (!/^[0-9a-f]{40}$/.test(sha)) return;
    $('build').textContent = sha.slice(0, 7);
    $('build').href = `https://github.com/woltarex/basicir-practice/commit/${sha}`;
    $('build').hidden = $('buildSep').hidden = false;
  })
  .catch(() => {});

try {
  navigator.serviceWorker?.register('./sw.js').catch(() => {});
} catch { /* no service worker support */ }

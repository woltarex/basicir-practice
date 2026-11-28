import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MORSE, nearLetters, codeText, schedule, spokenCode, gradeIdent } from '../morse.js';

test('26 unique codes; nearLetters symmetric and never empty', () => {
  assert.equal(new Set(Object.values(MORSE)).size, 26);
  for (const l of Object.keys(MORSE)) {
    assert.ok(nearLetters(l).length > 0, l);
    for (const n of nearLetters(l)) assert.ok(nearLetters(n).includes(l), `${l}↔${n}`);
  }
  assert.ok(nearLetters('V').includes('F')); // swap
  assert.ok(nearLetters('A').includes('U')); // insert
});

test('schedule: PARIS timing at 7 wpm', () => {
  const u = 1.2 / 7;
  assert.deepEqual(schedule('E', 7), { tones: [{ at: 0, dur: u }], total: u });
  assert.equal(schedule('EE', 7).tones[1].at, 4 * u); // 1u dot + 3u letter gap
  assert.deepEqual(schedule('T', 7).tones, [{ at: 0, dur: 3 * u }]);
});

test('codeText, spokenCode, gradeIdent', () => {
  assert.equal(codeText('BVA'), '−···   ···−   ·−');
  assert.equal(spokenCode(codeText('BVA')), 'dah-di-di-dit, di-di-di-dah, di-dah');
  assert.equal(gradeIdent('BVA', 'bva'), null);
  assert.equal(gradeIdent('BVA', 'BFA'), 'letter 2 misheard (F for V)');
  assert.equal(gradeIdent('BVA', 'BV'), 'ident has 3 letters');
  assert.equal(gradeIdent('BVA', ''), 'missing ident');
  assert.equal(gradeIdent('BVA', 'B,A'), 'ident has 3 letters');
});

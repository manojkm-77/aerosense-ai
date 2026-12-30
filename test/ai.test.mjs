import test from 'node:test';
import assert from 'node:assert/strict';
import { PersonalModel, PulseFinder, chi2cdf } from '../lib/ai.mjs';

let seed = 1; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
const beatWave = (bpm, freeze) => { // same delivery as the board, optionally with its 2.4 s freezes
  const f = new PulseFinder(); let out = null;
  for (let up = 2000, i = 0; up < 22000; i++) {
    const step = freeze && i % 3 === 2 ? 2400 : 500, n = Math.min(100, step / 20); up += step;
    out = f.push(up, Array.from({ length: n }, (_, k) => { const x = ((up - (n - 1 - k) * 20) / (60000 / bpm)) % 1; return 2000 + 120 * Math.exp(-(((x - .3) / .09) ** 2)) + 45 * Math.exp(-(((x - .58) / .1) ** 2)) + 6 * gauss(); }), 20);
  }
  return out;
};
test('recovers the heart rate, also through board freezes', () => {
  for (const bpm of [50, 72, 95, 130]) for (const fr of [false, true]) { const r = beatWave(bpm, fr); assert.ok(r && Math.abs(r.bpm - bpm) <= 3, `${bpm} ${fr} ${JSON.stringify(r)}`); }
});
test('random noise never becomes a pulse', () => {
  for (let k = 0; k < 40; k++) { const f = new PulseFinder(); for (let up = 500; up < 15000; up += 500) assert.equal(f.push(up, Array.from({ length: 25 }, () => 2900 + 20 * gauss()), 20), null); }
});
const row = (hr, breath = 15) => ({ hr: hr + 2 * gauss(), breath: breath + gauss(), sound: 120 * Math.exp(.2 * gauss()), lung: 1 });
test('learns, passes its own check, flags a change and names the cause', () => {
  const m = new PersonalModel(); m.learn(); let done; for (let i = 0; i < 20; i++) done = m.add(row(72)) ?? done;
  assert.equal(done, 'learned'); assert.ok(m.model.passed >= 4);
  let flags = 0; for (let i = 0; i < 300; i++) { m.add(row(72)); flags += m.out.flagged; } assert.equal(flags, 0);
  for (let i = 0; i < 3; i++) m.add(row(110)); assert.ok(m.out.flagged); assert.equal(m.out.reasons[0].label, 'Heart rate');
  const again = new PersonalModel(JSON.parse(JSON.stringify(m.model))); again.add(row(72)); assert.equal(again.phase, 'ready'); assert.ok(again.out);
});
test('does not learn without a signal, and remembers a constant wheeze label', () => {
  const m = new PersonalModel(); m.learn(); for (let i = 0; i < 90; i++) m.add({ hr: null, breath: null, sound: 30, lung: 0 }); assert.equal(m.phase, 'learning');
  for (let i = 0; i < 20; i++) m.add({ ...row(72), lung: 2 }); assert.equal(m.model.usualLung, 2);
});
test('chi-square table values', () => { assert.ok(Math.abs(chi2cdf(11.345, 3) - .99) < .003); assert.ok(Math.abs(chi2cdf(6.635, 1) - .99) < .004); });
test('gives a result before learning, from the first reading', () => {
  const m = new PersonalModel(); m.add(row(72)); assert.ok(m.out && m.out.unusual < .99);
  for (let i = 0; i < 3; i++) m.add(row(125)); assert.ok(m.out.flagged); assert.equal(m.phase, 'none');
});
test('false alarms stay rare across many learned wearers', () => {
  let flags = 0, n = 0; for (let k = 0; k < 40; k++) { const m = new PersonalModel(); m.learn(); for (let i = 0; i < 20; i++) m.add(row(60 + k)); for (let i = 0; i < 200; i++) { m.add(row(60 + k)); n++; flags += m.out.flagged; } }
  assert.ok(flags / n < .002, String(flags / n));
});

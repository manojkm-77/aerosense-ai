import test from 'node:test';
import assert from 'node:assert/strict';
import { assess, breathBand, ecgQuality, fuseHeartRate, heartBand, newSamples } from '../lib/signal.mjs';
import { createDemo } from '../lib/demo.mjs';
import { isPrivateIp, valid } from '../lib/board.mjs';
import { openStore } from '../lib/store.mjs';

// First samples of a real capture from the board with no electrodes attached. The board claimed 92 BPM.
const real = [1824,1425,1504,1825,1264,1841,1441,1504,1793,1281,1857,1440,1504,1809,1249,1824,1440,1505,1809,1281,1825,1441,1520,1825,1281,1825,1440,1505,1809,1248,1825,1424,1488,1793,1249,1777,1456,1473,1761,1233,1792,1393,1472,1761,1184,1793,1409,1409,1729,1153,1712,1329,1377,1664,1104];

test('real mains hum is rejected, so its 92 BPM is never shown', () => {
  const d = { ecg: { off: 0, bpm: 92, w: real }, pulse: { st: 0, bpm: 0 } };
  const q = ecgQuality(d.ecg);
  assert.equal(q.q, 'interference');
  assert.equal(fuseHeartRate(d, q).value, null);
});
test('a clean heartbeat is accepted in every demo scenario that has one', () => {
  const demo = createDemo();
  for (const s of ['normal', 'wheeze', 'crackle']) { demo.set(s); assert.equal(ecgQuality(demo.read().ecg).q, 'ok', s); }
});
test('NEWS2 band edges', () => {
  assert.deepEqual([40, 41, 50, 51, 90, 91, 110, 111, 130, 131].map(heartBand), [3, 1, 1, 0, 0, 1, 1, 2, 2, 3]);
  assert.deepEqual([8, 9, 11, 12, 20, 21, 24, 25].map(breathBand), [3, 1, 1, 0, 0, 2, 2, 3]);
});
test('no sensor contact is never called normal', () => {
  const demo = createDemo(); demo.set('off'); const d = demo.read();
  assert.equal(assess(d, fuseHeartRate(d, ecgQuality(d.ecg))).level, 'none');
});
test('risk levels', () => {
  const demo = createDemo();
  const level = s => { demo.set(s); const d = demo.read(); const l = assess(d, fuseHeartRate(d, ecgQuality(d.ecg))).level; demo.ack(); return l; };
  assert.equal(level('normal'), 'normal'); assert.equal(level('wheeze'), 'moderate');
  assert.equal(level('crackle'), 'high'); assert.equal(level('fall'), 'high');
});
test('disagreeing sensors are reported', () => {
  const r = fuseHeartRate({ ecg: { bpm: 70 }, pulse: { st: 2, bpm: 95 } }, { q: 'ok' });
  assert.equal(r.value, 70); assert.match(r.note, /disagree/);
});
test('waveform stitching', () => {
  const src = Array.from({ length: 400 }, (_, i) => (i * 7919) % 1000);
  const a = src.slice(0, 100), b = src.slice(24, 124);
  assert.deepEqual(newSamples(a, b, 500, 20), { count: 24, gap: false });
  assert.equal(newSamples(a, src.slice(200, 300), 4000, 20).gap, true);
  assert.equal(newSamples(null, a, 0, 20).count, 100);
});
test('only private addresses are accepted', () => {
  assert.ok(isPrivateIp('10.171.212.134')); assert.ok(isPrivateIp('192.168.1.4'));
  for (const s of ['8.8.8.8', '10.1.1.999', '127.0.0.1', 'evil.com', null]) assert.ok(!isPrivateIp(s));
});
test('demo feed has the shape of the board feed', () => assert.ok(valid(createDemo().read())));
test('sessions are stored, summarised and removed', () => {
  const s = openStore(':memory:'), id = s.start('Test', '', 1000);
  s.reading(id, { t: 1100, hr: 70, ecg: 70, pulse: null, breath: 14, lung: 1, sound: 50, fall: 0, score: 0, level: 'normal', used: 4 });
  s.event(id, { t: 1200, kind: 'fall', text: 'Fall detected' }); s.stop(id, 2000);
  assert.equal(s.list()[0].falls, 1); assert.equal(s.get(id).readings.length, 1);
  assert.ok(s.remove(id)); assert.equal(s.get(id), undefined); s.close();
});

test('an ECG pinned near zero is flat, not clean', () => assert.equal(ecgQuality({ off: 0, bpm: 0, w: Array.from({ length: 250 }, (_, i) => i % 90 === 0 ? 16 : i % 3) }).q, 'flat'));

test('spiky noise without a heart rate is never called clean', () => {
  const w = Array.from({ length: 250 }, (_, i) => 1500 + (i * 7919 % 40) + (i === 90 ? 400 : 0));
  assert.notEqual(ecgQuality({ off: 0, bpm: 0, w }).q, 'ok');
});

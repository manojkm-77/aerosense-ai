// On-device machine learning, no internet and no packages.
// 1. PulseFinder recovers a heart rate from the raw pulse waveform when the board reports none.
// 2. PersonalModel learns one wearer's normal state (unsupervised multivariate Gaussian)
//    and scores how unusual each new reading is, with the reasons.

export class PulseFinder {
  #p = []; #recent = [];
  reset() { this.#p = []; this.#recent = []; }
  push(up, samples, dt) {
    samples.forEach((v, i) => this.#p.push({ t: up - (samples.length - 1 - i) * dt, v }));
    const from = up - 8000; this.#p = this.#p.filter(x => x.t > from);
    return this.#stable(this.#estimate(up, dt));
  }
  #estimate(up, dt) {
    const n = 8000 / dt, g = new Array(n).fill(null);
    for (const { t, v } of this.#p) { const i = n - 1 - Math.round((up - t) / dt); if (i >= 0 && i < n) g[i] = v; }
    if (g.filter(v => v != null).length < n * .6) return null;
    const x = g.map((v, i) => { // remove slow drift
      if (v == null) return null;
      let s = 0, c = 0; for (let k = Math.max(0, i - 25); k <= Math.min(n - 1, i + 25); k++) if (g[k] != null) { s += g[k]; c++; }
      return v - s / c;
    });
    const live = x.filter(v => v != null);
    if (Math.sqrt(live.reduce((s, v) => s + v * v, 0) / live.length) < 8) return null; // flat: nothing on the sensor
    const lo = Math.round(60000 / 170 / dt), hi = Math.round(60000 / 40 / dt), r = [];
    for (let lag = lo - 1; lag <= hi + 1; lag++) {
      let ab = 0, aa = 0, bb = 0, c = 0;
      for (let i = lag; i < n; i++) { const a = x[i], b = x[i - lag]; if (a != null && b != null) { ab += a * b; aa += a * a; bb += b * b; c++; } }
      r[lag] = c > n * .25 && aa && bb ? ab / Math.sqrt(aa * bb) : 0;
    }
    const peaks = [];
    for (let lag = lo; lag <= hi; lag++) if (r[lag] >= r[lag - 1] && r[lag] >= r[lag + 1] && r[lag] > .6) peaks.push(lag);
    if (!peaks.length) return null;
    const best = Math.max(...peaks.map(l => r[l]));
    const lag = peaks.find(l => r[l] >= best * .88); // the shortest strong repeat is one beat, not two
    const [a, b, c] = [r[lag - 1], r[lag], r[lag + 1]], bend = a - 2 * b + c;
    return { bpm: Math.round(60000 / ((lag + (bend ? .5 * (a - c) / bend : 0)) * dt)), match: r[lag] };
  }
  #stable(e) { // three readings in a row must agree before it is trusted
    this.#recent.push(e); if (this.#recent.length > 3) this.#recent.shift();
    const v = this.#recent;
    return v.length === 3 && v.every(Boolean) && Math.max(...v.map(x => x.bpm)) - Math.min(...v.map(x => x.bpm)) <= 8 ? e : null;
  }
}

const F = {
  hr: { label: 'Heart rate', floor: 6, unit: 'BPM', get: r => r.hr, show: v => Math.round(v) },
  breath: { label: 'Breathing rate', floor: 2, unit: 'per minute', get: r => r.breath, show: v => Math.round(v) },
  sound: { label: 'Chest sound level', floor: .5, unit: '', get: r => r.sound > 0 ? Math.log(r.sound) : null, show: v => Math.round(Math.exp(v)) },
};
export const TRAIN = 15, CHECK = 5, LIMIT = .99, HOLD = 3;
// Used until a wearer is learned, so there is a result from the first reading.
// Typical resting adult values chosen for this project, not learned from data.
export const GENERAL = { keys: ['hr', 'breath'], mean: { hr: 72, breath: 16 }, sd: { hr: 12, breath: 2.5 }, corr: { hr: { hr: 1, breath: 0 }, breath: { hr: 0, breath: 1 } } };

function invert(m) {
  const n = m.length, a = m.map((r, i) => [...r, ...r.map((_, j) => +(i === j))]);
  for (let i = 0; i < n; i++) {
    let p = i; for (let k = i + 1; k < n; k++) if (Math.abs(a[k][i]) > Math.abs(a[p][i])) p = k;
    [a[i], a[p]] = [a[p], a[i]];
    const d = a[i][i]; a[i] = a[i].map(v => v / d);
    for (let k = 0; k < n; k++) if (k !== i) { const f = a[k][i]; a[k] = a[k].map((v, j) => v - f * a[i][j]); }
  }
  return a.map(r => r.slice(n));
}
// Chi-square probability, Wilson-Hilferty approximation.
export function chi2cdf(x, k) {
  const z = (Math.cbrt(x / k) - (1 - 2 / (9 * k))) / Math.sqrt(2 / (9 * k)), t = 1 / (1 + .2316419 * Math.abs(z));
  const q = .3989423 * Math.exp(-z * z / 2) * t * (.3193815 + t * (-.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - q : q;
}

export function fit(rows) {
  const keys = Object.keys(F).filter(k => rows.filter(r => F[k].get(r) != null).length >= rows.length * .6);
  const mean = {}, sd = {}, corr = {};
  for (const k of keys) {
    const v = rows.map(F[k].get).filter(x => x != null);
    mean[k] = v.reduce((a, b) => a + b, 0) / v.length;
    sd[k] = Math.max(F[k].floor, Math.sqrt(v.reduce((s, x) => s + (x - mean[k]) ** 2, 0) / v.length));
  }
  for (const a of keys) { corr[a] = {}; for (const b of keys) {
    const p = rows.map(r => [F[a].get(r), F[b].get(r)]).filter(([x, y]) => x != null && y != null);
    // Shrink towards zero: 15 readings are too few to trust strong correlations.
    corr[a][b] = a === b ? 1 : p.length ? .5 * p.reduce((s, [x, y]) => s + (x - mean[a]) / sd[a] * (y - mean[b]) / sd[b], 0) / p.length : 0;
  } }
  const labels = [0, 1, 2, 3].map(i => rows.filter(r => r.lung === i).length / rows.length);
  return { keys, mean, sd, corr, usualLung: labels.findIndex((s, i) => i >= 2 && s >= .7) };
}
export function score(m, row) {
  const keys = m.keys.filter(k => F[k].get(row) != null);
  if (!keys.some(k => k !== 'sound')) return null; // room noise alone says nothing about the person
  const z = keys.map(k => (F[k].get(row) - m.mean[k]) / m.sd[k]);
  const inv = invert(keys.map(a => keys.map(b => m.corr[a][b])));
  const part = z.map((v, i) => v * inv[i].reduce((s, w, j) => s + w * z[j], 0));
  const d2 = Math.max(0, part.reduce((a, b) => a + b, 0));
  const reasons = keys.map((k, i) => ({ label: F[k].label, now: F[k].show(F[k].get(row)), normal: F[k].show(m.mean[k]), unit: F[k].unit, z: +z[i].toFixed(1), share: d2 > .01 ? Math.max(0, Math.round(part[i] / d2 * 100)) : 0 }))
    .sort((a, b) => Math.abs(b.z) - Math.abs(a.z));
  return { unusual: chi2cdf(d2, keys.length), reasons };
}

export class PersonalModel {
  phase = 'none'; #rows = []; model = null; #run = 0; out = null;
  constructor(saved) { if (saved?.keys?.length) { this.model = saved; this.phase = 'ready'; } }
  learn() { this.phase = 'learning'; this.#rows = []; this.out = null; this.#run = 0; }
  cancel() { this.phase = this.model ? 'ready' : 'none'; this.#rows = []; this.#run = 0; }
  forget() { this.model = null; this.phase = 'none'; this.out = null; this.#rows = []; }
  // Called for every reading. Returns 'learned' once, when training finishes.
  add(row) {
    if (this.phase === 'learning') {
      if (row.hr == null && row.breath == null) return;
      this.#rows.push(row);
      if (this.#rows.length < TRAIN + CHECK) return;
      const m = fit(this.#rows.slice(0, TRAIN)), held = this.#rows.slice(TRAIN).map(r => score(m, r)).filter(Boolean);
      if (!m.keys.some(k => k !== 'sound')) { this.#rows = []; return 'retry'; }
      this.model = { ...m, at: Date.now(), checked: held.length, passed: held.filter(s => s.unusual < LIMIT).length };
      this.phase = 'ready'; this.#rows = []; return 'learned';
    }
    const s = score(this.phase === 'ready' ? this.model : GENERAL, row);
    this.#run = s && s.unusual >= LIMIT ? this.#run + 1 : 0;
    this.out = s && { ...s, flagged: this.#run >= HOLD }; // three readings in a row
  }
  view() {
    return { phase: this.phase, count: this.#rows.length, need: TRAIN + CHECK, at: this.model?.at, checked: this.model?.checked, passed: this.model?.passed, usualLung: this.model?.usualLung ?? -1, ...this.out };
  }
}

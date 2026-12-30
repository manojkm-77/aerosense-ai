// Signal quality checks and the explainable risk rules. Pure functions, no I/O.

export const ECG_DT = 8;    // ms per ECG sample (125 Hz)
export const PULSE_DT = 20; // ms per pulse sample (50 Hz)
export const LUNG = ['No breathing sound', 'Normal', 'Wheeze', 'Crackle'];

const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const variance = a => { const m = mean(a); return a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length; };

// A 5-sample average at 125 Hz spans exactly two 50 Hz mains cycles, so it cancels hum.
export function removeHum(raw) {
  const out = [];
  for (let i = 4; i < raw.length; i++) out.push((raw[i] + raw[i - 1] + raw[i - 2] + raw[i - 3] + raw[i - 4]) / 5);
  return out;
}

// Share of the signal's energy at the mains frequency (50 Hz) and its 100 Hz harmonic,
// which appears at 25 Hz when sampled at 125 Hz. A heartbeat spreads its energy widely, so it scores low.
export function humShare(raw) {
  const len = Math.min(125, raw.length - raw.length % 5);
  let hum = 0, total = 0;
  for (let at = 0; at + len <= raw.length; at += len) {
    const seg = raw.slice(at, at + len), m = mean(seg);
    total += variance(seg);
    for (const hz of [50, 25]) {
      let re = 0, im = 0;
      seg.forEach((v, i) => { const a = 2 * Math.PI * hz * i / 125; re += (v - m) * Math.cos(a); im += (v - m) * Math.sin(a); });
      hum += 2 * (re * re + im * im) / (len * len);
    }
  }
  return total ? Math.min(1, hum / total) : 0;
}

export function ecgQuality(ecg) {
  if (ecg.off) return { q: 'off', hum: 0 };
  const raw = ecg.w ?? [];
  if (raw.length < 50) return { q: 'weak', hum: 0 };
  // Pinned near zero or barely moving: the amplifier is giving no signal at all.
  if (Math.max(...raw) < 100 || Math.max(...raw) - Math.min(...raw) < 150) return { q: 'flat', hum: 0 };
  const total = variance(raw);
  if (total < 4) return { q: 'weak', hum: 0 };
  const clean = removeHum(raw);
  const left = variance(clean);
  const hum = humShare(raw);
  // A heartbeat is a tall narrow spike; hum and noise are not.
  const m = mean(clean);
  const crest = left > 0 ? Math.max(...clean.map(v => Math.abs(v - m))) / Math.sqrt(left) : 0;
  if (hum > 0.6) return { q: 'interference', hum };
  if (crest < 2.8) return { q: 'weak', hum };
  // Noise can have spikes too, so it is only clean once the board finds a heart rate in it.
  return { q: ecg.bpm > 0 ? 'ok' : 'weak', hum };
}

// How many samples at the end of `cur` are new since `prev`.
export function newSamples(prev, cur, elapsedMs, dt) {
  const n = cur.length;
  const expected = Math.max(0, Math.round(elapsedMs / dt));
  if (!prev || !prev.length) return { count: n, gap: false };
  if (expected > n + 3) return { count: n, gap: true };
  for (const d of [0, 1, -1, 2, -2, 3, -3]) {
    const k = expected + d;
    if (k < 0 || k >= n) continue;
    let same = true;
    for (let i = k; i < n; i++) if (prev[i] !== cur[i - k]) { same = false; break; }
    if (same) return { count: k, gap: false };
  }
  return { count: Math.min(expected, n), gap: expected > n };
}

// `found` is a rate recovered from the raw pulse waveform, used only when the board has none.
export function fuseHeartRate(d, quality, found = null) {
  const e = quality.q === 'ok' && d.ecg.bpm > 0 ? d.ecg.bpm : null;
  const own = d.pulse.st >= 2 && d.pulse.bpm > 0;
  const p = own ? d.pulse.bpm : found?.bpm ?? null;
  if (e && p) {
    return Math.abs(e - p) <= 10
      ? { value: Math.round((e + p) / 2), ecg: e, pulse: p, note: 'ECG and pulse sensor agree' }
      : { value: e, ecg: e, pulse: p, note: `Sensors disagree (ECG ${e}, pulse ${p}). Using ECG` };
  }
  if (e) return { value: e, ecg: e, pulse: null, note: 'From ECG only' };
  if (p) return { value: p, ecg: null, pulse: p, note: own ? 'From pulse sensor only' : 'Recovered from the raw pulse signal' };
  return { value: null, ecg: null, pulse: null, note: 'On standby' };
}

// Bands follow the published NEWS2 bands for pulse and respiration.
// The point weights and the 20/50 cut-offs are this project's own choice.
const W = [0, 8, 15, 25];
export const heartBand = v => v <= 40 || v >= 131 ? 3 : v >= 111 ? 2 : v <= 50 || v >= 91 ? 1 : 0;
export const breathBand = v => v <= 8 || v >= 25 ? 3 : v >= 21 ? 2 : v <= 11 ? 1 : 0;

// sound: 'confirmed' counts; 'unconfirmed' and 'usual' are shown but add nothing.
export function assess(d, hr, { sound = 'confirmed', ai = null } = {}) {
  const f = [];
  const breathing = d.lung.st > 0;
  const rate = breathing && d.lung.rate > 0 ? Math.round(d.lung.rate) : null;
  f.push({ key: 'fall', label: 'Movement', used: true, points: d.fall.on ? 60 : 0, detail: d.fall.on ? 'Fall detected' : 'No fall detected' });
  f.push({ key: 'sound', label: 'Lung sound', used: breathing, points: sound !== 'confirmed' ? 0 : d.lung.st === 2 ? 25 : d.lung.st === 3 ? 30 : 0,
    detail: !breathing ? 'On standby' : LUNG[d.lung.st] + (d.lung.st < 2 || sound === 'confirmed' ? '' : sound === 'usual' ? ' label, same as when learning, not counted' : ' label, not confirmed yet') });
  f.push({ key: 'rate', label: 'Breathing rate', used: rate != null, points: rate != null ? W[breathBand(rate)] : 0, detail: rate != null ? `${rate} per minute (usual 12 to 20)` : 'On standby' });
  f.push({ key: 'heart', label: 'Heart rate', used: hr.value != null, points: hr.value != null ? W[heartBand(hr.value)] : 0, detail: hr.value != null ? `${hr.value} BPM (usual 51 to 90)` : hr.note });
  f.push({ key: 'ai', label: 'Personal AI', used: !!ai, points: ai?.flagged ? 15 : 0, detail: !ai ? 'On standby' : ai.flagged ? `Unusual for this person: ${ai.reasons[0].label.toLowerCase()}` : 'Matches this person\'s normal' });
  const score = Math.min(100, f.reduce((s, x) => s + x.points, 0));
  const used = f.filter(x => x.used).length;
  const body = f.some(x => x.used && x.key !== 'fall' && x.key !== 'ai');
  const level = score >= 50 ? 'high' : score >= 20 ? 'moderate' : body ? 'normal' : 'none';
  return { level, score, used, total: f.length, factors: f };
}

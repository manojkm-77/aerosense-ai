// Simulated board for practice without hardware. Same shape as the real /api feed.
// The app always shows a "Simulated data" banner when this is in use.
const S = {
  normal: { hr: 74, rate: 15, lung: 1 },
  wheeze: { hr: 98, rate: 23, lung: 2 },
  crackle: { hr: 114, rate: 26, lung: 3 },
  fall: { hr: 104, rate: 19, lung: 1, fall: 1 },
  off: { off: 1 },
  hum: { hum: 1 },
};
export const scenarios = Object.keys(S);
const bump = (x, c, w, h) => h * Math.exp(-(((x - c) / w) ** 2));

export function createDemo() {
  const born = Date.now() - 5000;
  let name = 'normal', falls = 0, fallAt = 0, on = 0;
  const wave = (up, n, dt, fn) => Array.from({ length: n }, (_, i) => Math.round(fn((Math.floor(up / dt) - (n - 1 - i)) * dt)));
  const noise = (t, k) => Math.sin(t * 12.9898 + k * 78.233) * 43758.5453 % 1;
  return {
    set(s) { if (!S[s]) return false; name = s; if (S[s].fall) { falls++; fallAt = Date.now() - born; on = 1; } return true; },
    ack() { on = 0; },
    read() {
      const up = Date.now() - born, s = S[name], beat = 60000 / (s.hr ?? 75), dead = s.off || s.hum;
      return {
        up, fall: { on, n: falls, w: 0, t: fallAt },
        pulse: { bpm: dead ? 0 : s.hr + 1, st: dead ? 0 : s.hr > 100 ? 4 : 2, w: wave(up, 100, 20, t => { const x = (t % beat) / beat; return 2000 + (dead ? 0 : bump(x, .35, .09, 420) + bump(x, .6, .1, 150)) + noise(t, 1) * 8; }) },
        ecg: { bpm: s.off ? 0 : s.hum ? 92 : s.hr, off: s.off ? 1 : 0, w: s.off ? [] : wave(up, 250, 8, t => {
          const hum = Math.sin(2 * Math.PI * 50 * t / 1000);
          if (s.hum) return 1600 + hum * 300 + noise(t, 2) * 20;
          // Widths in ms: the spike of a heartbeat does not get narrower at faster rates.
          const x = t % beat;
          return 1800 + bump(x, 150, 25, 90) - bump(x, 262, 10, 130) + bump(x, 285, 14, 900) - bump(x, 310, 12, 200) + bump(x, 450, 40, 190) + hum * 25 + noise(t, 3) * 10;
        }) },
        lung: { st: dead ? 0 : s.lung, rate: dead ? 0 : s.rate, lvl: Math.round(dead ? 30 : 130 + 90 * Math.sin(2 * Math.PI * up / (60000 / s.rate))), ton: s.lung === 2 ? .7 : .1 },
        ev: [],
      };
    },
  };
}

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(k => k != null)); return e; };
const set = (id, v) => { const e = $(id); if (e.textContent !== String(v)) e.textContent = v; };
const clock = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const day = t => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const span = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min`; };
const KIND = { fall: 'Fall', alert: 'High risk', warn: 'Warning', signal: 'Signal', device: 'Device', info: 'Note' };
const LEVEL = { high: 'High', moderate: 'Moderate', normal: 'Normal', none: 'No reading' };

async function call(method, url, body) {
  const r = await fetch(url, { method, headers: { 'x-aerosense': '1', 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error ?? 'Something went wrong');
  return d;
}
let toastTimer;
function toast(t) { $('toast').textContent = t; $('toast').classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('on'), 4500); }
const act = (btn, fn) => async e => { e?.preventDefault(); btn.disabled = true; try { await fn(); } catch (x) { toast(x.message); } btn.disabled = false; };

/* ---------- state ---------- */
let state = null, link = 'searching', session = null, demo = false, history = [], events = [], lan = [], clockSkew = 0;
const lanes = { ecg: [], pulse: [], lung: [] };
let liveHead = 0, latest = 0, frozen = false;

function feed(s) {
  if (s.reset) { for (const k in lanes) lanes[k].length = 0; liveHead = 0; }
  for (const k of ['ecg', 'pulse']) {
    const { s: v, dt, gap } = s[k];
    const lane = lanes[k];
    if (gap && lane.length) lane.push({ t: s.up - v.length * dt, v: null });
    v.forEach((x, i) => lane.push({ t: s.up - (v.length - 1 - i) * dt, v: x }));
  }
  lanes.lung.push({ t: s.up, v: s.lung.lvl });
  latest = s.up;
  for (const k in lanes) { const cut = lanes[k].findIndex(p => p.t > latest - 14000); if (cut > 0) lanes[k].splice(0, cut); }
}

const es = new EventSource('/stream');
es.addEventListener('hello', e => {
  const h = JSON.parse(e.data);
  ({ link, session, history, events, demo, lan } = h);
  for (const k in lanes) lanes[k].length = 0;
  liveHead = 0;
  h.strips.forEach(feed);
  state = h.strips.at(-1) ?? null;
  $('simulated').hidden = !demo;
  if (demo) $('scenario').replaceChildren(...h.scenarios.map(s => el('option', { value: s, textContent: { normal: 'Healthy', wheeze: 'Wheeze', crackle: 'Crackle, fast breathing', fall: 'Fall', off: 'Sensors not attached', hum: 'ECG mains hum' }[s] ?? s })));
  drawAll(); drawPhone();
});
es.addEventListener('state', e => {
  state = JSON.parse(e.data); session = state.session; clockSkew = Date.now() - state.t; feed(state);
  if (state.row) { history.push(state.row); if (history.length > 900) history.shift(); drawTrends(); }
  drawLive();
});
es.addEventListener('event', e => { events.push(JSON.parse(e.data)); if (events.length > 100) events.shift(); drawEvents(); });
es.addEventListener('link', e => { ({ link } = JSON.parse(e.data)); drawLive(); });
es.addEventListener('session', e => { session = JSON.parse(e.data); drawLive(); });
es.onerror = () => { link = 'server'; drawLive(); };

/* ---------- live ---------- */
const ECG_TEXT = { ok: 'Clean signal', off: 'Standby', flat: 'Standby', interference: 'Filtering mains hum', weak: 'Standby' };
const PULSE_TEXT = ['Standby', 'Measuring', 'Good', 'Low', 'High'];

function headline(s) {
  if (link === 'server') return ['The AeroSense program has stopped', 'Start it again with "Start AeroSense" and this page reconnects by itself.'];
  if (link !== 'live' || !s) return ['Looking for the board', 'Check that the Admin hotspot is on and the board has power. The Device page has the full steps.'];
  const why = s.risk.factors.filter(f => f.points > 0).map(f => f.detail.replace(/ \(.*\)/, ''));
  const missing = s.risk.factors.filter(f => !f.used).map(f => f.label.toLowerCase().replace(' ai', ' AI'));
  const gap = missing.length ? ` On standby: ${missing.join(', ')}.` : '';
  const reason = why.length ? `Because of: ${why.join(', ').toLowerCase().replace(/bpm/g, 'BPM')}.` : '';
  switch (s.risk.level) {
    case 'high': return ['High risk', reason + gap];
    case 'moderate': return ['Moderate risk', reason + gap];
    case 'normal': return [why.length ? 'Low risk' : 'Readings are in the usual range', (reason.replace('Because of', 'Slightly outside the usual range') + gap).trim() || 'All signs are being measured.'];
    default: return ['Monitoring on standby', 'The board is connected. Vital signs appear here when a sensor is reading.'];
  }
}

function drawLive() {
  const s = state, live = link === 'live' && s;
  $('link').toggleAttribute('data-on', !!live);
  set('link', live ? 'Board connected' : link === 'server' ? 'Program stopped' : 'Searching for board');
  const [h, p] = headline(s);
  set('headline', h); set('subline', p);
  $('status').dataset.level = live ? s.risk.level : 'none';
  $('record').parentElement.classList.toggle('on', !!session);
  set('record', session ? 'Stop recording' : 'Record a session');
  $('record').disabled = !session && !live;
  $('recinfo').hidden = !session;
  if (session) set('recinfo', `${session.name}, ${span(Date.now() - clockSkew - session.start)}`);

  const fall = live && s.fall.on;
  $('fall').hidden = !fall;
  if (fall) set('fallAgo', `${span(s.fall.ago)} ago. Check on the person now.`);
  alarm(fall);

  const on = {
    ecg: live && s.ecg.q === 'ok' ? 'ok' : 'bad', pulse: live && (s.pulse.st >= 1 || s.pulse.found) ? 'ok' : 'bad',
    lung: live && s.lung.st > 0 ? 'ok' : 'bad', fall: live ? 'ok' : 'bad',
  };
  for (const n of document.querySelectorAll('.node')) n.dataset.on = on[n.dataset.s];
  const tips = [
    ['ecg', 'ECG electrodes', on.ecg === 'ok' ? 'Reading' : live && s.ecg.q === 'interference' ? 'Filtering mains hum' : 'Standby'],
    ['pulse', 'Pulse sensor', on.pulse === 'ok' ? 'Reading' : 'Standby'],
    ['lung', 'Microphone', on.lung === 'ok' ? 'Hears breathing' : 'Standby'],
    ['fall', 'Movement sensor', live ? 'Watching for falls' : 'Waiting for the board'],
  ];
  const sig = JSON.stringify([tips, on]);
  if ($('contacts').dataset.sig !== sig) {
    $('contacts').dataset.sig = sig;
    $('contacts').replaceChildren(...tips.map(([k, n, t]) => { const li = el('li', {}, el('span', { textContent: n }), el('small', { textContent: t })); li.dataset.on = on[k]; return li; }));
  }
  const br = live && s.lung.st > 0 && s.lung.rate > 0 ? Math.round(s.lung.rate) : null;
  $('lungs').classList.toggle('breathing', br != null);
  if (br && $('lungs').dataset.br !== String(br)) { $('lungs').dataset.br = br; $('lungs').style.setProperty('--breath', `${60 / br}s`); }

  set('t-ecg', live ? ECG_TEXT[s.ecg.q] : 'Waiting'); set('t-pulse', live ? s.pulse.st < 2 && s.pulse.found ? `Recovered, ${s.pulse.found} BPM` : PULSE_TEXT[s.pulse.st] ?? 'Unknown' : 'Waiting');
  if (example) { set('t-ecg', 'Example, 72 BPM'); set('t-pulse', 'Example, 72 BPM'); }
  set('t-lung', example ? 'Example, 15 breaths per minute' : live ? s.lung.st > 0 ? s.lung.name : 'Standby' : 'Waiting');
  set('v-hr', live ? s.hr.value ?? '--' : '--'); set('n-hr', live ? s.hr.note : '');
  set('v-br', br ?? '--'); set('n-br', br ? 'Usual at rest: 12 to 20' : 'On standby');
  set('v-lung', live && s.lung.st > 0 ? s.lung.name : '--'); set('n-lung', live && s.lung.st === 0 ? 'On standby' : live && s.lung.st >= 2 && s.sound !== 'confirmed' ? s.sound === 'usual' ? 'Same label as when learning, not counted' : 'Not confirmed yet, not counted' : 'Labelled by the board');
  set('v-fall', live ? s.fall.n : '--'); set('n-fall', live && s.fall.n ? `Last one ${span(s.fall.ago)} ago` : live ? 'None detected' : '');

  $('needle').style.left = live && s.risk.level !== 'none' ? `${s.risk.score}%` : '0';
  $('needle').style.visibility = live && s.risk.level !== 'none' ? '' : 'hidden';
  set('scoreline', live && s.risk.level !== 'none' ? `${s.risk.score} of 100 points, using ${s.risk.used} of ${s.risk.total} signs` : 'The score starts with the first heart or breathing reading');
  $('factors').replaceChildren(...(live ? s.risk.factors : []).map(f => el('tr', { className: f.used ? '' : 'missing' },
    el('td', { textContent: f.label }), el('td', { textContent: f.detail }), el('td', { textContent: f.used ? (f.points ? `+${f.points}` : '0') : '--', className: f.points ? 'add' : '' }))));
  drawAi(live ? s.ai : null);
  if (!$('p-device').hidden) drawDevice();
}

function drawAi(a) {
  const learning = a?.phase === 'learning', ready = a?.phase === 'ready', seen = !learning && a?.reasons, who = ready ? 'this person' : 'a typical adult';
  $('ai').toggleAttribute('data-flag', !!(seen && a.flagged));
  set('aititle', learning ? 'Personal AI is learning' : seen ? a.flagged ? `Personal AI: unusual for ${who}` : a.unusual >= .99 ? 'Personal AI: checking a change' : `Personal AI: normal for ${who}` : 'Personal AI');
  set('aitext', !a ? 'Waiting for the board.' : learning ? `${a.count} of ${a.need} good readings. ` + (state.hr.value == null && !(state.lung.rate > 0) ? 'Continues with the next heart or breathing reading.' : 'Sit still and breathe normally.')
    : seen && !ready ? `Compared with typical resting adult values. ${a.unusual >= .99 ? 'This reading is outside the expected range.' : 'This reading is within the expected range.'} Learn this person for a personal result.`
    : seen ? `This reading is more unusual than ${Math.min(99.9, a.unusual * 100).toFixed(a.unusual > .99 ? 1 : 0)}% of this person's normal readings. Self-check after learning: ${a.passed} of ${a.checked} correct.`
    : ready ? 'Trained and on standby.' : 'On standby. It gives a result from the first heart or breathing reading and works without internet.');
  set('ailearn', learning ? 'Cancel' : ready ? 'Learn again' : 'Learn this person\'s normal'); $('ailearn').disabled = !a;
  $('aiforget').hidden = !ready; $('aiprog').hidden = !learning; $('aiprog').value = a?.count ?? 0;
  $('aireasons').replaceChildren(...(seen ? a.reasons : []).map(r => { const dot = el('i'); dot.style.left = `${50 + Math.max(-48, Math.min(48, r.z * 8))}%`; dot.toggleAttribute('data-far', Math.abs(r.z) >= 3);
    return el('li', {}, el('span', { textContent: r.label }), el('span', { textContent: `${r.now} ${r.unit} now, ${ready ? 'normally' : 'typically'} ${r.normal}` }), el('div', { className: 'dev' }, dot)); }));
}

function drawEvents() {
  $('events').replaceChildren(...(events.length ? events.slice().reverse().map(eventRow) : [el('li', { className: 'empty', textContent: 'Nothing has happened yet.' })]));
}
const eventRow = e => el('li', {}, el('time', { textContent: clock(e.t) }), el('span', { className: `k-${e.kind}`, textContent: KIND[e.kind] ?? 'Note' }), el('span', { textContent: e.text }));

/* ---------- chart recorder ---------- */
const WINDOW = 10000;
let colors = {};
const readColors = () => { const c = getComputedStyle(document.documentElement); for (const k of ['ecg', 'pulse', 'lung', 'grid', 'grid2', 'soft']) colors[k] = c.getPropertyValue(`--${k}`).trim(); };
const scaleOf = {};
const usable = { ecg: s => s.ecg.q === 'ok', pulse: s => s.pulse.st >= 1 || s.pulse.found, lung: s => s.lung.st > 0 };
// Example waveforms for explaining the display. Always labelled on screen and never recorded or scored.
let example = false;
const bump = (x, c, w, h) => h * Math.exp(-(((x - c) / w) ** 2));
const EXAMPLE = {
  ecg: [8, t => { const x = t % 830; return bump(x, 150, 25, 90) - bump(x, 262, 10, 130) + bump(x, 285, 14, 900) - bump(x, 310, 12, 200) + bump(x, 450, 40, 190); }],
  pulse: [20, t => { const x = t % 830; return bump(x, 420, 75, 420) + bump(x, 630, 85, 150); }],
  lung: [100, t => 130 + 90 * Math.sin(t / 4000 * 2 * Math.PI)],
};
const IDLE_RANGE = { ecg: 1000, pulse: 400, lung: 200 }; // about the height of a real signal
function drawLane(key, minRange) {
  const head = example ? performance.now() : liveHead;
  const c = $(`c-${key}`), r = devicePixelRatio || 1, w = Math.round(c.clientWidth * r), h = Math.round(c.clientHeight * r);
  if (!w) return;
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const x = c.getContext('2d'), start = head - WINDOW;
  x.clearRect(0, 0, w, h);
  // Paper moves with the trace. Heavy lines are one second apart, light lines 0.2 s.
  const step = w / (WINDOW / 200);
  for (let t = Math.ceil(start / 200) * 200; t <= head; t += 200) {
    const X = Math.round((t - start) / WINDOW * w) + .5;
    x.strokeStyle = t % 1000 === 0 ? colors.grid2 : colors.grid; x.beginPath(); x.moveTo(X, 0); x.lineTo(X, h); x.stroke();
  }
  x.strokeStyle = colors.grid;
  for (let y = step; y < h; y += step) { x.beginPath(); x.moveTo(0, Math.round(y) + .5); x.lineTo(w, Math.round(y) + .5); x.stroke(); }
  const good = example || (link === 'live' && state && usable[key](state));
  if (!good) minRange = IDLE_RANGE[key];
  const pts = example ? Array.from({ length: Math.ceil(WINDOW / EXAMPLE[key][0]) + 2 }, (_, i) => { const t = (Math.floor(start / EXAMPLE[key][0]) + i) * EXAMPLE[key][0]; return { t, v: EXAMPLE[key][1](t) }; }) : lanes[key].filter(p => p.t >= start - 600 && p.t <= head);
  const vals = pts.filter(p => p.v != null).map(p => p.v);
  if (vals.length < 2) return;
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < minRange) { const m = (hi + lo) / 2; lo = m - minRange / 2; hi = m + minRange / 2; }
  const sc = scaleOf[key] ??= { lo, hi };
  sc.lo += (lo - sc.lo) * .08; sc.hi += (hi - sc.hi) * .08;
  const top = 38 * r, bottom = h - 10 * r;
  // On standby the real signal is drawn at normal scale, so small noise looks as small as it is.
  x.strokeStyle = colors[key]; x.lineWidth = 2 * r; x.lineJoin = 'round'; x.lineCap = 'round'; x.beginPath();
  let pen = false, before = 0;
  for (const p of pts) {
    if (p.v == null || (pen && p.t - before > 3200)) { pen = false; if (p.v == null) continue; }
    const X = (p.t - start) / WINDOW * w, Y = Math.max(0, Math.min(h, bottom - (p.v - sc.lo) / (sc.hi - sc.lo) * (bottom - top)));
    pen ? x.lineTo(X, Y) : x.moveTo(X, Y); pen = true; before = p.t;
  }
  x.stroke(); x.globalAlpha = 1;
}
let lastFrame = 0;
function frame(now) {
  const dt = Math.min(100, now - lastFrame); lastFrame = now;
  if (example && !frozen && !$('p-live').hidden) for (const k in EXAMPLE) drawLane(k, 60);
  else if (!frozen && latest && !$('p-live').hidden) {
    const target = latest - 400;
    if (!liveHead || Math.abs(target - liveHead) > 5000) liveHead = target;
    // Run a little faster or slower than real time to absorb network delays.
    liveHead = Math.min(latest, liveHead + dt * (1 + Math.max(-.3, Math.min(.5, (target - liveHead) / 2000))));
    drawLane('ecg', 60); drawLane('pulse', 40); drawLane('lung', 60);
  }
  requestAnimationFrame(frame);
}

/* ---------- trend charts ---------- */
const NS = 'http://www.w3.org/2000/svg';
const sv = (tag, a, text) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); if (text != null) e.textContent = text; return e; };
function trend(box, { title, rows, key, color, min, max, band, unit, from, to, gapMs = 5000 }) {
  const wrap = el('div', { className: 'chart' }, el('h3', { textContent: title }));
  const pts = rows.filter(r => r[key] != null);
  if (!pts.length) { wrap.append(el('p', { className: 'empty', textContent: 'Readings appear here as they arrive.' })); box.replaceChildren(wrap); return; }
  const W = Math.max(300, box.clientWidth || 640), H = 150, L = 34, R = 44, T = 10, B = 24;
  const X = t => L + (t - from) / Math.max(1, to - from) * (W - L - R), Y = v => T + (1 - (Math.max(min, Math.min(max, v)) - min) / (max - min)) * (H - T - B);
  const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${title}. Latest ${pts.at(-1)[key]} ${unit}` });
  svg.append(sv('rect', { class: 'band', x: L, width: W - L - R, y: Y(band[1]), height: Y(band[0]) - Y(band[1]) }));
  for (const v of [min, ...band, max]) { svg.append(sv('line', { class: 'g', x1: L, x2: W - R, y1: Y(v), y2: Y(v) }), sv('text', { x: L - 7, y: Y(v) + 4, 'text-anchor': 'end' }, v)); }
  const short = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  svg.append(sv('text', { x: L, y: H - 5 }, short(from)), sv('text', { x: W - R, y: H - 5, 'text-anchor': 'end' }, short(to)));
  let d = '', before = -1e15;
  const every = Math.max(1, Math.floor(pts.length / 1200));
  pts.forEach((p, i) => { if (i % every && i !== pts.length - 1) return; d += `${p.t - before > gapMs * every ? 'M' : 'L'}${X(p.t).toFixed(1)} ${Y(p[key]).toFixed(1)}`; before = p.t; });
  const end = pts.at(-1);
  svg.append(sv('path', { class: 'l', d, stroke: `var(--${color})` }), sv('circle', { cx: X(end.t), cy: Y(end[key]), r: 4, fill: `var(--${color})`, stroke: 'var(--panel)', 'stroke-width': 2 }),
    sv('text', { x: X(end.t) + 9, y: Y(end[key]) + 4, style: 'fill:var(--ink);font-weight:600' }, end[key]));
  const cross = sv('line', { class: 'g', y1: T, y2: H - B, visibility: 'hidden' }); svg.append(cross);
  const tip = el('div', { className: 'tip', hidden: true });
  svg.addEventListener('pointermove', e => {
    const b = svg.getBoundingClientRect(), t = from + ((e.clientX - b.left) / b.width * W - L) / (W - L - R) * (to - from);
    const p = pts.reduce((a, q) => Math.abs(q.t - t) < Math.abs(a.t - t) ? q : a);
    cross.setAttribute('x1', X(p.t)); cross.setAttribute('x2', X(p.t)); cross.setAttribute('visibility', 'visible');
    tip.hidden = false; tip.textContent = `${p[key]} ${unit} at ${clock(p.t)}`; tip.style.left = `${Math.max(90, Math.min(b.width - 90, X(p.t) / W * b.width))}px`;
  });
  svg.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
  wrap.append(svg, tip); box.replaceChildren(wrap);
}
const HR = { title: 'Heart rate, BPM. Shaded: usual range', key: 'hr', color: 'ecg', min: 30, max: 160, band: [51, 90], unit: 'BPM' };
const BR = { title: 'Breathing, per minute. Shaded: usual range', key: 'breath', color: 'lung', min: 0, max: 40, band: [12, 20], unit: 'per minute' };
let trendAt = 0;
function drawTrends(force) {
  if ($('p-live').hidden) return;
  if (!force && (Date.now() - trendAt < 2000 || document.querySelector('.trends:hover'))) return;
  trendAt = Date.now();
  const to = history.at(-1)?.t ?? Date.now(), from = Math.max(to - 900000, Math.min(history[0]?.t ?? to, to - 60000));
  trend($('tr-hr'), { ...HR, rows: history, from, to }); trend($('tr-br'), { ...BR, rows: history, from, to });
}

/* ---------- sessions ---------- */
async function drawSessions() {
  const list = await fetch('/api/sessions').then(r => r.json());
  if (!list.length) { $('sessionlist').replaceChildren(el('p', { className: 'empty', textContent: 'No recordings yet. Open Live and choose "Record a session".' })); return; }
  $('sessionlist').replaceChildren(el('table', {}, el('thead', {}, el('tr', {}, ...['Session', 'Started', 'Length', 'Average heart rate', 'Average breathing', 'Highest risk score', 'Falls'].map(t => el('th', { textContent: t })))),
    el('tbody', {}, ...list.map(s => el('tr', {}, el('td', {}, el('button', { className: 'rowlink', textContent: s.name, onclick: () => { location.hash = `report/${s.id}`; } })),
      ...[day(s.start), s.stop ? span(s.stop - s.start) : 'Recording now', s.hr ?? '--', s.breath ?? '--', s.peak ?? '--', s.falls].map(v => el('td', { textContent: v })))))));
}
const avg = a => a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null;
async function drawReport(id) {
  const box = $('p-report');
  const r = await fetch(`/api/sessions/${Number(id)}`);
  if (!r.ok) { box.replaceChildren(el('h1', { textContent: 'Session not found' }), el('p', { textContent: 'It may have been deleted.' })); return; }
  const s = await r.json(), rows = s.readings;
  const stat = (key, unit, title) => { const v = rows.map(x => x[key]).filter(x => x != null); return el('div', {}, el('h3', { textContent: title }), el('p', { className: 'val' }, el('span', { textContent: avg(v) ?? '--' }), el('small', { textContent: unit })), el('p', { textContent: v.length ? `Range ${v.reduce((a, b) => Math.min(a, b))} to ${v.reduce((a, b) => Math.max(a, b))}, measured ${Math.round(v.length / rows.length * 100)}% of the time` : 'No readings' })); };
  const n = l => rows.length ? Math.round(rows.filter(x => x.level === l).length / rows.length * 100) : 0;
  const sounds = ['No breathing sound', 'Normal', 'Wheeze', 'Crackle'].map((t, i) => [t, rows.length ? Math.round(rows.filter(x => x.lung === i).length / rows.length * 100) : 0]);
  const falls = s.events.filter(e => e.kind === 'fall').length;
  const share = (title, items) => el('table', {}, el('thead', {}, el('tr', {}, el('th', { textContent: title }), el('th', { textContent: 'Share of session' }))), el('tbody', {}, ...items.map(([k, v]) => el('tr', {}, el('td', { textContent: k }), el('td', { textContent: `${v}%` })))));
  const h = el('div'), b = el('div');
  const del = el('button', { textContent: 'Delete', onclick: async () => {
    $('deltext').textContent = `"${s.name}" and its ${rows.length} readings will be removed permanently.`;
    if (await ask($('deldlg'))) { try { await call('DELETE', `/api/sessions/${s.id}`); toast('Session deleted'); location.hash = 'sessions'; } catch (e) { toast(e.message); } }
  } });
  box.replaceChildren(...[
    el('div', { className: 'rephead' }, el('div', {}, el('h1', { textContent: s.name }), el('p', { className: 'lead', textContent: `${day(s.start)}, ${s.stop ? span(s.stop - s.start) : 'still recording'}` })),
      el('div', { className: 'actions' }, el('button', { className: 'primary', textContent: 'Print or save as PDF', onclick: () => print() }), el('a', { href: `/api/sessions/${s.id}.csv`, textContent: 'Download CSV' }), el('button', { textContent: 'Send report', onclick: e => act(e.target, async () => { if (!(await fetch('/api/email').then(r => r.json())).to) { location.hash = 'device'; toast('Set up email reports here first'); return; } await call('POST', `/api/sessions/${s.id}/email`); toast('Emailing the report'); })() }), del)),
    s.demo ? el('p', { className: 'repnote', textContent: 'This session was recorded from simulated data, not from a person.' }) : null,
    s.note ? el('p', { textContent: s.note }) : null,
    el('div', { className: 'vitals' }, stat('hr', 'BPM', 'Average heart rate'), stat('breath', 'per minute', 'Average breathing rate'), stat('score', 'of 100', 'Average risk score'),
      el('div', {}, el('h3', { textContent: 'Falls' }), el('p', { className: 'val', textContent: falls }), el('p', { textContent: `${s.events.length} events in total` }))),
    h, b, el('div', { className: 'split' }, share('Risk level', Object.entries(LEVEL).map(([k, v]) => [v, n(k)])), share('Lung sound', sounds)),
    el('div', { className: 'log' }, el('h2', { textContent: 'Events' }), el('ul', {}, ...(s.events.length ? s.events.map(eventRow) : [el('li', { className: 'empty', textContent: 'No events in this session.' })]))),
  ].filter(Boolean));
  const from = s.start, to = Math.max(s.stop ?? 0, rows.at(-1)?.t ?? 0, from + 1000);
  trend(h, { ...HR, rows, from, to }); trend(b, { ...BR, rows, from, to });
}

/* ---------- device ---------- */
function drawDevice() {
  const s = state, live = link === 'live' && s;
  const rows = [['Status', live ? 'Connected' : 'Not found yet'], ['Address', demo ? 'Simulated board' : live ? s.address : '--'], ['Running for', live ? span(s.up) : '--'], ['Reply time', live ? `${s.latency} ms` : '--'], ['ECG mains hum', live && s.ecg.q !== 'off' ? `${s.ecg.hum}% of signal` : '--']];
  const raw = live ? s.raw : null, show = r => r ? `Level ${r.mid}, swing ${r.swing}` : '--';
  $('rawinfo').replaceChildren(...[['Pulse sensor', show(raw?.pulse)], ['ECG', show(raw?.ecg)], ['Microphone', live ? `Level ${Math.round(s.lung.lvl)}` : '--']].flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));
  set('rawhint', !raw?.pulse ? '' : raw.pulse.swing < 45 ? 'The pulse signal is flat. If a finger is on it now, check its three wires and that the finger covers the light.' : 'The pulse sensor is responding.');
  $('devinfo').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));
}
async function drawMail() {
  const r = await fetch('/api/email'), d = await r.json();
  $('mailoff').hidden = !d.to; $('mailform').hidden = !!d.to || !r.ok;
  set('mailstate', !r.ok ? 'Set this up on the laptop.' : d.to ? `Sent to ${d.to} each time a recording stops.${d.waiting ? ` Waiting to send: ${d.waiting}.` : ''}` : `Off. Reports will go only to ${d.address}.`);
}
function drawPhone() {
  $('phone').replaceChildren(...(lan.length
    ? [el('p', { textContent: 'On the phone running the hotspot, or any device joined to it, open:' }), ...lan.map(u => el('p', {}, el('strong', { textContent: u })))]
    : [el('p', { textContent: 'Close the program, then open "Start with phone access". Anyone on the same hotspot will be able to see the readings and recordings.' })]));
}

/* ---------- alarm, theme, dialogs, routing ---------- */
let audio = null, beeper = null, soundOn = false;
function beep() { const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = 880; g.gain.setValueAtTime(.25, audio.currentTime); g.gain.exponentialRampToValueAtTime(.001, audio.currentTime + .35); o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + .36); }
function alarm(on) { if (on && soundOn && !beeper) { beep(); beeper = setInterval(beep, 900); } else if ((!on || !soundOn) && beeper) { clearInterval(beeper); beeper = null; } }
$('sound').onclick = () => { soundOn = !soundOn; audio ??= new AudioContext(); audio.resume(); if (soundOn) beep(); $('sound').setAttribute('aria-pressed', soundOn); set('sound', soundOn ? 'Alarm sound on' : 'Alarm sound off'); };
function theme(t) { document.documentElement.dataset.theme = t; localStorage.theme = t; set('theme', t === 'dark' ? 'Light' : 'Dark'); readColors(); }
$('theme').onclick = () => theme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
const ask = d => new Promise(res => { d.returnValue = ''; d.showModal(); d.onclose = () => res(d.returnValue === 'ok'); });
document.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => b.closest('dialog').close(''); });

$('record').onclick = act($('record'), async () => {
  if (session) { const { id, emailing } = await call('POST', '/api/session/stop'); if (emailing) toast('Emailing the report'); location.hash = `report/${id}`; return; }
  const f = $('recdlg').querySelector('form'); f.reset();
  if (await ask($('recdlg'))) await call('POST', '/api/session/start', { name: f.elements.name.value, note: f.elements.note.value });
});
$('ailearn').onclick = act($('ailearn'), () => call('POST', state?.ai.phase === 'learning' ? '/api/ai/cancel' : '/api/ai/learn'));
$('aiforget').onclick = act($('aiforget'), () => call('POST', '/api/ai/forget'));
const sendNow = async () => { const { to } = await call('POST', '/api/send-now'); toast(`Sending the report to ${to}`); };
$('sendnow').onclick = act($('sendnow'), async () => {
  const d = await fetch('/api/email').then(r => r.json());
  if (d.error) throw new Error('Send reports from the laptop');
  if (d.to) return sendNow();
  set('mailaddr', d.address); set('mailerr', ''); $('maildlgform').reset(); $('maildlg').showModal();
});
$('maildlgform').onsubmit = act($('maildlgform').querySelector('.primary'), async () => {
  set('mailerr', 'Checking with Google');
  try { await call('POST', '/api/email', { password: $('maildlgform').elements.password.value }); } catch (e) { set('mailerr', e.message); return; }
  $('maildlg').close(); await sendNow();
});
$('freeze').onclick = () => { frozen = !frozen; set('freeze', frozen ? 'Resume' : 'Freeze'); };
$('example').onclick = () => {
  example = !example; frozen = false; set('freeze', 'Freeze'); for (const k in scaleOf) delete scaleOf[k];
  set('example', example ? 'Back to live' : 'Show example'); set('lanetitle', example ? 'Example signals' : 'Live signals');
  set('lanenote', example ? 'Healthy example, not from the sensors' : '10 seconds across');
  $('lanenote').classList.toggle('exnote', example); drawLive();
};
$('ack').onclick = act($('ack'), () => call('POST', '/api/ack'));
$('mailform').onsubmit = act($('mailform').querySelector('button'), async () => {
  await call('POST', '/api/email', { password: $('mailform').elements.password.value });
  $('mailform').reset(); toast('Email reports are on. A test email is on its way.'); drawMail();
});
$('mailoff').onclick = act($('mailoff'), async () => { await call('POST', '/api/email', { off: true }); drawMail(); });
$('addr').onsubmit = act($('addr').querySelector('button'), async () => { await call('POST', '/api/board', { address: $('addr').elements.address.value.trim() }); toast('Connected'); });
$('scenario').onchange = () => call('POST', '/api/demo', { scenario: $('scenario').value }).catch(e => toast(e.message));

function route() {
  const [page, id] = (location.hash.slice(1) || 'live').split('/');
  const known = ['live', 'sessions', 'report', 'method', 'device'].includes(page) ? page : 'live';
  for (const s of document.querySelectorAll('main>section')) s.hidden = s.id !== `p-${known}`;
  for (const a of document.querySelectorAll('.top nav a')) a.hash.slice(1) === (known === 'report' ? 'sessions' : known) ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  scrollTo(0, 0);
  if (known === 'sessions') drawSessions(); else if (known === 'report') drawReport(id); else if (known === 'device') { drawDevice(); drawMail(); } else if (known === 'live') drawTrends(true);
}
function drawAll() { drawLive(); drawEvents(); drawTrends(true); }
addEventListener('hashchange', route);
addEventListener('resize', () => drawTrends(true));
theme(localStorage.theme ?? 'light'); route(); drawAll(); requestAnimationFrame(frame);

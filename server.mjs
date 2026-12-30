// AeroSense AI: reads the wearable board once and shares the result with every open screen.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as board from './lib/board.mjs';
import { ECG_DT, PULSE_DT, LUNG, assess, ecgQuality, fuseHeartRate, newSamples, removeHum } from './lib/signal.mjs';
import { PersonalModel, PulseFinder } from './lib/ai.mjs';
import * as mail from './lib/mail.mjs';
import { openStore } from './lib/store.mjs';
import { createDemo, scenarios } from './lib/demo.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const DEMO = args.includes('--demo'), LAN = args.includes('--lan');
const portArg = args.find(a => a.startsWith('--port='));
const PORT = portArg ? Number(portArg.slice(7)) : DEMO ? 4611 : 4610;
const dataDir = path.join(root, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const store = openStore(path.join(dataDir, DEMO ? 'demo.db' : 'aerosense.db'));
const cfgFile = path.join(dataDir, 'board.json');
const demo = DEMO ? createDemo() : null;

let address = null;
try { const a = JSON.parse(fs.readFileSync(cfgFile, 'utf8')).address; if (board.isPrivateIp(a)) address = a; } catch { /* first run */ }
const saveAddress = a => { address = a; if (!DEMO) fs.writeFileSync(cfgFile, JSON.stringify({ address: a })); };

const aiFile = path.join(dataDir, DEMO ? 'demo-ai.json' : 'personal-ai.json');
let savedAi = null; try { savedAi = JSON.parse(fs.readFileSync(aiFile, 'utf8')); } catch { /* not learned yet */ }
const ai = new PersonalModel(savedAi), finder = new PulseFinder();
let soundRun = { st: 0, since: 0 };

const mailFile = path.join(dataDir, 'email.json'), outFile = path.join(dataDir, DEMO ? 'demo-outbox.json' : 'outbox.json');
const readJson = (f, none) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return none; } };
let outbox = readJson(outFile, []), mailBusy = false, waiting = false;
const saveOutbox = () => fs.writeFileSync(outFile, JSON.stringify(outbox));
// The one address reports are sent from and to. It is set in data/email.json and cannot be changed from the page.
const mailAddress = () => readJson(mailFile, null)?.to ?? null;
const mailTo = () => readJson(mailFile, null)?.secret ? mailAddress() : null;
function queueReport(id) { if (!mailTo() || outbox.includes(id)) return; outbox.push(id); saveOutbox(); sendReports(); }
// Sends waiting reports in order. Without internet they stay in the queue and are tried again.
async function sendReports() {
  if (mailBusy || !outbox.length) return;
  const cfg = readJson(mailFile, null);
  if (!cfg?.secret) return;
  mailBusy = true;
  try {
    const password = await mail.unprotect(cfg.secret);
    while (outbox.length) {
      const id = outbox[0], s = store.get(id);
      if (s) {
        await mail.send({ from: cfg.to, to: cfg.to, password }, { ...mail.report(s, DEMO), csv: csvOf(s), csvName: `aerosense-session-${id}.csv` });
        event('info', `Report emailed: ${s.name}`);
      }
      outbox = outbox.filter(x => x !== id); saveOutbox(); waiting = false;
    }
  } catch (e) {
    if (!waiting) event('info', e.offline ? 'Report will be emailed when the internet is back' : `Report not emailed: ${e.message}`);
    waiting = true;
  }
  mailBusy = false;
}
setInterval(sendReports, 30000);
function csvOf(s) {
  const cols = ['time', 'heart_rate', 'ecg_bpm', 'pulse_bpm', 'breathing_rate', 'lung_sound', 'sound_level', 'fall', 'risk_score', 'risk_level', 'simulated'];
  return [cols.join(','), ...s.readings.map(r => [new Date(r.t).toISOString(), r.hr, r.ecg, r.pulse, r.breath, LUNG[r.lung] ?? '', r.sound, r.fall, r.score, r.level, DEMO ? 1 : 0].map(v => v ?? '').join(','))].join('\r\n');
}

const clients = new Set();
const send = (type, data) => { const m = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`; for (const c of clients) c.write(m); };
const history = [], events = [], strips = [];
let link = 'searching', prev = null, last = null, session = null, lastStored = 0, stable = { level: null, next: null, count: 0 };
const flags = {};

function event(kind, text) {
  const e = { t: Date.now(), kind, text };
  events.push(e); if (events.length > 100) events.shift();
  if (session) store.event(session.id, e);
  send('event', e);
}
function setLink(s) {
  if (s === link) return;
  if (s === 'live') event('device', 'Board connected');
  if (link === 'live') event('device', 'Connection to the board lost');
  link = s; send('link', { link, address });
}
// Report a condition once when it begins, after it has held for three readings.
function watch(key, active, kind, text) {
  const f = flags[key] ??= { n: 0, on: false };
  f.n = active ? f.n + 1 : 0;
  if (f.n >= 3 && !f.on) { f.on = true; event(kind, text); }
  if (!active) f.on = false;
}

const level = w => w.length ? { mid: Math.round(w.reduce((a, b) => a + b, 0) / w.length), swing: Math.max(...w) - Math.min(...w) } : null;
function process_(d, latency) {
  const now = Date.now();
  const rebooted = prev && d.up < prev.up;
  if (rebooted) event('device', 'Board restarted');
  const p = rebooted ? null : prev;
  const dtUp = p ? d.up - p.up : 0;
  const quality = ecgQuality(d.ecg);
  const strip = (cur, old, dt, clean) => {
    const { count, gap } = newSamples(old, cur, dtUp, dt);
    const v = clean ? [...Array(4).fill(null), ...removeHum(cur)] : cur;
    return { dt, gap, s: count ? v.slice(-count).map(x => x == null ? null : Math.round(x)) : [] };
  };
  if (!p) finder.reset();
  const ecg = strip(d.ecg.w, p?.ecg.w, ECG_DT, true), pulse = strip(d.pulse.w, p?.pulse.w, PULSE_DT, false);
  const found = finder.push(d.up, pulse.s, PULSE_DT);
  const hr = fuseHeartRate(d, quality, found);
  // A wheeze or crackle counts only after six seconds with a measured breathing rate,
  // and not when the board gave the same label throughout the learning minute.
  if (d.lung.st !== soundRun.st) soundRun = { st: d.lung.st, since: now };
  const sound = d.lung.st >= 2 && ai.phase === 'ready' && ai.model.usualLung === d.lung.st ? 'usual' : d.lung.rate > 0 && now - soundRun.since >= 6000 ? 'confirmed' : 'unconfirmed';
  const risk = assess(d, hr, { sound, ai: ai.phase === 'ready' ? ai.out : null });
  const s = {
    t: now, up: d.up, latency, address, reset: !p,
    ecg: { bpm: d.ecg.bpm, q: quality.q, hum: Math.round(quality.hum * 100), ...ecg },
    pulse: { bpm: d.pulse.bpm, st: d.pulse.st, found: found?.bpm ?? null, ...pulse },
    lung: { ...d.lung, name: LUNG[d.lung.st] ?? 'Unknown' },
    fall: { on: !!d.fall.on, n: d.fall.n, ago: d.fall.n ? Math.max(0, d.up - d.fall.t) : null },
    raw: { pulse: level(d.pulse.w), ecg: level(d.ecg.w) },
    hr, risk, session, sound, ai: ai.view(),
  };
  if (p && d.fall.n > p.fall.n) event('fall', 'Fall detected');
  watch('wheeze', d.lung.st === 2 && sound === 'confirmed', 'warn', 'Wheeze heard');
  watch('crackle', d.lung.st === 3 && sound === 'confirmed', 'warn', 'Crackle heard');
  watch('hum', quality.q === 'interference', 'signal', 'ECG filtered out mains hum');
  if (risk.level === stable.next) stable.count++; else stable = { ...stable, next: risk.level, count: 1 };
  if (stable.count === 3 && stable.level !== risk.level) {
    if (stable.level) event(risk.level === 'high' ? 'alert' : risk.level === 'moderate' ? 'warn' : 'info',
      { high: 'Risk changed to high', moderate: 'Risk changed to moderate', normal: 'Risk changed to normal', none: 'Monitoring on standby' }[risk.level]);
    stable.level = risk.level;
  }
  const row = {
    t: now, hr: hr.value, ecg: hr.ecg, pulse: hr.pulse, breath: d.lung.st > 0 && d.lung.rate > 0 ? Math.round(d.lung.rate) : null,
    lung: d.lung.st, sound: Math.round(d.lung.lvl), fall: d.fall.on ? 1 : 0, score: risk.level === 'none' ? null : risk.score, level: risk.level, used: risk.used,
  };
  if (now - lastStored >= 950) {
    lastStored = now;
    history.push(row); if (history.length > 900) history.shift();
    if (session) store.reading(session.id, row);
    s.row = row;
  }
  const done = ai.add(row);
  if (done === 'learned') { fs.writeFileSync(aiFile, JSON.stringify(ai.model)); event('info', 'Personal AI finished learning'); }
  if (done === 'retry') event('info', 'Personal AI needs a steadier signal and started again');
  watch('ai', !!ai.out?.flagged, 'warn', `Personal AI: ${ai.out?.reasons[0].label.toLowerCase()} ${ai.phase === 'ready' ? 'is unusual for this person' : 'is outside the typical adult range'}`);
  s.ai = ai.view();
  strips.push(s); if (strips.length > 24) strips.shift();
  prev = d; last = s;
  setLink('live');
  send('state', s);
}

let fails = 0, stopping = false;
async function loop() {
  while (!stopping) {
    const t = Date.now();
    try {
      if (DEMO) process_(demo.read(), 1);
      else {
        if (!address || fails >= 4) {
          setLink('searching');
          const found = await board.discover(address);
          if (!found) { await new Promise(r => setTimeout(r, 3000)); continue; }
          saveAddress(found); fails = 0; prev = null;
        }
        const d = await board.read(address);
        fails = 0;
        process_(d, Date.now() - t);
      }
    } catch (e) {
      fails++;
      if (fails >= 2) setLink('searching');
      if (fails === 4) console.log(`Board not answering at ${address}: ${e.message}`);
    }
    await new Promise(r => setTimeout(r, Math.max(20, 500 - (Date.now() - t))));
  }
}

const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
async function bodyOf(req) {
  let b = ''; for await (const c of req) { b += c; if (b.length > 10_000) throw new Error('Request too large'); }
  return b ? JSON.parse(b) : {};
}
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

async function handle(req, res) {
  const host = (req.headers.host ?? '').replace(/:\d+$/, '');
  if (host !== 'localhost' && !/^[\d.]+$/.test(host)) return json(res, 403, { error: 'Unknown host' });
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  // Email settings can be seen and changed only on this computer, never over the hotspot.
  const here = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  res.setHeader('x-content-type-options', 'nosniff');
  if (req.method === 'GET') {
    if (p === '/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`event: hello\ndata: ${JSON.stringify({ demo: DEMO, scenarios: DEMO ? scenarios : [], link, address, session, history, events, strips, lan: LAN ? lanUrls() : [] })}\n\n`);
      clients.add(res); req.on('close', () => clients.delete(res)); return;
    }
    if (p === '/api/email') return here ? json(res, 200, { to: mailTo(), address: mailAddress(), waiting: outbox.length }) : json(res, 403, { error: 'Open this on the laptop' });
    if (p === '/api/sessions') return json(res, 200, store.list());
    const m = /^\/api\/sessions\/(\d+)(\.csv)?$/.exec(p);
    if (m) {
      const s = store.get(Number(m[1]));
      if (!s) return json(res, 404, { error: 'Session not found' });
      if (!m[2]) return json(res, 200, { ...s, demo: DEMO });
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="aerosense-session-${s.id}.csv"` });
      return res.end(csvOf(s));
    }
    const file = path.join(root, 'public', p === '/' ? 'index.html' : path.basename(p));
    if (!fs.existsSync(file) || !TYPES[path.extname(file)]) return json(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'content-type': `${TYPES[path.extname(file)]}; charset=utf-8`, 'cache-control': 'no-cache' });
    return fs.createReadStream(file).pipe(res);
  }
  // A custom header cannot be sent by another website's form, so this blocks cross-site requests.
  if (req.headers['x-aerosense'] !== '1') return json(res, 403, { error: 'Not allowed' });
  if (req.method === 'DELETE') {
    const id = Number(/^\/api\/sessions\/(\d+)$/.exec(p)?.[1]);
    if (session?.id === id) return json(res, 409, { error: 'Stop the recording before deleting it' });
    return store.remove(id) ? json(res, 200, {}) : json(res, 404, { error: 'Session not found' });
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'Not allowed' });
  const b = await bodyOf(req);
  if (p === '/api/session/start') {
    if (session) return json(res, 409, { error: 'A recording is already running' });
    const name = text(b.name, 60);
    if (!name) return json(res, 400, { error: 'Enter a name for this session' });
    const start = Date.now();
    session = { id: store.start(name, text(b.note, 300), start), name, start };
    send('session', session); return json(res, 200, session);
  }
  if (p === '/api/session/stop') {
    if (!session) return json(res, 409, { error: 'Nothing is being recorded' });
    const { id } = session; store.stop(id, Date.now()); session = null; send('session', null); queueReport(id);
    return json(res, 200, { id, emailing: !!mailTo() });
  }
  if (p === '/api/ack') { if (DEMO) demo.ack(); else await board.get(address, '/ack'); event('info', 'Fall alert acknowledged'); return json(res, 200, {}); }
  if (p === '/api/email') {
    if (!here) return json(res, 403, { error: 'Change email settings on the laptop' });
    if (b.off) { fs.writeFileSync(mailFile, JSON.stringify({ to: mailAddress() })); outbox = []; saveOutbox(); return json(res, 200, {}); }
    const to = mailAddress(), from = to, password = String(b.password ?? '').replace(/\s/g, '');
    if (!mail.isEmail(to)) return json(res, 400, { error: 'No report address is set in data/email.json' });
    if (!/^[A-Za-z]{16}$/.test(password)) return json(res, 400, { error: `That is not an app password: it has ${password.length} characters, and an app password has exactly 16 letters. Your normal Gmail password will not work.` });
    try { await mail.send({ from, to, password }, { subject: 'AeroSense email is set up', html: '<p>AeroSense AI will send a report here each time a recording stops.</p>' }); }
    catch (e) { return json(res, 502, { error: e.message }); }
    fs.writeFileSync(mailFile, JSON.stringify({ to, secret: await mail.protect(password) }));
    waiting = false; event('info', 'Email reports turned on'); sendReports(); return json(res, 200, { to });
  }
  if (p === '/api/send-now') {
    if (!mailTo()) return json(res, 409, { error: 'Email is off' });
    if (!history.length) return json(res, 409, { error: 'There are no readings to send yet' });
    const at = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    const id = store.snapshot(`Live report, ${at}`, history, events);
    waiting = false; queueReport(id); return json(res, 200, { id, to: mailTo() });
  }
  const again = /^\/api\/sessions\/(\d+)\/email$/.exec(p);
  if (again) {
    if (!mailTo()) return json(res, 409, { error: 'Set up email reports on the Device page first' });
    const id = Number(again[1]);
    if (!store.get(id) || session?.id === id) return json(res, 404, { error: 'That recording is not ready' });
    waiting = false; if (outbox.includes(id)) sendReports(); else queueReport(id);
    return json(res, 200, {});
  }
  if (p === '/api/board') {
    if (!board.isPrivateIp(b.address)) return json(res, 400, { error: 'Enter a local address such as 10.171.212.134' });
    try { await board.read(b.address, 5000); } catch { return json(res, 404, { error: `No AeroSense board answered at ${b.address}` }); }
    saveAddress(b.address); prev = null; fails = 0; return json(res, 200, {});
  }
  if (p === '/api/demo' && DEMO) return demo.set(b.scenario) ? json(res, 200, {}) : json(res, 400, { error: 'Unknown scenario' });
  json(res, 404, { error: 'Not found' });
}

function lanUrls() {
  return Object.values(os.networkInterfaces()).flat()
    .filter(n => n.family === 'IPv4' && !n.internal && n.netmask === '255.255.255.0' && board.isPrivateIp(n.address))
    .map(n => `http://${n.address}:${PORT}`);
}
const server = http.createServer((req, res) => handle(req, res).catch(e => { if (!res.headersSent) json(res, 502, { error: e.message }); else res.end(); }));
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `AeroSense is already running. Open http://localhost:${PORT}` : e.message); process.exit(1); });
server.listen(PORT, LAN ? '0.0.0.0' : '127.0.0.1', () => {
  console.log(`AeroSense AI${DEMO ? ' (simulated data)' : ''}: http://localhost:${PORT}`);
  if (LAN) for (const u of lanUrls()) console.log(`On your phone: ${u}`);
  loop();
});
function quit() { stopping = true; if (session) { store.stop(session.id, Date.now()); if (mailTo()) { outbox.push(session.id); saveOutbox(); } } store.close(); process.exit(0); }
process.on('SIGINT', quit); process.on('SIGTERM', quit);

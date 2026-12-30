// Emails session reports through Gmail. No packages.
import tls from 'node:tls';
import { execFile } from 'node:child_process';

const b64 = s => Buffer.from(s).toString('base64');
const lines = s => b64(s).replace(/.{76}/g, '$&\r\n');
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const isEmail = s => typeof s === 'string' && s.length < 200 && /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(s);

// Windows encrypts the app password so only this Windows account can read it back.
const ps = (script, input) => new Promise((resolve, reject) => {
  const p = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20000 },
    (e, out) => e || !out.trim() ? reject(new Error('Windows could not protect or read the saved password')) : resolve(out.trim()));
  p.stdin.end(input);
});
export const protect = t => ps('ConvertTo-SecureString ([Console]::In.ReadToEnd()) -AsPlainText -Force | ConvertFrom-SecureString', t);
export const unprotect = t => ps("[Net.NetworkCredential]::new('', (ConvertTo-SecureString ([Console]::In.ReadToEnd().Trim()))).Password", t);

const gmail = () => tls.connect({ host: 'smtp.gmail.com', port: 465, servername: 'smtp.gmail.com' });

export function send({ from, password, to }, { subject, html, csv, csvName }, connect = gmail) {
  const mark = `aerosense-${Date.now()}`;
  const message = [
    `From: AeroSense AI <${from}>`, `To: <${to}>`, `Subject: =?UTF-8?B?${b64(subject)}?=`, `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${mark}@aerosense.local>`, 'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${mark}"`, '',
    `--${mark}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', lines(html),
    ...(csv ? [`--${mark}`, `Content-Type: text/csv; name="${csvName}"`, `Content-Disposition: attachment; filename="${csvName}"`, 'Content-Transfer-Encoding: base64', '', lines(csv)] : []),
    `--${mark}--`, '.'].join('\r\n');
  // Each step: the reply code expected, then what to send next.
  const steps = [[220, 'EHLO aerosense.local'], [250, `AUTH PLAIN ${b64(`\0${from}\0${password}`)}`], [235, `MAIL FROM:<${from}>`], [250, `RCPT TO:<${to}>`], [250, 'DATA'], [354, message], [250, 'QUIT']];
  return new Promise((resolve, reject) => {
    const s = connect(); let buf = '', i = 0;
    const fail = (text, extra) => { s.destroy(); reject(Object.assign(new Error(text), extra)); };
    s.setTimeout(20000, () => fail('The mail server did not answer', { offline: true }));
    s.on('error', () => fail('No internet connection', { offline: true }));
    s.on('close', () => reject(Object.assign(new Error('The mail server closed the connection'), { offline: true })));
    s.on('data', d => {
      buf += d;
      let m;
      while ((m = /^(?:\d{3}-.*\r?\n)*(\d{3})(?: .*)?\r?\n/.exec(buf))) {
        buf = buf.slice(m[0].length);
        if (i >= steps.length) return;
        const [want, next] = steps[i], code = Number(m[1]);
        if (code !== want) return fail(i === 2 ? 'Gmail rejected the address or app password' : `The mail server refused the message (${code})`, { offline: code >= 400 && code < 500, auth: i === 2 && code >= 500 });
        s.write(next + '\r\n');
        if (++i === steps.length) { resolve(); s.end(); return; }
      }
    });
  });
}

const LEVELS = [['high', 'High'], ['moderate', 'Moderate'], ['normal', 'Normal'], ['none', 'Standby']];
export function report(s, demo) {
  const rows = s.readings;
  const stat = (k, unit) => { const v = rows.map(r => r[k]).filter(x => x != null); return v.length ? `${Math.round(v.reduce((a, b) => a + b, 0) / v.length)} ${unit} (range ${v.reduce((a, b) => Math.min(a, b))} to ${v.reduce((a, b) => Math.max(a, b))})` : 'No readings'; };
  const share = f => rows.length ? `${Math.round(rows.filter(f).length / rows.length * 100)}%` : '0%';
  const secs = Math.round(((s.stop ?? s.start) - s.start) / 1000), when = t => new Date(t).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'medium' });
  const table = items => `<table style="border-collapse:collapse;margin:0 0 20px">${items.map(([k, v]) => `<tr><td style="padding:6px 24px 6px 0;color:#4c6271;border-top:1px solid #cfdbe2">${esc(k)}</td><td style="padding:6px 0;border-top:1px solid #cfdbe2">${esc(v)}</td></tr>`).join('')}</table>`;
  const tag = demo ? '[Simulated] ' : '';
  return {
    subject: `${tag}AeroSense report: ${s.name}`,
    html: `<div style="font:15px/1.5 Segoe UI,Arial,sans-serif;color:#13242f;max-width:640px">
<h1 style="font-size:24px;margin:0 0 4px">${esc(s.name)}</h1><p style="color:#4c6271;margin:0 0 16px">${esc(when(s.start))}, ${Math.floor(secs / 60)} min ${secs % 60} s</p>
${demo ? '<p style="background:#ffd873;padding:8px 12px">Simulated data, not from a person.</p>' : ''}${s.note ? `<p>${esc(s.note)}</p>` : ''}
${table([['Heart rate', stat('hr', 'BPM')], ['Breathing rate', stat('breath', 'per minute')], ['Risk score', stat('score', 'of 100')], ['Falls', s.events.filter(e => e.kind === 'fall').length], ['Wheeze', share(r => r.lung === 2)], ['Crackle', share(r => r.lung === 3)]])}
<h2 style="font-size:17px">Time at each risk level</h2>${table(LEVELS.map(([k, t]) => [t, share(r => r.level === k)]))}
<h2 style="font-size:17px">Events</h2>${s.events.length ? table(s.events.slice(-60).map(e => [when(e.t), e.text])) : '<p>No events.</p>'}
<p style="color:#4c6271;font-size:13px">All readings are in the attached CSV file. AeroSense AI is a student prototype, not a medical device. Do not use it for diagnosis.</p></div>`,
  };
}

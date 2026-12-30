import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { isEmail, protect, report, send, unprotect } from '../lib/mail.mjs';

const fake = (authOk = true) => new Promise(res => { // a tiny local mail server
  const got = { cmds: [], data: '' };
  const srv = net.createServer(c => { let inData = false, b = ''; c.on('error', () => {}); c.write('220 hi\r\n'); c.on('data', d => { b += d;
    for (;;) { if (inData) { const e = b.indexOf('\r\n.\r\n'); if (e < 0) return; got.data = b.slice(0, e); b = b.slice(e + 5); inData = false; c.write('250 ok\r\n'); continue; }
      const e = b.indexOf('\r\n'); if (e < 0) return; const l = b.slice(0, e); b = b.slice(e + 2); got.cmds.push(l);
      if (l.startsWith('EHLO')) c.write('250-a\r\n250 AUTH PLAIN\r\n'); else if (l.startsWith('AUTH')) c.write(authOk ? '235 ok\r\n' : '535 bad\r\n'); else if (l === 'DATA') { inData = true; c.write('354 go\r\n'); } else c.write(l === 'QUIT' ? '221 bye\r\n' : '250 ok\r\n'); } }); });
  srv.listen(0, '127.0.0.1', () => res({ got, connect: () => net.connect(srv.address().port, '127.0.0.1'), close: () => srv.close() }));
});
const cfg = { from: 'a@example.com', to: 'b@example.com', password: 'abcdefghijklmnop' };
const session = { name: '<b>Test</b>', note: '', start: 0, stop: 61000, readings: [{ hr: 70, breath: 15, score: 0, lung: 1, level: 'normal' }, { hr: 80, breath: null, score: 25, lung: 2, level: 'moderate' }], events: [{ t: 5, kind: 'fall', text: 'Fall detected' }] };

test('sends the report with the readings attached', async () => {
  const f = await fake(); await send(cfg, { ...report(session, true), csv: 'time,hr\r\n1,70', csvName: 'x.csv' }, f.connect); f.close();
  assert.ok(f.got.cmds.includes('RCPT TO:<b@example.com>'));
  const parts = f.got.data.split('\r\n\r\n').map(p => Buffer.from(p.split('\r\n--')[0], 'base64').toString());
  assert.match(parts[2], /75 BPM \(range 70 to 80\)/); assert.match(parts[2], /&lt;b&gt;Test/); assert.match(parts[2], /Simulated data/); assert.equal(parts[3], 'time,hr\r\n1,70');
});
test('a wrong app password and a missing connection are told apart', async () => {
  const f = await fake(false); await assert.rejects(send(cfg, { subject: 'x', html: 'x' }, f.connect), e => e.auth && !e.offline); f.close();
  await assert.rejects(send(cfg, { subject: 'x', html: 'x' }, () => net.connect(9, '127.0.0.1')), e => e.offline);
});
test('addresses cannot carry extra mail commands', () => { assert.ok(isEmail('a.b+c@example.co.in')); for (const s of ['a@b', 'a@b.c>\r\nDATA', 'a b@c.com', null]) assert.ok(!isEmail(s)); });
test('the saved password is encrypted and readable again', { skip: process.platform !== 'win32' }, async () => { const x = await protect('abcdefghijklmnop'); assert.ok(!x.includes('abcdef')); assert.equal(await unprotect(x), 'abcdefghijklmnop'); });

// Finds the ESP32 on the local network and reads its /api feed.
import http from 'node:http';
import os from 'node:os';
import { lookup } from 'node:dns/promises';

export function get(address, path, timeout = 4000) {
  return new Promise((resolve, reject) => {
    // agent:false closes the connection each time. The board serves one client at
    // a time, so a kept-open connection would block it for about two seconds.
    const req = http.get({ host: address, port: 80, path, agent: false, timeout, family: 4 }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => { body += c; if (body.length > 200_000) req.destroy(new Error('Reply too large')); });
      res.on('end', () => res.statusCode < 400 ? resolve({ body, ip: address }) : reject(new Error(`Board replied ${res.statusCode}`)));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Timed out')));
    req.on('error', reject);
  });
}

const num = v => Number.isFinite(v);
export function valid(d) {
  return !!d && num(d.up) && num(d.fall?.n) && num(d.pulse?.st) && Array.isArray(d.pulse?.w)
    && num(d.ecg?.bpm) && num(d.lung?.st) && num(d.lung?.lvl);
}

export async function read(address, timeout) {
  const d = JSON.parse((await get(address, '/api', timeout)).body);
  if (!valid(d)) throw new Error('Not an AeroSense board');
  d.ecg.w ??= [];
  return d;
}

export const isPrivateIp = s => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s ?? '');
  if (!m || m.slice(1).some(x => +x > 255)) return false;
  const [a, b] = [+m[1], +m[2]];
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
};

export async function discover(last) {
  // Keep the numeric address: looking up health.local on every request can take seconds.
  for (const a of [last, 'health.local'].filter(Boolean)) {
    try { const ip = isPrivateIp(a) ? a : (await lookup(a, 4)).address; await read(ip, 3000); return ip; } catch { /* try the next way */ }
  }
  const hosts = [];
  for (const list of Object.values(os.networkInterfaces())) for (const n of list) {
    if (n.family !== 'IPv4' || n.internal || n.netmask !== '255.255.255.0' || !isPrivateIp(n.address)) continue;
    const base = n.address.replace(/\d+$/, '');
    for (let i = 1; i < 255; i++) if (base + i !== n.address) hosts.push(base + i);
  }
  let found = null;
  await Promise.all(Array.from({ length: 48 }, async () => {
    while (!found && hosts.length) { const h = hosts.shift(); try { await read(h, 2500); found ??= h; } catch { /* not it */ } }
  }));
  return found;
}

// Recorded sessions, kept in a local SQLite file.
import { DatabaseSync } from 'node:sqlite';

export function openStore(file) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS sessions(id INTEGER PRIMARY KEY, name TEXT NOT NULL, note TEXT NOT NULL, start INTEGER NOT NULL, stop INTEGER);
    CREATE TABLE IF NOT EXISTS readings(sid INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, t INTEGER NOT NULL,
      hr INTEGER, ecg INTEGER, pulse INTEGER, breath INTEGER, lung INTEGER, sound INTEGER, fall INTEGER, score INTEGER, level TEXT, used INTEGER);
    CREATE INDEX IF NOT EXISTS readings_sid ON readings(sid, t);
    CREATE TABLE IF NOT EXISTS events(sid INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, t INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS events_sid ON events(sid, t);`);
  // A session left open by a crash or power cut ends at its last reading.
  db.exec(`UPDATE sessions SET stop = COALESCE((SELECT MAX(t) FROM readings WHERE sid = sessions.id), start) WHERE stop IS NULL`);
  const q = {
    start: db.prepare('INSERT INTO sessions(name, note, start) VALUES(?,?,?)'),
    stop: db.prepare('UPDATE sessions SET stop=? WHERE id=?'),
    reading: db.prepare('INSERT INTO readings VALUES(?,?,?,?,?,?,?,?,?,?,?,?)'),
    event: db.prepare('INSERT INTO events VALUES(?,?,?,?)'),
    list: db.prepare(`SELECT s.*, COUNT(r.t) AS readings, ROUND(AVG(r.hr)) AS hr, ROUND(AVG(r.breath)) AS breath, MAX(r.score) AS peak,
      (SELECT COUNT(*) FROM events e WHERE e.sid=s.id AND e.kind='fall') AS falls
      FROM sessions s LEFT JOIN readings r ON r.sid=s.id GROUP BY s.id ORDER BY s.start DESC LIMIT 200`),
    one: db.prepare('SELECT * FROM sessions WHERE id=?'),
    readings: db.prepare('SELECT * FROM readings WHERE sid=? ORDER BY t'),
    events: db.prepare('SELECT t, kind, text FROM events WHERE sid=? ORDER BY t'),
    del: db.prepare('DELETE FROM sessions WHERE id=?'),
  };
  return {
    // Saves readings already in memory as a finished session, all or nothing.
    snapshot(name, rows, events) {
      db.exec('BEGIN');
      try {
        const id = this.start(name, '', rows[0].t);
        for (const r of rows) this.reading(id, r);
        for (const e of events) if (e.t >= rows[0].t) this.event(id, e);
        this.stop(id, rows.at(-1).t); db.exec('COMMIT'); return id;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    start: (name, note, t) => Number(q.start.run(name, note, t).lastInsertRowid),
    stop: (id, t) => q.stop.run(t, id),
    reading: (id, r) => q.reading.run(id, r.t, r.hr, r.ecg, r.pulse, r.breath, r.lung, r.sound, r.fall, r.score, r.level, r.used),
    event: (id, e) => q.event.run(id, e.t, e.kind, e.text),
    list: () => q.list.all(),
    get: id => { const s = q.one.get(id); return s && { ...s, readings: q.readings.all(id), events: q.events.all(id) }; },
    remove: id => q.del.run(id).changes > 0,
    close: () => db.close(),
  };
}

const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.env.DB_PATH || 'afterglow.db');
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass TEXT NOT NULL,
  dob TEXT NOT NULL,
  tokens INTEGER NOT NULL DEFAULT 0 CHECK (tokens >= 0),
  earned INTEGER NOT NULL DEFAULT 0,
  admin INTEGER NOT NULL DEFAULT 0,
  banned INTEGER NOT NULL DEFAULT 0,
  broadcaster TEXT NOT NULL DEFAULT 'none',   -- none | pending | approved | rejected
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS applications (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  legal_name TEXT NOT NULL, country TEXT NOT NULL, verification_ref TEXT,
  status TEXT NOT NULL DEFAULT 'pending', reviewed_by INTEGER, created INTEGER NOT NULL
);
-- Append-only record of every token movement.
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL,   -- purchase | tip
  from_id INTEGER, to_id INTEGER, amount INTEGER NOT NULL, note TEXT, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS follows (
  user_id INTEGER NOT NULL, room_id INTEGER NOT NULL, PRIMARY KEY (user_id, room_id)
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY, reporter_id INTEGER, room TEXT NOT NULL, reason TEXT NOT NULL,
  details TEXT, status TEXT NOT NULL DEFAULT 'open', created INTEGER NOT NULL
);
`);

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
const get = (sql, ...a) => db.prepare(sql).get(...a);
const all = (sql, ...a) => db.prepare(sql).all(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
module.exports = { tx, get, all, run };

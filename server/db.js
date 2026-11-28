import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const MIGRATIONS = [
  `CREATE TABLE users (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     email TEXT NOT NULL UNIQUE COLLATE NOCASE,
     name TEXT NOT NULL DEFAULT '',
     password_hash TEXT,
     google_sub TEXT UNIQUE,
     picture TEXT NOT NULL DEFAULT '',
     role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
     approved INTEGER NOT NULL DEFAULT 0,
     expires_at INTEGER,
     must_change_password INTEGER NOT NULL DEFAULT 0,
     totp_secret TEXT,
     totp_enabled INTEGER NOT NULL DEFAULT 0,
     totp_last_step INTEGER NOT NULL DEFAULT -1,
     recovery_codes TEXT NOT NULL DEFAULT '[]',
     created_at INTEGER NOT NULL,
     approved_at INTEGER,
     last_login_at INTEGER
   );
   CREATE TABLE sessions (
     token_hash TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     last_seen_at INTEGER NOT NULL,
     user_agent TEXT NOT NULL DEFAULT ''
   );
   CREATE INDEX sessions_user ON sessions(user_id);
   CREATE TABLE pending_mfa (
     token_hash TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     expires_at INTEGER NOT NULL,
     attempts INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE oauth_states (
     state_hash TEXT PRIMARY KEY,
     expires_at INTEGER NOT NULL,
     return_to TEXT NOT NULL DEFAULT ''
   );
   CREATE TABLE licenses (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     key_hash TEXT NOT NULL UNIQUE,
     key_hint TEXT NOT NULL,
     days INTEGER NOT NULL CHECK (days > 0),
     note TEXT NOT NULL DEFAULT '',
     created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
     created_at INTEGER NOT NULL,
     redeemed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
     redeemed_email TEXT,
     redeemed_at INTEGER,
     revoked_at INTEGER
   );
   CREATE TABLE settings (
     key TEXT PRIMARY KEY,
     value TEXT
   );`,
  // Self-registered password accounts never proved they own their email address.
  `ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;
   UPDATE users SET email_verified = 1 WHERE google_sub IS NOT NULL;`,
];

/** Opens (and migrates) the SQLite database. `:memory:` is used by the tests. */
export function openDatabase(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const current = db.prepare('SELECT version FROM schema_version').get()?.version ?? 0;
  if (current === 0) db.prepare('INSERT INTO schema_version (version) VALUES (0)').run();
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      db.prepare('UPDATE schema_version SET version = ?').run(v + 1);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  return db;
}

/** Runs fn inside a transaction (node:sqlite is synchronous). */
export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

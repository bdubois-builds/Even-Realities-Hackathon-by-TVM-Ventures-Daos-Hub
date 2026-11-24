import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// SQLite via Node's built-in driver. Stores users, opaque session tokens
// (hashed), settings, interaction history and the PAPER ledger. By design
// there is no table for audio or transcripts: voice never touches disk.

export type Db = DatabaseSync

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      even_uid TEXT UNIQUE,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      market_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      topics TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('tap','bet','view')),
      ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS history_user_ts ON history(user_id, ts);
    CREATE TABLE IF NOT EXISTS quotes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      market_id TEXT NOT NULL,
      outcome_index INTEGER NOT NULL,
      stake REAL NOT NULL,
      price REAL NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      source TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL DEFAULT 'buy',
      bet_ids TEXT
    );
    CREATE TABLE IF NOT EXISTS paper_bets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      market_id TEXT NOT NULL,
      condition_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      title TEXT NOT NULL,
      outcome_index INTEGER NOT NULL,
      outcome_label TEXT NOT NULL,
      stake REAL NOT NULL,
      price REAL NOT NULL,
      shares REAL NOT NULL,
      placed_at INTEGER NOT NULL,
      day_key TEXT NOT NULL,
      source TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      closed_at INTEGER,
      close_price REAL,
      close_value REAL
    );
    CREATE INDEX IF NOT EXISTS bets_user ON paper_bets(user_id, placed_at);
    -- Telegram: only chat/user ids and preferences. Message contents are never stored.
    CREATE TABLE IF NOT EXISTS telegram_links (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      chat_id TEXT NOT NULL,
      tg_user_id TEXT,
      username TEXT,
      alerts INTEGER NOT NULL DEFAULT 1,
      share_chat_id TEXT,
      share_title TEXT,
      linked_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS telegram_pairing (
      code TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS telegram_mutes (
      user_id TEXT NOT NULL,
      market_id TEXT NOT NULL,
      until INTEGER NOT NULL,
      PRIMARY KEY (user_id, market_id)
    );
    -- Who plays in which watch-party group (for /leaderboard). Ids only.
    CREATE TABLE IF NOT EXISTS telegram_party (
      chat_id TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (chat_id, user_id)
    );
  `)
  // Databases created by an earlier build: add the columns introduced since.
  addColumn(db, 'quotes', 'kind', "TEXT NOT NULL DEFAULT 'buy'")
  addColumn(db, 'quotes', 'bet_ids', 'TEXT')
  addColumn(db, 'paper_bets', 'closed_at', 'INTEGER')
  addColumn(db, 'paper_bets', 'close_price', 'REAL')
  addColumn(db, 'paper_bets', 'close_value', 'REAL')
  // 1 when condition_id is the Yes/No leg of one outcome (soccer 1X2): its Yes price settles the bet.
  addColumn(db, 'paper_bets', 'yes_leg', 'INTEGER NOT NULL DEFAULT 0')
  return db
}

function addColumn(db: Db, table: string, column: string, ddl: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`)
}

export function resetDb(db: Db): void {
  db.exec(
    'DELETE FROM telegram_mutes; DELETE FROM telegram_pairing; DELETE FROM telegram_links; DELETE FROM paper_bets; DELETE FROM quotes; DELETE FROM history; DELETE FROM settings; DELETE FROM sessions; DELETE FROM users;',
  )
}

// 数据存储：账号、登录会话、记录放在 SQLite；照片按文件存在 data/photos 下。
import fs from 'node:fs';
import path from 'node:path';

// node:sqlite 目前会打印“实验性功能”警告，这里只屏蔽这一条
const emit = process.emitWarning;
process.emitWarning = (w, ...rest) => (String(w).includes('SQLite') ? undefined : emit.call(process, w, ...rest));
const { DatabaseSync } = await import('node:sqlite');
process.emitWarning = emit;

export const DATA_DIR = path.resolve(process.env.MEIRI_DATA || 'data');
export const PHOTO_DIR = path.join(DATA_DIR, 'photos');
fs.mkdirSync(PHOTO_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'meiri.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id           INTEGER PRIMARY KEY,
    username     TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    pass_hash    TEXT NOT NULL,
    created_at   INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS entries (
    id           TEXT PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date         TEXT NOT NULL,
    note         TEXT NOT NULL DEFAULT '',
    subject      TEXT NOT NULL DEFAULT '',
    tags         TEXT NOT NULL DEFAULT '[]',
    info         TEXT NOT NULL DEFAULT '{}',
    palette      TEXT NOT NULL DEFAULT '[]',
    size         TEXT,
    depth        BLOB NOT NULL,
    depth_w      INTEGER NOT NULL,
    depth_h      INTEGER NOT NULL,
    depth_source TEXT NOT NULL,
    is_public    INTEGER NOT NULL DEFAULT 1,
    created_at   INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS entries_by_user ON entries(user_id, date DESC, created_at DESC);
  CREATE TABLE IF NOT EXISTS likes (
    entry_id   TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (entry_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS reports (
    entry_id   TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason     TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (entry_id, user_id)
  );
`);

// 旧数据库补上新加的列
const cols = new Set(db.prepare('PRAGMA table_info(entries)').all().map((c) => c.name));
if (!cols.has('hidden')) db.exec('ALTER TABLE entries ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0');

export const photoPath = (id) => path.join(PHOTO_DIR, `${id}.jpg`);

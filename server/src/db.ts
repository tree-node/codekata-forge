import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export type Db = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS problems (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  difficulty TEXT NOT NULL,
  grader_type TEXT NOT NULL DEFAULT 'test-exec',
  language TEXT NOT NULL DEFAULT 'kotlin',
  starter_code TEXT NOT NULL,
  test_cases TEXT NOT NULL,
  solution_code TEXT NOT NULL,
  explanation TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  problem_id INTEGER NOT NULL REFERENCES problems(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  status TEXT NOT NULL,
  test_results TEXT NOT NULL DEFAULT '[]',
  score REAL NOT NULL DEFAULT 0,
  feedback TEXT NOT NULL DEFAULT '',
  compile_error TEXT,
  error TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reviews (
  problem_id INTEGER PRIMARY KEY REFERENCES problems(id) ON DELETE CASCADE,
  next_review_date TEXT NOT NULL,
  interval INTEGER NOT NULL,
  easiness_factor REAL NOT NULL,
  repetition INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notification_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  date TEXT NOT NULL,
  status TEXT NOT NULL, -- sent | failed | skipped
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notification_log_type_date ON notification_log(type, date);

CREATE TABLE IF NOT EXISTS generation_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  status TEXT NOT NULL, -- success | failed
  category TEXT NOT NULL,
  difficulty TEXT NOT NULL,
  problem_id INTEGER,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_problems_category ON problems(category);
CREATE INDEX IF NOT EXISTS idx_problems_difficulty ON problems(difficulty);
CREATE INDEX IF NOT EXISTS idx_submissions_problem ON submissions(problem_id);
CREATE INDEX IF NOT EXISTS idx_reviews_next_date ON reviews(next_review_date);
`;

export function createDb(dbPath?: string): Db {
  const resolved = dbPath ?? process.env.DB_PATH ?? 'data/codekata.db';
  if (resolved !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(resolved)), { recursive: true });
  }
  const db = new Database(resolved);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  // v1 で作成された既存 DB への追いつきマイグレーション(機能8)
  ensureColumn(db, 'problems', 'grader_type', "TEXT NOT NULL DEFAULT 'test-exec'");
  ensureColumn(db, 'submissions', 'score', 'REAL NOT NULL DEFAULT 0');
  ensureColumn(db, 'submissions', 'feedback', "TEXT NOT NULL DEFAULT ''");
  // 機能15: 出題言語(既存問題はすべて Kotlin)
  ensureColumn(db, 'problems', 'language', "TEXT NOT NULL DEFAULT 'kotlin'");
  // 機能14: 問題タイプ(coding / review / design)と自己判定の上書き
  ensureColumn(db, 'problems', 'problem_type', "TEXT NOT NULL DEFAULT 'coding'");
  // フレームワーク軸(Vue/React 対応。Phase 1 は llm-rubric 採点)
  ensureColumn(db, 'problems', 'framework', "TEXT NOT NULL DEFAULT 'none'");
  ensureColumn(db, 'submissions', 'self_verdict', 'TEXT');
  return db;
}

/** テーブルに列がなければ ALTER TABLE で追加する(冪等)。 */
function ensureColumn(db: Db, table: string, column: string, definition: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

/** テスト・E2E用: 全テーブルを空にする */
export function resetDb(db: Db): void {
  db.exec('DELETE FROM reviews; DELETE FROM submissions; DELETE FROM problems;');
}

import config from "./config.js";

// Async database adapter with two drivers:
//   - SQLite (default): zero-config, stored in data/app.db.
//   - Postgres (Neon or any other): set DATABASE_URL.
// All queries use ?-placeholders; they're translated to $n for Postgres.
//
//   q(sql, params)   -> all rows
//   q1(sql, params)  -> first row or undefined
//   run(sql, params) -> { changes } (use q1 with RETURNING for insert ids)

export let dbKind = "sqlite";

let _q, _q1, _run, _close;

function toPg(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

const PG_SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  platform TEXT NOT NULL,
  access_token TEXT NOT NULL,
  refresh_token TEXT,
  expires_at BIGINT,
  external_id TEXT,
  display_name TEXT,
  connected_at BIGINT NOT NULL,
  UNIQUE (platform, external_id)
);
CREATE TABLE IF NOT EXISTS users (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS ugc_jobs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_url TEXT NOT NULL,
  product_json TEXT,
  settings_json TEXT,
  script_json TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  error TEXT,
  provider TEXT,
  video_filename TEXT,
  auto_post INTEGER NOT NULL DEFAULT 1,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS ugc_posts (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id BIGINT NOT NULL REFERENCES ugc_jobs(id) ON DELETE CASCADE,
  account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  error TEXT,
  platform_video_id TEXT,
  public_post_id TEXT,
  posted_at BIGINT,
  UNIQUE (job_id, account_id)
);
`;

if (config.databaseUrl) {
  dbKind = "postgres";
  const { default: pg } = await import("pg");
  // BIGINT (ids, epoch-ms timestamps) comes back as strings by default;
  // our values all fit safely in JS numbers.
  pg.types.setTypeParser(20, (v) => Number(v));
  const needsSsl = !/localhost|127\.0\.0\.1/.test(config.databaseUrl);
  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
    max: 5,
  });
  pool.on("error", (err) => console.error("[db] postgres pool error:", err.message));

  _q = async (sql, params = []) => (await pool.query(toPg(sql), params)).rows;
  _q1 = async (sql, params = []) => (await pool.query(toPg(sql), params)).rows[0];
  _run = async (sql, params = []) => {
    const result = await pool.query(toPg(sql), params);
    return { changes: result.rowCount };
  };
  _close = () => pool.end();

  await pool.query(PG_SCHEMA);
  console.log("[db] connected to Postgres");
} else {
  const { default: Database } = await import("better-sqlite3");
  const sdb = new Database(config.dbPath);
  sdb.pragma("journal_mode = WAL");
  sdb.pragma("foreign_keys = ON");
  initSqlite(sdb);

  _q = async (sql, params = []) => sdb.prepare(sql).all(...params);
  _q1 = async (sql, params = []) => sdb.prepare(sql).get(...params);
  _run = async (sql, params = []) => {
    const info = sdb.prepare(sql).run(...params);
    return { changes: info.changes };
  };
  _close = () => sdb.close();
}

export const q = (sql, params) => _q(sql, params);
export const q1 = (sql, params) => _q1(sql, params);
export const run = (sql, params) => _run(sql, params);
export const closeDb = () => _close();

function initSqlite(db) {
  const version = db.pragma("user_version", { simple: true });
  if (version < 1) {
    db.exec(`
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  access_token TEXT NOT NULL,
  refresh_token TEXT,
  expires_at INTEGER,
  external_id TEXT,
  display_name TEXT,
  connected_at INTEGER NOT NULL,
  UNIQUE (platform, external_id)
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ugc_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_url TEXT NOT NULL,
  product_json TEXT,
  settings_json TEXT,
  script_json TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  error TEXT,
  provider TEXT,
  video_filename TEXT,
  auto_post INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ugc_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES ugc_jobs(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  error TEXT,
  platform_video_id TEXT,
  public_post_id TEXT,
  posted_at INTEGER,
  UNIQUE (job_id, account_id)
);`);
    db.pragma("user_version = 1");
  }
}

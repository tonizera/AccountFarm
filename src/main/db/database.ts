import sqlite3Wasm from 'node-sqlite3-wasm';
import fs from 'node:fs';
import path from 'node:path';

const { Database } = sqlite3Wasm;

export interface SqlStatement {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): void;
}

export interface SqlDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqlStatement;
  close(): void;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'outlook',
  outlook_email TEXT NOT NULL UNIQUE,
  outlook_password TEXT NOT NULL DEFAULT '',
  recovery_email TEXT NOT NULL DEFAULT '',
  recovery_password TEXT NOT NULL DEFAULT '',
  fb_email TEXT NOT NULL DEFAULT '',
  fb_password TEXT NOT NULL DEFAULT '',
  fb_2fa TEXT NOT NULL DEFAULT '',
  ready_at_24h TEXT NOT NULL DEFAULT '',
  preset_name TEXT NOT NULL DEFAULT '',
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  gender TEXT NOT NULL DEFAULT '',
  birth_date_br TEXT NOT NULL DEFAULT '',
  ip_v4 TEXT NOT NULL DEFAULT '',
  ip_v6 TEXT NOT NULL DEFAULT '',
  device_serial TEXT NOT NULL DEFAULT '',
  device_alias TEXT NOT NULL DEFAULT '',
  duration_seconds INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'created',
  created_at TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  deleted_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_accounts_created_at ON accounts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_accounts_device ON accounts(device_serial);

CREATE TABLE IF NOT EXISTS used_ips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ipv4 TEXT NOT NULL DEFAULT '',
  ipv6 TEXT NOT NULL DEFAULT '',
  device_serial TEXT NOT NULL DEFAULT '',
  used_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_used_ips_v4 ON used_ips(ipv4);
CREATE INDEX IF NOT EXISTS idx_used_ips_v6 ON used_ips(ipv6);

CREATE TABLE IF NOT EXISTS devices (
  serial TEXT PRIMARY KEY,
  model TEXT NOT NULL DEFAULT '',
  alias TEXT NOT NULL DEFAULT '',
  browser_package TEXT NOT NULL DEFAULT '',
  browser_name TEXT NOT NULL DEFAULT '',
  last_ip_v4 TEXT NOT NULL DEFAULT '',
  last_ip_v6 TEXT NOT NULL DEFAULT '',
  last_seen_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  built_in INTEGER NOT NULL DEFAULT 0,
  rotate_network INTEGER NOT NULL DEFAULT 1,
  reset_browser INTEGER NOT NULL DEFAULT 1,
  create_outlook INTEGER NOT NULL DEFAULT 1,
  collect_cookies INTEGER NOT NULL DEFAULT 1,
  create_facebook INTEGER NOT NULL DEFAULT 1,
  warmup_facebook INTEGER NOT NULL DEFAULT 1,
  warmup_min_seconds INTEGER NOT NULL DEFAULT 180,
  warmup_max_seconds INTEGER NOT NULL DEFAULT 260,
  enable_2fa INTEGER NOT NULL DEFAULT 1,
  restore_wifi_on_finish INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

const ACCOUNT_MIGRATIONS: [string, string][] = [
  ['fb_email', "TEXT NOT NULL DEFAULT ''"],
  ['fb_password', "TEXT NOT NULL DEFAULT ''"],
  ['fb_2fa', "TEXT NOT NULL DEFAULT ''"],
  ['ready_at_24h', "TEXT NOT NULL DEFAULT ''"],
  ['preset_name', "TEXT NOT NULL DEFAULT ''"],
  ['duration_seconds', 'INTEGER NOT NULL DEFAULT 0'],
  ['gender', "TEXT NOT NULL DEFAULT ''"],
  ['deleted_at', "TEXT NOT NULL DEFAULT ''"]
];

export function createDatabase(dbPath: string = ':memory:'): SqlDatabase {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const staleLockDir = `${dbPath}.lock`;
    if (fs.existsSync(staleLockDir)) {
      fs.rmSync(staleLockDir, { recursive: true, force: true });
    }
  }

  const rawDb = new Database(dbPath);
  try {
    rawDb.exec('PRAGMA busy_timeout = 5000;');
  } catch {
    // Ignora se VFS virtual não suportar
  }
  rawDb.exec('PRAGMA foreign_keys = ON;');

  const withRetry = <T>(fn: () => T): T => {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        return fn();
      } catch (err: unknown) {
        lastErr = err;
        const msg = ((err as Error)?.message ?? '').toLowerCase();
        if (!msg.includes('locked') && !msg.includes('busy') && !msg.includes('disk i/o')) {
          throw err;
        }
        const staleLockDir = `${dbPath}.lock`;
        if (dbPath !== ':memory:' && fs.existsSync(staleLockDir)) {
          try {
            fs.rmSync(staleLockDir, { recursive: true, force: true });
          } catch {
            // Ignora erro ao remover lock antigo
          }
        }
      }
    }
    throw lastErr;
  };

  const db: SqlDatabase = {
    exec(sql: string): void {
      withRetry(() => rawDb.exec(sql));
    },
    prepare(sql: string): SqlStatement {
      return {
        all(...params: unknown[]): unknown[] {
          return withRetry(() =>
            rawDb.all(sql, params.length > 0 ? (params as never) : undefined)
          );
        },
        get(...params: unknown[]): unknown {
          return withRetry(() =>
            rawDb.get(sql, params.length > 0 ? (params as never) : undefined)
          );
        },
        run(...params: unknown[]): void {
          withRetry(() => {
            rawDb.run(sql, params.length > 0 ? (params as never) : undefined);
          });
        }
      };
    },
    close(): void {
      rawDb.close();
    }
  };

  db.exec(SCHEMA_SQL);

  // Migração não-destrutiva de bancos já existentes
  const cols = db.prepare('PRAGMA table_info(accounts)').all() as { name: string }[];
  const existingCols = new Set(cols.map((c) => c.name));
  for (const [col, def] of ACCOUNT_MIGRATIONS) {
    if (!existingCols.has(col)) {
      db.exec(`ALTER TABLE accounts ADD COLUMN ${col} ${def};`);
    }
  }

  return db;
}

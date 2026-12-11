/* The database: SQLite (WebAssembly) in this worker, stored in the browser's private file system (OPFS) through
   the "SAH pool" storage, which works without special server headers. The page keeps its data in memory and sends
   only what changed; every change set is written as one SQLite transaction, so a save is all or nothing.

   Tables
   - transactions: one row per payment. Searchable columns plus the full record as JSON (data), and when it last
     changed (updated_at).
   - kv: the rest of the saved state (settings, rules, limits, removed imports), one JSON value per key.
   - tombstones: ids of deleted transactions and when, so a later sync can tell "deleted" from "never seen".
   - meta: schema version. */

import { t as sqlite3InitModule } from './vendor/sqlite/sqlite3.mjs';

const DB_FILE = '/money.sqlite3';
const SCHEMA_VERSION = 1;
let sqlite3 = null;
let pool = null;
let db = null;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    date TEXT,
    amount REAL,
    name TEXT,
    merchant_key TEXT,
    cat TEXT,
    data TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS transactions_date ON transactions (date);
  CREATE INDEX IF NOT EXISTS transactions_merchant ON transactions (merchant_key);
  CREATE TABLE IF NOT EXISTS tombstones (id TEXT PRIMARY KEY, deleted_at INTEGER NOT NULL);
`;

function openDb() {
  db = new pool.OpfsSAHPoolDb(DB_FILE);
  db.exec(SCHEMA);
  db.exec({ sql: 'INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)', bind: ['schema', String(SCHEMA_VERSION)] });
}

const txRow = t => [String(t.id), t.date || null, Number.isFinite(t.amount) ? t.amount : null, t.name || null, t.key || null, t.cat || null, JSON.stringify(t)];

// Runs inside a transaction the caller opens. Statements are compiled once per save, not once per row.
function writeRows({ upserts = [], deletes = [], kv = {} }, now = Date.now()) {
  const stmts = [];
  const prep = sql => { const s = db.prepare(sql); stmts.push(s); return s; };
  try {
    if (upserts.length) {
      const up = prep(`INSERT INTO transactions (id, date, amount, name, merchant_key, cat, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET date = excluded.date, amount = excluded.amount, name = excluded.name,
        merchant_key = excluded.merchant_key, cat = excluded.cat, data = excluded.data, updated_at = excluded.updated_at`);
      const revive = prep('DELETE FROM tombstones WHERE id = ?');
      for (const t of upserts) {
        up.bind([...txRow(t), now]).stepReset();
        revive.bind([String(t.id)]).stepReset();
      }
    }
    if (deletes.length) {
      const del = prep('DELETE FROM transactions WHERE id = ?');
      const tomb = prep('INSERT OR REPLACE INTO tombstones (id, deleted_at) VALUES (?, ?)');
      for (const id of deletes) {
        del.bind([String(id)]).stepReset();
        tomb.bind([String(id), now]).stepReset();
      }
    }
    const keys = Object.entries(kv);
    if (keys.length) {
      const put = prep('INSERT OR REPLACE INTO kv (key, value, updated_at) VALUES (?, ?, ?)');
      for (const [key, value] of keys) put.bind([key, JSON.stringify(value), now]).stepReset();
    }
  } finally {
    for (const s of stmts) s.finalize();
  }
}

function loadAll() {
  const kv = {};
  for (const r of db.exec({ sql: 'SELECT key, value FROM kv', rowMode: 'object', returnValue: 'resultRows' })) kv[r.key] = JSON.parse(r.value);
  const transactions = db.exec({ sql: 'SELECT data FROM transactions ORDER BY date, id', rowMode: 'array', returnValue: 'resultRows' }).map(r => JSON.parse(r[0]));
  return { kv, transactions };
}

const ops = {
  async open() {
    if (!('storage' in navigator) || typeof navigator.storage.getDirectory !== 'function') throw Object.assign(new Error('OPFS is not available here'), { code: 'unsupported' });
    sqlite3 = await sqlite3InitModule();
    pool = await sqlite3.installOpfsSAHPoolVfs({ name: 'money-pool' });
    openDb();
    return { version: sqlite3.version.libVersion };
  },
  loadAll,
  isEmpty() {
    return !db.selectValue('SELECT count(*) FROM kv') && !db.selectValue('SELECT count(*) FROM transactions');
  },
  apply(changes) {
    db.transaction(() => writeRows(changes));
    return true;
  },
  // Everything at once, e.g. when restoring a backup or moving data in from the old storage. One transaction, so a
  // failure leaves the old data in place.
  replaceAll({ kv, transactions }) {
    db.transaction(() => {
      db.exec('DELETE FROM transactions; DELETE FROM kv; DELETE FROM tombstones;');
      writeRows({ upserts: transactions, kv });
    });
    return { count: db.selectValue('SELECT count(*) FROM transactions') };
  },
  // Read-only SQL for search, reports and exports. Anything that could change data is refused.
  query({ sql, bind }) {
    if (!/^\s*(select|with)\b/i.test(sql) || /;\s*\S/.test(sql)) throw new Error('Only a single SELECT query is allowed.');
    return db.exec({ sql, bind, rowMode: 'object', returnValue: 'resultRows' });
  },
  exportFile() {
    return pool.exportFile(DB_FILE);
  },
  // Replaces the whole database with a .sqlite file. It is opened and checked on the side first, so a wrong file
  // can never replace your data.
  importFile(bytes) {
    const header = new TextDecoder().decode(bytes.slice(0, 15));
    if (header !== 'SQLite format 3') throw new Error('That file is not a SQLite database.');
    const CHECK_FILE = '/import-check.sqlite3';
    let count = 0;
    try {
      try {
        pool.importDb(CHECK_FILE, bytes);
      } catch (e) {
        throw new Error('That file is not a complete database backup.');
      }
      const check = new pool.OpfsSAHPoolDb(CHECK_FILE);
      try {
        const tables = check.selectValue("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name IN ('transactions', 'kv')");
        if (tables !== 2) throw new Error('That database is not a backup from this app.');
        count = check.selectValue('SELECT count(*) FROM transactions');
      } finally {
        check.close();
      }
    } finally {
      pool.unlink(CHECK_FILE);
    }
    db.close();
    pool.importDb(DB_FILE, bytes);
    openDb();
    return { count };
  }
};

self.onmessage = async event => {
  const { id, op, args } = event.data;
  try {
    const result = await ops[op](args);
    if (result instanceof Uint8Array) self.postMessage({ id, result }, [result.buffer]);
    else self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: { message: err.message || String(err), name: err.name, code: err.code } });
  }
};

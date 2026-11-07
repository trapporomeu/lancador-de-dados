// Banco SQLite do app, rodando dentro do navegador (WebAssembly).
// O arquivo fica salvo no próprio aparelho (OPFS) e funciona sem internet.
import sqlite3InitModule from './lib/sqlite/sqlite3.js';

const DB_FILE = '/dados.sqlite3';
const MAX_ROLLS = 1000; // guarda os últimos 1000 lançamentos

let sqlite3;
let pool;
let db;

// ---------- Esquema ----------
const MIGRATIONS = [
  // versão 1
  `
  CREATE TABLE IF NOT EXISTS settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,              -- JSON
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS faces (
    position INTEGER PRIMARY KEY,          -- 1, 2, 3...
    text     TEXT NOT NULL DEFAULT '',
    emoji    TEXT NOT NULL DEFAULT '',
    img      TEXT NOT NULL DEFAULT ''      -- foto reduzida em data URL (JPEG)
  );

  CREATE TABLE IF NOT EXISTS presets (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    kind       TEXT NOT NULL CHECK (kind IN ('config', 'die')),
    name       TEXT NOT NULL,
    data       TEXT NOT NULL,              -- JSON
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (kind, name)
  );

  CREATE TABLE IF NOT EXISTS rolls (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    rolled_at TEXT NOT NULL DEFAULT (datetime('now')),
    dice      INTEGER NOT NULL,
    mode      TEXT NOT NULL,               -- 'numero' ou 'personalizado'
    results   TEXT NOT NULL,               -- JSON: valores mostrados em cada dado
    total     INTEGER                      -- soma (vazio nos dados personalizados)
  );
  CREATE INDEX IF NOT EXISTS rolls_rolled_at ON rolls (rolled_at);
  `,
];

function migrate() {
  const current = db.selectValue('PRAGMA user_version') || 0;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
}

async function open() {
  sqlite3 = await sqlite3InitModule();
  // "opfs-sahpool" grava num arquivo do próprio navegador e não precisa de cabeçalhos especiais no servidor
  pool = await sqlite3.installOpfsSAHPoolVfs({ name: 'dados-pool', directory: '/dados-db' });
  db = new pool.OpfsSAHPoolDb(DB_FILE);
  db.exec('PRAGMA foreign_keys = ON;');
  migrate();
}

// ---------- Operações ----------
const api = {
  info() {
    return {
      sqlite: sqlite3.version.libVersion,
      file: DB_FILE,
      rolls: db.selectValue('SELECT count(*) FROM rolls'),
      presets: db.selectValue('SELECT count(*) FROM presets'),
    };
  },

  loadState() {
    const settings = {};
    for (const row of db.selectObjects('SELECT key, value FROM settings')) {
      try { settings[row.key] = JSON.parse(row.value); } catch { /* ignora valor quebrado */ }
    }
    const faces = db.selectObjects('SELECT text, emoji, img FROM faces ORDER BY position');
    return { settings, faces, empty: Object.keys(settings).length === 0 };
  },

  saveState(state) {
    db.transaction(() => {
      const put = db.prepare(`
        INSERT INTO settings (key, value) VALUES (?, ?)
        ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
        WHERE settings.value IS NOT excluded.value`);
      try {
        for (const [key, value] of Object.entries(state)) {
          if (key === 'faces') continue;
          put.bind([key, JSON.stringify(value)]).stepReset();
        }
      } finally { put.finalize(); }

      if (Array.isArray(state.faces)) {
        db.exec('DELETE FROM faces');
        const add = db.prepare('INSERT INTO faces (position, text, emoji, img) VALUES (?, ?, ?, ?)');
        try {
          state.faces.forEach((f, i) => add.bind([i + 1, f.text || '', f.emoji || '', f.img || '']).stepReset());
        } finally { add.finalize(); }
      }
    });
    return true;
  },

  listPresets(kind) {
    return db.selectObjects(
      'SELECT id, name, data, updated_at FROM presets WHERE kind = ? ORDER BY updated_at DESC, id DESC', [kind],
    ).map((r) => ({ ...r, data: JSON.parse(r.data) }));
  },

  savePreset({ kind, name, data }) {
    db.exec({
      sql: `INSERT INTO presets (kind, name, data) VALUES (?, ?, ?)
            ON CONFLICT (kind, name) DO UPDATE SET data = excluded.data, updated_at = datetime('now')`,
      bind: [kind, name, JSON.stringify(data)],
    });
    return true;
  },

  deletePreset(id) {
    db.exec({ sql: 'DELETE FROM presets WHERE id = ?', bind: [id] });
    return true;
  },

  addRoll({ dice, mode, results, total }) {
    db.transaction(() => {
      db.exec({
        sql: 'INSERT INTO rolls (dice, mode, results, total) VALUES (?, ?, ?, ?)',
        bind: [dice, mode, JSON.stringify(results), total ?? null],
      });
      db.exec({
        sql: 'DELETE FROM rolls WHERE id <= (SELECT max(id) FROM rolls) - ?',
        bind: [MAX_ROLLS],
      });
    });
    return true;
  },

  listRolls(limit = 50) {
    return db.selectObjects(
      'SELECT id, rolled_at, dice, mode, results, total FROM rolls ORDER BY id DESC LIMIT ?', [limit],
    ).map((r) => ({ ...r, results: JSON.parse(r.results) }));
  },

  // cópia do arquivo .sqlite inteiro
  exportDb() {
    const bytes = sqlite3.capi.sqlite3_js_db_export(db.pointer);
    return bytes;
  },

  // substitui o banco por um arquivo .sqlite enviado pelo usuário
  async importDb(bytes) {
    const header = new TextDecoder().decode(bytes.slice(0, 15));
    if (header !== 'SQLite format 3') throw new Error('Esse arquivo não é um banco SQLite.');
    db.close();
    try {
      await pool.importDb(DB_FILE, bytes);
    } finally {
      db = new pool.OpfsSAHPoolDb(DB_FILE);
      migrate();
    }
    return api.loadState();
  },
};

// ---------- Mensagens com a página ----------
const ready = open().then(
  () => ({ persistent: true }),
  (err) => ({ persistent: false, error: String(err?.message || err) }),
);

self.onmessage = async (e) => {
  const { id, type, args } = e.data;
  const status = await ready;
  if (type === 'init') { self.postMessage({ id, ok: true, result: status }); return; }
  if (!status.persistent) { self.postMessage({ id, ok: false, error: 'Banco indisponível' }); return; }
  try {
    const result = await api[type](args);
    const transfer = result instanceof Uint8Array ? [result.buffer] : [];
    self.postMessage({ id, ok: true, result }, transfer);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
};

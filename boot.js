/* Start-up: open the database first, then load the app.
   The app keeps all its data in memory and reads it synchronously, so the saved data has to be ready before any app
   script runs. This file opens SQLite in a worker (db-worker.mjs), moves data over from the old localStorage
   storage the first time, hands the saved data to app.js through window.__bootData, and then loads the app's
   scripts in order. Where SQLite can't run (opened from a file, an old browser), the app falls back to localStorage
   exactly as before. */

(function () {
  const APP_SCRIPTS = ['capsule.js', 'tabs.js', 'import.js', 'app.js', 'metrics.js', 'split.js', 'transactions.js', 'recurring.js',
    'personal.js', 'allocation.js', 'limits.js', 'checkin.js', 'engine.js', 'feed.js', 'whatif.js', 'now.js', 'forecast.js',
    'discover.js', 'accounts.js', 'embed.js', 'bills.js', 'sorting.js', 'grouping.js', 'safe.js', 'rules.js', 'triggers.js', 'ml.js',
    'classify.js', 'sheet.js', 'import-ui.js', 'backup.js', 'learn.js', 'taste.js', 'weekly.js', 'nudges.js', 'health.js', 'live.js',
    'evolve.js', 'pipeline.js', 'main.js', 'pwa.js'];
  const LEGACY_KEY = 'budget-app-v2';
  const LEGACY_BACKUP_KEY = 'budget-app-v2-before-sqlite';
  const KV_KEYS = ['settings', 'merchantRules', 'limits', 'removedImportIds'];
  // Set once your data lives in the database. From then on the old localStorage copy is out of date and must never be
  // shown instead.
  const DB_IN_USE_KEY = 'money-db-in-use';
  const OPEN_TIMEOUT_MS = 10000;
  const OPEN_RETRY_DELAYS_MS = [0, 300, 700, 1500, 2500, 3500];

  /* ---------- Talking to the database worker ---------- */

  function connect() {
    const worker = new Worker('db-worker.mjs', { type: 'module' });
    const waiting = new Map();
    let next = 0;
    const call = (op, args, transfer) => new Promise((resolve, reject) => {
      const id = ++next;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ id, op, args }, transfer || []);
    });
    worker.onmessage = event => {
      const { id, result, error } = event.data;
      const w = waiting.get(id);
      if (!w) return;
      waiting.delete(id);
      if (error) w.reject(Object.assign(new Error(error.message), error));
      else w.resolve(result);
    };
    worker.onerror = event => {
      for (const w of waiting.values()) w.reject(new Error(event.message || 'The database worker failed to start.'));
      waiting.clear();
    };
    return {
      call,
      apply: changes => call('apply', changes),
      replaceAll: data => call('replaceAll', data),
      // Read-only SQL over your data, e.g. moneyDb.query('SELECT cat, sum(amount) FROM transactions GROUP BY cat').
      query: (sql, bind) => call('query', { sql, bind }),
      exportFile: () => call('exportFile'),
      importFile: bytes => call('importFile', bytes, [bytes.buffer]),
      terminate: () => worker.terminate()
    };
  }

  const withTimeout = (promise, ms) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('The database took too long to open.')), ms))]);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  // Right after a reload the previous page's worker can still hold the database file for a moment, so a failed open
  // is tried again with a fresh worker before giving up.
  async function openWithRetry() {
    let lastError = null;
    for (const delay of OPEN_RETRY_DELAYS_MS) {
      if (delay) await wait(delay);
      const db = connect();
      try {
        await withTimeout(db.call('open'), OPEN_TIMEOUT_MS);
        return db;
      } catch (err) {
        db.terminate();
        lastError = err;
        if (err && err.code === 'unsupported') break;
      }
    }
    throw lastError;
  }

  // One tab at a time owns the database file. A second tab waits rather than writing over the first.
  function holdLock() {
    if (!navigator.locks) return Promise.resolve(true);
    return new Promise(resolve => {
      navigator.locks.request('money-db', { ifAvailable: true }, lock => {
        resolve(!!lock);
        return lock ? new Promise(() => {}) : null;
      });
    });
  }

  function showBusy(title, text) {
    const box = document.createElement('div');
    box.className = 'boot-busy';
    box.setAttribute('role', 'alert');
    const strong = document.createElement('strong');
    strong.textContent = title;
    const span = document.createElement('span');
    span.textContent = text;
    box.append(strong, span);
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.className = 'btn btn-primary';
    reload.textContent = 'Reload';
    reload.addEventListener('click', () => location.reload());
    box.append(reload);
    document.body.append(box);
  }

  /* ---------- The first time: move data over from localStorage ---------- */

  async function migrate(db) {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(LEGACY_KEY)); } catch (e) { /* nothing usable */ }
    if (!saved || !saved.settings) return;
    const kv = {};
    for (const k of KV_KEYS) if (saved[k] !== undefined) kv[k] = saved[k];
    // Very old versions kept items inside periods; app.js flattens those, so they travel as they are.
    if (saved.periods) kv.periods = saved.periods;
    const transactions = (Array.isArray(saved.transactions) ? saved.transactions : []).map((t, i) => (t && t.id ? t : { ...t, id: `legacy-${i}-${Date.now().toString(36)}` }));
    const { count } = await db.replaceAll({ kv, transactions });
    if (count !== transactions.length) throw new Error(`Moved ${count} of ${transactions.length} transactions; keeping the old storage.`);
    // The old copy stays under another name as a safety net, and is no longer written to.
    try { localStorage.setItem(LEGACY_BACKUP_KEY, localStorage.getItem(LEGACY_KEY)); } catch (e) { /* storage full: the database has it */ }
    localStorage.removeItem(LEGACY_KEY);
  }

  async function openDatabase() {
    if (location.protocol === 'file:' || typeof Worker === 'undefined') return null;
    if (!(await holdLock())) return 'busy';
    const db = await openWithRetry();
    performance.mark('db-open');
    if (await db.call('isEmpty')) await migrate(db);
    const { kv, transactions } = await db.call('loadAll');
    performance.mark('db-loaded');
    if (kv.settings) window.__bootData = { ...kv, transactions };
    try { localStorage.setItem(DB_IN_USE_KEY, '1'); } catch (e) { /* storage unavailable */ }
    // Ask the browser to keep this storage even when space runs low.
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    return db;
  }

  function loadApp() {
    for (const src of APP_SCRIPTS) {
      const s = document.createElement('script');
      s.src = src;
      s.async = false;
      document.body.append(s);
    }
  }

  openDatabase().then(db => {
    if (db === 'busy') {
      showBusy('Patterns is open in another tab or window.', 'Your data can only be open in one place at a time, so nothing gets overwritten. Close the other one, then tap Reload.');
      return;
    }
    window.moneyDb = db;
    loadApp();
  }, err => {
    // Once the data has moved to the database, an old copy would show missing transactions and its changes would
    // be lost on the next visit, so it's better to ask for a reload.
    let inUse = false;
    try { inUse = localStorage.getItem(DB_IN_USE_KEY) === '1'; } catch (e) { /* storage unavailable */ }
    if (inUse) {
      console.error('The database could not be opened.', err);
      showBusy('Your data couldn\'t be opened just now.', 'Nothing is lost. Close other Patterns tabs or windows if any are open, then tap Reload.');
      return;
    }
    console.warn('SQLite storage unavailable, using localStorage instead.', err);
    window.moneyDb = null;
    window.__bootData = undefined;
    // If the data had already moved to the database, bring the saved copy back so this visit isn't empty.
    try {
      if (!localStorage.getItem(LEGACY_KEY) && localStorage.getItem(LEGACY_BACKUP_KEY)) localStorage.setItem(LEGACY_KEY, localStorage.getItem(LEGACY_BACKUP_KEY));
    } catch (e) { /* storage unavailable */ }
    loadApp();
  });
})();

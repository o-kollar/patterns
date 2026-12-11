/* Bank CSV import screen: choose a file, check the summary, import every transaction. */

const importState = { rows: null, plan: [], enrich: [], resort: [], origin: 'app' };
let lastImport = null;

// origin is where Cancel returns to: the dashboard, or the Transactions tab in settings.
function openImport(origin) {
  importState.origin = origin || 'app';
  resetImport();
  showView('import');
}

function resetImport() {
  importState.rows = null;
  importState.plan = [];
  importState.enrich = [];
  importState.resort = [];
  importState.check = null;
  importState.fileName = '';
  $('import-file-name').textContent = '';
  $('import-details').hidden = true;
  $('import-submit').disabled = true;
  $('import-submit').textContent = 'Import';
  $('import-error').hidden = true;
}

function showImportError(message) {
  $('import-error').textContent = message;
  $('import-error').hidden = !message;
}

function fillColumnSelect(select, headers, selected, noneLabel) {
  select.replaceChildren();
  select.append(new Option(noneLabel || 'Choose a column…', '-1'));
  headers.forEach((name, i) => select.append(new Option(name.trim() || `Column ${i + 1}`, String(i))));
  select.value = String(selected);
}

function knownImportIds() {
  const ids = new Set(state.removedImportIds);
  for (const item of state.transactions) if (item.importId) ids.add(item.importId);
  return ids;
}

// Your own answers win; then savings the name gives away; everything else is a need only if it can't be cut.
function importCategory(group, tx) {
  // Accounts you told the app are yours: the same answer for every upload.
  const own = (state.settings.ownAccounts || {})[tx.iban];
  if (tx.iban && own === 'savings') return 'savings';
  if (tx.iban && own === 'moved') return 'ignore';
  const learned = state.merchantRules[group.key];
  if (tx.credit) {
    if (['income', 'ignore', 'needs', 'wants', 'savings'].includes(learned)) return learned;
    return group.suggested === 'savings' ? 'savings' : 'income';
  }
  if (['needs', 'wants', 'savings', 'ignore'].includes(learned)) return learned;
  if (group.suggested === 'savings') return 'savings';
  return spendBucket(group.key, group.label).cat;
}

const MATCHED_BUCKETS = ['needs', 'wants', 'savings', 'none'];

// Words that say nothing about who was paid.
const DUPE_STOP = new Set(['payment', 'platba', 'card', 'transfer', 'purchase', 'tatra', 'banka', 'bank', 'the', 'and', 'from', 'with', 'for', 'unknown', 'incoming']);
const dupeWords = s => new Set(String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z]+/).filter(w => w.length >= 3 && !DUPE_STOP.has(w)));

// New rows that are payments already stored under different wording. Each stored payment can match only once,
// and stored payments this file already matches exactly are left alone, so two real coffees on one day both stay.
function looseDuplicates(fresh, cats, fileIds) {
  const pool = state.transactions.filter(t => t.date && !(t.importId && fileIds.has(t.importId)));
  const used = new Set();
  const dupes = new Set();
  for (const tx of fresh) {
    const { group } = cats.get(tx);
    const words = dupeWords(`${group.label} ${tx.merchant} ${tx.haystack}`);
    const match = pool.find(t => !used.has(t)
      && Math.abs(Math.abs(t.amount) - tx.amount) < 0.005
      && !!isCredit(t) === !!tx.credit
      && Math.abs(parseISO(t.date) - parseISO(tx.date)) <= DAY_MS
      && (t.key === group.key || (tx.iban && accountIban(t.key) === tx.iban) || [...dupeWords(`${t.name} ${t.key || ''}`)].some(w => words.has(w))));
    if (match) { used.add(match); dupes.add(tx); }
  }
  return dupes;
}

// Decides the bucket of every transaction in the file. A refund reduces the bucket of the payment it reverses when
// that payment is known, and is left out otherwise, because it is not income.
function categorizeFile(transactions, existingById) {
  const cats = new Map();
  const pool = [];
  const knownIds = new Set(transactions.map(t => t.importId));

  for (const group of csvImport.groupMerchants(transactions)) {
    for (const tx of group.transactions) {
      const existing = existingById.get(tx.importId);
      const auto = importCategory(group, tx);
      cats.set(tx, { cat: auto, group });
      const cat = existing ? existing.cat : auto;
      if (!tx.credit && MATCHED_BUCKETS.includes(cat)) pool.push({ key: tx.groupKey, amount: tx.amount, cat, used: false });
    }
  }
  for (const item of state.transactions) {
    if (!isCredit(item) && item.key && MATCHED_BUCKETS.includes(item.cat) && !knownIds.has(item.importId)) {
      pool.push({ key: item.key, amount: item.amount, cat: item.cat, used: false });
    }
  }

  for (const [tx, entry] of cats) {
    const existing = existingById.get(tx.importId);
    if (!tx.refund || (existing && existing.cat !== 'income')) continue;
    const match = tx.refundKey && pool.find(p => !p.used && p.key === tx.refundKey && Math.abs(p.amount - tx.amount) < 0.005);
    if (match) match.used = true;
    entry.cat = match ? match.cat : 'ignore';
  }
  return cats;
}

function analyseImport() {
  const rows = importState.rows;
  const detected = csvImport.detectColumns(rows[0], rows);
  const map = {
    ...detected,
    date: Number($('import-col-date').value),
    amount: Number($('import-col-amount').value),
    type: Number($('import-col-type').value)
  };
  // Picking one amount column by hand replaces separate money-in and money-out columns.
  if (map.amount >= 0) { map.in = -1; map.out = -1; }

  showImportError('');
  importState.plan = [];
  importState.enrich = [];
  importState.resort = [];
  $('import-notes').replaceChildren();
  $('import-totals').replaceChildren();

  if (map.date < 0 || (map.amount < 0 && map.in < 0 && map.out < 0)) {
    $('import-summary').textContent = 'Choose the date and amount columns to continue.';
    updateImportSubmit();
    return;
  }

  const { transactions, invalid, currencies } = csvImport.buildTransactions(rows, map);
  importState.check = { invalid, currencies: currencies.size, format: importFormat(rows[0]) };
  const known = knownImportIds();
  const fresh = transactions.filter(t => !known.has(t.importId));
  const duplicates = transactions.length - fresh.length;

  // Earlier imports did not keep the purchase date and time of card payments; fill them in from this file.
  const existingById = new Map(state.transactions.filter(t => t.importId).map(t => [t.importId, t]));
  for (const tx of transactions) {
    const existing = existingById.get(tx.importId);
    if (existing && tx.time && !existing.time) importState.enrich.push({ item: existing, tx });
  }

  const cats = categorizeFile(transactions, existingById);
  // The same payment can come back worded differently (a bank changes its export, or another bank's file
  // overlaps). It counts as a duplicate when day, amount, direction and merchant agree.
  const looseDupes = looseDuplicates(fresh, cats, new Set(transactions.map(t => t.importId)));
  for (const tx of fresh) {
    if (looseDupes.has(tx)) continue;
    const { cat, group } = cats.get(tx);
    importState.plan.push({ tx, group, cat });
  }

  // Transactions sorted automatically by an earlier version are corrected; anything you sorted yourself stays.
  for (const tx of transactions) {
    const existing = existingById.get(tx.importId);
    if (!existing || (existing.cat !== 'income' && existing.cat !== 'none')) continue;
    const { cat } = cats.get(tx);
    const dateMoved = tx.date !== existing.date && tx.refund;
    if ((cat !== existing.cat && cat !== 'none' && !(existing.cat === 'income' && !tx.credit)) || dateMoved) {
      importState.resort.push({ item: existing, tx, cat: cat === 'none' ? existing.cat : cat });
    }
  }

  const counts = { needs: 0, wants: 0, savings: 0, income: 0, ignored: 0 };
  let incomeTotal = 0;
  for (const { tx, cat } of importState.plan) {
    if (tx.credit && cat === 'income') { counts.income++; incomeTotal += tx.amount; }
    else if (cat === 'ignore') counts.ignored++;
    else if (counts[cat] !== undefined) counts[cat]++;
  }

  const dates = fresh.map(t => t.date).sort();
  $('import-summary').textContent = transactions.length
    ? `File contains ${transactions.length} transactions from ${parseISO(transactions.map(t => t.date).sort()[0]).toLocaleDateString()} to ${parseISO(transactions.map(t => t.date).sort().slice(-1)[0]).toLocaleDateString()}.`
    : 'No transactions found in this file.';

  $('import-totals').replaceChildren(
    stat('New', String(importState.plan.length)),
    stat('Needs', String(counts.needs)),
    stat('Wants', String(counts.wants))
  );

  const notes = [];
  if (importState.plan.length) notes.push(`${counts.needs} to Needs (rent, bills, loans and other fixed costs), ${counts.wants} to Wants${counts.savings ? `, ${counts.savings} to Savings` : ''}. Anything unclear comes up as a question in your feed.`);
  if (counts.income) notes.push(`${counts.income} incoming ${counts.income === 1 ? 'payment' : 'payments'} (${money(incomeTotal)}) imported as income. Your income is calculated from these.`);
  if (counts.ignored) notes.push(`${counts.ignored} ${counts.ignored === 1 ? 'payment' : 'payments'} left out of your totals: refunds of payments that are not in this file.`);
  if (duplicates) notes.push(`${duplicates} already imported earlier ${duplicates === 1 ? 'is' : 'are'} skipped.`);
  if (looseDupes.size) notes.push(`${looseDupes.size} ${looseDupes.size === 1 ? 'looks' : 'look'} like ${looseDupes.size === 1 ? 'a payment' : 'payments'} you already have (same day, amount and merchant, only worded differently) and ${looseDupes.size === 1 ? 'is' : 'are'} skipped too.`);
  if (importState.enrich.length) notes.push(`${importState.enrich.length} already imported card ${importState.enrich.length === 1 ? 'payment gets' : 'payments get'} their purchase date and time added, which powers the spending patterns.`);
  if (importState.resort.length) notes.push(`${importState.resort.length} earlier ${importState.resort.length === 1 ? 'transaction is' : 'transactions are'} sorted again: refunds and money back from savings no longer count as income, and ATM withdrawals are recognised.`);
  if (invalid) notes.push(`${invalid} rows could not be read and are skipped.`);
  if (currencies.size > 1) notes.push(`Several currencies found (${[...currencies].join(', ')}). Amounts are imported as shown.`);
  if (fresh.length && dates.length) notes.push(`Each transaction goes into the period its date falls in.`);
  $('import-notes').replaceChildren(...notes.map(text => el('li', '', text)));
  updateImportSubmit();
}

function updateImportSubmit() {
  const count = importState.plan.length;
  const updates = importState.enrich.length + (importState.resort || []).length;
  const submit = $('import-submit');
  submit.disabled = count === 0 && updates === 0;
  submit.textContent = count > 0 ? `Import ${count} ${count === 1 ? 'transaction' : 'transactions'}`
    : updates > 0 ? `Update ${updates} ${updates === 1 ? 'transaction' : 'transactions'}`
      : 'Nothing to import';
}

async function loadImportFile(file) {
  resetImport();
  if (!file) return;
  $('import-file-name').textContent = file.name;
  importState.fileName = file.name;
  try {
    const rows = csvImport.parse(csvImport.decode(await file.arrayBuffer()));
    if (rows.length < 2) throw new Error('empty');
    const map = csvImport.detectColumns(rows[0], rows);
    importState.rows = rows;
    fillColumnSelect($('import-col-date'), rows[0], map.date);
    fillColumnSelect($('import-col-amount'), rows[0], map.amount, map.in >= 0 || map.out >= 0 ? `Money in and out: ${[rows[0][map.in], rows[0][map.out]].filter(Boolean).join(' / ')}` : null);
    fillColumnSelect($('import-col-type'), rows[0], map.type, 'None (use + / − sign)');
    $('import-details').hidden = false;
    analyseImport();
  } catch (e) {
    $('import-file-name').textContent = '';
    showImportError('That file could not be read as a CSV with a header row and transactions.');
  }
}

function runImport(quick) {
  quick = quick === true;
  const ids = new Set();

  for (const { item, tx } of importState.enrich) {
    item.time = tx.time;
    item.spentOn = tx.spentOn;
  }

  for (const { item, tx, cat } of importState.resort) {
    item.date = tx.date;
    if (tx.credit) item.credit = true;
    setCategory(item, cat);
  }

  for (const { tx, group, cat } of importState.plan) {
    const names = state.settings.names || {};
    // Places you confirmed are the same keep arriving under one name.
    const key = typeof mergedKey === 'function' ? mergedKey(group.key) : group.key;
    const item = { id: makeId(), name: names[key] || names[group.key] || group.label, amount: tx.amount, date: tx.date, importId: tx.importId, key, importedAt: toISO(today()) };
    if (tx.credit) item.credit = true;
    setCategory(item, cat);
    if (tx.time) { item.time = tx.time; item.spentOn = tx.spentOn; }
    state.transactions.push(item);
    ids.add(item.id);
  }

  const review = importState.plan.filter(p => p.cat === 'none').length;
  lastImport = ids.size ? { ids } : null;
  const updated = importState.enrich.length + importState.resort.length;
  state.settings.lastImportAt = toISO(today());
  // The file's columns, so the next file from the same bank can go straight in.
  if (importState.check) state.settings.importFormat = importState.check.format;
  save();
  openApp();
  const from = quick && importState.fileName ? ` from ${importState.fileName}` : '';
  showToast(ids.size
    ? `Imported ${ids.size} ${ids.size === 1 ? 'transaction' : 'transactions'}${from}${review ? `. ${review} to review.` : '.'}`
    : `Updated ${updated} ${updated === 1 ? 'transaction' : 'transactions'}.`, ids.size ? { label: 'Undo', run: undoLastImport } : null);
}

function updateUndoCard() {
  const card = $('import-undo');
  const active = lastImport && state.transactions.some(t => lastImport.ids.has(t.id));
  card.hidden = !active;
  if (active) $('import-undo-text').textContent = `Imported ${lastImport.ids.size} transactions.`;
}

$('open-import').addEventListener('click', () => openImport('settings'));
$('empty-import-btn').addEventListener('click', () => openImport('app'));
$('import-cancel').addEventListener('click', () => {
  if (importState.origin === 'settings') openSettingsTransactions();
  else showView('app');
});
$('import-choose').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', event => {
  const file = event.target.files[0];
  event.target.value = '';
  loadImportFile(file);
});
for (const id of ['import-col-date', 'import-col-amount', 'import-col-type']) $(id).addEventListener('change', analyseImport);
$('import-submit').addEventListener('click', () => runImport());

function undoLastImport() {
  if (!lastImport) return;
  const removed = state.transactions.filter(t => lastImport.ids.has(t.id)).length;
  state.transactions = state.transactions.filter(t => !lastImport.ids.has(t.id));
  lastImport = null;
  save();
  render();
  showToast(`Removed ${removed} imported transactions`);
}
$('import-undo-btn').addEventListener('click', undoLastImport);

/* ---------- Quick import: a file from anywhere, straight in when nothing needs a look ---------- */

// The header row, normalised: the same bank exports the same columns every time.
const importFormat = header => header.map(h => String(h).trim().toLowerCase()).join('|');

// Straight in when the file looks like the last one you imported and nothing in it needs a decision.
function cleanImport() {
  const c = importState.check;
  return !!c && !!state.settings.importFormat && c.format === state.settings.importFormat
    && c.invalid === 0 && c.currencies <= 1 && !importState.resort.length
    && importState.plan.length + importState.enrich.length > 0;
}

async function importFile(file, origin) {
  if (!file) return;
  if (!state.settings.setupDone) { showToast('Finish the setup first, then add the file again.'); return; }
  importState.origin = origin || 'app';
  await loadImportFile(file);
  if (cleanImport()) { runImport(true); return; }
  const c = importState.check;
  if (c && c.invalid === 0 && !importState.plan.length && !importState.enrich.length && !importState.resort.length) {
    resetImport();
    showToast(`Nothing new in ${file.name}. You're up to date.`);
    return;
  }
  showView('import');
}

// One tap from the dashboard: pick the file and it goes in, or opens the import screen if it needs a look.
const quickPicker = Object.assign(document.createElement('input'), { type: 'file', accept: '.csv,text/csv,text/plain', hidden: true });
document.body.append(quickPicker);
quickPicker.addEventListener('change', () => {
  const file = quickPicker.files[0];
  quickPicker.value = '';
  importFile(file, 'app');
});
function pickAndImport() {
  if (!state.transactions.length) { openImport('app'); return; }
  quickPicker.click();
}

// Drop a CSV anywhere on the app.
let dragDepth = 0;
const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
document.addEventListener('dragenter', e => {
  if (!hasFiles(e) || !state.settings.setupDone) return;
  dragDepth++;
  document.body.classList.add('dropping');
});
document.addEventListener('dragover', e => { if (hasFiles(e) && state.settings.setupDone) e.preventDefault(); });
document.addEventListener('dragleave', e => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) document.body.classList.remove('dropping');
});
document.addEventListener('drop', e => {
  if (!hasFiles(e) || !state.settings.setupDone) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dropping');
  const file = e.dataTransfer.files[0];
  if (file) importFile(file, $('setup').hidden ? 'app' : 'settings');
});

// Shared from another app (phone share sheet) or opened with the installed app (desktop): it arrives at start-up.
async function takeSharedFile() {
  if (!new URLSearchParams(location.search).has('shared') || !('caches' in window)) return;
  history.replaceState(null, '', location.pathname);
  const cache = await caches.open('money-shared');
  const res = await cache.match('shared-file');
  if (!res) return;
  await cache.delete('shared-file');
  const name = decodeURIComponent(res.headers.get('x-file-name') || 'shared.csv');
  importFile(new File([await res.blob()], name, { type: 'text/csv' }), 'app');
}
safely('shared file', () => takeSharedFile().catch(err => console.error('Patterns: shared file skipped.', err)));
if ('launchQueue' in window) {
  window.launchQueue.setConsumer(async params => {
    if (params.files && params.files.length) importFile(await params.files[0].getFile(), 'app');
  });
}

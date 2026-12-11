const STORAGE_KEY = 'budget-app-v2';
const THEME_KEY = 'budget_theme';
const DEFAULT_SPLIT = { needs: 50, wants: 30, savings: 20 };
const CATEGORIES = [
  { id: 'needs', label: 'Needs', verb: 'spent', color: 'var(--cat-needs)' },
  { id: 'wants', label: 'Wants', verb: 'spent', color: 'var(--cat-wants)' },
  { id: 'savings', label: 'Savings', verb: 'saved', color: 'var(--cat-savings)' }
];
const FREQUENCY_DAYS = { weekly: 7, biweekly: 14, every4weeks: 28 };

const $ = id => document.getElementById(id);

// One detector or section that trips over unusual data is skipped and logged, so the rest of the screen still works.
const skippedParts = [];
function safely(label, run, fallback = null) {
  try {
    return run();
  } catch (err) {
    console.error(`Patterns: ${label} was skipped.`, err);
    if (!skippedParts.includes(label)) skippedParts.push(label);
    return fallback;
  }
}

/* ---------- Dates ---------- */

const pad = n => String(n).padStart(2, '0');
const toISO = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseISO = s => new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const today = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); };
// The last day the imported bank file covers. With weekly uploads the days after it are unknown, not empty.
function dataAsOf() {
  let latest = '';
  for (const t of state.transactions) if (t.date && t.date > latest) latest = t.date;
  if (!latest) return null;
  const date = parseISO(latest);
  return date > today() ? today() : date;
}

/* ---------- State ---------- */

// Transaction categories: needs, wants, savings (counted in the budget), income (money in),
// ignore (kept but not counted) and none (imported, still to review).
function defaultState() {
  return {
    settings: {
      setupDone: false,
      period: 'monthly',
      frequency: 'monthly',
      startDate: toISO(today()),
      paydayDay: 25,
      paydayDay2: 10,
      currency: '€',
      savingsBalance: null,
      expectedIncome: null,
      savingsBalanceDate: null,
      smallLimit: 10,
      lastImportAt: null,
      lastBackupAt: null,
      widgets: null,
      split: { ...DEFAULT_SPLIT }
    },
    transactions: [],
    merchantRules: {},
    limits: [],
    removedImportIds: []
  };
}

// The saved data comes from the SQLite database when boot.js opened one, otherwise from localStorage.
// Older formats are converted here; when that happens the result is written back once, after start-up.
let loadNeedsResave = false;
function load() {
  const base = defaultState();
  try {
    const saved = window.__bootData || JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && saved.settings && (saved.transactions || saved.periods)) {
      const { income, incomeSource, ...settings } = saved.settings;
      const state = {
        settings: { ...base.settings, ...settings, split: { ...base.settings.split, ...saved.settings.split } },
        transactions: Array.isArray(saved.transactions) ? saved.transactions : [],
        merchantRules: saved.merchantRules && typeof saved.merchantRules === 'object' ? saved.merchantRules : {},
        limits: Array.isArray(saved.limits) ? saved.limits.filter(l => l && l.id && l.scope && l.amount > 0) : [],
        removedImportIds: Array.isArray(saved.removedImportIds) ? saved.removedImportIds : []
      };
      // Older versions stored items inside periods; flatten them into one dated list.
      for (const [key, period] of Object.entries(saved.periods || {})) {
        for (const item of period.items || []) state.transactions.push({ ...item, date: item.date || key });
      }
      if (saved.periods) loadNeedsResave = true;
      // Every transaction needs an id: the database stores one row per id.
      state.transactions.forEach((t, i) => { if (!t.id) { t.id = `old-${i}-${(t.date || '').replace(/-/g, '')}`; loadNeedsResave = true; } });
      // Older versions started a month on any day and a semi-monthly payday 15 days after the first.
      const old = parseISO(state.settings.startDate);
      if (settings.paydayDay === undefined) state.settings.paydayDay = old.getDate();
      if (settings.paydayDay2 === undefined) state.settings.paydayDay2 = Math.min(31, old.getDate() + 15 > 31 ? old.getDate() - 15 : old.getDate() + 15);
      return state;
    }
  } catch (e) { /* fall through to defaults */ }
  return base;
}

const state = load();
let viewIndex = 0;

/* ---------- Saving ----------
   With the database, a save sends only what changed since the last one: transactions added, edited or deleted, and
   the other parts of the state that differ. The worker writes them as one SQLite transaction. Without it (opened
   from a file, an old browser), the whole state goes to localStorage as before. */

const KV_KEYS = ['settings', 'merchantRules', 'limits', 'removedImportIds'];
let persisted = null;

function snapshotPersisted() {
  persisted = {
    tx: new Map(state.transactions.map(t => [String(t.id), JSON.stringify(t)])),
    kv: new Map(KV_KEYS.map(k => [k, JSON.stringify(state[k])]))
  };
}

function saveToDatabase() {
  if (!persisted) {
    // A failed write left the database behind: send everything once.
    const data = { kv: Object.fromEntries(KV_KEYS.map(k => [k, state[k]])), transactions: state.transactions };
    snapshotPersisted();
    return window.moneyDb.replaceAll(data);
  }
  const upserts = [];
  const seen = new Set();
  const tx = new Map();
  for (const t of state.transactions) {
    const id = String(t.id);
    const json = JSON.stringify(t);
    seen.add(id);
    tx.set(id, json);
    if (persisted.tx.get(id) !== json) upserts.push(t);
  }
  const deletes = [...persisted.tx.keys()].filter(id => !seen.has(id));
  const kv = {};
  const kvNow = new Map();
  for (const k of KV_KEYS) {
    const json = JSON.stringify(state[k]);
    kvNow.set(k, json);
    if (persisted.kv.get(k) !== json) kv[k] = state[k];
  }
  persisted = { tx, kv: kvNow };
  if (!upserts.length && !deletes.length && !Object.keys(kv).length) return Promise.resolve();
  return window.moneyDb.apply({ upserts, deletes, kv });
}

function save() {
  clearPeriodCache();
  if (!window.moneyDb) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return;
  }
  saveToDatabase().catch(err => {
    console.error('Saving to the database failed.', err);
    persisted = null;
    if (typeof showToast === 'function') showToast('Couldn\'t save your last change. It will be retried with the next one.');
  });
}

if (window.moneyDb) snapshotPersisted();

// Called by main.js once every script is loaded: writes back data that load() converted from an older format.
function flushLoadChanges() {
  if (!loadNeedsResave) return;
  loadNeedsResave = false;
  persisted = null;
  save();
}

// Some small things (what you looked at, learned weights) change in memory and ride along with the next save. Going
// to the background or closing the app saves them too, so nothing is lost. With the database only what changed is sent.
const flushOnHide = () => { if (document.visibilityState === 'hidden' && typeof clearPeriodCache === 'function') save(); };
document.addEventListener('visibilitychange', flushOnHide);
window.addEventListener('pagehide', () => { if (typeof clearPeriodCache === 'function') save(); });

let idCounter = 0;
const makeId = () => `${Date.now().toString(36)}-${(idCounter++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

// Money coming in that belongs to a spending bucket (a refund) or to savings (a withdrawal) is stored as a
// negative amount, so every total simply nets it against what went out.
const REVERSAL_CATS = ['needs', 'wants', 'savings', 'none'];

function setCategory(item, cat) {
  if (item.cat === 'income') item.credit = true;
  item.cat = cat;
  item.amount = (item.credit && REVERSAL_CATS.includes(cat) ? -1 : 1) * Math.abs(item.amount);
}

const allItems = () => state.transactions;

/* ---------- Budget periods ---------- */

// Whether periods are whole months (a calendar month, or from one payday to the next once a month).
const isMonthly = () => state.settings.period === 'monthly' || state.settings.frequency === 'monthly';

const dayInMonth = (year, month, day) => {
  const last = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(Math.max(1, day), last));
};

// Start date of the k-th period relative to the configured start date (k can be negative).
// Monthly periods are calendar months. Paydays on the 29th to 31st fall on the last day of shorter months.
function periodStart(k) {
  const { period, frequency, startDate, paydayDay, paydayDay2 } = state.settings;
  const anchor = parseISO(startDate);
  const year = anchor.getFullYear();
  const month = anchor.getMonth();
  if (period === 'monthly') return new Date(year, month + k, 1);
  if (frequency === 'monthly') return dayInMonth(year, month + k, paydayDay);
  if (frequency === 'semimonthly') {
    const [first, second] = [paydayDay, paydayDay2].sort((a, b) => a - b);
    const half = ((k % 2) + 2) % 2;
    return dayInMonth(year, month + Math.floor(k / 2), half === 0 ? first : second);
  }
  return addDays(anchor, k * FREQUENCY_DAYS[frequency]);
}

function periodEnd(k) {
  return addDays(periodStart(k + 1), -1);
}

// Period boundaries and the items in each period are asked for thousands of times per render, so they are
// remembered until the schedule or the transaction list changes (or save()/render() clears them).
const periodCache = { sig: '', list: null, len: -1, starts: new Map(), found: new Map(), items: new Map(), days: new Map(), derived: new Map() };

// Results that depend on the transactions (such as the regular payments), remembered until they change.
function derivedOnce(name, compute) {
  const cache = checkPeriodCache();
  if (!cache.derived.has(name)) cache.derived.set(name, compute());
  return cache.derived.get(name);
}

function clearPeriodCache() {
  periodCache.sig = '';
  periodCache.list = null;
  periodCache.starts.clear();
  periodCache.found.clear();
  periodCache.items.clear();
  periodCache.days.clear();
  periodCache.derived.clear();
}

function checkPeriodCache() {
  const { period, frequency, startDate, paydayDay, paydayDay2 } = state.settings;
  const sig = `${period}|${frequency}|${startDate}|${paydayDay}|${paydayDay2}`;
  if (sig !== periodCache.sig) {
    clearPeriodCache();
    periodCache.sig = sig;
  }
  if (periodCache.list !== state.transactions || periodCache.len !== state.transactions.length) {
    periodCache.items.clear();
    periodCache.derived.clear();
    periodCache.list = state.transactions;
    periodCache.len = state.transactions.length;
  }
  return periodCache;
}

function periodStartKey(k) {
  const cache = checkPeriodCache();
  let key = cache.starts.get(k);
  if (key === undefined) {
    key = toISO(periodStart(k));
    cache.starts.set(k, key);
  }
  return key;
}

function findPeriodIndex(date) {
  const cache = checkPeriodCache();
  const stamp = date.getTime();
  if (Number.isNaN(stamp)) return 0;
  let k = cache.found.get(stamp);
  if (k !== undefined) return k;
  // Compare as ISO text so the search never builds Date objects.
  const key = toISO(date);
  k = 0;
  while (periodStartKey(k) > key) k--;
  while (periodStartKey(k + 1) <= key) k++;
  cache.found.set(stamp, k);
  return k;
}

// A period is computed from transaction dates, so changing the budget schedule never loses data.
// The returned list is shared: filter or copy it before sorting.
function itemsInPeriod(index) {
  const cache = checkPeriodCache();
  let items = cache.items.get(index);
  if (!items) {
    const startKey = periodStartKey(index);
    const endKey = toISO(addDays(parseISO(periodStartKey(index + 1)), -1));
    items = state.transactions.filter(t => t.date >= startKey && t.date <= endKey);
    cache.items.set(index, items);
  }
  return items;
}

function periodData() {
  return { key: toISO(periodStart(viewIndex)), items: itemsInPeriod(viewIndex) };
}

const sumOf = items => items.reduce((total, item) => total + item.amount, 0);
const receivedAt = index => sumOf(itemsInPeriod(index).filter(i => i.cat === 'income'));

const ESTIMATE_PERIODS = 3;

// Income comes from the imported incoming payments. A finished period uses what actually arrived. The current
// and future periods use the larger of what has arrived and the average of the previous periods that had income,
// so the plan is not near zero before the salary lands.
function periodIncomeAt(index) {
  const received = receivedAt(index);
  const earlier = [];
  for (let k = index - 1; k >= index - ESTIMATE_PERIODS; k--) {
    const amount = receivedAt(k);
    if (amount > 0) earlier.push(amount);
  }
  const average = earlier.length ? earlier.reduce((a, b) => a + b, 0) / earlier.length : 0;
  // An expected income you entered in settings replaces the average of earlier periods.
  const entered = state.settings.expectedIncome;
  const estimate = entered > 0 ? entered : average;
  const finished = index < findPeriodIndex(today());
  if (finished || received >= estimate) return { amount: received, received, estimate, average, estimated: false };
  return { amount: estimate, received, estimate, average, estimated: true };
}

/* ---------- Formatting & DOM helpers ---------- */

function money(n) {
  const text = Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (n < 0 && Math.round(n * 100) !== 0 ? '-' : '') + state.settings.currency + text;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setValue(input, value) {
  if (document.activeElement !== input) input.value = value;
}

let toastTimer = null;
function showToast(message, action) {
  const stack = $('toasts');
  const toast = el('div', 'toast-msg', message);
  if (action) {
    const b = el('button', 'toast-action', action.label);
    b.type = 'button';
    b.addEventListener('click', () => { toast.remove(); action.run(); });
    toast.append(b);
  }
  stack.replaceChildren(toast);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.remove(), action ? 7000 : 3500);
}

const shortDate = d => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// Slovak bank codes, so a bare account number reads as "Payment to Tatra banka …5778".
const BANK_CODES = { '0200': 'VÚB', '0900': 'Slovenská sporiteľňa', 1100: 'Tatra banka', 1111: 'UniCredit', 3100: 'Prima banka', 5200: 'OTP banka', 5600: 'Prima banka', 6500: '365.bank', 7500: 'ČSOB', 8330: 'Fio banka', 8360: 'mBank' };

// Bank statements describe some transfers only by account number. Show the bank and the last digits instead.
function displayName(name) {
  const match = /^(?:Platba|Payment)\s+(\d{4})\/[\d-]*?(\d{4})$/i.exec((name || '').trim());
  if (!match) return name;
  const bank = BANK_CODES[match[1]] || BANK_CODES[Number(match[1])];
  // The word joiner keeps "…5778" together, so a long name never breaks right after the dots.
  return `Payment to ${bank ? bank + ' ' : 'account '}…\u2060${match[2]}`;
}
// In lists the row already says it's a payment: just the bank and the digits.
const listName = name => displayName(name).replace(/^Payment to /, '');

function showView(name) {
  $('setup').hidden = name !== 'setup';
  $('import').hidden = name !== 'import';
  $('app').hidden = name !== 'app';
  // Settings only make sense once the first-time setup is finished.
  const ready = state.settings.setupDone;
  $('edit-setup').hidden = !ready;
  $('edit-setup').setAttribute('aria-pressed', String(name === 'setup'));
  $('edit-setup').classList.toggle('is-on', name === 'setup');
  window.scrollTo(0, 0);
}

/* ---------- Dashboard ---------- */

function periodLabelText(index) {
  const start = periodStart(index);
  const end = periodEnd(index);
  const isCalendarMonth = isMonthly() && start.getDate() === 1;
  return isCalendarMonth
    ? start.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
    : `${shortDate(start)} – ${shortDate(end)}, ${end.getFullYear()}`;
}

const NEARLY_AT_LIMIT = 0.85;

function stat(label, value, className) {
  const wrap = el('div', 'bucket-stat');
  wrap.append(el('span', 'bucket-stat-label', label), el('strong', 'bucket-stat-value' + (className ? ' ' + className : ''), value));
  return wrap;
}

function render() {
  skippedParts.length = 0;
  clearPeriodCache();
  if (typeof resetMerchantSpace === 'function') resetMerchantSpace();
  if (typeof resetML === 'function') resetML();
  if (typeof resetHealth === 'function') resetHealth();
  safely('needs and wants', applyBucketRule);
  safely('learned thresholds', learnThresholds);
  safely('transactions', renderTransactions);
  safely('backup note', renderBackupNote);
  safely('data summary', renderDataSummary);
  safely('home', renderHome);
  // After home, so the suggested split can use this render's patterns.
  safely('goals', renderGoalsPanel);
  safely('undo', updateUndoCard);
  // The pipeline shares the Data tab with the lists that change your data, so it follows them.
  if (!$('setup-panel-data').hidden && typeof renderPipeline === 'function') safely('pipeline', renderPipeline);
}

/* ---------- Setup ---------- */

const setupTabs = createTabs($('setup-tabs'), {
  // The form only holds the "You" tab and its status; on the other tabs it would leave an empty gap.
  onSelect: tab => {
    $('setup-actions').hidden = $('setup-form').hidden = tab.id !== 'setup-tab-budget';
    if (tab.id === 'setup-tab-data' && typeof renderPipeline === 'function') safely('pipeline', renderPipeline);
  }
});

// The first row of the Data tab: how much history is here and how fresh it is.
function renderDataSummary() {
  const dates = state.transactions.map(t => t.date).filter(Boolean).sort();
  $('data-count').textContent = dates.length ? plural(dates.length, 'payment') : 'No payments yet';
  if (!dates.length) { $('data-range').textContent = 'Import a bank CSV to start.'; return; }
  const long = d => parseISO(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const last = state.settings.lastImportAt;
  $('data-range').textContent = `${long(dates[0])} – ${long(dates[dates.length - 1])}${last ? ` · imported ${shortDate(parseISO(last))}` : ''}`;
}

function updateSetupHints() {
  const isPaycheck = $('setup-period').value === 'paycheck';
  const frequency = $('setup-frequency').value;
  const currency = $('setup-currency').value.trim();
  const dayBased = isPaycheck && (frequency === 'monthly' || frequency === 'semimonthly');
  $('setup-balance-currency').textContent = currency;
  $('setup-frequency-row').hidden = !isPaycheck;
  $('setup-day-row').hidden = !dayBased;
  $('setup-day2-row').hidden = !(isPaycheck && frequency === 'semimonthly');
  $('setup-start-row').hidden = !isPaycheck || dayBased;
  $('setup-day-label').textContent = frequency === 'semimonthly' ? 'First payday' : 'Payday';
  $('setup-start-label').textContent = 'Latest payday';
  $('setup-income-hint').textContent = !isPaycheck
    ? 'Each period is a calendar month, from the 1st to the last day. Your income is taken from the incoming payments in your bank CSV.'
    : dayBased
      ? 'Enter the day of the month you get paid. On months that are shorter, such as a payday on the 31st in April, the last day of the month is used.'
      : 'Pick your most recent payday. Each paycheck is one period.';
}

function fillSetup(settings) {
  $('setup-period').value = settings.period;
  $('setup-frequency').value = settings.frequency;
  $('setup-start').value = settings.startDate;
  $('setup-day').value = settings.paydayDay;
  $('setup-day2').value = settings.paydayDay2;
  $('setup-currency').value = settings.currency;
  $('setup-balance').value = settings.savingsBalance === null || settings.savingsBalance === undefined ? '' : settings.savingsBalance;
  $('setup-balance-date').value = settings.savingsBalanceDate || toISO(today());
  $('setup-error').hidden = true;
  updateSetupHints();
}

let setupEditing = false;

function openSetup(editing) {
  setupEditing = !!editing;
  fillSetup(state.settings);
  $('setup-intro').hidden = setupEditing;
  $('settings-head').hidden = !setupEditing;
  // Settings save as you change them; only a first-time setup has a button to finish.
  $('setup-submit').hidden = setupEditing;
  $('setup-saved').textContent = '';
  // A first-time setup only has the "You" form, so the tab bar would be a lone tab.
  $('setup-tabs').querySelector('.amber-tab-list').hidden = !setupEditing;
  for (const id of ['setup-tab-goals', 'setup-tab-data', 'setup-checkins']) $(id).hidden = !setupEditing;
  setupTabs.selectFirst();
  showView('setup');
}

// Transactions live in step 1 (Import) of "Your data" on the Data tab. A search can be passed in,
// e.g. a place's name from its sheet.
function openSettingsTransactions(search) {
  openSetup(true);
  txView.search = search || '';
  $('tx-search').value = txView.search;
  resetTransactionView();
  setupTabs.reveal($('setup-panel-data'));
  renderTransactions();
  if (typeof renderPipeline === 'function') safely('pipeline', () => renderPipeline.step(0));
  scrollToCard($('data-lists'));
}

// What the app learned sits in the Data tab's "Your data" box, under the steps.
function openSettingsLearned() {
  openSetup(true);
  setupTabs.reveal($('taste-list'));
  scrollToCard($('learned-facts'));
}

// The Data tab holds several cards, so a link into it lands on the one it's about.
function scrollToCard(card) {
  requestAnimationFrame(() => card.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
}

function openApp() {
  viewIndex = findPeriodIndex(today());
  resetTransactionView();
  showView('app');
  render();
}

$('setup-back').addEventListener('click', openApp);

// While editing, every valid change is saved right away. Text and number fields save when you leave them.
function autoSaveSetup(event) {
  if (!setupEditing || event.target.id === 'setup-theme') return;
  submitSetup();
}
$('setup-form').addEventListener('input', updateSetupHints);
$('setup-form').addEventListener('change', updateSetupHints);
$('setup-form').addEventListener('change', autoSaveSetup);

$('setup-form').addEventListener('submit', e => {
  e.preventDefault();
  submitSetup();
});

function submitSetup() {
  const currency = $('setup-currency').value.trim();
  const periodMode = $('setup-period').value;
  const frequency = $('setup-frequency').value;
  const dayBased = periodMode === 'paycheck' && (frequency === 'monthly' || frequency === 'semimonthly');
  const dateBased = periodMode === 'paycheck' && !dayBased;
  const day = parseInt($('setup-day').value, 10);
  const day2 = parseInt($('setup-day2').value, 10);
  const validDay = d => Number.isInteger(d) && d >= 1 && d <= 31;
  const startDate = dateBased ? $('setup-start').value : (state.settings.startDate || toISO(today()));
  const balanceText = $('setup-balance').value.trim();
  const balance = balanceText === '' ? null : parseFloat(balanceText);

  let problem = null;
  if (dateBased && !$('setup-start').value) problem = { field: $('setup-start'), message: 'Pick your latest payday.' };
  else if (dayBased && !validDay(day)) problem = { field: $('setup-day'), message: 'Enter the day of the month you get paid, from 1 to 31.' };
  else if (dayBased && frequency === 'semimonthly' && !validDay(day2)) problem = { field: $('setup-day2'), message: 'Enter your second payday, from 1 to 31.' };
  else if (dayBased && frequency === 'semimonthly' && Math.min(day, day2) > 27) problem = { field: $('setup-day'), message: 'One of the two paydays needs to be on the 27th or earlier.' };
  else if (dayBased && frequency === 'semimonthly' && day === day2) problem = { field: $('setup-day2'), message: 'The two paydays need to be on different days.' };
  else if (!currency) problem = { field: $('setup-currency'), message: 'Enter a currency symbol.' };
  else if (balance !== null && !(balance >= 0)) problem = { field: $('setup-balance'), message: 'Enter your savings balance as zero or more, or leave it empty.' };

  const error = $('setup-error');
  if (problem) {
    error.textContent = problem.message;
    error.hidden = false;
    $('setup-saved').textContent = '';
    setupTabs.reveal(problem.field);
    // While editing, a half-filled field just gets the message; it doesn't pull your focus.
    if (!setupEditing) problem.field.focus();
    return;
  }

  error.hidden = true;
  const firstTime = !state.settings.setupDone;
  Object.assign(state.settings, {
    setupDone: true,
    period: periodMode,
    frequency,
    startDate,
    paydayDay: validDay(day) ? day : state.settings.paydayDay,
    paydayDay2: validDay(day2) ? day2 : state.settings.paydayDay2,
    currency,
    savingsBalance: balance === null ? null : Math.round(balance * 100) / 100,
    savingsBalanceDate: balance === null ? null : ($('setup-balance-date').value || toISO(today()))
  });
  save();
  if (setupEditing) {
    render();
    $('setup-saved').textContent = 'Saved.';
    return;
  }
  openApp();
  // A new dashboard has no data yet, so go straight to importing the bank file.
  if (firstTime && allItems().length === 0) openImport('app');
}

// The gear opens Settings, and closes them again when they're open.
$('edit-setup').addEventListener('click', () => (!$('setup').hidden && setupEditing ? openApp() : openSetup(true)));

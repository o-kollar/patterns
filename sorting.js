/* Needs or wants, decided for you. Needs are your fixed costs: rent or a mortgage, energy and water,
   phone and internet, insurance, loans, taxes and fees, childcare, and the same amount to an account every month.
   Everything else you spend is a want. Nothing waits to be sorted: when a big transfer could be rent or a loan,
   the app asks once with a card in your feed, and your answer is remembered for every upload. */

const BUCKET_RULE = 2;
const FIXED_MIN = 20;
const ASK_MIN = 100;
const ASK_MAX = 3;

const plain = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const keyText = key => String(key || '').replace(/^(r|m|p|in|n):/, '').replace(/[A-Z]{2}\d{2}[A-Z0-9]{10,30}\|?/gi, '');
const relativeDay = days => (days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`);
const accountIban = key => ((key || '').match(/^(?:p|in):([^|]+)\|/) || [])[1];

// An account you both send money to and get money back from is most likely one of your own.
function twoWayAccounts() {
  const out = new Set();
  const back = new Set();
  for (const t of state.transactions) {
    const match = (t.key || '').match(/^(p|in):([^|]+)\|/);
    if (match) (match[1] === 'p' ? out : back).add(match[2]);
  }
  return new Set([...out].filter(iban => back.has(iban)));
}

// Names you give an account or merchant replace the bank's text, now and for every future import.
const canRename = key => !!key && !key.startsWith('n:');
function renameMerchant(key, name) {
  if (!canRename(key)) return;
  const names = state.settings.names || (state.settings.names = {});
  names[key] = name;
  for (const t of state.transactions) if (t.key === key) t.name = name;
}

/* ---------- What can't be cut ---------- */

// Matched on accent-free lower-case text with spaces around it.
const FIXED_COSTS = [
  { why: 'rent or a mortgage', re: /\brent\b|najom|najm|hypotek|mortgage|spravca|bytov|\bsvb\b|fond oprav/ },
  { why: 'energy or water', re: /energi|elektr|\bplyn|\bspp\b|\bzse\b|\bvse\b|\bsse\b|vodaren|vodarne|\bvoda\b|teplaren|\bteplo/ },
  { why: 'phone or internet', re: /telekom|orange|\bo2\b|\b4ka\b|vodafone|slovanet|\bswan\b|\bupc\b|magio|internet|\bmobil|\bantik\b/ },
  { why: 'insurance', re: /poist|insur|allianz|kooperativa|generali|uniqa|wustenrot|komunalna/ },
  { why: 'a loan', re: /\buver|splatk|leasing|pozick|\bloan\b|home credit|cofidis|quatro/ },
  { why: 'tax or a fee', re: /\bdan\b|danov|financna sprava|\btax\b|poplatok|\bfee\b|vedenie uctu|\buroky?\b|interest|\bstvr\b|\brtvs\b|koncesion/ },
  { why: 'childcare or school', re: /skolk|skolne|materska|\bskola\b|kindergarten|tuition|druzin/ }
];

// Same-amount transfers to an account every month (a landlord, a loan), worked out once per change in your data.
let bucketCtx = null;
function bucketContext() {
  if (bucketCtx && bucketCtx.n === state.transactions.length) return bucketCtx;
  const regular = new Map();
  for (const r of safely('regular payments', findRecurring, [])) {
    if (r.kind !== 'bill' || r.amount < FIXED_MIN) continue;
    for (const k of r.keys) if (/^p:/.test(k)) regular.set(k, r);
  }
  return (bucketCtx = { n: state.transactions.length, regular });
}

// Where a payment goes when nobody has said otherwise. An answer about an account covers every payment to it,
// because banks often put a new reference in each transfer's description. A name that says it (rent, energy…)
// decides next; then the needs model, when it's sure; then the old rules as a fallback.
function spendBucket(key, label, ctx = bucketContext()) {
  const iban = accountIban(key);
  const said = iban && (state.settings.needAnswers || {})['iban:' + iban];
  if (said) return { cat: said, why: 'you said so', source: 'answer' };
  const text = ` ${plain(`${label || ''} ${keyText(key)}`)} `;
  const hit = FIXED_COSTS.find(f => f.re.test(text));
  if (hit) return { cat: 'needs', why: hit.why, source: 'name' };
  const m = typeof needProb === 'function' ? safely('needs model', () => needProb(key), null) : null;
  if (m && m.p >= m.sure) return { cat: 'needs', why: `it looks like your other fixed costs (${sureText(m.p)})`, source: 'model', p: m.p };
  if (m && m.p <= 1 - m.sure) return { cat: 'wants', why: `it looks like your everyday spending (${sureText(m.p)})`, source: 'model', p: m.p };
  const r = ctx.regular.get(key);
  if (r) return { cat: 'needs', why: `about ${wholeMoney(r.amount)} to this account every ${periodWord()}`, source: 'regular', amount: r.amount, p: m && m.p };
  return { cat: 'wants', why: '', source: 'default', p: m && m.p };
}

// Once, when the rule changed: every needs/wants choice is redone with it. After that only payments nobody sorted
// (from an older version) are filled in, so a single payment you moved by hand stays where you put it.
function applyBucketRule() {
  const first = state.settings.bucketRule !== BUCKET_RULE;
  if (first) {
    for (const [k, c] of Object.entries(state.merchantRules)) if (c === 'needs' || c === 'wants' || c === 'none') delete state.merchantRules[k];
    state.settings.bucketRule = BUCKET_RULE;
  }
  const ctx = bucketContext();
  let changed = first;
  for (const t of state.transactions) {
    if (t.cat !== 'none' && !(first && (t.cat === 'needs' || t.cat === 'wants'))) continue;
    const said = state.merchantRules[t.key];
    const cat = said === 'needs' || said === 'wants' ? said : spendBucket(txKey(t), displayName(t.name), ctx).cat;
    if (cat !== t.cat) { setCategory(t, cat); changed = true; }
  }
  if (typeof applyNeedModel === 'function' && safely('needs model', applyNeedModel, false)) changed = true;
  if (changed) save();
}

/* ---------- Questions, as cards in the feed ---------- */

function answerNeed(iban, label, cat) {
  (state.settings.needAnswers || (state.settings.needAnswers = {}))['iban:' + iban] = cat;
  for (const t of state.transactions) {
    if (accountIban(t.key) !== iban || isCredit(t) || !['needs', 'wants', 'none'].includes(t.cat)) continue;
    state.merchantRules[t.key] = cat;
    setCategory(t, cat);
  }
  save();
  render();
  showToast(`${label}: ${cat === 'needs' ? 'a fixed cost, counted in Needs' : cat === 'wants' ? 'varies, counted in Wants' : 'savings'}. Remembered for every upload.`);
}

// Transfers to an account whose name says nothing: rent to a landlord and a loan look just like paying a friend
// back. The needs model sorts the ones it's sure about by itself; a question goes to the accounts where it's
// unsure and the most money is at stake, so each answer teaches it the most. One per account, asked once.
function needsQuestions() {
  const scope = patternScope();
  const periods = new Set([...scope.usual.slice(-3), scope.cur]);
  const answered = state.settings.needAnswers || {};
  const ownPending = new Set(safely('own accounts', () => ownAccountCandidates().map(c => c.iban), []));
  const twoWay = twoWayAccounts();
  const ctx = bucketContext();
  const recent = state.transactions.filter(t => t.date && !isCredit(t) && t.amount > 0 && !t.oneOff
    && (t.cat === 'needs' || t.cat === 'wants') && periods.has(findPeriodIndex(parseISO(t.date))));
  const usualNeeds = avg(scope.usual.map(k => sumOf(itemsInPeriod(k).filter(t => t.cat === 'needs' && t.amount > 0))));
  const usualMonth = avg(scope.usual.map(k => sumOf(itemsInPeriod(k).filter(isSpend))));
  const accounts = new Map();
  for (const t of recent) {
    const iban = accountIban(t.key);
    if (!iban || answered['iban:' + iban] || ownPending.has(iban) || twoWay.has(iban)) continue;
    if (['needs', 'wants', 'savings', 'ignore'].includes(state.merchantRules[t.key])) continue;
    const auto = spendBucket(t.key, displayName(t.name), ctx);
    if (auto.source === 'name') continue;
    const a = accounts.get(iban) || { iban, items: [], total: 0, names: new Set(), auto, pSum: 0, pW: 0 };
    a.items.push(t);
    a.total += t.amount;
    a.names.add(displayName(t.name));
    if (auto.cat === 'needs') a.auto = auto;
    if (Number.isFinite(auto.p)) { a.pSum += auto.p * t.amount; a.pW += t.amount; }
    accounts.set(iban, a);
  }
  const model = typeof needModel === 'function' ? safely('needs model', needModel, null) : null;
  const perPeriod = a => a.total / Math.max(1, periods.size);
  let asked;
  if (model) {
    // Unsure means the model leans neither way; worth asking means money a month times how unsure it is.
    const minMonthly = Math.max(20, usualMonth * 0.01);
    asked = [...accounts.values()]
      .map(a => ({ ...a, p: a.pW ? a.pSum / a.pW : 0.5 }))
      .filter(a => a.p > 1 - model.sure && a.p < model.sure && perPeriod(a) >= minMonthly)
      .map(a => ({ ...a, value: perPeriod(a) * (1 - Math.abs(2 * a.p - 1)) }))
      .sort((a, b) => b.value - a.value);
  } else {
    asked = [...accounts.values()].filter(a => a.total >= ASK_MIN).sort((a, b) => b.total - a.total);
  }
  return asked
    .slice(0, ASK_MAX)
    .map((a, i) => {
      const label = a.names.size === 1 ? [...a.names][0] : `Payments to account …\u2060${a.iban.slice(-4)}`;
      const last = a.items.slice().sort((x, y) => y.date.localeCompare(x.date)).slice(0, 3);
      const asNeed = a.auto.cat === 'needs';
      const lean = Number.isFinite(a.p) ? `My guess: ${a.p >= 0.5 ? 'a fixed cost' : 'it varies'} (${Math.round(Math.max(a.p, 1 - a.p) * 100)}% sure).` : '';
      return {
        id: 'check:need:' + a.iban, type: 'spike', kind: 'Needs an answer', tone: 'check', score: 890 - i,
        title: `${label}: a fixed cost?`,
        delta: wholeMoney(a.total),
        text: lean
          ? `${lean} ${plural(a.items.length, 'payment')} lately. Your answer sorts it and teaches me your other accounts.`
          : asNeed
            ? `${a.auto.why[0].toUpperCase()}${a.auto.why.slice(1)}, so it counts as a need for now. Fixed costs like rent, bills and loans are needs.`
            : `${plural(a.items.length, 'payment')} to this account lately, counted as a want for now. Fixed costs like rent, bills and loans are needs.`,
        data: { items: last.map(t => [dayShort(parseISO(t.date)), t.amount]), ref: [`Usual needs a ${periodWord()}`, usualNeeds] },
        match: t => accountIban(t.key) === a.iban,
        actions: [
          { label: 'Yes, fixed', run: () => answerNeed(a.iban, label, 'needs') },
          { label: 'No, it varies', run: () => answerNeed(a.iban, label, 'wants') },
          { label: 'It\'s savings', run: () => answerNeed(a.iban, label, 'savings') }
        ]
      };
    });
}

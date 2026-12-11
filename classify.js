/* Needs or wants, learned. A small model decides whether a place or an account you pay is a fixed cost, from
   what the payments look like rather than from a list of names:
   - the words in its name and description,
   - card payment or transfer, how much and how steady the amount is,
   - how many months it shows up in and how often within a month, the day of the month, time of day, weekend.
   It learns from your own answers first (strongest), then from names that clearly say what a payment is (rent,
   energy, insurance…) and the fact that card spending is mostly day-to-day. It checks itself on your answers,
   sorts on its own only when it's sure, and asks about the accounts where it's unsure and the most money is at
   stake. Every answer retrains it. */

const NEED_SURE = 0.8;
const NEED_SURE_EARLY = 0.9;
const NEED_MIN_ANSWERS = 3;
const NEED_TRUST_AT = 0.7;
const NEED_STOP = new Set(['payment', 'platba', 'card', 'transfer', 'purchase', 'the', 'and', 'from', 'for', 'with', 'account', 'ucet', 'uctu', 'prevod', 'pay', 'sepa', 'sro', 'spol', 'banka', 'bank']);
let needCache = null;

const isPlace = key => /^(m|r):/.test(key);
const userNeedLabel = key => {
  const iban = accountIban(key);
  const said = iban && (state.settings.needAnswers || {})['iban:' + iban];
  if (said === 'needs' || said === 'wants') return said;
  const rule = state.merchantRules[key];
  return rule === 'needs' || rule === 'wants' ? rule : null;
};
const nameSaysNeed = (key, label) => FIXED_COSTS.some(f => f.re.test(` ${plain(`${label || ''} ${keyText(key)}`)} `));

// What a place's or an account's payments look like, as named features.
function needFeatures(key, items, months, regular) {
  const f = {};
  f[/^p:/.test(key) ? 'kind:transfer' : isPlace(key) ? 'kind:card' : 'kind:other'] = 1;
  const words = plain(`${displayName(items[0].name)} ${keyText(key)}`).split(/[^a-z]+/).filter(w => w.length >= 3 && !NEED_STOP.has(w));
  for (const w of new Set(words)) f['w:' + w] = 1;
  const amounts = items.map(t => t.amount);
  const typical = median(amounts);
  const inMonths = new Set(items.map(t => t.date.slice(0, 7))).size;
  f.amount = Math.log10(Math.max(1, typical)) / 3;
  f.presence = Math.min(1, inMonths / Math.max(1, months));
  f.often = Math.min(1, items.length / inMonths / 8);
  f.steady = amounts.filter(a => Math.abs(a - typical) <= typical * 0.1).length / amounts.length;
  f.monthly = inMonths >= 2 && items.length <= inMonths * 1.3 ? 1 : 0;
  f.early = median(items.map(t => parseISO(t.date).getDate())) <= 10 ? 1 : 0;
  const timed = items.filter(t => t.time);
  if (timed.length) {
    f.timed = 1;
    f.evening = timed.filter(t => Number(t.time.slice(0, 2)) >= 17).length / timed.length;
  }
  f.weekend = items.filter(t => [0, 6].includes(parseISO(eventDate(t)).getDay())).length / items.length;
  if (regular.has(key)) f.recurring = 1;
  return f;
}

// One example per place or account: your answer if there is one, otherwise what its name clearly says, otherwise
// a weak hint to start from.
function needExamples() {
  const byKey = new Map();
  for (const t of state.transactions) {
    if (!t.date || isCredit(t) || !(t.amount > 0) || !['needs', 'wants', 'none'].includes(t.cat)) continue;
    const k = txKey(t);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(t);
  }
  const months = Math.max(1, currentIndex() - firstDataIndex() + 1);
  const regular = new Set(bucketContext().regular.keys());
  const out = [];
  for (const [key, items] of byKey) {
    const f = needFeatures(key, items, months, regular);
    const said = userNeedLabel(key);
    let y = null, w = 0, from = '';
    if (said) { y = said; w = 3; from = 'answer'; }
    else if (nameSaysNeed(key, displayName(items[0].name))) { y = 'needs'; w = 1; from = 'name'; }
    // Weak hints, only to start from: card spending is mostly day-to-day; a transfer of the same amount every
    // month is more likely rent or a loan than one that varies.
    else if (isPlace(key)) { y = 'wants'; w = 0.3; from = 'hint'; }
    else if (/^p:/.test(key)) { y = regular.has(key) ? 'needs' : 'wants'; w = 0.25; from = 'hint'; }
    out.push({ key, items, f, x: featureVector(f), y, w, from });
  }
  return out;
}

const needStamp = () => `${state.transactions.length}|${JSON.stringify(state.settings.needAnswers || {})}|${Object.keys(state.merchantRules).length}`;

// The model, retrained whenever your data or your answers change. Every place is judged by a model that never saw
// its own label (five folds), so a hint can't simply be repeated back and your answers give an honest score.
const NEED_FOLDS = 5;
function needModel() {
  const stamp = needStamp();
  if (needCache && needCache.stamp === stamp) return needCache.model;
  const examples = safely('needs examples', needExamples, []) || [];
  const train = examples.filter(e => e.y);
  let model = null;
  if (train.length >= 8 && train.some(e => e.y === 'needs') && train.some(e => e.y === 'wants')) {
    const fit = list => trainSoftmax(list.map(e => ({ x: e.x, y: e.y, w: e.w })), ['needs', 'wants'], { epochs: 60, rate: 0.6 });
    const pred = new Map();
    for (let f = 0; f < NEED_FOLDS; f++) {
      const held = train.filter((_, i) => i % NEED_FOLDS === f);
      const m = fit(train.filter((_, i) => i % NEED_FOLDS !== f));
      for (const e of held) pred.set(e.key, m.predict(e.x).needs);
    }
    const full = fit(train);
    for (const e of examples) if (!pred.has(e.key)) pred.set(e.key, full.predict(e.x).needs);
    const answers = train.filter(e => e.from === 'answer');
    const right = answers.filter(e => (pred.get(e.key) >= 0.5 ? 'needs' : 'wants') === e.y).length;
    const accuracy = answers.length ? right / answers.length : null;
    // Until it has proved itself on your answers it needs to be surer before it sorts on its own.
    const trusted = answers.length >= NEED_MIN_ANSWERS && accuracy >= NEED_TRUST_AT;
    model = { pred, sure: trusted ? NEED_SURE : NEED_SURE_EARLY, answers: answers.length, accuracy, byKey: new Map(examples.map(e => [e.key, e])) };
  }
  needCache = { stamp, model };
  return model;
}

// How likely a place or an account is a fixed cost, and how sure the model has to be to act on it.
function needProb(key) {
  const m = needModel();
  if (!m || !m.pred.has(key)) return null;
  return { p: m.pred.get(key), sure: m.sure, model: m };
}

const sureText = p => `${Math.round(Math.max(p, 1 - p) * 100)}% sure`;

// Payments sorted before the model knew better: once it's sure, they follow it. Only where you haven't said
// anything, the name doesn't decide it, and all of a place's payments still sit together, so a single payment you
// moved by hand stays where you put it.
function applyNeedModel() {
  const m = needModel();
  if (!m) return false;
  const sorted = state.settings.modelSorted || (state.settings.modelSorted = {});
  let changed = false;
  for (const e of m.byKey.values()) {
    if (userNeedLabel(e.key) || nameSaysNeed(e.key, displayName(e.items[0].name))) continue;
    const cats = new Set(e.items.map(t => t.cat));
    // Only needs and wants are the model's to swap; savings, ignore or income were decided by you or an answer.
    if (cats.size !== 1 || !(cats.has('needs') || cats.has('wants'))) continue;
    const p = m.pred.get(e.key);
    const cat = p >= m.sure ? 'needs' : p <= 1 - m.sure ? 'wants' : null;
    if (!cat || cats.has(cat)) continue;
    for (const t of e.items) setCategory(t, cat);
    sorted[e.key] = cat;
    changed = true;
  }
  return changed;
}

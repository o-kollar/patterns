/* Regular payments: bills, subscriptions, savings transfers and income that come back every period.
   Found automatically from the history, so nothing has to be set up by hand. */

const RECUR_WINDOW = 6;
const RECUR_MIN = 3;
const RECUR_SPREAD = 0.3;
const RECUR_SAME_AMOUNT_MIN = 50;
// A bill has a fixed price or a fixed day: within 5% of its usual amount, or usually within 4 days of its usual day.
const RECUR_FIXED_PRICE = 0.05;
const RECUR_DAY_SPREAD = 4;

// The upper middle value, not the average of the two middle ones: always an amount or day that really happened,
// which callers rely on (day offsets, "usually €9.99").
const median = values => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
};

// A merchant or account is regular when it shows up in most recent periods at about the same amount,
// at most twice per period (shopping several times a month is a habit, not a bill), and is still running.
function findRecurring() {
  return derivedOnce('recurring', computeRecurring);
}

function computeRecurring() {
  const asOf = dataAsOf();
  if (!asOf) return [];
  const last = findPeriodIndex(asOf);
  const first = last - RECUR_WINDOW + 1;

  const groups = new Map();
  for (const t of state.transactions) {
    if (!t.date || t.cat === 'ignore' || t.split) continue;
    // Money coming back (a refund, a withdrawal from savings) is not a regular payment.
    if (isCredit(t) && t.cat !== 'income') continue;
    const k = findPeriodIndex(parseISO(t.date));
    if (k < first || k > last) continue;
    const key = txKey(t);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ t, k });
  }

  const found = [];
  for (const [key, list] of groups) {
    const periods = new Set(list.map(x => x.k));
    if (periods.size < RECUR_MIN || list.length > periods.size * 2) continue;
    if (Math.max(...periods) < last - 1) continue;
    const amounts = list.map(x => Math.abs(x.t.amount));
    const typical = median(amounts);
    if (typical < 1) continue;
    const steady = amounts.filter(a => Math.abs(a - typical) <= typical * RECUR_SPREAD).length;
    if (steady < Math.ceil(list.length * 0.75)) continue;
    // Similar amounts alone aren't enough: filling up the car twice a month for €40–70 is a habit. A bill also has a
    // fixed price or comes on about the same day; more than once a period, only a fixed price counts.
    const fixedPrice = amounts.filter(a => Math.abs(a - typical) <= Math.max(0.5, typical * RECUR_FIXED_PRICE)).length >= Math.ceil(list.length * 0.75);
    const offsets = list.map(x => Math.round((parseISO(x.t.date) - periodStart(x.k)) / DAY_MS));
    const usualDay = median(offsets);
    const dayGap = median(offsets.map(o => { const d = Math.abs(o - usualDay); return Math.min(d, 30 - d); }));
    if (list.length > periods.size * 1.3 ? !fixedPrice : !fixedPrice && dayGap > RECUR_DAY_SPREAD) continue;

    const latest = list.reduce((a, b) => (b.t.date > a.t.date ? b : a)).t;
    const cat = latest.cat;
    found.push({
      key,
      keys: [key],
      label: displayName(latest.name),
      cat,
      kind: cat === 'income' ? 'income' : cat === 'savings' ? 'savings' : 'bill',
      amount: typical,
      perPeriod: list.length / periods.size,
      periods: periods.size,
      offset: median(list.map(x => Math.round((parseISO(x.t.date) - periodStart(x.k)) / DAY_MS))),
      history: list.map(x => ({ date: x.t.date, amount: Math.abs(x.t.amount) })).sort((a, b) => a.date.localeCompare(b.date))
    });
  }

  // Some banks put a new reference in every description, so the same bill looks like a new merchant each month.
  // Exactly the same amount coming back in most periods still makes it regular.
  const taken = new Set(found.map(f => f.key));
  const byAmount = new Map();
  for (const [key, list] of groups) {
    if (taken.has(key)) continue;
    for (const x of list) {
      const amount = Math.abs(x.t.amount);
      if (amount < RECUR_SAME_AMOUNT_MIN || x.t.cat === 'income') continue;
      const cents = Math.round(amount * 100);
      if (!byAmount.has(cents)) byAmount.set(cents, []);
      byAmount.get(cents).push(x);
    }
  }
  for (const [cents, list] of byAmount) {
    const periods = new Set(list.map(x => x.k));
    if (periods.size < RECUR_MIN || list.length > periods.size || Math.max(...periods) < last - 1) continue;
    const latest = list.reduce((a, b) => (b.t.date > a.t.date ? b : a)).t;
    found.push({
      key: 'amount:' + cents,
      keys: [...new Set(list.map(x => txKey(x.t)))],
      label: displayName(latest.name),
      cat: latest.cat,
      kind: latest.cat === 'savings' ? 'savings' : 'bill',
      amount: cents / 100,
      perPeriod: 1,
      periods: periods.size,
      offset: median(list.map(x => Math.round((parseISO(x.t.date) - periodStart(x.k)) / DAY_MS)))
    });
  }
  return found.sort((a, b) => b.amount * b.perPeriod - a.amount * a.perPeriod);
}

const regularKeys = () => new Set(findRecurring().flatMap(r => r.keys));


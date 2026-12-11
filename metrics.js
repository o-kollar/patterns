/* Shared numbers: period lengths, spending totals and grouping by merchant. */

const DAY_MS = 86400000;
const SPEND_ONLY = ['needs', 'wants', 'none'];

const periodDays = index => {
  const cache = checkPeriodCache();
  let days = cache.days.get(index);
  if (days === undefined) {
    days = Math.round((periodEnd(index) - periodStart(index)) / DAY_MS) + 1;
    cache.days.set(index, days);
  }
  return days;
};
const currentIndex = () => findPeriodIndex(today());
const periodWord = () => (isMonthly() ? 'month' : 'paycheck');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const percent = (part, whole) => (whole > 0 ? Math.round(part / whole * 100) : 0);
// The day you paid, which for card payments can be a few days before the bank booked it.
const eventDate = item => item.spentOn || item.date;

function elapsedDays(index) {
  const current = currentIndex();
  if (index < current) return periodDays(index);
  if (index > current) return 0;
  // Count only the days the imported file covers; later days are predicted, not treated as days without spending.
  const asOf = dataAsOf() || today();
  return Math.max(0, Math.min(periodDays(index), Math.round((asOf - periodStart(index)) / DAY_MS) + 1));
}

const savedAt = index => sumOf(itemsInPeriod(index).filter(i => i.cat === 'savings'));
// Spending that says something about a usual period: payments you marked as one-offs are left out.
const usualOutAt = index => sumOf(itemsInPeriod(index).filter(i => SPEND_ONLY.includes(i.cat) && !i.oneOff));

function firstDataIndex() {
  let first = '';
  for (const t of state.transactions) if (t.date && (!first || t.date < first)) first = t.date;
  return first ? findPeriodIndex(parseISO(first)) : currentIndex();
}

function trendLabel(index) {
  const start = periodStart(index);
  return isMonthly() && start.getDate() === 1
    ? start.toLocaleDateString(undefined, { month: 'short' })
    : shortDate(start);
}

// Payments grouped by merchant, biggest first.
function groupOutflow(items) {
  const groups = new Map();
  for (const item of items) {
    const key = txKey(item);
    if (!groups.has(key)) groups.set(key, { key, label: displayName(item.name), items: [], total: 0, byCat: {} });
    const group = groups.get(key);
    group.items.push(item);
    group.total += item.amount;
    group.byCat[item.cat] = (group.byCat[item.cat] || 0) + item.amount;
  }
  for (const group of groups.values()) {
    group.cat = Object.entries(group.byCat).sort((a, b) => b[1] - a[1])[0][0];
  }
  return [...groups.values()].sort((a, b) => b.total - a.total);
}

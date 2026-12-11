/* Thresholds learned from your own history instead of fixed numbers.
   What counts as "more than usual", "a big payment" or "running hot" depends on how much
   your months normally swing. With little history the app stays cautious (it leans on a
   default) and trusts your own numbers more with every month you add. */

const PRIOR_SWING = 0.15;   // Assumed month-to-month swing before there is enough history: 15% of the usual level.
const PRIOR_WEIGHT = 3;     // How many months of evidence the assumption is worth.
const personal = { bigPayment: 300, staleDays: 7, months: 0 };

const stdDev = values => {
  if (values.length < 2) return 0;
  const m = avg(values);
  return Math.sqrt(values.reduce((s, v) => s + (v - m) ** 2, 0) / (values.length - 1));
};

// How much a series normally moves between periods, blended with the assumption while history is short.
function swing(values, level = avg(values)) {
  const prior = Math.abs(level) * PRIOR_SWING;
  const n = Math.max(0, values.length - 1);
  const w = n / (n + PRIOR_WEIGHT);
  return w * stdDev(values) + (1 - w) * prior;
}

const percentile = (values, p) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0;
};

function learnThresholds() {
  const amounts = state.transactions.filter(t => SPEND_ONLY.includes(t.cat) && t.amount > 0).map(t => t.amount);
  // A payment is big when it's a real share of a normal month for you (10%) and larger than nearly all your payments.
  // The median month keeps one expensive month from moving the line.
  const months = [];
  for (let k = firstDataIndex(); k < currentIndex(); k++) months.push(sumOf(itemsInPeriod(k).filter(t => SPEND_ONLY.includes(t.cat) && t.amount > 0 && !t.oneOff)));
  if (amounts.length >= 30 && months.length) {
    const line = Math.max(median(months) * 0.1, percentile(amounts, 0.97));
    personal.bigPayment = Math.min(1000, Math.max(100, Math.round(line / 50) * 50));
  }
  BIG_PAYMENT = personal.bigPayment;

  // How often you upload: the warning comes a bit after your usual gap, not at a fixed week.
  const uploads = [...new Set(state.transactions.map(t => t.importedAt).filter(Boolean))].sort();
  const gaps = uploads.slice(1).map((d, i) => Math.round((parseISO(d) - parseISO(uploads[i])) / DAY_MS)).filter(g => g > 0);
  personal.staleDays = gaps.length >= 2 ? Math.min(14, Math.max(4, Math.round(median(gaps) * 1.5))) : 7;
  personal.months = Math.max(0, currentIndex() - firstDataIndex());
}

// Everyday spending added up to a given day, in each of your usual periods.
function cumulativeAt(periods, dayCount, match) {
  return periods.map(k => {
    const end = toISO(addDays(periodStart(k), dayCount - 1));
    return sumOf(itemsInPeriod(k).filter(t => match(t) && eventDate(t) <= end));
  });
}

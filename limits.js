/* Spend-less goals: a maximum per period for a kind of spending, a bucket, a place or an account. Set in Goals,
   they show on the dashboard and warn you when you get close. */

const LIMIT_SPEND_CATS = ['needs', 'wants', 'none'];

/* ---------- Calculation ---------- */

// Regular payments are worked out once per change in your data, not for every limit and period.
let limitRegular = { n: -1, keys: null };
const limitRegularKeys = () => (limitRegular.n === state.transactions.length ? limitRegular.keys : (limitRegular = { n: state.transactions.length, keys: regularKeys() }).keys);

function limitItems(limit, items) {
  if (limit.scope === 'all') return items.filter(t => LIMIT_SPEND_CATS.includes(t.cat));
  if (limit.scope.startsWith('group:')) {
    const regular = limitRegularKeys();
    return items.filter(t => LIMIT_SPEND_CATS.includes(t.cat) && groupOf(t, regular) === limit.scope.slice(6));
  }
  if (limit.scope.startsWith('bucket:')) return items.filter(t => t.cat === limit.scope.slice(7));
  return items.filter(t => t.key === limit.scope.slice(4) && LIMIT_SPEND_CATS.includes(t.cat));
}

const limitSpentAt = (limit, index) => Math.max(0, sumOf(limitItems(limit, itemsInPeriod(index))));

function limitStatus(ratio) {
  if (ratio > 1) return { label: 'Over limit', badge: 'badge-danger', level: 'over' };
  if (ratio >= NEARLY_AT_LIMIT) return { label: 'Nearly at limit', badge: 'badge-warning', level: 'warn' };
  return { label: 'On track', badge: 'badge-success', level: 'ok' };
}

function limitProgress(limit) {
  const spent = limitSpentAt(limit, viewIndex);
  const ratio = limit.amount > 0 ? spent / limit.amount : 0;
  return { spent, ratio, status: limitStatus(ratio), left: limit.amount - spent };
}

function openLimitSettings() {
  openSetup(true);
  setupTabs.reveal($('goal-limits'));
}

/* Your spending patterns, learned from your whole payment history.
   Each pattern says how one period compares with your usual one, carries the data its chart needs,
   a rule for which transactions belong to it (for the detail view) and the actions it offers. */

const HABIT_MIN_VISITS = 6;
const HABIT_SHOWN = 2;
let BIG_PAYMENT = 300;
const NEW_MIN_VISITS = 3;
const MOVER_MIN_USUAL = 20;
const MOVER_MIN_CHANGE = 30;
const FOCUS_MIN_DAYS = 15;
const GROCERY_RX = /lidl|tesco|billa|kaufland|coop jednota|albert|terno|fresh/i;
const CASH_RX = /cash withdrawal|v[ýy]ber|bankomat|\batm\b/i;

const isSpend = t => SPEND_ONLY.includes(t.cat) && t.amount > 0;
const isCashTx = t => t.key === 'r:Cash withdrawal' || CASH_RX.test(t.name || '');
const avg = list => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
const wholeMoney = v => (v < 0 ? '−' : '') + state.settings.currency + Math.round(Math.abs(v)).toLocaleString();
const signedMoney = v => (v >= 0 ? '+' : '−') + wholeMoney(Math.abs(v));
const dayShort = d => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// A month reads as "November"; other periods keep their full label.
function periodName(index) {
  const start = periodStart(index);
  return isMonthly() && start.getDate() === 1 ? start.toLocaleDateString(undefined, { month: 'long' }) : periodLabelText(index);
}

// Which period the patterns talk about, and which periods make up "usual".
// Early in a period there is too little to compare, so the last full period is used instead.
function patternScope() {
  const cur = currentIndex();
  const first = firstDataIndex();
  const all = [];
  for (let k = first; k < cur; k++) if (itemsInPeriod(k).some(isSpend)) all.push(k);
  // After a life change you confirmed (like a new pay), only the months since then count as usual.
  const from = state.settings.usualFrom ? findPeriodIndex(parseISO(state.settings.usualFrom)) : -Infinity;
  const usual = all.filter(k => k >= from);
  const focus = elapsedDays(cur) >= FOCUS_MIN_DAYS || !usual.length ? cur : usual[usual.length - 1];
  const partial = focus === cur;
  const months = all.includes(focus) ? all.slice(-4) : [...all.slice(-3), focus];
  return { cur, focus, usual, partial, months, scale: partial ? elapsedDays(cur) / periodDays(cur) : 1 };
}

// More or less than usual, judged against how much this normally moves for you.
// history: the same thing in each of your usual periods, already scaled like `usual`.
function toneFor(delta, usual, history) {
  const threshold = Math.max(10, history && history.length ? swing(history, usual) : Math.abs(usual) * PRIOR_SWING);
  return delta > threshold ? 'worse' : delta < -threshold ? 'better' : 'same';
}

// What matching payments added up to in each usual period, scaled to the part of the period that has passed.
const usualHistory = (scope, match) => scope.usual.map(k => sumOf(itemsInPeriod(k).filter(match)) * scope.scale);

// Day numbers (1 = first day of the period) on which these payments were made.
function visitDays(items, index) {
  const start = periodStart(index);
  const days = periodDays(index);
  return items.map(t => Math.round((parseISO(eventDate(t)) - start) / DAY_MS) + 1).filter(d => d >= 1 && d <= days).sort((a, b) => a - b);
}

// Spending per day of the period (index 0 = first day).
function dayTotals(items, index) {
  const start = periodStart(index);
  const totals = Array(periodDays(index)).fill(0);
  for (const t of items) {
    const d = Math.round((parseISO(eventDate(t)) - start) / DAY_MS);
    if (d >= 0 && d < totals.length) totals[d] += t.amount;
  }
  return totals;
}

/* ---------- Actions shared by several patterns ---------- */

function sortMerchant(key, cat) {
  for (const item of state.transactions.filter(t => txKey(t) === key && t.cat === 'none')) setCategory(item, cat);
  state.merchantRules[key] = cat;
  save();
  render();
  showToast(`Sorted as ${cat}. Remembered for next imports.`);
}

function markOneOffs(items, oneOff = true) {
  for (const item of items) for (const part of purchaseParts(item)) part.oneOff = oneOff;
  save();
  render();
  showToast(oneOff ? `${plural(items.length, 'payment')} marked as one-off.` : 'Marked as regular spending.');
}

/* ---------- Detectors ---------- */

function merchantStats(scope, match) {
  const per = new Map();
  for (const k of new Set([...scope.usual, scope.focus])) {
    for (const t of itemsInPeriod(k).filter(match)) {
      const key = txKey(t);
      if (!per.has(key)) per.set(key, { key, label: displayName(t.name), cat: t.cat, by: new Map() });
      const entry = per.get(key);
      const slot = entry.by.get(k) || { n: 0, total: 0, items: [] };
      slot.n++; slot.total += t.amount; slot.items.push(t);
      entry.by.set(k, slot);
    }
  }
  for (const entry of per.values()) {
    const slot = k => entry.by.get(k) || { n: 0, total: 0, items: [] };
    entry.now = slot(scope.focus);
    entry.usualN = avg(scope.usual.map(k => slot(k).n));
    entry.usualT = avg(scope.usual.map(k => slot(k).total));
    entry.history = scope.usual.map(k => slot(k).total * scope.scale);
    entry.values = scope.months.map(k => slot(k).total);
  }
  return [...per.values()];
}

function habitPatterns(scope, regular) {
  const stats = merchantStats(scope, t => isSpend(t) && !t.oneOff && !isCashTx(t) && !regular.has(txKey(t)));
  return stats
    .filter(m => m.usualN >= HABIT_MIN_VISITS || m.now.n >= HABIT_MIN_VISITS + 2)
    .sort((a, b) => b.now.n - a.now.n)
    .slice(0, HABIT_SHOWN)
    .map(m => {
      const usual = m.usualT * scope.scale;
      const delta = m.now.total - usual;
      const elapsed = elapsedDays(scope.focus);
      const perWeek = m.now.n / Math.max(1, elapsed / 7);
      const visits = visitDays(m.now.items, scope.focus);
      // The longest stretch without a visit says as much as the visits.
      let gap = null;
      for (let i = 1; i < visits.length; i++) if (visits[i] - visits[i - 1] - 1 >= 5 && (!gap || visits[i] - visits[i - 1] > gap[1] - gap[0])) gap = [visits[i - 1] + 1, visits[i] - 1];
      const start = periodStart(scope.focus);
      const hours = m.now.items.filter(t => t.time).map(t => Number(t.time.slice(0, 2)));
      const hourCounts = {};
      hours.forEach(hr => { hourCounts[hr] = (hourCounts[hr] || 0) + 1; });
      const topHour = hours.length >= 3 ? Object.entries(hourCounts).sort((a, b) => b[1] - a[1])[0][0] : null;
      const insight = [
        gap ? `A quiet stretch from ${dayShort(addDays(start, gap[0] - 1))} to ${dayShort(addDays(start, gap[1] - 1))}.` : '',
        topHour !== null ? `Most often around ${topHour}:00.` : ''
      ].filter(Boolean).join(' ');
      const id = 'habit:' + m.key;
      const actions = [];
      if (m.cat === 'none') actions.push({ label: 'Sort as wants', run: () => sortMerchant(m.key, 'wants') });
      return {
        id, type: 'habit', kind: 'Habit', tone: toneFor(delta, usual, m.history), score: Math.abs(delta) + 15,
        title: m.now.n === 0 ? `No ${m.label} in ${periodName(scope.focus)}${scope.partial ? ' so far' : ''}`
          : perWeek >= 4.5 ? `${m.label}, almost every day`
            : perWeek < 1.5 ? `${m.label}, about once a week`
              : `${m.label}, about ${Math.round(perWeek)} times a week`,
        delta: signedMoney(delta),
        text: `${plural(m.now.n, 'visit')}, ${wholeMoney(m.now.total)} in ${periodName(scope.focus)}${scope.partial ? ' so far' : ''}. Usually ${wholeMoney(usual)}. About ${money(m.now.total / m.now.n)} a visit.`,
        insight, label: m.label,
        data: { start, days: periodDays(scope.focus), visits, totals: dayTotals(m.now.items, scope.focus) },
        match: t => txKey(t) === m.key && isSpend(t),
        perVisit: m.now.total / m.now.n,
        monthly: m.now.total / scope.scale,
        rule: { type: 'key', key: m.key },
        actions
      };
    });
}

function smallBuysPattern(scope) {
  const limit = state.settings.smallLimit || 10;
  const match = t => isSpend(t) && !t.oneOff && t.amount <= limit;
  const now = itemsInPeriod(scope.focus).filter(match).sort((a, b) => eventDate(a).localeCompare(eventDate(b)));
  if (now.length < 10) return null;
  const total = sumOf(now);
  const usual = avg(scope.usual.map(k => sumOf(itemsInPeriod(k).filter(match)))) * scope.scale;
  const values = scope.months.map(k => sumOf(itemsInPeriod(k).filter(match)));
  const delta = total - usual;
  const growing = values.length >= 3 && !scope.partial && values.every((v, i) => i === 0 || v > values[i - 1]);
  const topNames = groupOutflow(now).sort((a, b) => b.total - a.total).slice(0, 3).map(g => g.label);
  const columns = scope.months.map(k => {
    const items = itemsInPeriod(k).filter(match);
    return { label: trendLabel(k), count: items.length, total: sumOf(items), focus: k === scope.focus };
  });
  const tone = toneFor(delta, usual, usualHistory(scope, match));
  const perDay = now.length / Math.max(1, elapsedDays(scope.focus));
  return {
    id: 'leak:small', type: 'leak', kind: 'Leak', tone, score: Math.abs(delta) + 20,
    title: growing ? 'Small buys keep growing' : tone === 'worse' ? 'Small buys are up' : tone === 'better' ? 'Fewer small buys' : 'Small buys, as usual',
    delta: signedMoney(delta),
    text: `${now.length} buys under ${wholeMoney(limit)} came to ${wholeMoney(total)} in ${periodName(scope.focus)}${scope.partial ? ' so far' : ''}. Usually ${wholeMoney(usual)}.`,
    insight: `${growing ? `Up every ${periodWord()}. ` : ''}About ${perDay >= 1.5 ? Math.round(perDay) : perDay.toFixed(1)} a day, ${money(total / now.length)} each on average, mostly at ${topNames.join(', ')}.`,
    data: { amounts: now.map(t => t.amount), total, limit, columns, usual: usual / scope.scale },
    match, halve: total / 2, monthly: total / scope.scale, rule: { type: 'small', limit },
    actions: []
  };
}

// Big payments that are not regular and unusual for their merchant probably won't come back.
function bigPaymentsPattern(scope, regular) {
  const byKey = new Map();
  for (const t of state.transactions) {
    if (!isSpend(t)) continue;
    if (!byKey.has(txKey(t))) byKey.set(txKey(t), []);
    byKey.get(txKey(t)).push(t.amount);
  }
  const repeats = t => state.transactions.some(o => o !== t && o.date && SPEND_ONLY.includes(o.cat)
    && Math.abs(o.amount - t.amount) <= t.amount * 0.03 && findPeriodIndex(parseISO(o.date)) !== findPeriodIndex(parseISO(t.date)));
  const pool = [...new Set([...scope.usual.slice(-ESTIMATE_PERIODS), scope.focus, scope.cur])].flatMap(itemsInPeriod);
  const pending = new Set(ownAccountCandidates().map(c => c.iban));
  // How big counts as "maybe a one-off" moves with your answers: lots of "not a one-off" raises it.
  const askFrom = BIG_PAYMENT * (typeof strictness === 'function' ? strictness('check:big') : 1);
  const found = pool.filter(t => isSpend(t) && t.amount >= askFrom && !t.oneOff && !t.oneOffChecked && !t.split && !regular.has(txKey(t)) && !pending.has(accountIban(t.key))
    && ((byKey.get(txKey(t)) || []).length <= 2 || t.amount > 2 * median(byKey.get(txKey(t)))) && !repeats(t))
    .sort((a, b) => b.amount - a.amount).slice(0, 4);
  if (!found.length) return null;
  const total = sumOf(found);
  const usualMonth = avg(scope.usual.map(usualOutAt));
  const ids = new Set(found.map(t => t.id));
  const one = found.length === 1;
  return {
    id: 'check:big', type: 'spike', kind: 'Needs an answer', tone: 'check', score: 900,
    title: one ? `Was ${displayName(found[0].name)} a one-off?` : `${found.length} big payments: were they one-offs?`,
    delta: wholeMoney(total),
    text: `While they count as usual, your usual ${periodWord()} looks about ${wholeMoney(total / Math.max(1, scope.usual.length))} pricier than it is.`,
    data: { items: found.map(t => [`${dayShort(parseISO(t.date))} · ${displayName(t.name)}`, t.amount]), ref: [`A whole usual ${periodWord()}`, usualMonth] },
    match: t => ids.has(t.id),
    actions: one
      ? [{ label: 'It was a one-off', run: () => markOneOffs(found) }, { label: 'Not a one-off', run: () => { found[0].oneOffChecked = true; save(); render(); } }]
      : [{ label: 'Answer one by one', run: () => openOneOffRound(found) }, { label: 'All were one-offs', run: () => markOneOffs(found) }]
  };
}

// A merchant you never paid before, several times this period.
function newPatterns(scope, regular, habits) {
  const start = periodStart(scope.focus);
  const firstSeen = new Map();
  for (const t of state.transactions) if (isSpend(t)) { const k = txKey(t); if (!firstSeen.has(k) || t.date < firstSeen.get(k)) firstSeen.set(k, t.date); }
  return groupOutflow(itemsInPeriod(scope.focus).filter(t => isSpend(t) && !t.oneOff && !regular.has(txKey(t))))
    .filter(g => g.items.length >= NEW_MIN_VISITS && g.total >= 15 && parseISO(firstSeen.get(g.key)) >= start)
    .slice(0, 2)
    .map(g => {
      const visits = visitDays(g.items, scope.focus);
      const span = visits[visits.length - 1] - visits[0];
      const dates = g.items.map(eventDate).sort();
      const habit = habits[0];
      const skipped = habit && !habit.data.visits.some(d => d >= visits[0] && d <= visits[visits.length - 1]);
      const later = scope.focus < scope.cur && itemsInPeriod(scope.cur).some(t => txKey(t) === g.key);
      const week = span <= 7;
      return {
        id: 'new:' + g.key, type: 'cluster', kind: 'New', tone: 'worse', score: g.total + 10,
        title: week ? `${g.label}, all in one week` : `${g.label} is new`,
        delta: signedMoney(g.total),
        text: `${plural(g.items.length, 'visit')}, ${wholeMoney(g.total)} between ${dayShort(parseISO(dates[0]))} and ${dayShort(parseISO(dates[dates.length - 1]))}. Never before${scope.focus < scope.cur ? (later ? '' : `, none in ${periodName(scope.cur)} so far`) : ''}.`,
        insight: skipped ? `Below the line is your ${habit.label} spending: ${g.label} came while you skipped ${habit.label}. A change of routine, not a new habit?` : '',
        data: { start, days: periodDays(scope.focus), visits, totals: dayTotals(g.items, scope.focus), label: g.label, other: habit ? habit.data.totals : null, otherLabel: habit ? habit.label : '' },
        match: t => txKey(t) === g.key && isSpend(t),
        skip: g.total,
        rule: { type: 'key', key: g.key },
        actions: week ? [{ label: 'It was a one-off week', run: () => markOneOffs(g.items) }] : []
      };
    });
}

function trendPattern(scope, { id, kind, label, match, rule, goal, titles, minUsual = 30 }) {
  const values = scope.months.map(k => sumOf(itemsInPeriod(k).filter(match)));
  const now = sumOf(itemsInPeriod(scope.focus).filter(match));
  const usual = avg(scope.usual.map(k => sumOf(itemsInPeriod(k).filter(match)))) * scope.scale;
  if (usual < minUsual && now < minUsual) return null;
  const delta = now - usual;
  const tone = toneFor(delta, usual, usualHistory(scope, match));
  return {
    id, type: 'trend', kind, tone, score: Math.abs(delta),
    title: titles[tone],
    delta: signedMoney(delta),
    text: `${wholeMoney(now)} in ${periodName(scope.focus)}${scope.partial ? ' so far' : ''}, where ${wholeMoney(usual)} is usual.${goal ? ` Your goal is ${wholeMoney(goal)}.` : ''}`,
    label,
    data: { values, labels: scope.months.map(trendLabel), usual: usual / scope.scale, goal },
    match, rule, keep: Math.max(0, usual - now), level: now / scope.scale,
    actions: []
  };
}

function groceriesPattern(scope) {
  const match = t => isSpend(t) && !t.oneOff && GROCERY_RX.test(t.name || '');
  const shops = merchantStats(scope, match).filter(m => m.now.n || m.usualN);
  if (shops.length < 2) return null;
  const now = shops.reduce((s, m) => s + m.now.total, 0);
  const usual = shops.reduce((s, m) => s + m.usualT, 0) * scope.scale;
  if (now < 30 && usual < 30) return null;
  const topNow = shops.slice().sort((a, b) => b.now.total - a.now.total)[0];
  const topUsual = shops.slice().sort((a, b) => b.usualT - a.usualT)[0];
  const delta = now - usual;
  return {
    id: 'shift:groceries', type: 'compare', kind: 'Habit', tone: toneFor(delta, usual, usualHistory(scope, match)), score: Math.abs(delta) + 5,
    title: topNow !== topUsual ? `Groceries moved to ${topNow.label}` : `Groceries: mostly ${topNow.label}`,
    delta: signedMoney(delta),
    text: `${wholeMoney(now)} on groceries in ${periodName(scope.focus)}${scope.partial ? ' so far' : ''}. Usually ${wholeMoney(usual)}.`,
    data: { rows: shops.sort((a, b) => b.now.total - a.now.total).slice(0, 4).map(m => [`${m.label} · ${plural(m.now.n, 'visit')}`, m.now.total, m.usualT * scope.scale]) },
    match, actions: []
  };
}

function fixedPattern() {
  const bills = findRecurring().filter(r => r.kind === 'bill');
  if (!bills.length) return null;
  const items = bills.map(r => [r.label, r.amount * r.perPeriod]).sort((a, b) => b[1] - a[1]);
  const total = items.reduce((s, x) => s + x[1], 0);
  const subs = bills.filter(r => r.cat === 'wants').reduce((s, r) => s + r.amount * r.perPeriod, 0);
  const keys = new Set(bills.flatMap(r => r.keys));
  return {
    id: 'fixed', type: 'fixed', kind: 'Fixed costs', tone: 'same', score: 30,
    title: `${wholeMoney(total)} a ${periodWord()} is already spoken for`,
    delta: '= usual',
    text: `${plural(bills.length, 'regular payment')}.${subs ? ` ${wholeMoney(subs)} of it is subscriptions.` : ''}`,
    data: { items },
    match: t => keys.has(txKey(t)) && isSpend(t),
    actions: []
  };
}

function rhythmPattern(scope) {
  const NAMES = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];
  const items = [...new Set([...scope.usual, scope.focus])].flatMap(itemsInPeriod).filter(t => isSpend(t) && !t.oneOff && t.spentOn);
  if (items.length < 30) return null;
  const days = Array(7).fill(0);
  const dates = Array.from({ length: 7 }, () => new Map());
  for (const t of items) {
    const d = (parseISO(t.spentOn).getDay() + 6) % 7;
    days[d] += t.amount;
    dates[d].set(t.spentOn, (dates[d].get(t.spentOn) || 0) + t.amount);
  }
  const total = days.reduce((a, b) => a + b, 0);
  const hi = days.indexOf(Math.max(...days));
  const lo = days.indexOf(Math.min(...days));
  const busy = days[hi] / total - 1 / 7 > 1 / 7 - days[lo] / total;
  const peakDay = [...dates[hi].entries()].sort((a, b) => b[1] - a[1])[0];
  const oneDay = peakDay && peakDay[1] / days[hi] > 0.4;
  const pick = busy ? hi : lo;
  return {
    id: 'rhythm', type: 'rhythm', kind: 'Rhythm', tone: 'same', score: 20,
    title: busy ? `${NAMES[hi]} are your busiest day` : `${NAMES[lo]} are your quiet day`,
    delta: `${percent(days[pick], total)}%`,
    text: busy
      ? `${percent(days[hi], total)}% of your card spending, where an even week would be 14%.${oneDay ? ` Mostly because of one ${NAMES[hi].slice(0, -1)}, ${dayShort(parseISO(peakDay[0]))}.` : ''}`
      : `${percent(days[lo], total)}% of your card spending.${oneDay ? ` ${NAMES[hi]} look busiest, but mostly because of one day, ${dayShort(parseISO(peakDay[0]))}.` : ` ${NAMES[hi]} are the busiest.`}`,
    data: { days },
    match: t => isSpend(t) && !!t.spentOn,
    actions: []
  };
}

function limitPatterns() {
  return state.limits.map(limit => ({ limit, ...limitProgress(limit) })).filter(x => x.ratio >= NEARLY_AT_LIMIT).map(({ limit, spent, ratio, left }) => ({
    id: 'limit:' + limit.id, type: 'spike', kind: 'Limit', tone: ratio > 1 ? 'worse' : 'check', score: 800 + ratio,
    title: `${limit.name}: ${ratio > 1 ? 'over the limit' : 'nearly at the limit'}`,
    delta: `${Math.round(ratio * 100)}%`,
    text: left >= 0 ? `${wholeMoney(left)} left of ${wholeMoney(limit.amount)} this ${periodWord()}.` : `${wholeMoney(-left)} over your ${wholeMoney(limit.amount)} limit.`,
    data: { items: [['Spent so far', spent]], ref: ['Your limit', limit.amount] },
    match: t => isSpend(t) && limitItems(limit, [t]).length > 0,
    actions: [{ label: 'Change goals', run: openLimitSettings }]
  }));
}

// A regular payment whose latest amount differs from what it used to cost.
function priceChangePatterns() {
  const yearly = isMonthly() ? 12 : 365 / periodDays(currentIndex());
  return findRecurring().filter(r => r.kind === 'bill' && r.history && r.perPeriod === 1 && r.history.length >= 3).map(r => {
    // A steady price that moved to a new steady price, however many payments have come at it since.
    const step = stepChange(r.history.map(x => x.amount), 0.03);
    if (!step) return null;
    const before = step.before, last = step.after;
    const diff = last - before;
    if (Math.abs(diff) < Math.max(0.5, before * 0.04)) return null;
    const up = diff > 0;
    const shown = r.history.slice(-6);
    const since = parseISO(r.history[step.at].date);
    return {
      id: 'price:' + r.key, type: 'price', kind: 'Price', tone: up ? 'worse' : 'better', score: Math.abs(diff) * yearly + 25,
      title: up ? `${r.label} costs more now` : `${r.label} got cheaper`,
      delta: `${up ? '+' : '−'}${money(Math.abs(diff))}`,
      text: `${money(before)} → ${money(last)} from ${dayShort(since)}. About ${wholeMoney(Math.abs(diff) * yearly)} a year ${up ? 'more' : 'less'}.`,
      insight: up ? 'Prices of subscriptions creep up quietly. Still worth it at the new price?' : '',
      data: { values: shown.map(x => x.amount), labels: shown.map(x => parseISO(x.date).toLocaleDateString(undefined, { month: 'short' })), usual: before, exact: true },
      match: t => r.keys.includes(txKey(t)) && isSpend(t),
      actions: []
    };
  }).filter(Boolean);
}

const PAYDAY_WEEK = 7;

// Whether money goes faster in the first week after your salary arrives than in the rest of the month.
function paydayPattern(regular) {
  const salary = findRecurring().filter(r => r.kind === 'income' && r.perPeriod === 1).sort((a, b) => b.amount - a.amount)[0];
  if (!salary) return null;
  const paydays = [...new Set(state.transactions.filter(t => t.cat === 'income' && salary.keys.includes(txKey(t)) && Math.abs(t.amount) >= salary.amount * 0.5).map(t => t.date))].sort();
  if (paydays.length < 3) return null;
  const everyday = t => isSpend(t) && !t.oneOff && t.amount < BIG_PAYMENT && !regular.has(txKey(t));
  const byDay = new Map();
  for (const t of state.transactions) if (everyday(t)) byDay.set(eventDate(t), (byDay.get(eventDate(t)) || 0) + t.amount);
  const cycles = [];
  for (let i = 0; i < paydays.length - 1; i++) {
    const start = parseISO(paydays[i]);
    const length = Math.round((parseISO(paydays[i + 1]) - start) / DAY_MS);
    if (length >= 20 && length <= 40) cycles.push(Array.from({ length }, (_, d) => byDay.get(toISO(addDays(start, d))) || 0));
  }
  if (cycles.length < 2) return null;
  const total = list => list.reduce((a, b) => a + b, 0);
  const first = avg(cycles.map(c => total(c.slice(0, PAYDAY_WEEK)) / PAYDAY_WEEK));
  const rest = avg(cycles.map(c => total(c.slice(PAYDAY_WEEK)) / (c.length - PAYDAY_WEEK)));
  if (rest <= 0 || first <= 0) return null;
  const ratio = first / rest;
  // Is the payday week further from the rest than your ordinary weeks are from each other? About two standard errors,
  // so plain chance doesn't get called a habit.
  const weekRates = cycles.flatMap(c => Array.from({ length: Math.floor((c.length - PAYDAY_WEEK) / 7) }, (_, w) => total(c.slice(PAYDAY_WEEK + w * 7, PAYDAY_WEEK + w * 7 + 7)) / 7));
  const noise = Math.max(rest * 0.1, 2 * swing(weekRates, rest) / Math.sqrt(cycles.length));
  const tone = first - rest > noise ? 'worse' : rest - first > noise ? 'better' : 'same';
  const longest = Math.max(...cycles.map(c => c.length));
  const perDay = Array.from({ length: longest }, (_, d) => avg(cycles.filter(c => d < c.length).map(c => c[d])));
  const weeks = paydays.slice(0, -1).map(d => [d, toISO(addDays(parseISO(d), PAYDAY_WEEK - 1))]);
  return {
    id: 'payday', type: 'payday', kind: 'Rhythm', tone, score: Math.abs(first - rest) * PAYDAY_WEEK + 10,
    title: tone === 'worse' ? 'Money goes faster after payday' : tone === 'better' ? 'You take it easy after payday' : Math.abs(ratio - 1) >= 0.1 ? 'No clear payday effect yet' : 'Payday doesn\'t change your spending',
    delta: `${ratio >= 1 ? '+' : '−'}${percent(Math.abs(first - rest), rest)}%`,
    text: `In the week after your pay arrives you spend about ${money(first)} a day, against ${money(rest)} a day for the rest of the ${periodWord()}.`,
    insight: tone === 'worse'
      ? `That first week costs about ${wholeMoney((first - rest) * PAYDAY_WEEK)} more than an average one. Based on ${plural(cycles.length, 'pay cycle')}, without bills and big payments.`
      : `Based on ${plural(cycles.length, 'pay cycle')}, without bills and big payments.`,
    data: { perDay, first, rest },
    match: t => everyday(t) && weeks.some(([a, b]) => eventDate(t) >= a && eventDate(t) <= b),
    actions: []
  };
}

/* ---------- The bigger picture: income, saving, quiet days, people and time ---------- */

const allOutAt = index => sumOf(itemsInPeriod(index).filter(t => SPEND_ONLY.includes(t.cat) && t.amount > 0));

// A period with clearly more income than usual: how much of the extra was saved and how much was spent.
function windfallPattern(scope) {
  if (scope.partial) return null;
  const others = scope.usual.filter(k => k !== scope.focus);
  if (!others.length) return null;
  const income = receivedAt(scope.focus);
  const usualIncome = avg(others.map(receivedAt));
  const extra = income - usualIncome;
  if (usualIncome <= 0 || extra < Math.max(200, usualIncome * 0.3)) return null;
  const saved = savedAt(scope.focus), usualSaved = avg(others.map(savedAt));
  const spent = allOutAt(scope.focus), usualSpent = avg(others.map(allOutAt));
  const kept = Math.max(0, saved - usualSaved);
  const share = Math.min(1, kept / extra);
  const name = periodName(scope.focus);
  const bigOut = itemsInPeriod(scope.focus).filter(t => isSpend(t) && t.amount >= BIG_PAYMENT).sort((a, b) => b.amount - a.amount).slice(0, 2);
  return {
    id: 'windfall', type: 'compare', kind: 'Income', tone: share >= 0.5 ? 'better' : share < 0.25 ? 'worse' : 'same', score: extra * (1 - share) / 4 + 50,
    title: share < 0.25 ? `Extra income in ${name} didn't stick` : `You kept ${percent(kept, extra)}% of the extra income`,
    delta: signedMoney(extra),
    text: `${wholeMoney(income)} came in, ${wholeMoney(extra)} more than usual. Saving went ${saved >= usualSaved ? 'up' : 'down'} by ${wholeMoney(Math.abs(saved - usualSaved))}, spending ${spent >= usualSpent ? 'up' : 'down'} by ${wholeMoney(Math.abs(spent - usualSpent))}.`,
    insight: `${bigOut.length ? `Most of it went on ${bigOut.map(t => `${displayName(t.name)} (${wholeMoney(t.amount)})`).join(' and ')}. ` : ''}Moving part of extra money to savings the day it arrives is the easiest way to keep it.`,
    data: { rows: [['Came in', income, usualIncome], ['Spent', spent, usualSpent], ['Saved', Math.max(0, saved), Math.max(0, usualSaved)]] },
    match: t => t.cat === 'income' || t.cat === 'savings',
    actions: []
  };
}

// Days without any everyday spending. Bills, saving and big one-offs don't count.
function noSpendPattern(scope, regular) {
  const everyday = t => isSpend(t) && !t.oneOff && !regular.has(txKey(t)) && t.amount < BIG_PAYMENT;
  const busy = new Set(state.transactions.filter(everyday).map(eventDate));
  const count = k => {
    const start = periodStart(k);
    let free = 0, streak = 0, best = 0;
    for (let d = 0; d < elapsedDays(k); d++) {
      if (busy.has(toISO(addDays(start, d)))) streak = 0;
      else { free++; best = Math.max(best, ++streak); }
    }
    return { free, best };
  };
  if (!scope.usual.length) return null;
  const now = count(scope.focus);
  const usualFull = avg(scope.usual.map(k => count(k).free));
  const usual = usualFull * scope.scale;
  const best = Math.max(now.best, ...scope.usual.map(k => count(k).best));
  const spendDays = scope.usual.reduce((s, k) => s + elapsedDays(k) - count(k).free, 0);
  const perDay = spendDays ? scope.usual.reduce((s, k) => s + sumOf(itemsInPeriod(k).filter(everyday)), 0) / spendDays : 0;
  const name = periodName(scope.focus);
  const tone = now.free >= usual + 1.5 ? 'better' : now.free <= usual - 1.5 || (now.free < 2 && usual < 2) ? 'worse' : 'same';
  return {
    id: 'nospend', type: 'days', kind: 'Rhythm', tone, score: tone === 'worse' ? 60 : 25,
    title: now.free === 0 ? `Not one day without spending in ${name}` : `${plural(now.free, 'day')} without spending in ${name}${scope.partial ? ' so far' : ''}`,
    delta: `${now.free} of ${elapsedDays(scope.focus)}`,
    text: `Usually ${Math.round(usual * 10) / 10}. Your longest stretch without spending was ${plural(best, 'day')}.`,
    insight: perDay ? `Bills and saving don't count. On a day you spend, it's about ${money(perDay)}, so one no-spend day a week is worth about ${wholeMoney(perDay * 52 / 12)} a month.` : '',
    data: { columns: scope.months.map(k => ({ label: trendLabel(k), total: count(k).free, focus: k === scope.focus, note: k === scope.focus && scope.partial ? 'so far' : '' })), usual: usualFull },
    match: everyday,
    actions: []
  };
}

// What your biggest everyday habits cost over a whole year at your usual pace.
function yearlyPattern(scope, regular) {
  const perYear = isMonthly() ? 12 : 365 / periodDays(scope.cur);
  const top = merchantStats(scope, t => isSpend(t) && !t.oneOff && t.cat !== 'needs' && t.amount < BIG_PAYMENT && !isCashTx(t) && !regular.has(txKey(t)) && !GROCERY_RX.test(t.name || ''))
    .filter(m => scope.usual.filter(k => m.by.has(k)).length >= 2)
    .map(m => ({ m, yearly: m.usualT * perYear }))
    .filter(x => x.yearly >= 100)
    .sort((a, b) => b.yearly - a.yearly).slice(0, 4);
  if (!top.length) return null;
  const total = top.reduce((s, x) => s + x.yearly, 0);
  const savedYear = Math.max(0, avg(scope.usual.map(savedAt)) * perYear);
  const keys = new Set(top.map(x => x.m.key));
  return {
    id: 'yearly', type: 'spike', kind: 'Per year', tone: 'same', score: top[0].yearly / 12 + 15,
    title: `${top[0].m.label} costs about ${wholeMoney(top[0].yearly)} a year`,
    delta: wholeMoney(total),
    text: `At your usual pace, your ${top.length > 1 ? `${top.length} biggest everyday habits come` : 'biggest everyday habit comes'} to ${wholeMoney(total)} a year.`,
    insight: `${savedYear > 0 ? `That's ${(total / savedYear).toFixed(1)} times what you save in a year. ` : ''}A quarter less of ${top[0].m.label} alone frees ${wholeMoney(top[0].yearly / 4)} a year.`,
    data: { items: top.map(x => [x.m.label, x.yearly]), ref: ['What you save in a year', savedYear] },
    match: t => keys.has(txKey(t)) && isSpend(t),
    actions: []
  };
}

// Transfers to other accounts (people, landlords, small firms): who gets money from you and how often.
function peoplePattern(scope) {
  const isTransfer = t => (t.key || '').startsWith('p:') && SPEND_ONLY.includes(t.cat) && t.amount > 0;
  const names = state.settings.names || {};
  const byAccount = k => {
    const map = new Map();
    for (const t of itemsInPeriod(k).filter(isTransfer)) {
      const iban = accountIban(t.key) || t.key;
      const g = map.get(iban) || { iban, total: 0, n: 0, latest: '', label: '', named: false };
      g.total += t.amount;
      g.n++;
      if (names[t.key]) { g.label = names[t.key]; g.named = true; }
      if (!g.named && t.date >= g.latest) { g.latest = t.date; g.label = displayName(t.name).replace(/^Payment to /, ''); }
      map.set(iban, g);
    }
    return map;
  };
  const now = byAccount(scope.focus);
  const usualMaps = scope.usual.map(byAccount);
  const sumMap = map => [...map.values()].reduce((s, g) => s + g.total, 0);
  const nowTotal = sumMap(now);
  const usual = avg(usualMaps.map(sumMap)) * scope.scale;
  if (nowTotal < 50 && usual < 50) return null;
  const usualFor = iban => avg(usualMaps.map(m => (m.get(iban) || { total: 0 }).total)) * scope.scale;
  const top = [...now.values()].sort((a, b) => b.total - a.total);
  const delta = nowTotal - usual;
  const transfers = top.reduce((s, g) => s + g.n, 0);
  return {
    id: 'people', type: 'compare', kind: 'Transfers', tone: toneFor(delta, usual, usualMaps.map(m => sumMap(m) * scope.scale)), score: Math.abs(delta) / 4 + 20,
    title: `${wholeMoney(nowTotal)} sent to ${plural(now.size, 'account')} in ${periodName(scope.focus)}`,
    delta: signedMoney(delta),
    text: `${plural(transfers, 'transfer')}${scope.partial ? ' so far' : ''}. Usually ${wholeMoney(usual)}.`,
    insight: `Rent and bills you pay by transfer are in here too.${top.some(g => !g.named) ? ' Give an account a name in its details to see who it is.' : ''}`,
    data: { rows: top.slice(0, 4).map(g => [`${g.label} · ${g.n}×`, g.total, usualFor(g.iban)]) },
    match: isTransfer,
    actions: []
  };
}

// How much you put aside each period, against your goal.
function savingsPattern(scope) {
  const values = scope.months.map(savedAt);
  if (!values.some(v => v > 0)) return null;
  const now = savedAt(scope.focus);
  const usual = avg(scope.usual.map(savedAt)) * scope.scale;
  const delta = now - usual;
  const tone = { worse: 'better', better: 'worse', same: 'same' }[toneFor(delta, Math.abs(usual), scope.usual.map(k => savedAt(k) * scope.scale))];
  const goal = savingsGoal();
  const hits = scope.months.filter(k => k !== scope.focus || !scope.partial).filter(k => goal > 0 && savedAt(k) >= goal).length;
  const name = periodName(scope.focus);
  return {
    id: 'trend:saved', type: 'trend', kind: 'Saving', tone, score: Math.abs(delta) / 2 + 30,
    title: tone === 'better' ? `You saved more in ${name}` : tone === 'worse' ? `Saving slowed in ${name}` : 'Saving, as usual',
    delta: signedMoney(delta),
    text: `${wholeMoney(now)} saved in ${name}${scope.partial ? ' so far' : ''}, ${percent(now, receivedAt(scope.focus))}% of what came in. Usually ${wholeMoney(usual)}.`,
    insight: goal > 0 ? `Your goal is ${wholeMoney(goal)} a ${periodWord()}. You reached it in ${hits} of the last ${scope.months.length} ${periodWord()}s.` : '',
    label: 'saving',
    data: { values, labels: scope.months.map(trendLabel), usual: usual / scope.scale, goal },
    match: t => t.cat === 'savings',
    actions: []
  };
}

const DAY_PARTS = [[5, 11, 'mornings'], [11, 17, 'afternoons'], [17, 21, 'evenings'], [21, 29, 'late evenings']];

// When in the day the money goes, from the card payment times in your bank file.
function timeOfDayPattern(scope) {
  const periods = [...new Set([...scope.usual, scope.focus])];
  const items = periods.flatMap(itemsInPeriod).filter(t => isSpend(t) && !t.oneOff && t.time && t.amount < BIG_PAYMENT);
  if (items.length < 30) return null;
  const perHour = Array(24).fill(0);
  for (const t of items) perHour[Number(t.time.slice(0, 2)) % 24] += t.amount / periods.length;
  const total = perHour.reduce((a, b) => a + b, 0);
  const inPart = ([a, b], h) => (h >= a && h < b) || (h + 24 >= a && h + 24 < b);
  const parts = DAY_PARTS.map(part => ({ part, v: perHour.reduce((s, v, h) => s + (inPart(part, h) ? v : 0), 0) }));
  const peak = parts.slice().sort((a, b) => b.v - a.v)[0];
  const late = parts[3];
  const lateShare = late.v / total;
  const lateFocus = lateShare >= 0.1;
  const shown = lateFocus ? late : peak;
  const inShown = h => inPart(shown.part, h);
  const top = groupOutflow(items.filter(t => inShown(Number(t.time.slice(0, 2))))).sort((a, b) => b.total - a.total).slice(0, 3).map(g => g.label);
  return {
    id: 'timeofday', type: 'hours', kind: 'Rhythm', tone: lateFocus ? 'worse' : 'same', score: lateFocus ? late.v / 2 + 20 : 18,
    title: lateFocus ? `After 9 pm: about ${wholeMoney(late.v)} a ${periodWord()}` : `Most of your spending happens in the ${peak.part[2]}`,
    delta: `${percent(shown.v, total)}%`,
    text: `${percent(peak.v, total)}% of your card spending is in the ${peak.part[2]}, about ${wholeMoney(peak.v)} a ${periodWord()}. After 9 pm it's ${percent(late.v, total)}%.`,
    insight: top.length ? `Mostly ${top.join(', ')}.` : '',
    data: { perHour, peak: [shown.part[0], Math.min(24, shown.part[1])] },
    match: t => isSpend(t) && !!t.time && inShown(Number(t.time.slice(0, 2))),
    actions: []
  };
}

/* ---------- Spending groups: a finer split than needs and wants ---------- */

// Keywords match the bank text and also the plain labels the importer gives places it recognises (Fuel, Drugstore,
// Public transport…), so a place the app has already named never comes back as "What is Fuel?".
const SPEND_GROUPS = [
  { id: 'groceries', label: 'Groceries', rx: /lidl|tesco|billa|kaufland|coop|albert|terno|fresh|potravin|penny|carrefour|globus|jednota|\bdm\b|drogerie|drugstore|rossmann|teta drog|groceries|supermarket|potraviny|zelenina|pekare/i },
  { id: 'eating', label: 'Eating out', rx: /restaur|bistro|caf[eé]|kaviar|coffee|\bbar\b|\bpub\b|pizz|burger|sushi|wolt|foodora|bolt food|kfc|mcdonald|starbucks|papaya|kebab|\bpho\b|ramen|jed[aá]le|pivovar|food|bufet|vietnam|kalifornan|vending|kavomat|7-eleven|bakery/i },
  { id: 'transport', label: 'Transport', rx: /bolt|uber|taxi|\bgrab\b|\bbus\b|mhd|\bdpb\b|zssk|regiojet|flixbus|leo ?express|slovnaft|\bomv\b|shell|orlen|benzina|\bmol\b|petrol|fuel|parking|parkovan|\bmrt\b|metro|train|public transport|letisk|airport|ryanair|wizz|cable car/i },
  { id: 'travel', label: 'Travel', rx: /hotel|hostel|airbnb|booking\.com|penzi[oó]n|pension|resort|museum|m[uú]zeum|galer|sightseeing|souvenir/i },
  { id: 'tobacco', label: 'Tobacco', rx: /tabak|tobacco|trafik|iqos|vape|\bcbd\b/i },
  { id: 'shopping', label: 'Shopping', rx: /alza|amazon|zara|h&m|ikea|temu|shein|aliexpress|notino|datart|decathlon|reserved|primark|zalando|about you|\bnay\b|new yorker|\btedi\b|\bobi\b|deichmann|\bkik\b/i },
  { id: 'fun', label: 'Fun and subscriptions', rx: /kino|cinema|divadlo|theat|concert|koncert|netflix|spotify|steam|playstation|xbox|google one|icloud|apple\.com|youtube|hbo|disney|ticket|vstupen|fitness|\bgym\b/i },
  { id: 'health', label: 'Health', rx: /lek[aá]r|pharm|lek[aá]re|apotek|dr\.? ?max|benu|veterin|vy[sš]etr|zub[aá]r|dental|optik/i },
  { id: 'cash', label: 'Cash' },
  { id: 'home', label: 'Home and bills', rx: /\brent\b|n[aá]jom|hypot[eé]k|insurance|poist|internet|phone|telekom|\borange\b|\bo2\b|\bswan\b|\bupc\b|magio|slovanet|\bzse\b|\bspp\b|\bvse\b|\bssp\b|vod[aá]r|energ|elektr/i },
  { id: 'transfers', label: 'Transfers' },
  { id: 'other', label: 'Other' }
];
const groupLabel = id => (SPEND_GROUPS.find(g => g.id === id) || SPEND_GROUPS[SPEND_GROUPS.length - 1]).label;

// The group you picked for a merchant wins; otherwise cash, then keywords, then regular bills, then places that
// behave like ones already in a group, then account transfers.
function directGroup(t) {
  const picked = (state.settings.groups || {})[txKey(t)];
  if (picked) return picked;
  if (isCashTx(t)) return 'cash';
  const name = `${displayName(t.name)} ${t.name || ''}`;
  const hit = SPEND_GROUPS.find(g => g.rx && g.rx.test(name));
  return hit ? hit.id : null;
}

function groupOf(t, regular) {
  const key = txKey(t);
  const direct = directGroup(t);
  if (direct) return direct;
  const name = `${displayName(t.name)} ${t.name || ''}`;
  if (regular.has(key) || t.cat === 'needs' && /rent|n[aá]jom/i.test(name)) return 'home';
  // A place nobody named goes where the learned model is sure it belongs.
  const learned = typeof learnedGroup === 'function' ? safely('learned group', () => learnedGroup(key)) : null;
  if (learned) return learned;
  const near = typeof embeddingGroup === 'function' ? safely('similar merchants', () => embeddingGroup(key, directGroup)) : null;
  if (near) return near;
  if (key.startsWith('p:')) return 'transfers';
  return 'other';
}

function setMerchantGroup(key, id) {
  const groups = state.settings.groups || (state.settings.groups = {});
  groups[key] = id;
  save();
  render();
  showToast(`Moved to ${groupLabel(id)}.`);
}

function groupsPattern(scope, regular) {
  // Everyday spending only: the big one-time payments have their own card and would drown the rest.
  const spend = t => isSpend(t) && !t.oneOff && t.amount < BIG_PAYMENT;
  const totals = k => {
    const out = {};
    for (const t of itemsInPeriod(k).filter(spend)) { const g = groupOf(t, regular); out[g] = (out[g] || 0) + t.amount; }
    return out;
  };
  const now = totals(scope.focus);
  const usualMaps = scope.usual.map(totals);
  const usualOf = id => avg(usualMaps.map(m => m[id] || 0)) * scope.scale;
  const total = Object.values(now).reduce((a, b) => a + b, 0);
  if (total < 50) return null;
  const ids = SPEND_GROUPS.map(g => g.id).filter(id => (now[id] || 0) >= 1 || usualOf(id) >= 1);
  // A group moved when the change is clearly bigger than how much it normally swings for you.
  const historyOf = id => usualMaps.map(m => (m[id] || 0) * scope.scale);
  const moves = ids.filter(id => !['other', 'transfers', 'home'].includes(id)).map(id => ({ id, delta: (now[id] || 0) - usualOf(id), usual: usualOf(id), history: historyOf(id) }))
    .filter(m => scope.usual.length && Math.abs(m.delta) >= Math.max(20, 1.5 * swing(m.history, m.usual)))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  const mover = moves[0];
  const biggest = ids.slice().sort((a, b) => (now[b] || 0) - (now[a] || 0))[0];
  const other = now.other || 0;
  const name = periodName(scope.focus);
  const open = id => () => openSheet({ title: groupLabel(id), kind: 'Group', tone: 'same', match: t => spend(t) && groupOf(t, regular) === id, index: scope.focus });
  const shown = ids.slice().sort((a, b) => (now[b] || 0) - (now[a] || 0)).slice(0, 7);
  if (mover && !shown.includes(mover.id)) shown.splice(6, 1, mover.id);
  return {
    id: 'groups', type: 'compare', kind: 'Groups', tone: mover ? toneFor(mover.delta, mover.usual, mover.history) : 'same', score: mover ? Math.abs(mover.delta) / 3 + 20 : 15,
    title: mover ? `${groupLabel(mover.id)} ${mover.delta > 0 ? 'up' : 'down'} ${wholeMoney(Math.abs(mover.delta))} in ${name}` : `Where your money went in ${name}`,
    delta: mover ? signedMoney(mover.delta) : wholeMoney(total),
    text: `${wholeMoney(total)} of everyday spending in ${name}${scope.partial ? ' so far' : ''}. ${groupLabel(biggest)} is the biggest part, ${percent(now[biggest], total)}%. Tap a group to see what's in it.`,
    insight: other / total >= 0.15 ? `${wholeMoney(other)} (${percent(other, total)}%) isn't in a group yet. Open a merchant in Other and pick its group; it's remembered.` : '',
    data: { rows: shown.map(id => [groupLabel(id), now[id] || 0, usualOf(id), open(id)]) },
    match: spend,
    actions: []
  };
}

/* ---------- Subscriptions ---------- */

const SUB_MAX = 60;

// Small regular card payments you chose yourself, once a month or less.
function subscriptionsList() {
  return findRecurring().filter(r => r.kind === 'bill' && !r.key.startsWith('amount:') && !r.key.startsWith('p:')
    && r.amount <= SUB_MAX && r.perPeriod <= 1 && (r.cat === 'wants' || r.cat === 'none'));
}

function subscriptionsPattern() {
  const subs = subscriptionsList();
  if (!subs.length) return null;
  const perYear = isMonthly() ? 12 : 365 / periodDays(currentIndex());
  const monthly = subs.reduce((s, x) => s + x.amount * x.perPeriod, 0);
  const keys = new Set(subs.flatMap(s => s.keys));
  return {
    id: 'subs', type: 'subs', kind: 'Subscriptions', tone: 'same', score: monthly + 12,
    title: `Subscriptions: ${money(monthly)} a ${periodWord()}`,
    delta: `${wholeMoney(monthly * perYear)} a year`,
    text: `${plural(subs.length, 'subscription')}, ${wholeMoney(monthly * perYear)} a year together.`,
    insight: `Still using ${subs.length === 1 ? 'it' : subs.length === 2 ? 'both' : 'all of them'}? Each one you drop is money back every ${periodWord()}.`,
    data: { rows: subs, perYear },
    match: t => keys.has(txKey(t)) && isSpend(t),
    actions: []
  };
}

/* ---------- Your plan: the changes you chose to try ---------- */

// Plan items keep a rule rather than a pattern, so they can be followed even when the pattern no longer shows.
function ruleMatch(rule) {
  if (rule.type === 'small') return t => isSpend(t) && !t.oneOff && t.amount <= rule.limit;
  if (rule.type === 'cat') return t => t.cat === rule.cat && !t.oneOff;
  if (rule.type === 'cash') return t => isSpend(t) && !t.oneOff && isCashTx(t);
  if (rule.type === 'slice') return ruleSliceMatch(rule.slice);
  return t => txKey(t) === rule.key && isSpend(t) && !t.oneOff;
}

// Everything lives in this browser, so remind once there is new history that is not in a backup yet.
function backupPattern() {
  const last = state.settings.lastBackupAt;
  const imported = state.settings.lastImportAt;
  if (!state.transactions.length || (last && (!imported || imported <= last))) return null;
  return {
    id: 'check:backup', type: 'note', kind: 'Needs an answer', tone: 'check', score: 100,
    title: last ? 'Back up your newest imports' : 'Back up your history',
    delta: '',
    text: `Your ${plural(state.transactions.length, 'transaction')} live only on this device. A backup file keeps them safe if you clear the browser or change phones.`,
    actions: [{ label: 'Download backup', run: downloadBackup }]
  };
}

/* ---------- All patterns ---------- */

const TONE_RANK = { check: 0, worse: 1, better: 2, same: 3 };

// Each detector runs on its own: one that fails is left out instead of taking the whole feed down.
const detect = (label, run) => safely('pattern: ' + label, run, null);
const detectAll = (label, run) => safely('pattern: ' + label, run, []) || [];

function findPatterns() {
  const scope = patternScope();
  if (!state.transactions.length) return { scope, patterns: [] };
  const regular = safely('regular payments', regularKeys, new Set());
  const habits = detectAll('habits', () => habitPatterns(scope, regular));
  const shown = new Set(habits.map(h => h.id.slice(6)));
  const income = avg(scope.usual.map(receivedAt));
  const unsorted = sumOf(itemsInPeriod(scope.focus).filter(t => t.cat === 'none' && t.amount > 0));
  const spent = sumOf(itemsInPeriod(scope.focus).filter(isSpend));

  const wants = detect('wants', () => trendPattern(scope, {
    id: 'trend:wants', kind: 'Wants', label: 'wants', match: t => t.cat === 'wants' && !t.oneOff, rule: { type: 'cat', cat: 'wants' },
    goal: (state.limits.find(l => l.scope === 'bucket:wants') || {}).amount,
    titles: { worse: `Wants are up in ${periodName(scope.focus)}`, better: `Wants were lower in ${periodName(scope.focus)}`, same: 'Wants, as usual' }
  }));
  if (wants && spent > 0 && unsorted / spent > 0.2) wants.approx = true;
  const cash = detect('cash', () => trendPattern(scope, {
    id: 'trend:cash', kind: 'Cash', label: 'cash', match: t => isSpend(t) && !t.oneOff && isCashTx(t), rule: { type: 'cash' },
    titles: { worse: 'More cash than usual', better: 'Much less cash', same: 'Cash, as usual' }
  }));
  // Merchants that moved a lot, other than the ones already covered. Big one-time payments are a separate question.
  const movers = detectAll('movers', () => merchantStats(scope, t => isSpend(t) && !t.oneOff && t.amount < BIG_PAYMENT && !isCashTx(t) && !regular.has(txKey(t)) && !GROCERY_RX.test(t.name || ''))
    .filter(m => !shown.has(m.key) && m.usualT >= MOVER_MIN_USUAL && scope.usual.filter(k => m.by.has(k)).length >= 2)
    .map(m => ({ m, delta: m.now.total - m.usualT * scope.scale }))
    .filter(x => Math.abs(x.delta) >= Math.max(MOVER_MIN_CHANGE, 1.5 * swing(x.m.history, x.m.usualT * scope.scale)))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 2)
    .map(({ m }) => trendPattern(scope, {
      id: 'trend:' + m.key, kind: 'Habit', label: m.label, minUsual: 0,
      match: t => txKey(t) === m.key && isSpend(t) && !t.oneOff && t.amount < BIG_PAYMENT, rule: { type: 'key', key: m.key },
      titles: { worse: `${m.label}, up`, better: `${m.label}, down`, same: m.label }
    })));

  const all = [
    ...detectAll('needs questions', needsQuestions), ...detectAll('group questions', () => (typeof groupQuestions === 'function' ? groupQuestions() : [])), ...detectAll('spending chains', () => (typeof chainPatterns === 'function' ? chainPatterns() : [])), detect('big payments', () => bigPaymentsPattern(scope, regular)), detect('backup', backupPattern), ...detectAll('limits', limitPatterns),
    ...habits, detect('small buys', () => smallBuysPattern(scope)), ...detectAll('new merchants', () => newPatterns(scope, regular, habits)),
    wants, cash, ...movers, ...detectAll('price changes', priceChangePatterns), detect('groceries', () => groceriesPattern(scope)),
    detect('payday', () => paydayPattern(regular)), detect('fixed costs', fixedPattern), detect('weekly rhythm', () => rhythmPattern(scope)),
    detect('extra income', () => windfallPattern(scope)), detect('no-spend days', () => noSpendPattern(scope, regular)),
    detect('yearly cost', () => yearlyPattern(scope, regular)), detect('transfers', () => peoplePattern(scope)),
    detect('saving', () => savingsPattern(scope)), detect('time of day', () => timeOfDayPattern(scope)),
    detect('groups', () => groupsPattern(scope, regular)), detect('subscriptions', subscriptionsPattern),
    ...detectAll('life changes', () => lifePatterns(scope)), ...detectAll('own accounts', ownAccountPatterns), ...detectAll('time away', episodePatterns),
    ...detectAll('unusual payments', () => (typeof unusualPatterns === 'function' ? unusualPatterns() : [])),
    ...detectAll('same places', () => (typeof sameNamePatterns === 'function' ? sameNamePatterns() : [])),
    detect('day types', () => (typeof dayTypePattern === 'function' ? dayTypePattern(scope) : null))
  ].filter(Boolean);
  // A place that is part of an open "time away?" question isn't also flagged as a new habit.
  const inEpisode = new Set(all.flatMap(p => p.places || []));
  for (let i = all.length - 1; i >= 0; i--) if (all[i].id.startsWith('new:') && inEpisode.has(all[i].id.slice(4))) all.splice(i, 1);
  const shifts = detectAll('habit shifts', () => shiftPatterns(scope, regular, all));
  all.push(...shifts, ...detectAll('discovery', () => discoveryPatterns(scope, regular, [...all, ...shifts])), ...detectAll('rhythms', () => rhythmPatterns(regular)));

  // A malformed result is dropped too, so it can't break sorting or the cards.
  const patterns = all.filter(p => p && p.id && p.title && p.tone in TONE_RANK && Array.isArray(p.actions))
    .sort((a, b) => TONE_RANK[a.tone] - TONE_RANK[b.tone] || (b.score || 0) - (a.score || 0));
  return { scope, patterns };
}

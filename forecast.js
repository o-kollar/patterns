/* Looking ahead and noticing change.
   The forecast plays the rest of the period out the way your periods usually go: what you spend on each
   weekday, the costlier week after payday and the bills that haven't come yet, each on its own day.
   Life changes spot a new pay level, a new regular payment or one that stopped, and a new everyday spending level
   found by change-point detection, so "usual" keeps up with your life. */

const LIFE_PAY_CHANGE = 0.1;
const LIFE_MIN_REGULAR = 20;
const lifeSeen = () => state.settings.lifeSeen || (state.settings.lifeSeen = []);

/* ---------- Forecast ---------- */

// Average everyday spending on each weekday (0 = Monday) in your usual periods.
function weekdayRates(scope, everyday) {
  const sums = Array(7).fill(0), counts = Array(7).fill(0);
  for (const k of scope.usual) {
    const start = periodStart(k);
    const byDay = new Map();
    for (const t of itemsInPeriod(k).filter(everyday)) byDay.set(eventDate(t), (byDay.get(eventDate(t)) || 0) + t.amount);
    for (let d = 0; d < periodDays(k); d++) {
      const date = addDays(start, d);
      const wd = (date.getDay() + 6) % 7;
      sums[wd] += byDay.get(toISO(date)) || 0;
      counts[wd]++;
    }
  }
  return sums.map((s, i) => (counts[i] ? s / counts[i] : 0));
}

// Days that fall in a week right after payday: the one that just happened and the next expected one.
function paydayWeekDates(cur) {
  const dates = new Set();
  const salary = findRecurring().filter(r => r.kind === 'income' && r.perPeriod === 1).sort((a, b) => b.amount - a.amount)[0];
  if (!salary) return dates;
  const starts = [addDays(periodStart(cur), salary.offset)];
  const last = lastPayday();
  if (last) starts.push(last.date);
  for (const s of starts) for (let d = 0; d < PAYDAY_WEEK; d++) dates.add(toISO(addDays(s, d)));
  return dates;
}

function forecastPeriod(scope) {
  const cur = scope.cur;
  if (!scope.usual.length) return null;
  const regular = regularKeys();
  const everyday = t => isSpend(t) && !t.oneOff && t.amount < BIG_PAYMENT && !regular.has(txKey(t));
  // Big one-time payments can't be forecast, so they're left out on both sides of the comparison.
  const isBigOneTime = t => t.amount >= BIG_PAYMENT && !regular.has(txKey(t));
  const allSpend = t => SPEND_ONLY.includes(t.cat) && t.amount > 0 && !t.oneOff && !isBigOneTime(t);
  const start = periodStart(cur);
  const days = periodDays(cur);
  const elapsed = elapsedDays(cur);
  const items = itemsInPeriod(cur);

  // Weekday pattern, lifted in the payday week and lowered outside it, by as much as your history shows.
  const rates = weekdayRates(scope, everyday);
  const payday = paydayPattern(regular);
  const mean = avg(rates) || 1;
  const lift = payday && payday.tone !== 'same' ? { in: payday.data.first / mean, out: payday.data.rest / mean } : { in: 1, out: 1 };
  const paydayDates = paydayWeekDates(cur);

  // A learned model (weekly rhythm or regression) replaces weekday averages once it has proved more accurate on your recent weeks.
  const learnedDays = typeof predictDays === 'function' ? safely('daily model', () => predictDays(addDays(start, days - 1), paydayDates), null) : null;
  const perDay = [];
  for (let d = elapsed; d < days; d++) {
    const date = addDays(start, d);
    const iso = toISO(date);
    const learnedDay = learnedDays && learnedDays.get(iso);
    perDay.push({ day: d + 1, iso, amount: learnedDay ? learnedDay.y : rates[(date.getDay() + 6) % 7] * (paydayDates.has(iso) ? lift.in : lift.out), payday: paydayDates.has(iso) });
  }

  // Bills you usually pay that haven't come this period yet, each expected on its usual day.
  const bills = findRecurring().filter(r => r.kind === 'bill' && !items.some(t => r.keys.includes(txKey(t))))
    .map(r => ({ label: r.label, amount: r.amount * r.perPeriod, day: Math.min(days, Math.max(elapsed + 1, r.offset + 1)) }));
  const newOnes = newRegularPayments(scope).filter(n => !items.some(t => txKey(t) === n.key))
    .map(n => ({ label: n.label, amount: n.amount, day: Math.min(days, Math.max(elapsed + 1, n.day)) }));
  const upcoming = [...bills, ...newOnes].sort((a, b) => a.day - b.day);

  const everydayNow = sumOf(items.filter(everyday));
  const everydayLeft = perDay.reduce((s, x) => s + x.amount, 0);
  const billsLeft = upcoming.reduce((s, b) => s + b.amount, 0);
  const spentNow = sumOf(items.filter(allSpend));
  const bigNow = sumOf(items.filter(t => SPEND_ONLY.includes(t.cat) && t.amount > 0 && isBigOneTime(t)));
  const total = spentNow + everydayLeft + billsLeft;
  const usualTotals = scope.usual.map(k => sumOf(itemsInPeriod(k).filter(allSpend)));
  const usualTotal = avg(usualTotals);
  const income = periodIncomeAt(cur).amount;
  // How the rest could go, from your real weeks replayed thousands of times. With too little history, the usual
  // month-to-month swing instead, narrowing as the period runs out.
  const runs = typeof simulateRest === 'function' ? safely('forecast ranges', () => simulateRest(perDay), null) : null;
  const fixed = spentNow + billsLeft;
  let low, high, odds = null;
  if (runs) {
    low = fixed + percentile(runs, 0.1);
    high = fixed + percentile(runs, 0.9);
    const goal = savingsGoal();
    odds = {
      underUsual: chanceAtMost(runs, usualTotal - fixed),
      goal: goal > 0 && income > 0 ? chanceAtMost(runs, income - bigNow - goal - fixed) : null,
      goalAmount: goal
    };
  } else {
    const spread = swing(usualTotals, usualTotal) * Math.sqrt((days - elapsed) / days);
    low = total - spread;
    high = total + spread;
  }
  const range = Math.max(1, (high - low) / 2);
  const paydayExtra = perDay.filter(x => x.payday).reduce((s, x) => s + x.amount, 0) - perDay.filter(x => x.payday).length * mean;

  // Hero line: everyday spending so far, then the expected days and the smaller bills on their days.
  const path = [];
  let run = 0;
  for (const x of perDay) {
    run += x.amount + upcoming.filter(b => b.day === x.day && b.amount < BIG_PAYMENT).reduce((s, b) => s + b.amount, 0);
    path.push([x.day, run]);
  }

  return {
    cur, days, elapsed, total, usualTotal, range, low: Math.max(spentNow, low), high, odds, simulated: !!runs, income, spentNow, bigNow, everydayNow, everydayLeft, billsLeft, upcoming,
    pastDays: dayTotals(items.filter(everyday), cur).slice(0, elapsed),
    futureDays: perDay,
    paydayExtra: payday && payday.tone === 'worse' && paydayExtra > 5 ? paydayExtra : 0,
    savedNow: savedAt(cur), leftOver: income - total - bigNow - savedAt(cur), path, diff: total - usualTotal
  };
}

/* ---------- Life changes ---------- */

// The main salary went to a new level and stayed there, or just arrived at one.
function payChange() {
  const salary = findRecurring().filter(r => r.kind === 'income' && r.perPeriod === 1 && r.history).sort((a, b) => b.amount - a.amount)[0];
  if (!salary || salary.history.length < 3) return null;
  // The latest step to a new steady pay, however many payments have come at it: asked about once, not every month.
  const step = stepChange(salary.history.map(x => x.amount), 0.05);
  if (!step || Math.abs(step.after - step.before) < Math.max(100, step.before * LIFE_PAY_CHANGE)) return null;
  const first = salary.history[step.at];
  return { id: `life:pay:${first.date}`, label: salary.label, from: step.before, to: step.after, date: first.date, times: salary.history.length - step.at };
}

// Payments to the same place, about the same amount, in each of the last two periods and never before.
function newRegularPayments(scope) {
  const recent = [scope.cur - 1, scope.cur];
  const earlier = new Set();
  const by = new Map();
  for (const t of state.transactions) {
    if (!SPEND_ONLY.includes(t.cat) || t.amount <= 0 || t.oneOff || !t.date) continue;
    const k = findPeriodIndex(parseISO(t.date));
    if (k < recent[0]) { earlier.add(txKey(t)); continue; }
    if (!by.has(txKey(t))) by.set(txKey(t), []);
    by.get(txKey(t)).push({ t, k });
  }
  const regular = regularKeys();
  return [...by.entries()].filter(([key, list]) => !earlier.has(key) && !regular.has(key)
    && recent.every(k => list.filter(x => x.k === k).length === 1))
    .map(([key, list]) => {
      const amounts = list.map(x => x.t.amount);
      const latest = list[list.length - 1].t;
      return { key, label: displayName(latest.name), amount: median(amounts), steady: Math.max(...amounts) <= Math.min(...amounts) * 1.25, day: parseISO(list[0].t.date).getDate(), since: list[0].t.date };
    })
    .filter(n => n.steady && n.amount >= LIFE_MIN_REGULAR && firstDataIndex() < recent[0])
    // Only once the second payment is in: the current period must already hold it.
    .filter(n => by.get(n.key).some(x => x.k === scope.cur));
}

// Something you paid every period that didn't come in the last full period and hasn't come this one yet.
function stoppedPayments(scope) {
  const cur = scope.cur;
  const by = new Map();
  for (const t of state.transactions) {
    if (!SPEND_ONLY.includes(t.cat) || t.amount <= 0 || t.oneOff || !t.date) continue;
    const k = findPeriodIndex(parseISO(t.date));
    if (k < cur - 6) continue;
    if (!by.has(txKey(t))) by.set(txKey(t), []);
    by.get(txKey(t)).push({ t, k });
  }
  return [...by.entries()].map(([key, list]) => {
    const periods = [...new Set(list.map(x => x.k))].sort((a, b) => a - b);
    const amounts = list.map(x => x.t.amount);
    const last = list.reduce((a, b) => (b.t.date > a.t.date ? b : a)).t;
    return { key, periods, amounts, last };
  }).filter(x => x.periods.length >= 2 && x.amounts.length === x.periods.length
    && x.periods.every((k, i) => i === 0 || k === x.periods[i - 1] + 1)
    && x.periods[x.periods.length - 1] === cur - 2
    && Math.max(...x.amounts) <= Math.min(...x.amounts) * 1.1 && median(x.amounts) >= 5
    // Wait until this period is past the usual payment day, so a late charge isn't taken for a stop.
    && elapsedDays(cur) > parseISO(x.last.date).getDate() + 3)
    .map(x => ({ key: x.key, label: displayName(x.last.name), amount: median(x.amounts), lastDate: x.last.date }));
}

function startFreshFrom(date) {
  state.settings.usualFrom = toISO(periodStart(findPeriodIndex(parseISO(date))));
  save();
  render();
  showToast(`From now on "usual" means ${periodName(findPeriodIndex(parseISO(date)))} onwards.`);
}

function markLifeSeen(id) {
  if (!lifeSeen().includes(id)) lifeSeen().push(id);
  save();
  render();
}

function lifePatterns(scope) {
  const seen = lifeSeen();
  const out = [];
  const perYear = isMonthly() ? 12 : 365 / periodDays(scope.cur);

  const pay = payChange();
  if (pay && !seen.includes(pay.id) && !(state.settings.usualFrom && state.settings.usualFrom >= toISO(periodStart(findPeriodIndex(parseISO(pay.date)))))) {
    const up = pay.to > pay.from;
    const name = periodName(findPeriodIndex(parseISO(pay.date)));
    out.push({
      id: pay.id, type: 'trend', kind: 'Needs an answer', tone: 'check', score: 880,
      title: up ? `Your pay went up to ${wholeMoney(pay.to)}` : `Your pay went down to ${wholeMoney(pay.to)}`,
      delta: signedMoney(pay.to - pay.from),
      text: `${pay.label} paid ${wholeMoney(pay.to)} ${pay.times > 1 ? `${pay.times} times since ${dayShort(parseISO(pay.date))}` : `on ${dayShort(parseISO(pay.date))}`}, where ${wholeMoney(pay.from)} was usual. If this is your new pay, earlier months aren't a fair comparison any more.`,
      insight: up ? `${wholeMoney((pay.to - pay.from) * perYear)} a year more. Deciding now where the extra goes is the easiest way to keep it.` : 'Your forecast and daily amounts will follow the new pay once you confirm it.',
      data: { values: [pay.from, pay.to], labels: ['Before', name], usual: pay.from, exact: false },
      match: t => t.cat === 'income',
      actions: [
        { label: `New pay: compare from ${name}`, run: () => startFreshFrom(pay.date) },
        { label: 'Just this once', run: () => markLifeSeen(pay.id) }
      ]
    });
  }

  for (const n of newRegularPayments(scope).filter(n => !seen.includes('life:new:' + n.key)).slice(0, 2)) {
    out.push({
      id: 'life:new:' + n.key, type: 'note', kind: 'Needs an answer', tone: 'check', score: 870 + n.amount / 100,
      title: `New regular payment: ${n.label}`,
      delta: `${wholeMoney(n.amount)} a ${periodWord()}`,
      text: `${wholeMoney(n.amount)} in each of the last two ${periodWord()}s, never before. As a regular cost that's ${wholeMoney(n.amount * perYear)} a year. It's in your forecast now.`,
      match: t => txKey(t) === n.key,
      actions: [
        { label: 'Yes, it\'s regular now', run: () => markLifeSeen('life:new:' + n.key) },
        { label: 'No, both were one-offs', run: () => { markOneOffs(state.transactions.filter(t => txKey(t) === n.key && t.date >= n.since)); markLifeSeen('life:new:' + n.key); } }
      ]
    });
  }

  for (const s of stoppedPayments(scope).filter(s => !seen.includes('life:stop:' + s.key)).slice(0, 2)) {
    out.push({
      id: 'life:stop:' + s.key, type: 'note', kind: 'Change', tone: 'better', score: 60 + s.amount,
      title: `${s.label} stopped`,
      delta: `−${wholeMoney(s.amount)} a ${periodWord()}`,
      text: `Paid every ${periodWord()} until ${dayShort(parseISO(s.lastDate))}, nothing since. If you cancelled it, that's ${wholeMoney(s.amount * perYear)} a year back.`,
      match: t => txKey(t) === s.key,
      actions: [{ label: 'Got it', run: () => markLifeSeen('life:stop:' + s.key) }]
    });
  }
  const level = typeof levelShiftPattern === 'function' ? safely('new normal', levelShiftPattern, null) : null;
  if (level) out.push(level);
  return out;
}

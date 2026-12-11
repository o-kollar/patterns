/* Safe to spend today: one number for the day, worked out the way your own money moves.
   - The cycle runs from your last pay to the next one, both learned from your regular income (a calendar month
     if no pay shows up).
   - From what came in this cycle it takes off what you already spent or saved, the regular bills still to come,
     the rest of a saving step you can reach, and an estimate for the days your bank file doesn't cover yet.
   - What's left is shared over the days until payday in the same proportions your weekdays usually take,
     so a day you usually spend more on gets more, instead of a flat average. */

const SAFE_MAX_CYCLE_DAYS = 40;

function safeToSpend(scope) {
  const asOf = dataAsOf();
  if (!asOf || !scope.usual.length) return null;
  const now = today();
  const regular = regularKeys();
  const recurring = findRecurring();
  const paid = lastPayday();
  const up = upcomingBills();
  const start = paid && (now - paid.date) / DAY_MS < SAFE_MAX_CYCLE_DAYS ? paid.date : periodStart(scope.cur);
  const end = up && up.payday && up.payday > now ? addDays(up.payday, -1) : periodEnd(scope.cur);
  const daysLeft = Math.max(1, Math.round((end - now) / DAY_MS) + 1);
  const inCycle = t => t.date && eventDate(t) >= toISO(start);

  // Money in: what arrived this cycle; if your pay hasn't shown up in the file yet, the pay you usually get.
  const salary = recurring.filter(r => r.kind === 'income' && r.perPeriod <= 1.5).sort((a, b) => b.amount - a.amount)[0];
  let income = sumOf(state.transactions.filter(t => inCycle(t) && t.cat === 'income'));
  const expectingPay = salary && income < salary.amount * 0.5;
  if (expectingPay) income += salary.amount;

  const spent = sumOf(state.transactions.filter(t => inCycle(t) && isSpend(t)));
  const saved = sumOf(state.transactions.filter(t => inCycle(t) && t.cat === 'savings'));
  const billsLeft = up ? up.items.filter(b => b.kind === 'bill' && b.due <= end).reduce((s, b) => s + b.amount, 0) : 0;
  const saveTarget = savingStep(scope);
  const saveLeft = Math.max(0, saveTarget - saved);

  // Your usual spending per weekday (0 = Monday), without bills and big one-offs.
  const everyday = t => isSpend(t) && !t.oneOff && t.amount < BIG_PAYMENT && !regular.has(txKey(t));
  const rates = weekdayRates(scope, everyday);
  // Day by day from the spending model when it has proved better than weekday averages.
  const learnedDays = typeof predictDays === 'function' ? safely('daily model', () => predictDays(end), null) : null;
  const rate = d => (learnedDays && learnedDays.has(toISO(d)) ? learnedDays.get(toISO(d)).y : rates[(d.getDay() + 6) % 7] || 0);
  // Days after your file ends and before today: probably spent, just not uploaded yet.
  let unseen = 0;
  for (let d = addDays(asOf, 1); d < now; d = addDays(d, 1)) unseen += rate(d);

  const left = income - spent - saved - billsLeft - saveLeft - unseen;
  let weights = 0;
  for (let d = now; d <= end; d = addDays(d, 1)) weights += rate(d) || 0.01;
  const share = (rate(now) || 0.01) / (weights || 1);
  const todayAmount = Math.max(0, left * share);
  const avgRate = avg(rates);
  const risk = typeof riskFor === 'function' ? safely('slip risk', () => riskFor(now), null) : null;
  return {
    today: todayAmount, left, daysLeft, end, payday: up && up.payday, risk,
    perDay: left / daysLeft,
    heavier: avgRate > 0 && rate(now) > avgRate * 1.25,
    lighter: avgRate > 0 && rate(now) < avgRate * 0.75,
    parts: { income, expectingPay, spent, saved, billsLeft, saveLeft, saveTarget, unseen, unseenDays: Math.max(0, Math.round((now - asOf) / DAY_MS) - 1) }
  };
}

function renderSafe(scope) {
  const box = $('now-safe');
  const s = safely('safe to spend', () => safeToSpend(scope));
  box.hidden = !s;
  if (!s) return;
  const weekday = today().toLocaleDateString(undefined, { weekday: 'long' });
  const until = s.payday ? `until payday, ${dayShort(s.payday)}` : `until ${dayShort(s.end)}`;
  box.innerHTML = s.left > 0
    ? `<span>Safe to spend today</span><b>${wholeMoney(s.today)}</b><small>${wholeMoney(s.left)} left ${until}${s.risk && s.risk.p >= 0.5 ? ` · <em class="risk">${Math.round(s.risk.p * 100)}% chance today runs high</em>` : s.heavier ? ` · ${weekday}s usually cost more` : s.lighter ? ` · ${weekday}s are usually quiet` : ''}</small>`
    : `<span>Safe to spend today</span><b class="over">€0</b><small>${wholeMoney(-s.left)} over for this pay cycle · every quiet day helps</small>`;
  const p = s.parts;
  box.title = [
    `Came in this cycle: ${wholeMoney(p.income)}${p.expectingPay ? ' (including the pay you usually get, not in your file yet)' : ''}`,
    `Spent: ${wholeMoney(p.spent)}`,
    `Saved: ${wholeMoney(p.saved)}`,
    p.billsLeft ? `Bills still to come: ${wholeMoney(p.billsLeft)}` : '',
    p.saveLeft ? `Still to save for a ${wholeMoney(p.saveTarget)} step: ${wholeMoney(p.saveLeft)}` : '',
    p.unseen ? `Estimate for ${plural(p.unseenDays, 'day')} not in your file yet: ${wholeMoney(p.unseen)}` : '',
    `Shared over ${plural(s.daysLeft, 'day')} the way your days usually go.`,
    s.risk ? `Slip-risk model: ${Math.round(s.risk.p * 100)}% chance today goes over ${wholeMoney(s.risk.line)}, one of your high-spending days.` : ''
  ].filter(Boolean).join('\n');
}

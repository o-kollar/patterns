/* Coming up: the bills, subscriptions and saving transfers you usually pay, expected before your next payday.
   Everything is read from your history, so a new bill shows up here on its own once it has come back a few times. */

const BILLS_FALLBACK_DAYS = 14;
const BILLS_MAX_DAYS = 40;
const cents = v => Math.round(Math.abs(v) * 100);

// The dates a regular payment actually happened. Bills found by amount only count that exact amount.
function paidDates(entry) {
  const byAmount = entry.key.startsWith('amount:');
  const income = entry.kind === 'income';
  return state.transactions
    .filter(t => t.date && entry.keys.includes(txKey(t)) && isCredit(t) === income
      && (!byAmount || cents(t.amount) === cents(entry.amount))
      && (!income || Math.abs(t.amount) >= entry.amount * 0.5))
    .map(t => t.date).sort();
}

// The next time it's due: on its usual day of the period, at least half a period after the last payment.
// Things paid more often than once a period follow their own spacing.
function nextDue(entry, dates) {
  if (!dates.length) return null;
  const last = parseISO(dates[dates.length - 1]);
  if (entry.perPeriod > 1.5) {
    const gaps = dates.slice(1).map((d, i) => Math.round((parseISO(d) - parseISO(dates[i])) / DAY_MS)).filter(g => g > 0);
    return gaps.length ? addDays(last, Math.max(3, median(gaps))) : null;
  }
  const k0 = findPeriodIndex(last);
  const minGap = periodDays(k0) / 2;
  for (let k = k0; k <= k0 + 3; k++) {
    const due = new Date(Math.min(addDays(periodStart(k), entry.offset).getTime(), periodEnd(k).getTime()));
    if ((due - last) / DAY_MS >= minGap) return due;
  }
  return null;
}

function upcomingBills() {
  const asOf = dataAsOf();
  if (!asOf) return null;
  const now = today();
  const regular = findRecurring();
  const salary = regular.filter(r => r.kind === 'income' && r.perPeriod <= 1.5).sort((a, b) => b.amount - a.amount)[0];
  const salaryDates = salary ? paidDates(salary) : [];
  const payday = salary ? nextDue(salary, salaryDates) : null;
  const toPayday = payday ? (payday - now) / DAY_MS : -1;
  const until = toPayday >= 1 && toPayday <= BILLS_MAX_DAYS ? payday : addDays(now, BILLS_FALLBACK_DAYS);

  const items = [];
  for (const entry of regular) {
    if (entry.kind === 'income') continue;
    // Something you buy a few times a period (a favourite café) is a habit, not a bill.
    if (entry.perPeriod > 1.5 && entry.cat !== 'needs') continue;
    const dates = paidDates(entry);
    const due = nextDue(entry, dates);
    // Nothing for more than a whole period after it was due means it has probably stopped.
    if (!due || due > until || (asOf - due) / DAY_MS > periodDays(findPeriodIndex(due))) continue;
    const key = entry.keys[0];
    items.push({
      key, due, label: entry.label, kind: entry.kind, amount: entry.amount,
      overdue: due <= asOf,
      notYet: due > asOf && due <= now,
      index: findPeriodIndex(parseISO(dates[dates.length - 1]))
    });
  }
  items.sort((a, b) => a.due - b.due || b.amount - a.amount);
  const salaryAmount = salaryDates.length ? Math.abs(state.transactions.filter(t => salary.keys.includes(txKey(t)) && t.date === salaryDates[salaryDates.length - 1]).reduce((s, t) => s + t.amount, 0)) : 0;
  return { asOf, now, until, payday: until === payday ? payday : null, salaryAmount, items };
}

function billStatus(b, now) {
  if (b.overdue) return `expected ${dayShort(b.due)}, not in your file`;
  if (b.notYet) return 'due by now, check your next upload';
  const days = Math.round((b.due - now) / DAY_MS);
  return days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
}

function renderBills() {
  const card = $('bills');
  const up = upcomingBills();
  if (!up || !up.items.length && !up.payday) { card.hidden = true; return; }
  card.hidden = false;
  const bills = up.items.filter(b => b.kind === 'bill');
  const saving = up.items.filter(b => b.kind === 'savings');
  const billTotal = bills.reduce((s, b) => s + b.amount, 0);
  const savingTotal = saving.reduce((s, b) => s + b.amount, 0);
  const span = up.payday ? `until payday, ${dayShort(up.payday)}` : `next ${BILLS_FALLBACK_DAYS} days`;

  $('bills-eyebrow').textContent = `Coming up · ${span}`;
  $('bills-title').textContent = bills.length
    ? `${wholeMoney(billTotal)} of bills ${up.payday ? 'before payday' : 'coming up'}`
    : `No bills ${up.payday ? 'before payday' : 'in the next two weeks'}`;
  const biggest = bills.slice().sort((a, b) => b.amount - a.amount)[0];
  const overdue = up.items.filter(b => b.overdue);
  $('bills-text').textContent = [
    bills.length ? `${plural(bills.length, 'regular payment')}${biggest && bills.length > 1 ? `, the biggest ${biggest.label} (${wholeMoney(biggest.amount)}) around ${dayShort(biggest.due)}` : ''}.` : '',
    saving.length ? `Plus ${wholeMoney(savingTotal)} you usually move to savings.` : '',
    up.payday && up.salaryAmount ? `Pay of about ${wholeMoney(up.salaryAmount)} is expected around ${dayShort(up.payday)}.` : '',
    overdue.length ? `${overdue.map(b => b.label).join(', ')} ${overdue.length === 1 ? 'was' : 'were'} due before your file ends but ${overdue.length === 1 ? "isn't" : "aren't"} in it. Paid another way, late, or stopped?` : ''
  ].filter(Boolean).join(' ');

  $('bills-line').replaceChildren(billsTimeline(up));
  $('bills-list').replaceChildren(...up.items.map(b => {
    const btn = htmlEl('button', b.overdue ? 'is-late' : '',
      `<span class="bills-date">${escapeHtml(b.due.toLocaleDateString(undefined, { weekday: 'short' }))}<b>${b.due.getDate()}</b></span>`
      + `<span class="bills-name">${escapeHtml(b.label)}<small>${escapeHtml(b.kind === 'savings' ? 'saving · ' : '')}${escapeHtml(billStatus(b, up.now))}</small></span>`
      + `<span class="bills-amount">${escapeHtml(money(b.amount))}</span>`);
    btn.type = 'button';
    btn.addEventListener('click', () => openSheet(merchantSheet(b.key, b.label, b.index)));
    const li = htmlEl('li');
    li.append(btn);
    return li;
  }));
}

// A line from today to payday, a dot on each day something is due, bigger for bigger payments.
function billsTimeline(up) {
  const from = up.items.reduce((m, b) => (b.due < m ? b.due : m), up.now);
  const to = up.until;
  const span = Math.max(1, (to - from) / DAY_MS);
  const w = 300, h = 44, pad = 10, mid = 18;
  const x = d => pad + (d - from) / DAY_MS / span * (w - pad * 2);
  const max = Math.max(...up.items.map(b => b.amount), 1);
  const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, role: 'img', 'aria-label': up.items.map(b => `${b.label} ${money(b.amount)} ${dayShort(b.due)}`).join(', ') || 'Nothing due' });
  svg.append(svgEl('line', { x1: pad, x2: w - pad, y1: mid, y2: mid, stroke: 'var(--border-strong)', 'stroke-width': 2, 'stroke-linecap': 'round' }));
  svg.append(svgEl('line', { x1: x(up.now), x2: x(up.now), y1: mid - 9, y2: mid + 9, stroke: 'var(--text)', 'stroke-width': 1.5 }));
  svg.append(svgEl('text', { x: x(up.now), y: h - 4, 'text-anchor': x(up.now) < 40 ? 'start' : 'middle' }, 'today'));
  // Same-day payments share one dot.
  const byDay = new Map();
  for (const b of up.items) {
    const k = toISO(b.due);
    if (!byDay.has(k)) byDay.set(k, { due: b.due, amount: 0, labels: [], late: false, saving: true });
    const d = byDay.get(k);
    d.amount += b.amount; d.labels.push(`${b.label} ${money(b.amount)}`); d.late = d.late || b.overdue; d.saving = d.saving && b.kind === 'savings';
  }
  for (const d of byDay.values()) {
    const dot = svgEl('circle', {
      cx: x(d.due), cy: mid, r: 3.5 + 6 * Math.sqrt(Math.min(d.amount, max) / max),
      fill: d.late ? 'none' : d.saving ? 'var(--cat-savings)' : 'var(--text)',
      stroke: d.late ? 'var(--warning)' : 'var(--surface)', 'stroke-width': d.late ? 2 : 1.5, 'stroke-dasharray': d.late ? '2 2' : ''
    });
    dot.append(svgEl('title', {}, `${dayShort(d.due)}: ${d.labels.join(', ')}`));
    svg.append(dot);
  }
  if (up.payday) {
    svg.append(svgEl('text', { x: w - pad, y: h - 4, 'text-anchor': 'end' }, 'payday'));
    svg.append(svgEl('path', { d: `M${w - pad} ${mid - 8}l5 8l-5 8l-5 -8z`, fill: 'var(--success)' }));
  }
  return svg;
}

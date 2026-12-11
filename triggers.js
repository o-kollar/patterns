/* Triggers: what sets off a habit. For every pattern that's running high, the app looks at the moments its payments
   happen in and compares them with all your everyday spending:
   - the weekday, weekends, and the part of the day (mornings, afternoons, evenings, late evenings),
   - the week after payday, the last week of the month,
   - the day after a big spending day,
   - the place you paid just before (within two hours), the start of a chain.
   A moment is a trigger when the habit clearly gathers there: a bigger share of its money than your spending in
   general puts there (lift), on enough payments that chance is an unlikely explanation (a binomial z-score), and a
   real part of the habit. The fix is then aimed at the trigger: a cap on that weekday, that part of the day or the
   week after payday, sized to a level you already manage. */

const TRIGGER_WINDOW_DAYS = 120;
const TRIGGER_MIN_PAYMENTS = 6;
const TRIGGER_MIN_LIFT = 1.4;
const TRIGGER_MIN_Z = 2;
const TRIGGER_MIN_SHARE = 0.25;
const TRIGGER_MIN_HITS = 4;
const TRIGGER_CHAIN_MIN = 120;
const TRIGGER_SHOWN = 2;
const DAY_STRETCHES = [['morning', 5, 11, 'in the mornings'], ['afternoon', 11, 17, 'in the afternoons'], ['evening', 17, 21, 'in the evenings'], ['late', 21, 29, 'late in the evening']];
const PLURAL_DAYS = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];
let triggerCache = null;

const stretchOf = h => DAY_STRETCHES.find(([, a, b]) => (b > 24 ? h >= a || h < b - 24 : h >= a && h < b));

// Everyday payments of the last months, each with the moments it happened in. Worked out once per change in your data.
function triggerContext() {
  const stamp = state.transactions.length;
  if (triggerCache && triggerCache.stamp === stamp) return triggerCache;
  const asOf = dataAsOf();
  if (!asOf) return (triggerCache = { stamp, items: [] });
  const from = toISO(addDays(asOf, -TRIGGER_WINDOW_DAYS));
  const items = ruleItems().filter(t => eventDate(t) >= from);
  const pays = salaryDates();
  const byDay = new Map();
  for (const t of items) byDay.set(eventDate(t), (byDay.get(eventDate(t)) || 0) + t.amount);
  const bigLine = percentile([...byDay.values()], 0.8);
  // The place you paid just before, the same day and within two hours.
  const timed = items.filter(t => t.time).sort((a, b) => (eventDate(a) + a.time).localeCompare(eventDate(b) + b.time));
  const before = new Map();
  const minutes = t => Number(t.time.slice(0, 2)) * 60 + Number(t.time.slice(3, 5));
  for (let i = 1; i < timed.length; i++) {
    const t = timed[i], p = timed[i - 1];
    if (eventDate(p) === eventDate(t) && txKey(p) !== txKey(t) && minutes(t) - minutes(p) <= TRIGGER_CHAIN_MIN) before.set(t.id, p);
  }
  const moments = t => {
    const d = parseISO(eventDate(t));
    const out = ['wd:' + wdOf(d)];
    if (wdOf(d) >= 5) out.push('weekend');
    if (t.time) { const s = stretchOf(Number(t.time.slice(0, 2))); if (s) out.push('part:' + s[0]); }
    if (pays.length >= 2 && inPaydayWeek(d, pays)) out.push('payday');
    if (new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate() < 7) out.push('monthend');
    if ((byDay.get(toISO(addDays(d, -1))) || 0) >= bigLine && bigLine > 0) out.push('afterbig');
    const p = before.get(t.id);
    if (p) out.push('after:' + txKey(p));
    return out;
  };
  const rows = items.map(t => ({ t, m: moments(t) }));
  // How much of the calendar each day-based moment covers: Fridays are one day in seven.
  const days = [];
  for (let d = parseISO(from); d <= asOf; d = addDays(d, 1)) {
    const m = ['wd:' + wdOf(d)];
    if (wdOf(d) >= 5) m.push('weekend');
    if (pays.length >= 2 && inPaydayWeek(d, pays)) m.push('payday');
    if (new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate() < 7) m.push('monthend');
    if ((byDay.get(toISO(addDays(d, -1))) || 0) >= bigLine && bigLine > 0) m.push('afterbig');
    days.push(m);
  }
  const calendar = new Map();
  for (const m of days) for (const c of m) calendar.set(c, (calendar.get(c) || 0) + 1 / days.length);
  const names = new Map(items.map(t => [txKey(t), displayName(t.name)]));
  return (triggerCache = { stamp, rows, calendar, pays, names });
}

function triggerLabel(c, ctx) {
  if (c.startsWith('wd:')) return `on ${PLURAL_DAYS[Number(c.slice(3))]}`;
  if (c.startsWith('part:')) return DAY_STRETCHES.find(s => s[0] === c.slice(5))[3];
  if (c.startsWith('after:')) return `right after ${ctx.names.get(c.slice(6)) || 'another payment'}`;
  return { weekend: 'at weekends', payday: 'in the week after payday', monthend: 'in the last week of the month', afterbig: 'the day after a big spending day' }[c] || c;
}
const triggerType = c => c.split(':')[0];
const DAY_MOMENTS = new Set(['wd', 'weekend', 'payday', 'monthend', 'afterbig']);

// A moment can't explain a pattern that is defined by it: "Fridays" isn't a trigger for a Friday habit.
function definedBy(p, c) {
  const id = p.id;
  const type = triggerType(c);
  if ((type === 'wd' || type === 'weekend') && /(^|[:|])wd:/.test(id)) return true;
  if (type === 'part' && /(^|[:|])dp:|timeofday/.test(id)) return true;
  if (type === 'payday' && id === 'payday') return true;
  return id.includes(c);
}

// The moments one habit gathers in, strongest first, at most one of each type. A moment of the calendar is
// compared with how much of the calendar it covers; a part of the day or the place before is compared with the
// rest of your spending, so a habit that is most of your spending can still show where it gathers.
function patternTriggers(p) {
  if (!p.match) return [];
  const ctx = triggerContext();
  if (!ctx.rows || !ctx.rows.length) return [];
  const test = t => { try { return p.match(t); } catch (e) { return false; } };
  const mine = [], rest = [];
  for (const r of ctx.rows) (test(r.t) ? mine : rest).push(r);
  if (mine.length < TRIGGER_MIN_PAYMENTS) return [];
  const own = new Set(mine.map(r => txKey(r.t)));
  const tally = list => {
    const per = new Map();
    for (const { t, m } of list) for (const c of m) { const x = per.get(c) || { n: 0, eur: 0 }; x.n++; x.eur += t.amount; per.set(c, x); }
    return per;
  };
  const eur = sumOf(mine.map(r => r.t));
  const restEur = sumOf(rest.map(r => r.t));
  const restPer = tally(rest);
  const found = [];
  for (const [c, x] of tally(mine)) {
    if (definedBy(p, c) || (c.startsWith('after:') && own.has(c.slice(6)))) continue;
    let q;
    if (DAY_MOMENTS.has(triggerType(c))) q = ctx.calendar.get(c) || 0;
    else {
      if (rest.length < 20) continue;
      const b = restPer.get(c);
      if (!b || b.n < 3) continue;
      q = b.eur / restEur;
    }
    if (!(q > 0 && q < 1)) continue;
    const share = eur > 0 ? x.eur / eur : 0;
    const lift = share / q;
    const z = (x.n - mine.length * q) / Math.sqrt(mine.length * q * (1 - q));
    if (x.n >= TRIGGER_MIN_HITS && share >= TRIGGER_MIN_SHARE && lift >= TRIGGER_MIN_LIFT && z >= TRIGGER_MIN_Z) {
      found.push({ id: c, type: triggerType(c), label: triggerLabel(c, ctx), share, lift, z, eur: x.eur, n: x.n, vs: DAY_MOMENTS.has(triggerType(c)) ? 'an average day' : 'your other spending' });
    }
  }
  const seen = new Set();
  // Weekends and a single weekday say the same thing; keep whichever is stronger.
  return found.sort((a, b) => b.lift * Math.sqrt(b.n) - a.lift * Math.sqrt(a.n))
    .filter(t => { const k = t.type === 'weekend' ? 'wd' : t.type; return seen.has(k) ? false : seen.add(k); })
    .slice(0, TRIGGER_SHOWN);
}

// One line for the card: where the habit gathers, how much of it, and how unusual that is for you.
function triggerLine(triggers) {
  if (!triggers.length) return '';
  const [a, b] = triggers;
  return `Mostly ${a.label}${b ? ` and ${b.label}` : ''}: ${Math.round(a.share * 100)}% of it, ${a.lift.toFixed(1)}× ${a.vs}.`;
}

// Habits running high get their triggers; the card then leads with them.
function annotateTriggers(patterns) {
  for (const p of patterns) {
    if (p.tone !== 'worse' || !p.match || !/^(trend|habit|leak|new|find|shift|price|cluster):/.test(p.id + ':')) continue;
    const triggers = safely('triggers', () => patternTriggers(p), []) || [];
    if (!triggers.length) continue;
    p.triggers = triggers;
    p.triggerLine = triggerLine(triggers);
  }
  return patterns;
}

/* ---------- Fixes aimed at the trigger ---------- */

// The rule that targets a trigger: a cap on that weekday, that part of the day or the week after payday.
function ruleForTrigger(tr) {
  if (tr.type === 'wd') return { kind: 'weekday', param: Number(tr.id.slice(3)), perMonth: 30.4 / 7 };
  if (tr.type === 'payday') return { kind: 'payday', param: 'payday', perMonth: PAYDAY_WEEK };
  if (tr.type === 'part') {
    const [, a, b] = DAY_STRETCHES.find(s => s[0] === tr.id.slice(5));
    if (a >= LATE_FROM) return { kind: 'late', param: 'late', perMonth: 4.35 };
    return { kind: 'hours', param: `${a}-${b}`, perMonth: 4.35 };
  }
  return null;
}

// For each habit running high, one cap aimed at its strongest trigger that has one, sized like any other rule.
function triggerRules(patterns) {
  const win = ruleWindow();
  if (!win) return [];
  const active = new Set(rules().map(r => r.kind + '|' + r.param));
  const dismissed = new Set(state.settings.rulesDismissed || []);
  const out = [];
  const taken = new Set();
  for (const p of patterns || []) {
    for (const tr of p.triggers || []) {
      const spec = ruleForTrigger(tr);
      if (!spec) continue;
      const key = spec.kind + '|' + spec.param;
      if (active.has(key) || dismissed.has(key) || taken.has(key)) break;
      const r = sizeRule({ kind: spec.kind, param: spec.param }, spec.perMonth, win);
      if (!ruleWorthIt(r)) continue;
      r.pattern = p.id;
      r.trigger = tr;
      r.patternTitle = p.title;
      out.push(r);
      taken.add(key);
      break;
    }
  }
  return out;
}

// What sets it off, in the pattern's details.
function triggerSection(p) {
  if (!p.triggers || !p.triggers.length) return null;
  const wrap = htmlEl('div', 'triggers');
  wrap.append(htmlEl('div', 'triggers-title', 'What sets it off'));
  const list = htmlEl('ul', 'triggers-list');
  for (const t of p.triggers) {
    list.append(htmlEl('li', '', `<span>${escapeHtml(t.label.charAt(0).toUpperCase() + t.label.slice(1))}</span><b>${Math.round(t.share * 100)}%</b><small>${t.lift.toFixed(1)}× ${escapeHtml(t.vs)} · ${plural(t.n, 'payment')}</small>`));
  }
  wrap.append(list);
  return wrap;
}

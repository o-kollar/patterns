/* If-then rules: small, concrete limits that are easier to keep than "spend less".
   Nothing here names a merchant or a day in advance. Rules are mined from your last weeks of everyday spending:
   every weekday, every place you go often, late evenings, the week after payday and small buys are each measured
   against your own typical level. The cap is a level you already manage on your better days or weeks, and the
   rules worth the most to you are suggested. Once you take one on, it is followed day by day or week by week and
   re-sized from how often you keep it: tightened when it's easy, loosened when it keeps slipping. */

const RULE_WINDOW_DAYS = 84;
const RULE_MIN_MONTHLY = 10;
const RULE_EASY = 0.75;
const RULE_ADJUST_EVERY = 4;
const RULE_SUGGEST = 3;
const LATE_FROM = 20;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const wdOf = d => (d.getDay() + 6) % 7;
const weekStart = d => addDays(d, -wdOf(d));
const round5 = v => Math.max(5, Math.round(v / 5) * 5);
const rules = () => state.settings.rules || (state.settings.rules = []);

// Everyday spending the rules look at: no bills, no big one-offs, no time away you haven't answered.
function ruleItems() {
  const regular = regularKeys();
  const away = new Set(safely('time away', () => episodePatterns().flatMap(p => p.places), []));
  return state.transactions.filter(t => isSpend(t) && !t.oneOff && t.amount < BIG_PAYMENT && !regular.has(txKey(t)) && !away.has(txKey(t)));
}

function salaryDates() {
  const salary = findRecurring().filter(r => r.kind === 'income' && r.perPeriod <= 1.5).sort((a, b) => b.amount - a.amount)[0];
  return salary ? paidDates(salary).map(parseISO) : [];
}
// Within the week after a payday. Only the latest payday on or before the day can be the closest one, so a sorted
// copy of the paydays (made once per list) and a binary search give the same answer as checking every payday.
const paydayTimes = new WeakMap();
const inPaydayWeek = (d, pays) => {
  let times = paydayTimes.get(pays);
  if (!times) { times = pays.map(p => p.getTime()).sort((a, b) => a - b); paydayTimes.set(pays, times); }
  const t = d.getTime();
  let lo = 0, hi = times.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] <= t) lo = mid + 1; else hi = mid; }
  return lo > 0 && (t - times[lo - 1]) / DAY_MS < PAYDAY_WEEK;
};

/* ---------- What each kind of rule measures ---------- */

const RULE_KINDS = {
  weekday: {
    unit: 'day',
    applies: (r, d) => wdOf(d) === r.param,
    value: (r, items) => sumOf(items),
    title: r => `On ${WEEKDAYS[r.param]}s, keep it under ${wholeMoney(r.cap)}`,
    short: r => `${WEEKDAYS[r.param]}s under ${wholeMoney(r.cap)}`
  },
  visits: {
    unit: 'week',
    applies: () => true,
    filter: r => t => txKey(t) === r.param,
    value: (r, items) => new Set(items.map(t => eventDate(t) + (t.time || t.id))).size,
    title: r => `${r.label} at most ${r.cap}× a week`,
    short: r => `${r.label} ${r.cap}× a week`,
    fmt: v => `${v}×`
  },
  late: {
    unit: 'week',
    applies: () => true,
    filter: () => t => t.time && (Number(t.time.slice(0, 2)) >= LATE_FROM || Number(t.time.slice(0, 2)) < 5),
    value: (r, items) => sumOf(items),
    title: r => `After ${LATE_FROM}:00, at most ${wholeMoney(r.cap)} a week`,
    short: r => `Late evenings under ${wholeMoney(r.cap)}`
  },
  payday: {
    unit: 'day',
    applies: (r, d, ctx) => inPaydayWeek(d, ctx.pays),
    value: (r, items) => sumOf(items),
    title: r => `In the week after payday, at most ${wholeMoney(r.cap)} a day`,
    short: r => `Payday week under ${wholeMoney(r.cap)}/day`
  },
  small: {
    unit: 'week',
    applies: () => true,
    filter: () => t => t.amount <= (state.settings.smallLimit || 10),
    value: (r, items) => sumOf(items),
    title: r => `Small buys: at most ${wholeMoney(r.cap)} a week`,
    short: r => `Small buys under ${wholeMoney(r.cap)}/week`
  },
  // A stretch of the day your spending gathers in, found by the triggers (param "11-17").
  hours: {
    unit: 'week',
    applies: () => true,
    filter: r => { const [a, b] = r.param.split('-').map(Number); return t => { if (!t.time) return false; const h = Number(t.time.slice(0, 2)); return b > 24 ? h >= a || h < b - 24 : h >= a && h < b; }; },
    value: (r, items) => sumOf(items),
    title: r => `${hoursName(r.param)}, at most ${wholeMoney(r.cap)} a week`,
    short: r => `${hoursName(r.param)} under ${wholeMoney(r.cap)}/week`
  }
};

const hoursName = param => {
  const [a, b] = param.split('-').map(Number);
  const name = a < 11 ? 'Mornings' : a < 17 ? 'Afternoons' : a < 21 ? 'Evenings' : 'Late evenings';
  return `${name} (${a}–${b % 24}h)`;
};

// Every day or week in a stretch, with what the rule measured then.
function ruleOccasions(r, items, from, to, ctx) {
  const kind = RULE_KINDS[r.kind];
  const pool = kind.filter ? items.filter(kind.filter(r)) : items;
  const byDay = new Map();
  for (const t of pool) { const d = eventDate(t); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(t); }
  const out = [];
  if (kind.unit === 'day') {
    for (let d = from; d <= to; d = addDays(d, 1)) if (kind.applies(r, d, ctx)) out.push({ from: d, to: d, value: kind.value(r, byDay.get(toISO(d)) || []) });
  } else {
    for (let w = weekStart(from); w <= to; w = addDays(w, 7)) {
      const end = addDays(w, 6);
      const list = [];
      for (let d = w; d <= end; d = addDays(d, 1)) list.push(...(byDay.get(toISO(d)) || []));
      out.push({ from: w, to: end, value: kind.value(r, list), complete: end <= to });
    }
    // A week only partly covered by your file can't be judged yet.
    if (out.length && !out[out.length - 1].complete) out[out.length - 1].partial = true;
  }
  return out;
}

/* ---------- Finding rules worth having ---------- */

// The stretch of history rules are measured on, and what they look at.
function ruleWindow() {
  const asOf = dataAsOf();
  if (!asOf) return null;
  const first = parseISO(state.transactions.reduce((m, t) => (t.date && (!m || t.date < m) ? t.date : m), ''));
  const from = new Date(Math.max(first, addDays(asOf, -RULE_WINDOW_DAYS)));
  if ((asOf - from) / DAY_MS < 21) return null;
  return { asOf, from, items: ruleItems(), ctx: { pays: salaryDates() } };
}

/* ---------- How strict a cap should be: learned ----------
   A cap only saves money on the days or weeks you'd have gone over it, and only if you then hold back.
   How likely you are to hold back is modelled as
     follow(h) = sigmoid(a + 1.5 · logit(h))
   where h is how often you already stay under that level. A strict cap (low h) is disproportionately harder to keep
   than an easy one. With no record a = 0, so a cap you manage half the time is followed through half the time. Every
   finished day or week under a rule moves a, so your caps get stricter if you keep them and easier if you don't. The
   cap is the level with the best expected saving: chance you follow through × what holding to it saves. */

const CAP_GRID = [0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8];
const CAP_LOG_MAX = 60;
const CAP_STRICTNESS = 1.5;
const logit = p => Math.log(p / (1 - p));
const clampP = p => Math.min(0.97, Math.max(0.03, p));
// sigmoid comes from ml.js; it's only called at run time, once every script has loaded.
const followChance = (h, a) => sigmoid(a + CAP_STRICTNESS * logit(clampP(h)));
const capLog = () => state.settings.capLog || (state.settings.capLog = []);

// Your follow-through, fitted to every finished stretch under a rule, with a prior that a = 0 is worth two stretches.
function capFollowThrough() {
  const log = capLog();
  const n = log.reduce((s, e) => s + e.n, 0);
  if (!n) return { a: 0, n: 0 };
  let best = 0, bestLL = -Infinity;
  for (let a = -3; a <= 3.001; a += 0.05) {
    let ll = -a * a / (2 * 0.6 * 0.6);
    for (const e of log) {
      const h = clampP(e.h);
      const p = clampP(h + (1 - h) * followChance(h, a));
      ll += e.k * Math.log(p) + (e.n - e.k) * Math.log(1 - p);
    }
    if (ll > bestLL) { bestLL = ll; best = a; }
  }
  return { a: Math.round(best * 100) / 100, n };
}

// Picks the cap with the best expected saving from what each level would have meant on your own days or weeks.
function bestCap(r, values, perVisit, a) {
  const round = RULE_KINDS[r.kind].fmt ? v => Math.max(1, Math.floor(v)) : v => Math.max(5, round5(v));
  let best = null;
  const tried = new Set();
  for (const q of CAP_GRID) {
    const cap = round(percentile(values, q));
    if (tried.has(cap)) continue;
    tried.add(cap);
    const h = values.filter(v => v <= cap).length / values.length;
    // A cap you'd keep on 3 of 4 days or weeks anyway changes too little to be worth having.
    if (h >= RULE_EASY) continue;
    const over = avg(values.map(v => Math.max(0, v - cap))) * perVisit;
    const chance = followChance(h, a);
    const expected = chance * over;
    if (!best || expected > best.expected + 1e-9) best = { cap, h, over, chance, expected };
  }
  return best;
}

const perVisitOf = (r, items) => {
  if (r.kind !== 'visits') return 1;
  const mine = items.filter(t => txKey(t) === r.param);
  return sumOf(mine) / Math.max(1, mine.length);
};

// Sizes a rule: the learned best cap, what holding to it is worth, and how likely you are to.
// Null when there's too little to go on.
function sizeRule(r, perMonth, win = ruleWindow()) {
  if (!win) return null;
  const { items, from, asOf, ctx } = win;
  const occ = ruleOccasions(r, items, from, asOf, ctx).filter(o => !o.partial);
  if (occ.length < 3) return null;
  const values = occ.map(o => o.value);
  if (avg(values) <= 0) return null;
  const pick = bestCap(r, values, perVisitOf(r, items), capFollowThrough().a);
  if (!pick) return null;
  r.cap = pick.cap;
  r.monthly = pick.over * perMonth;
  r.kept = pick.h;
  r.chance = pick.chance;
  return r;
}
const ruleWorthIt = r => r && r.monthly >= RULE_MIN_MONTHLY && r.kept < RULE_EASY;

function suggestRules() {
  const win = ruleWindow();
  if (!win) return [];
  const { items, from, asOf, ctx } = win;
  const timed = items.filter(t => t.time).length / Math.max(1, items.length);
  const candidates = [];
  const consider = (r, perMonth) => { if (ruleWorthIt(sizeRule(r, perMonth, win))) candidates.push(r); };
  for (let w = 0; w < 7; w++) consider({ kind: 'weekday', param: w }, 30.4 / 7);
  for (const g of groupOutflow(items.filter(t => parseISO(eventDate(t)) >= from))) {
    if (g.items.length / ((asOf - from) / DAY_MS / 7) >= 1.5 && /^(m|r):/.test(g.key)) consider({ kind: 'visits', param: g.key, label: g.label }, 4.35);
  }
  if (timed >= 0.5) consider({ kind: 'late', param: 'late' }, 4.35);
  if (ctx.pays.length >= 2) consider({ kind: 'payday', param: 'payday' }, PAYDAY_WEEK);
  consider({ kind: 'small', param: 'small' }, 4.35);

  const active = new Set(rules().map(r => r.kind + '|' + r.param));
  const dismissed = new Set(state.settings.rulesDismissed || []);
  // One of each kind, so the suggestions cover different habits.
  const seenKinds = new Set();
  return candidates.filter(r => !active.has(r.kind + '|' + r.param) && !dismissed.has(r.kind + '|' + r.param))
    .sort((a, b) => b.monthly - a.monthly)
    .filter(r => (seenKinds.has(r.kind) ? false : seenKinds.add(r.kind)))
    .slice(0, RULE_SUGGEST);
}

/* ---------- Following your rules ---------- */

function ruleStatus(r) {
  const asOf = dataAsOf();
  const items = ruleItems();
  const ctx = { pays: salaryDates() };
  const since = parseISO(r.since);
  const occ = since <= asOf ? ruleOccasions(r, items, since, asOf, ctx) : [];
  const done = occ.filter(o => !o.partial);
  const kept = done.filter(o => o.value <= r.cap).length;
  const kind = RULE_KINDS[r.kind];
  const fmt = kind.fmt || wholeMoney;
  let now = '';
  if (kind.unit === 'week') {
    const cur = occ.find(o => o.partial);
    if (cur) now = `This week so far ${fmt(cur.value)} of ${fmt(r.cap)}`;
  } else {
    const t = today();
    if (kind.applies(r, t, ctx)) now = 'Today is one of its days';
    else {
      let d = addDays(t, 1);
      for (let i = 0; i < 14 && !kind.applies(r, d, ctx); i++) d = addDays(d, 1);
      if (kind.applies(r, d, ctx)) now = `Next: ${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}`;
    }
  }
  const last = done[done.length - 1];
  return { done: done.length, kept, now, last, lastKept: last ? last.value <= r.cap : null, today: kind.unit === 'day' && kind.applies(r, today(), ctx) };
}

// Re-sizes a rule from your record. Every finished stretch updates your follow-through, then the cap moves a step
// toward the level with the best expected saving: stricter if you've been keeping it, easier if not.
function adaptRules() {
  let changed = false;
  const win = ruleWindow();
  for (const r of rules()) {
    const s = ruleStatus(r);
    const fresh = s.done - (r.judged || 0);
    if (fresh < RULE_ADJUST_EVERY) continue;
    const freshKept = s.kept - (r.keptJudged || 0);
    const rate = s.kept / Math.max(1, s.done);
    capLog().push({ h: r.kept || 0.55, n: fresh, k: Math.max(0, Math.min(fresh, freshKept)) });
    if (capLog().length > CAP_LOG_MAX) capLog().splice(0, capLog().length - CAP_LOG_MAX);
    r.judged = s.done;
    r.keptJudged = s.kept;

    const visits = r.kind === 'visits';
    const before = r.cap;
    const occ = win ? ruleOccasions(r, win.items, win.from, win.asOf, win.ctx).filter(o => !o.partial) : [];
    const values = occ.map(o => o.value);
    const pick = values.length >= 3 && avg(values) > 0 ? bestCap(r, values, perVisitOf(r, win.items), capFollowThrough().a) : null;
    if (pick && pick.cap !== r.cap) {
      // One step at a time, so a cap you're getting used to doesn't jump.
      if (visits) r.cap = r.cap + Math.sign(pick.cap - r.cap);
      else {
        const step = Math.max(5, round5(r.cap * 0.15));
        r.cap = Math.max(5, pick.cap > r.cap ? Math.min(pick.cap, r.cap + step) : Math.max(pick.cap, r.cap - step));
      }
      r.kept = values.filter(v => v <= r.cap).length / values.length;
      r.chance = followChance(r.kept, capFollowThrough().a);
    }
    if (r.cap !== before) {
      r.note = r.cap < before ? `Kept ${s.kept} of ${s.done}, so it's a bit stricter now.` : `Kept ${s.kept} of ${s.done}, so it's a bit easier now.`;
      changed = true;
    }
    // Every finished stretch also feeds what the What if learns about which changes you keep.
    const log = state.settings.planLog || (state.settings.planLog = {});
    log[`rule:${r.kind}|${r.param}|${r.judged}`] = { type: r.kind === 'visits' ? 'visits' : 'back', kept: rate >= 0.5 };
    changed = true;
  }
  if (changed) save();
}

function addRule(r, quiet) {
  rules().push({ kind: r.kind, param: r.param, label: r.label, cap: r.cap, monthly: r.monthly, kept: r.kept, chance: r.chance, since: toISO(addDays(dataAsOf() || today(), 1)), ...(r.pattern ? { pattern: r.pattern } : {}) });
  if (quiet) return;
  save();
  // The rule you just took on stays in view for this visit.
  if (typeof feedView !== 'undefined') feedView.opened.add('plan');
  render();
  showToast(`Added to your plan: ${RULE_KINDS[r.kind].title(r)}. I'll follow it with each upload.`);
}
function removeRule(i, quiet) {
  if (i < 0) return;
  rules().splice(i, 1);
  if (quiet) return;
  save();
  render();
}
function dismissRule(r) {
  (state.settings.rulesDismissed || (state.settings.rulesDismissed = [])).push(r.kind + '|' + r.param);
  save();
  render();
}

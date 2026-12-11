/* Patterns nobody wrote a rule for.
   Discovery slices your spending every way it can (merchant, group, weekday, time of day, size of payment
   and their combinations), compares each slice with its own history and keeps what is both surprising and worth money.
   Shifts find the week a habit changed. Rhythms learn what comes back on a steady cycle and notice when it's late. */

const DAY_NAMES = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];
const AMOUNT_BANDS = [[0, 5], [5, 15], [15, 40], [40, 100], [100, Infinity]];
const DISCOVER_SHOWN = 3;
const DISCOVER_MIN_Z = 2;
const SKIP_GROUPS = ['other', 'transfers'];

const capitalise = s => s.charAt(0).toUpperCase() + s.slice(1);
const dayPartOf = t => (t.time ? DAY_PARTS.findIndex(([a, b]) => { const h = Number(t.time.slice(0, 2)); return (h >= a && h < b) || (h + 24 >= a && h + 24 < b); }) : -1);

// Every slice a payment belongs to, as keys.
function sliceKeys(t, regular) {
  const g = groupOf(t, regular);
  const wd = (parseISO(eventDate(t)).getDay() + 6) % 7;
  const dp = dayPartOf(t);
  const band = AMOUNT_BANDS.findIndex(([a, b]) => t.amount >= a && t.amount < b);
  const keys = ['m:' + txKey(t), 'b:' + band, 'wd:' + wd];
  if (!SKIP_GROUPS.includes(g)) keys.push('g:' + g, `wd:${wd}|g:${g}`);
  if (dp >= 0) {
    keys.push('dp:' + dp);
    if (!SKIP_GROUPS.includes(g)) keys.push(`dp:${dp}|g:${g}`);
  }
  return keys;
}

function sliceLabel(key, names) {
  const part = k => {
    const [kind, v] = [k.slice(0, k.indexOf(':')), k.slice(k.indexOf(':') + 1)];
    if (kind === 'm') return names.get(v) || v;
    if (kind === 'g') return groupLabel(v).toLowerCase();
    if (kind === 'wd') return `on ${DAY_NAMES[v]}`;
    if (kind === 'dp') return `in the ${DAY_PARTS[v][2]}`;
    const [a, b] = AMOUNT_BANDS[v];
    return b === Infinity ? `buys of ${wholeMoney(a)} and up` : `buys of ${wholeMoney(a)}–${wholeMoney(b)}`;
  };
  const parts = key.split('|').map(part);
  if (parts.length === 2) return `${parts[1]} ${parts[0]}`;
  return /^(on|in) /.test(parts[0]) ? `spending ${parts[0]}` : parts[0];
}

const ruleSliceMatch = slice => {
  const regular = regularKeys();
  return t => isSpend(t) && !t.oneOff && t.amount < BIG_PAYMENT && sliceKeys(t, regular).includes(slice);
};

function discoveryPatterns(scope, regular, existing) {
  if (!scope.usual.length) return [];
  // Bills land on dates, not weekdays or moods, so they would only add noise here.
  const everyday = t => isSpend(t) && !t.oneOff && t.amount < BIG_PAYMENT && !regular.has(txKey(t));
  const periods = [...new Set([...scope.usual, scope.focus])];
  // How many of a weekday a period has (so far): a month with five Mondays isn't a pattern.
  const weekdayCount = (k, wd) => {
    let n = 0;
    for (let d = 0; d < elapsedDays(k); d++) if ((addDays(periodStart(k), d).getDay() + 6) % 7 === wd) n++;
    return n;
  };
  const slices = new Map();
  const names = new Map();
  for (const k of periods) {
    for (const t of itemsInPeriod(k).filter(everyday)) {
      names.set(txKey(t), displayName(t.name));
      for (const key of sliceKeys(t, regular)) {
        if (!slices.has(key)) slices.set(key, new Map());
        const by = slices.get(key);
        const slot = by.get(k) || { total: 0, n: 0, ids: [] };
        slot.total += t.amount; slot.n++; slot.ids.push(t.id);
        by.set(k, slot);
      }
    }
  }

  // Merchants and groups the hand-written patterns already talk about.
  const covered = new Set(existing.flatMap(p => [p.id.replace(/^(habit|new|trend|price|shift|life:new|life:stop):/, 'm:'), p.id === 'groups' && p.title ? 'g:' + (SPEND_GROUPS.find(g => p.title.startsWith(g.label)) || {}).id : '']));
  // The small-buys card already tells the story of small amounts.
  if (existing.some(p => p.id === 'leak:small')) { covered.add('b:0'); covered.add('b:1'); }

  const empty = { total: 0, n: 0, ids: [] };
  // Compare the period with the other periods, not with an average that already contains it.
  const others = scope.usual.filter(k => k !== scope.focus);
  if (!others.length) return [];
  const found = [];
  for (const [key, by] of slices) {
    if (covered.has(key)) continue;
    const slot = k => by.get(k) || empty;
    const wd = /(^|\|)wd:(\d)/.exec(key);
    // Weekday slices compare spending per such day, then scale back to this period's number of them.
    const perPeriod = k => (wd ? slot(k).total / Math.max(1, weekdayCount(k, Number(wd[2]))) * weekdayCount(scope.focus, Number(wd[2])) : slot(k).total * (k === scope.focus ? 1 : scope.scale));
    const history = others.map(perPeriod);
    const usual = avg(history);
    const now = slot(scope.focus).total;
    const delta = now - usual;
    const n = scope.usual.concat(scope.focus).reduce((s, k) => s + slot(k).n, 0);
    if (n < 6 || Math.abs(delta) < Math.max(25, usual * 0.25)) continue;
    const z = delta / Math.max(10, swing(history, usual));
    if (Math.abs(z) < DISCOVER_MIN_Z) continue;
    const ids = new Set(periods.flatMap(k => slot(k).ids));
    found.push({ key, by, usual, now, delta, z, ids, score: Math.abs(delta) * Math.min(Math.abs(z), 4) / 2 });
  }

  // The strongest finding wins; findings that are mostly the same payments are dropped.
  const chosen = [];
  for (const f of found.sort((a, b) => b.score - a.score)) {
    const overlaps = chosen.some(c => {
      let both = 0;
      for (const id of f.ids) if (c.ids.has(id)) both++;
      return both / Math.min(f.ids.size, c.ids.size) >= 0.6;
    });
    if (!overlaps) chosen.push(f);
    if (chosen.length === DISCOVER_SHOWN) break;
  }

  return chosen.map(f => {
    const label = sliceLabel(f.key, names);
    const slot = k => f.by.get(k) || empty;
    const nowN = slot(scope.focus).n;
    const usualN = avg(others.map(k => slot(k).n)) * scope.scale;
    const up = f.delta > 0;
    // Why: more (or fewer) payments, or bigger (or smaller) ones.
    const sizeNow = nowN ? f.now / nowN : 0;
    const sizeUsual = usualN ? f.usual / usualN : 0;
    const fromCount = (nowN - usualN) * sizeUsual;
    const why = nowN && usualN
      ? Math.abs(fromCount) >= Math.abs(f.delta) * 0.6
        ? `Mostly ${up ? 'more' : 'fewer'} payments: ${nowN} instead of about ${Math.round(usualN)}.`
        : `Mostly ${sizeNow > sizeUsual ? 'bigger' : 'smaller'} payments: about ${money(sizeNow)} each instead of ${money(sizeUsual)}.`
      : '';
    const match = t => f.ids.has(t.id) || ruleSliceMatch(f.key)(t);
    return {
      id: 'find:' + f.key, type: 'trend', kind: 'Discovered', tone: up ? 'worse' : 'better', score: f.score,
      title: `${capitalise(label)}: ${up ? 'up' : 'down'} ${wholeMoney(Math.abs(f.delta))}`,
      delta: signedMoney(f.delta),
      text: `${wholeMoney(f.now)} in ${periodName(scope.focus)}${scope.partial ? ' so far' : ''}, where ${wholeMoney(f.usual)} is usual. That's well outside how much it normally moves.`,
      insight: why,
      label,
      data: { values: scope.months.map(k => slot(k).total), labels: scope.months.map(trendLabel), usual: f.usual / scope.scale },
      match, rule: { type: 'slice', slice: f.key }, keep: Math.max(0, f.usual - f.now), level: f.now / scope.scale,
      actions: []
    };
  });
}

/* ---------- Shifts: the week a habit changed ---------- */

const SHIFT_MIN_WEEKS = 3;

// Weekly visits (or money) from the first full week of your history up to your data.
function weeklySeries(items, asOf, start, useMoney) {
  const weeks = Math.floor((asOf - start) / DAY_MS / 7) + 1;
  const values = Array(weeks).fill(0);
  for (const t of items) {
    const w = Math.floor((parseISO(eventDate(t)) - start) / DAY_MS / 7);
    if (w >= 0 && w < weeks) values[w] += useMoney ? t.amount : 1;
  }
  // The last week may be only partly in your file: scale it up to a whole week.
  const lastDays = Math.round((asOf - addDays(start, (weeks - 1) * 7)) / DAY_MS) + 1;
  if (lastDays < 7) values[weeks - 1] *= 7 / lastDays;
  return values;
}

// The split that best explains the series as "before" and "after", with how sure it is.
function bestSplit(values, counts) {
  let best = null;
  for (let s = SHIFT_MIN_WEEKS; s <= values.length - SHIFT_MIN_WEEKS; s++) {
    const a = values.slice(0, s), b = values.slice(s);
    const ma = avg(a), mb = avg(b);
    let strength;
    if (counts) {
      // Visits: a likelihood ratio for two different rates.
      const ca = a.reduce((x, y) => x + y, 0), cb = b.reduce((x, y) => x + y, 0), r = (ca + cb) / values.length;
      const term = (c, m) => (c > 0 && m > 0 ? c * Math.log(m / r) : 0);
      strength = term(ca, ma) + term(cb, mb);
    } else {
      // Money: how many standard errors apart the two averages are.
      const se = Math.sqrt(stdDev(a) ** 2 / a.length + stdDev(b) ** 2 / b.length) || 1;
      strength = Math.abs(mb - ma) / se;
    }
    if (!best || strength > best.strength) best = { at: s, before: ma, after: mb, strength };
  }
  return best;
}

function shiftPatterns(scope, regular, existing) {
  const asOf = dataAsOf();
  if (!asOf) return [];
  const firstDate = parseISO(state.transactions.reduce((m, t) => (t.date && (!m || t.date < m) ? t.date : m), ''));
  const start = addDays(firstDate, (7 - ((firstDate.getDay() + 6) % 7)) % 7);
  if ((asOf - start) / DAY_MS / 7 < SHIFT_MIN_WEEKS * 2) return [];
  const everyday = t => isSpend(t) && !t.oneOff && t.amount < BIG_PAYMENT && !regular.has(txKey(t)) && parseISO(eventDate(t)) >= start;
  const items = state.transactions.filter(everyday);
  const shown = new Set(existing.map(p => p.id));

  const candidates = [];
  // A step only counts when shuffling the same weeks rarely produces one as clear (a permutation test).
  const real = series => { const cp = changePoint(series, SHIFT_MIN_WEEKS); return cp && cp.p < 0.05 ? cp : null; };
  // Places one by one, and whole kinds of spending (eating out, transport...), which can shift when no single place does.
  const byKind = new Map();
  for (const t of items) {
    const id = groupOf(t, regular);
    if (['other', 'transfers', 'home'].includes(id)) continue;
    if (!byKind.has(id)) byKind.set(id, { key: 'g:' + id, label: groupLabel(id), items: [], total: 0, kindOf: id });
    const k = byKind.get(id);
    k.items.push(t);
    k.total += t.amount;
  }
  for (const g of [...groupOutflow(items), ...[...byKind.values()].filter(k => k.items.length >= 15)].filter(g => g.items.length >= 10)) {
    const matchG = g.kindOf ? t => isSpend(t) && groupOf(t, regular) === g.kindOf : t => txKey(t) === g.key && isSpend(t);
    const values = weeklySeries(g.items, asOf, start, true);
    const split = bestSplit(values, false);
    const counts = weeklySeries(g.items, asOf, start, false);
    const cSplit = bestSplit(counts, true);
    const perVisit = g.total / g.items.length;
    // Visits are the clearer signal for a habit; money is used when the number of visits didn't change.
    const cReal = cSplit && cSplit.strength >= 4 && Math.abs(cSplit.after - cSplit.before) >= 0.75 && Math.max(cSplit.after, cSplit.before) >= 1.5 * Math.min(cSplit.after, cSplit.before) && real(counts);
    const mReal = !cReal && split && split.strength >= 2.5 && Math.abs(split.after - split.before) >= 15 && real(values);
    if (cReal) candidates.push({ key: g.key, label: g.label, kind: 'visits', split: { ...cSplit, at: cReal.at, before: cReal.before, after: cReal.after }, p: cReal.p, values: counts, monthly: (cReal.after - cReal.before) * perVisit * 4.35, match: matchG });
    else if (mReal) candidates.push({ key: g.key, label: g.label, kind: 'money', split: { ...split, at: mReal.at, before: mReal.before, after: mReal.after }, p: mReal.p, values, monthly: (mReal.after - mReal.before) * 4.35, match: matchG });
  }
  return candidates.filter(c => !shown.has('shift:' + c.key)).sort((a, b) => Math.abs(b.monthly) - Math.abs(a.monthly)).slice(0, 2).map(c => {
    const since = addDays(start, c.split.at * 7);
    const up = c.split.after > c.split.before;
    const fmt = v => (c.kind === 'visits' ? `${v >= 1.5 ? Math.round(v) : v.toFixed(1)}×` : wholeMoney(v));
    const stopped = c.split.after < Math.max(0.15, c.split.before * 0.1);
    const started = c.split.before < Math.max(0.15, c.split.after * 0.1);
    return {
      id: 'shift:' + c.key, type: 'shift', kind: 'Shift', tone: up ? 'worse' : 'better', score: Math.abs(c.monthly) + 30,
      title: stopped ? `Since ${dayShort(since)}: no more ${c.label} (was ${fmt(c.split.before)} a week)`
        : started ? `Since ${dayShort(since)}: ${c.label} ${fmt(c.split.after)} a week, new`
          : `Since ${dayShort(since)}: ${c.label} ${fmt(c.split.after)} a week instead of ${fmt(c.split.before)}`,
      delta: `${signedMoney(c.monthly)}/${periodWord().slice(0, 2)}`,
      text: `${up ? 'A step up' : 'A step down'} that has held for ${plural(c.values.length - c.split.at, 'week')}, worth about ${wholeMoney(Math.abs(c.monthly))} a ${periodWord()}${up ? ' more' : ' less'}. A change this clear comes up by chance less than 1 time in ${Math.round(1 / c.p)}.`,
      insight: up ? `What changed around ${dayShort(since)}? A new route, a new job or a new routine usually explains a jump like this.` : 'Whatever changed then is working.',
      label: c.label,
      data: { values: c.values, at: c.split.at, before: c.split.before, after: c.split.after, start, money: c.kind === 'money' },
      match: c.match,
      actions: []
    };
  });
}

/* ---------- Rhythms: what comes back on a steady cycle ---------- */

const RHYTHM_MAX_SPREAD = 0.35;

function rhythmPatterns(regular) {
  const asOf = dataAsOf();
  if (!asOf) return [];
  const by = new Map();
  for (const t of state.transactions) {
    if (!isSpend(t) || t.oneOff) continue;
    if (!by.has(txKey(t))) by.set(txKey(t), { label: displayName(t.name), dates: new Set(), total: 0, n: 0 });
    const g = by.get(txKey(t));
    g.dates.add(eventDate(t)); g.total += t.amount; g.n++;
  }
  const rhythms = [];
  for (const [key, g] of by) {
    const dates = [...g.dates].sort().map(parseISO);
    if (dates.length < 4) continue;
    const gaps = dates.slice(1).map((d, i) => Math.round((d - dates[i]) / DAY_MS));
    const every = median(gaps);
    // Monthly bills have their own card; shorter cycles are what's interesting here.
    if (every < 5 || every > 45 || (regular.has(key) && every >= 25)) continue;
    const spread = stdDev(gaps) / avg(gaps);
    if (spread > RHYTHM_MAX_SPREAD) continue;
    const last = dates[dates.length - 1];
    const next = addDays(last, every);
    const since = Math.round((asOf - last) / DAY_MS);
    // Missed for three whole cycles means it has stopped, which is old news rather than a cycle running late.
    if (since > every * 3) continue;
    const late = since > every + Math.max(3, every * 0.4);
    rhythms.push({ key, label: g.label, every, dates, last, next, late, since, perTime: g.total / g.n, monthly: g.total / g.n * 30.4 / every });
  }
  if (!rhythms.length) return [];
  rhythms.sort((a, b) => b.late - a.late || b.monthly - a.monthly);
  const shown = rhythms.slice(0, 4);
  const lateOnes = shown.filter(r => r.late);
  const keys = new Set(shown.map(r => r.key));
  return [{
    id: 'rhythms', type: 'cycles', kind: 'Rhythm', tone: lateOnes.length ? 'better' : 'same', score: lateOnes.length ? 40 : 14,
    title: lateOnes.length ? `${lateOnes[0].label} is ${lateOnes[0].since - lateOnes[0].every} days late` : `${plural(rhythms.length, 'thing')} you do like clockwork`,
    delta: plural(shown.length, 'cycle'),
    text: lateOnes.length
      ? `Usually every ${lateOnes[0].every} days, nothing for ${lateOnes[0].since} now. If you stopped, that's about ${wholeMoney(lateOnes[0].monthly)} a ${periodWord()} back.`
      : `Each comes back about every ${shown.map(r => `${r.every} days (${r.label})`).join(', ')}.`,
    insight: shown.some(r => !r.late) ? `Next expected: ${shown.filter(r => !r.late).map(r => `${r.label} around ${dayShort(r.next)}`).join(', ')}.` : '',
    data: { rows: shown, asOf },
    match: t => keys.has(txKey(t)) && isSpend(t),
    actions: []
  }];
}

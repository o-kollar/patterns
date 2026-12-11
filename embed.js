/* Merchant embeddings: every place you pay becomes a point in a small space, learned only from your own history.
   Two things place it there:
   - how you pay there: time of day, weekday, part of the month, amount, how often and how regularly;
   - what you pay around it: places you pay on the same days, compressed the way word embeddings are
     (co-occurrence, then PPMI, then the strongest directions). Two coffee places you never visit on the same day
     still end up close if both sit next to the same bus ride and the same shop.
   Places close together behave alike, which feeds sorting guesses, spending groups, "similar places" in the details
   and spotting stretches of life that weren't your usual, like a trip. */

const EMBED_DIMS = 8;
const EMBED_MIN_PAYMENTS = 2;
const SIMILAR_AT = 0.72;
const SURE_AT = 0.82;
const EPISODE_MAX_SPAN = 10;
const EPISODE_MIN_PLACES = 3;
const EPISODE_MIN_TOTAL = 30;
let merchantSpaceCache = null;

const resetMerchantSpace = () => { merchantSpaceCache = null; };
const isOutflow = t => t.date && t.amount > 0 && !isCredit(t) && t.cat !== 'ignore';
const norm = v => { const n = Math.hypot(...v); return n ? v.map(x => x / n) : v; };
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

// How you pay at one place, as numbers between 0 and 1-ish. Each block is normalised so none dominates.
function behaviourBlocks(items) {
  const hours = Array(6).fill(0.2);
  let timed = 0;
  for (const t of items) if (t.time) { hours[Math.floor(Number(t.time.slice(0, 2)) / 4)] += 1; timed++; }
  const days = Array(7).fill(0.2);
  const month = Array(3).fill(0.2);
  for (const t of items) {
    const d = parseISO(eventDate(t));
    days[(d.getDay() + 6) % 7] += 1;
    month[d.getDate() <= 10 ? 0 : d.getDate() <= 20 ? 1 : 2] += 1;
  }
  const amounts = items.map(t => t.amount).sort((a, b) => a - b);
  const med = median(amounts);
  const dates = [...new Set(items.map(eventDate))].sort();
  const gaps = dates.slice(1).map((d, i) => (parseISO(d) - parseISO(dates[i])) / DAY_MS);
  const spanWeeks = Math.max(1, (parseISO(dates[dates.length - 1]) - parseISO(dates[0])) / DAY_MS / 7);
  const key = txKey(items[0]);
  return {
    hours: timed >= 2 ? norm(hours) : null,
    days: norm(days),
    month: norm(month),
    amount: [Math.log1p(med) / 6, Math.log1p((amounts[amounts.length - 1] - amounts[0]) / (med || 1)) / 3],
    rhythm: [Math.min(1, Math.log1p(dates.length / spanWeeks) / 2.5), gaps.length >= 2 ? Math.min(1, stdDev(gaps) / (avg(gaps) || 1)) : 0.5],
    kind: [/^(m|r):/.test(key) ? 1 : 0, key.startsWith('p:') ? 1 : 0, isCashTx(items[0]) ? 1 : 0],
    med, timed, dates
  };
}

// Strongest directions of a symmetric matrix by power iteration with deflation; enough for a hundred-odd places.
function topDirections(M, k) {
  const n = M.length;
  const out = [];
  const A = M.map(r => r.slice());
  for (let d = 0; d < Math.min(k, n); d++) {
    let v = Array.from({ length: n }, (_, i) => Math.sin(i * 12.9898 + d * 78.233) + 1.1);
    let lambda = 0;
    for (let it = 0; it < 60; it++) {
      const w = A.map(r => dot(r, v));
      lambda = Math.hypot(...w);
      if (!lambda) break;
      v = w.map(x => x / lambda);
    }
    if (lambda < 1e-6) break;
    out.push({ v, lambda });
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) A[i][j] -= lambda * v[i] * v[j];
  }
  return out;
}

function merchantSpace() {
  if (merchantSpaceCache) return merchantSpaceCache;
  const byKey = new Map();
  for (const t of state.transactions) {
    if (!isOutflow(t)) continue;
    const k = txKey(t);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(t);
  }
  const keys = [...byKey.keys()].filter(k => byKey.get(k).length >= EMBED_MIN_PAYMENTS || byKey.get(k)[0].amount >= 5);
  const index = new Map(keys.map((k, i) => [k, i]));
  const n = keys.length;

  // Same day counts; within two hours of each other counts more.
  const C = Array.from({ length: n }, () => Array(n).fill(0));
  const byDay = new Map();
  for (const k of keys) for (const t of byKey.get(k)) {
    const d = eventDate(t);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push({ i: index.get(k), m: t.time ? Number(t.time.slice(0, 2)) * 60 + Number(t.time.slice(3, 5)) : null });
  }
  for (const list of byDay.values()) {
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      const x = list[a], y = list[b];
      if (x.i === y.i) continue;
      const w = x.m !== null && y.m !== null && Math.abs(x.m - y.m) <= 120 ? 2 : 1;
      C[x.i][y.i] += w; C[y.i][x.i] += w;
    }
  }
  const rows = C.map(r => r.reduce((s, x) => s + x, 0));
  const total = rows.reduce((s, x) => s + x, 0) || 1;
  const P = C.map((r, i) => r.map((c, j) => (c && rows[i] && rows[j] ? Math.max(0, Math.log(c * total / (rows[i] * rows[j]))) : 0)));
  const dirs = topDirections(P, EMBED_DIMS);
  const context = keys.map((_, i) => norm(dirs.map(d => d.v[i] * Math.sqrt(d.lambda))));

  const merchants = new Map();
  keys.forEach((k, i) => {
    const items = byKey.get(k);
    const b = behaviourBlocks(items);
    const cats = {};
    for (const t of items) if (['needs', 'wants', 'savings', 'ignore'].includes(t.cat)) cats[t.cat] = (cats[t.cat] || 0) + 1;
    const rule = state.merchantRules[k];
    const cat = ['needs', 'wants', 'savings', 'ignore'].includes(rule) ? rule : Object.entries(cats).sort((a, c) => c[1] - a[1])[0]?.[0] || null;
    merchants.set(k, { key: k, i, label: displayName(items[items.length - 1].name), items, b, context: context[i], links: rows[i], cat, total: sumOf(items) });
  });
  merchantSpaceCache = { merchants, P, keys, index };
  return merchantSpaceCache;
}

// How alike two places are, per aspect and overall. Context only counts when both have enough neighbours to go on.
function likeness(a, b) {
  const parts = {
    time: a.b.hours && b.b.hours ? dot(a.b.hours, b.b.hours) : null,
    days: dot(a.b.days, b.b.days),
    amount: 1 - Math.min(1, Math.abs(a.b.amount[0] - b.b.amount[0]) * 2.5),
    rhythm: 1 - Math.min(1, Math.abs(a.b.rhythm[0] - b.b.rhythm[0]) * 1.5),
    kind: a.b.kind.every((x, i) => x === b.b.kind[i]) ? 1 : 0,
    context: a.links >= 3 && b.links >= 3 ? Math.max(0, dot(a.context, b.context)) : null
  };
  const weights = { time: 1.2, days: 0.8, amount: 1.4, rhythm: 0.8, kind: 1, context: 1.6 };
  let s = 0, w = 0;
  for (const [k, v] of Object.entries(parts)) if (v !== null) { s += v * weights[k]; w += weights[k]; }
  return { score: s / w, parts };
}

const ASPECT_WORDS = { time: 'same time of day', days: 'same days of the week', amount: 'similar amounts', rhythm: 'as often', context: 'paid around the same places' };
function likenessWhy(parts) {
  return Object.entries(parts).filter(([k, v]) => v !== null && k !== 'kind' && v >= 0.8)
    .sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k]) => ASPECT_WORDS[k]).join(', ');
}

function nearestMerchants(key, filter = () => true, limit = 5) {
  const space = merchantSpace();
  const me = space.merchants.get(key);
  if (!me) return [];
  return [...space.merchants.values()].filter(m => m.key !== key && filter(m))
    .map(m => ({ m, ...likeness(me, m) }))
    .sort((a, b) => b.score - a.score).slice(0, limit);
}

// The places paid on the same days as this one, strongest first.
function sameDayPartners(key, limit = 3) {
  const space = merchantSpace();
  const me = space.merchants.get(key);
  if (!me) return [];
  return space.P[me.i].map((v, j) => ({ v, m: space.merchants.get(space.keys[j]) }))
    .filter(x => x.v > 0.5 && x.m.items.length >= 2).sort((a, b) => b.v - a.v).slice(0, limit).map(x => x.m);
}

/* ---------- Groups: places with no telling name follow their nearest neighbours ---------- */

function embeddingGroup(key, direct) {
  if (!/^(m|r):/.test(key)) return null;
  const space = merchantSpace();
  space.groups = space.groups || new Map();
  if (space.groups.has(key)) return space.groups.get(key);
  const near = nearestMerchants(key, m => /^(m|r):/.test(m.key)).filter(x => x.score >= SURE_AT);
  const votes = {};
  for (const x of near) {
    const g = direct(x.m.items[0]);
    if (g && g !== 'other' && g !== 'transfers') votes[g] = (votes[g] || 0) + x.score;
  }
  const best = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
  const found = best && best[1] >= SURE_AT * 1.5 ? best[0] : null;
  space.groups.set(key, found);
  return found;
}

/* ---------- Details: similar places and what goes with it ---------- */

function similarSection(spec) {
  if (!spec.key || !merchantSpace().merchants.has(spec.key)) return null;
  const like = nearestMerchants(spec.key, m => m.items.length >= 2, 3).filter(x => x.score >= SIMILAR_AT);
  const together = sameDayPartners(spec.key);
  if (!like.length && !together.length) return null;
  const sec = sheetSection('Places like this');
  const row = (m, note) => {
    const b = htmlEl('button', 'sim-row', `<span>${escapeHtml(m.label)}<small>${escapeHtml(note)}</small></span><b>${wholeMoney(m.total)}</b>`);
    b.type = 'button';
    b.addEventListener('click', () => openSheet(merchantSheet(m.key, m.label, spec.index)));
    return b;
  };
  for (const x of like) sec.append(row(x.m, `Alike: ${likenessWhy(x.parts) || 'how you pay there'}`));
  if (together.length) {
    sec.append(htmlEl('h4', 'sim-head', 'Often on the same day'));
    for (const m of together) sec.append(row(m, `${plural(m.items.length, 'payment')}`));
  }
  return sec;
}

/* ---------- Episodes: a stretch of days that wasn't your usual life ---------- */

// Several places you'd never paid before and never again, all inside a few days and paid around each other,
// usually with your regular places going quiet at the same time. A trip, a visit, a move.
function findEpisodes() {
  const space = merchantSpace();
  const all = [...space.merchants.values()];
  const firstDay = state.transactions.reduce((m, t) => (t.date && (!m || t.date < m) ? t.date : m), '');
  const asOf = dataAsOf();
  if (!firstDay || !asOf) return [];
  const bursts = all.filter(m => {
    const d = m.b.dates;
    const span = (parseISO(d[d.length - 1]) - parseISO(d[0])) / DAY_MS;
    return span <= EPISODE_MAX_SPAN && (parseISO(d[0]) - parseISO(firstDay)) / DAY_MS >= 7 && (asOf - parseISO(d[d.length - 1])) / DAY_MS >= 3
      && !m.items.every(t => t.oneOff) && m.total < BIG_PAYMENT * 2;
  }).sort((a, b) => a.b.dates[0].localeCompare(b.b.dates[0]));

  const groups = [];
  for (const m of bursts) {
    const from = parseISO(m.b.dates[0]), to = parseISO(m.b.dates[m.b.dates.length - 1]);
    const g = groups.find(x => from <= addDays(x.to, 1) && to >= addDays(x.from, -1));
    if (g) { g.places.push(m); if (from < g.from) g.from = from; if (to > g.to) g.to = to; }
    else groups.push({ from, to, places: [m] });
  }
  return groups.filter(g => g.places.length >= EPISODE_MIN_PLACES && (g.to - g.from) / DAY_MS <= EPISODE_MAX_SPAN + 2).map(g => {
    const total = g.places.reduce((s, m) => s + m.total, 0);
    const days = Math.round((g.to - g.from) / DAY_MS) + 1;
    // Your regular places that went quiet during these days, and how many visits that means you'd normally have made.
    const a = toISO(g.from), b = toISO(g.to);
    const historyDays = Math.max(1, (asOf - parseISO(firstDay)) / DAY_MS);
    const quietAll = all.filter(m => m.b.dates.length >= 8 && !m.b.dates.some(d => d >= a && d <= b)
      && m.b.dates.some(d => d < a) && m.b.dates.some(d => d > b)).sort((x, y) => y.b.dates.length - x.b.dates.length);
    const missed = quietAll.reduce((s, m) => s + m.b.dates.length / historyDays * days, 0);
    // Real shops and cafés with their own name; bank transfers and generic labels (Pharmacy, Coop) say little about where you were.
    const named = g.places.filter(m => m.key.startsWith('m:')).length;
    return { ...g, total, days, quiet: quietAll.slice(0, 3), missed, named, id: 'episode:' + a };
  }).filter(g => {
    // Asks with less evidence if you've confirmed trips before, with more if you've said no.
    const strict = typeof strictness === 'function' ? strictness('episode') : 1;
    return g.total >= EPISODE_MIN_TOTAL * strict && g.named >= Math.round(EPISODE_MIN_PLACES * strict) && g.missed >= 2 * strict;
  });
}

function episodePatterns() {
  const answered = state.settings.episodes || {};
  return findEpisodes().filter(e => !answered[e.id]).map(e => {
    const ids = new Set(e.places.flatMap(m => m.items.map(t => t.id)));
    const span = `${dayShort(e.from)}–${e.to.getDate()}${e.from.getMonth() === e.to.getMonth() ? '' : ' ' + e.to.toLocaleDateString(undefined, { month: 'short' })}`;
    const items = e.places.flatMap(m => m.items);
    return {
      id: e.id, type: 'spike', kind: 'Needs an answer', tone: 'check', score: 850,
      title: `Was ${span} time away?`,
      delta: wholeMoney(e.total),
      text: `${plural(e.places.length, 'place')} you'd never paid before and haven't since, all within ${plural(e.days, 'day')}${e.quiet.length ? `, while ${e.quiet.map(m => m.label).join(' and ')} went quiet` : ''}. That looks like a trip or a visit, not your usual life.`,
      insight: 'If it was, I keep it out of your usual month and your habits, so it doesn\'t look like new spending you need to watch.',
      data: { items: e.places.sort((x, y) => y.total - x.total).slice(0, 4).map(m => [m.label, m.total]), ref: [`All ${e.places.length} places`, e.total] },
      places: e.places.map(m => m.key),
      match: t => ids.has(t.id),
      actions: [
        { label: 'Yes, time away', run: () => { (state.settings.episodes || (state.settings.episodes = {}))[e.id] = 'away'; markOneOffs(items); } },
        { label: 'No, normal life', run: () => { (state.settings.episodes || (state.settings.episodes = {}))[e.id] = 'normal'; save(); render(); } }
      ]
    };
  });
}

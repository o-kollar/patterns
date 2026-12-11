/* Machine learning, small and on your device. Every model here is trained in the browser on your own history
   each time your data changes (a few milliseconds), and nothing leaves your device.
   2. Daily spending model ridge regression on weekday, payday cycle, month part and recent spending, with a range
   3. Unusual payments     robust per-merchant statistics (median and MAD), odd hours, double charges
   4. Day types            k-means over what each day looked like, clusters named from their centres
   5. Click model          logistic regression predicting whether you'll open a card
   6. Slip risk            logistic regression predicting a high-spending day
   7. Same-place matching  character trigram similarity plus how alike two places behave
   8. Weekly rhythm        exponential smoothing with a learned weekday pattern and payday lift (Holt-Winters)
   9. Forecast ranges      a block bootstrap that replays your real weeks thousands of times
   10. Spending chains     what tends to follow what within two hours, with lift against chance
   11. Change points       the moment a level changed, tested on ranks with a permutation test */

let mlCache = {};
const resetML = () => { mlCache = {}; };
const cached = (key, build) => (key in mlCache ? mlCache[key] : (mlCache[key] = safely('model: ' + key, build, null)));

/* ---------- Building blocks ---------- */

const sigmoid = z => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
const HASH_DIMS = 256;
const hashIdx = s => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0) % HASH_DIMS; };

// Sparse features: named string features are hashed, numbers go in as named values.
function featureVector(named) {
  const x = new Map();
  for (const [k, v] of Object.entries(named)) {
    if (!v) continue;
    const i = hashIdx(k);
    x.set(i, (x.get(i) || 0) + v);
  }
  return x;
}
const dotSparse = (w, x) => { let s = 0; for (const [i, v] of x) s += w[i] * v; return s; };

// Multiclass logistic (softmax) regression, batch gradient descent with L2.
function trainSoftmax(samples, classes, { epochs = 40, rate = 0.5, l2 = 1e-3 } = {}) {
  const W = classes.map(() => new Float64Array(HASH_DIMS + 1));
  const total = samples.reduce((s, x) => s + x.w, 0) || 1;
  for (let e = 0; e < epochs; e++) {
    const G = classes.map(() => new Float64Array(HASH_DIMS + 1));
    for (const s of samples) {
      const z = W.map(w => dotSparse(w, s.x) + w[HASH_DIMS]);
      const m = Math.max(...z);
      const ex = z.map(v => Math.exp(v - m));
      const sum = ex.reduce((a, b) => a + b, 0);
      classes.forEach((c, k) => {
        const g = (ex[k] / sum - (s.y === c ? 1 : 0)) * s.w;
        for (const [i, v] of s.x) G[k][i] += g * v;
        G[k][HASH_DIMS] += g;
      });
    }
    W.forEach((w, k) => { for (let i = 0; i <= HASH_DIMS; i++) w[i] -= rate * (G[k][i] / total + l2 * w[i]); });
  }
  const predict = x => {
    const z = W.map(w => dotSparse(w, x) + w[HASH_DIMS]);
    const m = Math.max(...z);
    const ex = z.map(v => Math.exp(v - m));
    const sum = ex.reduce((a, b) => a + b, 0);
    return Object.fromEntries(classes.map((c, k) => [c, ex[k] / sum]));
  };
  return { W, classes, predict };
}

// Binary logistic regression on dense features.
function trainLogistic(X, y, { epochs = 200, rate = 0.3, l2 = 1e-2 } = {}) {
  const d = X[0].length;
  const w = new Float64Array(d + 1);
  const m = X.length;
  for (let e = 0; e < epochs; e++) {
    const g = new Float64Array(d + 1);
    for (let n = 0; n < m; n++) {
      const x = X[n];
      let z = w[d];
      for (let i = 0; i < d; i++) z += x[i] * w[i];
      const err = sigmoid(z) - y[n];
      for (let i = 0; i < d; i++) g[i] += err * x[i];
      g[d] += err;
    }
    for (let i = 0; i <= d; i++) w[i] -= rate * (g[i] / m + (i < d ? l2 * w[i] : 0));
  }
  return { w, predict: x => sigmoid(x.reduce((s, v, i) => s + v * w[i], w[d])) };
}

// Ridge regression by gradient descent on standardised features.
function trainRidge(X, y, { epochs = 400, rate = 0.05, l2 = 0.05 } = {}) {
  const d = X[0].length;
  const mu = Array.from({ length: d }, (_, i) => avg(X.map(x => x[i])));
  const sd = Array.from({ length: d }, (_, i) => stdDev(X.map(x => x[i])) || 1);
  const Z = X.map(x => x.map((v, i) => (v - mu[i]) / sd[i]));
  const w = new Float64Array(d + 1);
  w[d] = avg(y);
  const m = Z.length;
  for (let e = 0; e < epochs; e++) {
    const g = new Float64Array(d + 1);
    for (let n = 0; n < m; n++) {
      const z = Z[n];
      let pred = w[d];
      for (let i = 0; i < d; i++) pred += z[i] * w[i];
      const err = pred - y[n];
      for (let i = 0; i < d; i++) g[i] += err * z[i];
      g[d] += err;
    }
    for (let i = 0; i <= d; i++) w[i] -= rate * (g[i] / m + (i < d ? l2 * w[i] : 0));
  }
  return { predict: x => x.reduce((s, v, i) => s + (v - mu[i]) / sd[i] * w[i], w[d]) };
}

// Daily everyday spending, keyed by date, without bills, one-offs and time away.
function dailySeries() {
  return cached('daily', () => {
    const asOf = dataAsOf();
    const first = state.transactions.reduce((m, t) => (t.date && (!m || t.date < m) ? t.date : m), '');
    if (!asOf || !first) return null;
    const regular = regularKeys();
    const awayKeys = new Set(safely('time away', () => episodePatterns().flatMap(p => p.places), []));
    const away = new Set();
    for (const t of state.transactions) if (awayKeys.has(txKey(t)) || (t.oneOff && t.amount >= BIG_PAYMENT)) away.add(eventDate(t));
    const by = new Map();
    for (const t of state.transactions) {
      if (!isSpend(t) || t.oneOff || t.amount >= BIG_PAYMENT || regular.has(txKey(t)) || awayKeys.has(txKey(t))) continue;
      by.set(eventDate(t), (by.get(eventDate(t)) || 0) + t.amount);
    }
    const days = [];
    for (let d = parseISO(first); d <= asOf; d = addDays(d, 1)) days.push({ date: d, iso: toISO(d), y: by.get(toISO(d)) || 0, away: away.has(toISO(d)) });
    return { days, pays: salaryDates() };
  });
}

function dayFeatures(date, pays, recent, yesterday) {
  const wd = wdOf(date);
  const last = pays.filter(p => p <= date).pop();
  const since = last ? Math.min(35, (date - last) / DAY_MS) : 15;
  const dom = date.getDate();
  const dim = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  return [...Array.from({ length: 7 }, (_, i) => (i === wd ? 1 : 0)), since < PAYDAY_WEEK ? 1 : 0, since / 30, dom / dim, dim - dom < 5 ? 1 : 0, Math.log1p(recent), Math.log1p(yesterday)];
}

/* ---------- 2. Daily spending model ---------- */

function dailyModel() {
  return cached('dailyModel', () => {
    const s = dailySeries();
    if (!s || s.days.length < 35) return null;
    const rows = [];
    s.days.forEach((d, i) => {
      if (i < 7 || d.away) return;
      const prev = s.days.slice(i - 7, i).filter(x => !x.away).map(x => x.y);
      rows.push({ x: dayFeatures(d.date, s.pays, avg(prev), s.days[i - 1].away ? avg(prev) : s.days[i - 1].y), y: d.y, i });
    });
    if (rows.length < 28) return null;
    // Two versions compete on the last three weeks, against plain weekday averages: one predicts euros, the other
    // the log of euros (steadier when a few big days skew things). The better one is kept, if it beats the averages.
    const cut = rows.length - 21;
    const wdAvg = Array.from({ length: 7 }, (_, w) => avg(rows.slice(0, cut).filter(r => r.x[w] === 1).map(r => r.y)));
    const test = rows.slice(cut);
    const baseline = avg(test.map(r => Math.abs(wdAvg[r.x.indexOf(1)] - r.y)));
    const variants = [
      { name: 'euros', to: v => v, from: v => Math.max(0, v) },
      { name: 'log', to: v => Math.log1p(v), from: v => Math.max(0, Math.expm1(v)) }
    ].map(v => {
      const fit = trainRidge(rows.slice(0, cut).map(r => r.x), rows.slice(0, cut).map(r => v.to(r.y)));
      return { ...v, mae: avg(test.map(r => Math.abs(v.from(fit.predict(r.x)) - r.y))) };
    }).sort((a, b) => a.mae - b.mae);
    const pick = variants[0];
    const fitted = trainRidge(rows.map(r => r.x), rows.map(r => pick.to(r.y)));
    const model = { predict: x => pick.from(fitted.predict(x)) };
    const resid = rows.map(r => r.y - model.predict(r.x));
    return { model, mae: pick.mae, baseline, better: pick.mae < baseline, variant: pick.name, low: percentile(resid, 0.15), high: percentile(resid, 0.85), series: s };
  });
}

// Spending expected on each day from the day after your file ends. The rhythm model and the regression compete on
// your last three weeks; whichever beats plain weekday averages by more is used, otherwise neither.
function predictDays(until, paydayDates) {
  const pick = bestDailyModel();
  if (!pick) return null;
  if (pick.name === 'rhythm') return rhythmPredict(pick.model, until, paydayDates);
  const m = pick.model;
  const { days, pays } = m.series;
  const hist = days.map(d => d.y);
  const out = new Map();
  for (let d = addDays(days[days.length - 1].date, 1); d <= until; d = addDays(d, 1)) {
    const v = m.model.predict(dayFeatures(d, pays, avg(hist.slice(-7)), hist[hist.length - 1]));
    hist.push(v);
    out.set(toISO(d), { y: v, low: Math.max(0, v + m.low), high: v + m.high });
  }
  return out;
}

function bestDailyModel() {
  return cached('bestDaily', () => {
    const contenders = [];
    const ridge = dailyModel();
    if (ridge && ridge.better) contenders.push({ name: 'regression', mae: ridge.mae, baseline: ridge.baseline, model: ridge });
    const rhythm = rhythmModel();
    if (rhythm && rhythm.better) contenders.push({ name: 'rhythm', mae: rhythm.mae, baseline: rhythm.baseline, model: rhythm });
    return contenders.sort((a, b) => a.mae / a.baseline - b.mae / b.baseline)[0] || null;
  });
}

/* ---------- 3. Unusual payments ---------- */

const ODD_RECENT_DAYS = 30;

function unusualPayments() {
  return cached('unusual', () => {
    const asOf = dataAsOf();
    if (!asOf) return [];
    const strict = typeof strictness === 'function' ? strictness('check:odd') : 1;
    const from = toISO(addDays(asOf, -ODD_RECENT_DAYS));
    const byKey = new Map();
    const regular = regularKeys();
    for (const t of state.transactions) if (t.amount > 0 && !isCredit(t) && t.date) { const k = txKey(t); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(t); }
    const found = [];
    for (const [key, list] of byKey) {
      // Bills have their own price-change check, and cash comes in whatever amount you take out.
      const amountsMatter = !regular.has(key) && !isCashTx(list[0]);
      for (const t of list) {
        if (eventDate(t) < from || t.oddChecked) continue;
        const others = list.filter(o => o !== t);
        // Amount far outside what this place usually costs you (robust: median and median absolute deviation).
        if (amountsMatter && others.length >= 4) {
          const amounts = others.map(o => o.amount);
          const med = median(amounts);
          const mad = median(amounts.map(a => Math.abs(a - med))) * 1.4826;
          const z = (t.amount - med) / Math.max(mad, med * 0.1, 1);
          if (z >= 4 * strict && t.amount >= 2 * med && t.amount - med >= 15 * strict) found.push({ t, score: z, why: `${money(t.amount)} where it's usually about ${money(med)}` });
        }
        // An hour you've never paid there, in the middle of the night.
        const hours = others.filter(o => o.time).map(o => Number(o.time.slice(0, 2)));
        if (t.time && hours.length >= 5) {
          const h = Number(t.time.slice(0, 2));
          const gap = Math.min(...hours.map(o => Math.min(Math.abs(o - h), 24 - Math.abs(o - h))));
          if (h < 5 && gap >= 4) found.push({ t, score: 3 + gap / 2, why: `at ${t.time}, when you've never paid there before ${hours.length > 1 ? `(usually ${Math.min(...hours)}–${Math.max(...hours)}h)` : ''}` });
        }
        // The same amount twice within minutes, at a place where that doesn't normally happen.
        const twin = others.find(o => o.amount === t.amount && eventDate(o) === eventDate(t) && o.id > t.id
          && (!o.time || !t.time || Math.abs((Number(o.time.slice(0, 2)) * 60 + Number(o.time.slice(3, 5))) - (Number(t.time.slice(0, 2)) * 60 + Number(t.time.slice(3, 5)))) <= 10));
        if (twin && t.amount >= 5) {
          const usualPairs = list.filter(a => list.some(b => b !== a && b.amount === a.amount && eventDate(b) === eventDate(a))).length;
          if (usualPairs <= 2) found.push({ t: twin, score: 5, why: `charged twice: ${money(t.amount)} two times within minutes` });
        }
      }
    }
    const seen = new Set();
    return found.sort((a, b) => b.score - a.score).filter(f => !seen.has(f.t.id) && seen.add(f.t.id)).slice(0, 3);
  }) || [];
}

function unusualPatterns() {
  const odd = unusualPayments();
  if (!odd.length) return [];
  const ids = new Set(odd.map(o => o.t.id));
  const first = odd[0];
  const mark = ok => () => { for (const o of odd) o.t.oddChecked = ok ? 'ok' : 'wrong'; save(); render(); if (!ok) showToast('Worth checking with your bank. It stays marked in your transactions.'); };
  return [{
    id: 'check:odd:' + first.t.id, type: 'spike', kind: 'Needs an answer', tone: 'check', score: 910,
    title: odd.length === 1 ? `Unusual payment at ${displayName(first.t.name)}` : `${odd.length} unusual payments`,
    delta: wholeMoney(sumOf(odd.map(o => o.t))),
    text: odd.map(o => `${displayName(o.t.name)} on ${dayShort(parseISO(eventDate(o.t)))}: ${o.why}.`).join(' '),
    insight: 'Spotted by comparing each payment with your own history at that place. A mistake or a charge you don\'t recognise is easier to fix early.',
    data: { items: odd.map(o => [`${dayShort(parseISO(eventDate(o.t)))} · ${displayName(o.t.name)}`, o.t.amount]), ref: ['Usual there', median(odd.map(o => median(state.transactions.filter(x => txKey(x) === txKey(o.t) && x !== o.t).map(x => x.amount)) || 0))] },
    match: t => ids.has(t.id),
    actions: [{ label: 'Yes, that was me', run: mark(true) }, { label: 'No, looks wrong', run: mark(false) }]
  }];
}

/* ---------- 4. Day types ---------- */

const DAY_GROUPS = ['groceries', 'eating', 'transport'];

function dayTypes() {
  return cached('dayTypes', () => {
    const regular = regularKeys();
    const by = new Map();
    for (const t of state.transactions) {
      if (!isSpend(t) || t.oneOff || t.amount >= BIG_PAYMENT || regular.has(txKey(t))) continue;
      const d = eventDate(t);
      if (!by.has(d)) by.set(d, []);
      by.get(d).push(t);
    }
    const days = [...by.entries()].map(([iso, items]) => {
      const total = sumOf(items);
      const hours = items.filter(t => t.time).map(t => Number(t.time.slice(0, 2)) + Number(t.time.slice(3, 5)) / 60);
      const mix = DAY_GROUPS.map(g => sumOf(items.filter(t => groupOf(t, regular) === g)) / (total || 1));
      return { iso, total, n: items.length, last: hours.length ? Math.max(...hours) : 15, first: hours.length ? Math.min(...hours) : 10, mix, weekend: [5, 6].includes(wdOf(parseISO(iso))) ? 1 : 0 };
    });
    if (days.length < 30) return null;
    const raw = days.map(d => [Math.log1p(d.total), Math.log1p(d.n), d.first / 24, d.last / 24, d.weekend, ...d.mix]);
    const mu = raw[0].map((_, i) => avg(raw.map(r => r[i])));
    const sd = raw[0].map((_, i) => stdDev(raw.map(r => r[i])) || 1);
    const X = raw.map(r => r.map((v, i) => Math.max(-3, Math.min(3, (v - mu[i]) / sd[i]))));
    // Tries 3 to 5 kinds and keeps the one that separates your days most cleanly, with no kind too small to mean much.
    const minSize = Math.max(4, Math.round(days.length * 0.08));
    let best = null;
    for (let k = 3; k <= 5; k++) {
      const km = kmeans(X, k);
      const sizes = Array.from({ length: k }, (_, c) => km.labels.filter(l => l === c).length);
      if (Math.min(...sizes) < minSize) continue;
      const score = silhouette(X, km.labels, k);
      if (!best || score > best.score) best = { ...km, k, score };
    }
    if (!best) return null;
    const overall = {
      total: avg(days.map(d => d.total)), n: avg(days.map(d => d.n)), last: avg(days.map(d => d.last)),
      weekend: avg(days.map(d => d.weekend)), mix: DAY_GROUPS.map((_, g) => avg(days.map(d => d.mix[g])))
    };
    const clusters = Array.from({ length: best.k }, (_, c) => {
      const members = days.filter((_, i) => best.labels[i] === c);
      return { c, days: members, avgTotal: avg(members.map(d => d.total)), avgN: avg(members.map(d => d.n)), last: avg(members.map(d => d.last)), weekend: avg(members.map(d => d.weekend)), mix: DAY_GROUPS.map((_, g) => avg(members.map(d => d.mix[g]))) };
    });
    for (const c of clusters) c.name = nameDayType(c, overall);
    // Names must differ, so a repeated one gets a short qualifier.
    const used = new Map();
    for (const c of clusters.sort((a, b) => a.avgTotal - b.avgTotal)) { const n = used.get(c.name) || 0; used.set(c.name, n + 1); if (n) c.name += n === 1 ? ', bigger' : ', biggest'; }
    return { clusters, byDay: new Map(days.map((d, i) => [d.iso, clusters.find(c => c.c === best.labels[i])])) };
  });
}

function kmeans(X, k) {
  // Starting points spread evenly from your cheapest to your priciest days, so one odd day can't take a whole group.
  const order = X.map((x, i) => i).sort((a, b) => X[a][0] - X[b][0]);
  const centres = Array.from({ length: k }, (_, c) => X[order[Math.floor((c + 0.5) / k * order.length)]].slice());
  const dims = X.length ? X[0].length : 0;
  let labels = [];
  for (let it = 0; it < 40; it++) {
    labels = X.map(x => {
      let best = 0, bestDist = Infinity;
      for (let c = 0; c < k; c++) {
        let s = 0;
        for (let d = 0; d < dims; d++) { const v = x[d] - centres[c][d]; s += v * v; }
        if (s < bestDist) { bestDist = s; best = c; }
      }
      return best;
    });
    for (let c = 0; c < k; c++) {
      const sums = new Array(dims).fill(0);
      let count = 0;
      for (let i = 0; i < X.length; i++) {
        if (labels[i] !== c) continue;
        count++;
        for (let d = 0; d < dims; d++) sums[d] += X[i][d];
      }
      if (count) centres[c] = sums.map(s => s / count);
    }
  }
  return { labels, centres };
}

function silhouette(X, labels, k) {
  const n = X.length;
  const dims = n ? X[0].length : 0;
  const counts = new Array(k).fill(0);
  for (const l of labels) counts[l]++;
  // sums[i * k + c]: total distance from day i to every day of kind c, computed once per pair.
  const sums = new Float64Array(n * k);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let s = 0;
      for (let d = 0; d < dims; d++) { const v = X[i][d] - X[j][d]; s += v * v; }
      const dist = Math.sqrt(s);
      sums[i * k + labels[j]] += dist;
      sums[j * k + labels[i]] += dist;
    }
  }
  let total = 0;
  for (let i = 0; i < n; i++) {
    const own = counts[labels[i]] - 1;
    if (own <= 0) continue;
    const a = sums[i * k + labels[i]] / own;
    let b = Infinity;
    for (let c = 0; c < k; c++) if (c !== labels[i] && counts[c]) b = Math.min(b, sums[i * k + c] / counts[c]);
    total += (b - a) / Math.max(a, b);
  }
  return n ? total / n : 0;
}

// A kind of day is named after what sets it apart from your average day.
const DAY_GROUP_WORDS = { groceries: 'Shopping-run', eating: 'Eating-out', transport: 'On-the-move' };
function nameDayType(c, overall) {
  const traits = [];
  if (c.avgTotal < overall.total * 0.5 && c.avgN < overall.n) traits.push([2, 'Quiet days']);
  if (c.avgTotal > overall.total * 1.6) traits.push([c.avgTotal / overall.total, 'Big days']);
  if (c.last >= overall.last + 2) traits.push([1.5 + (c.last - overall.last) / 4, 'Late days']);
  if (c.weekend >= 0.6) traits.push([1.4 + c.weekend, 'Weekend days']);
  DAY_GROUPS.forEach((g, i) => { if (c.mix[i] >= 0.3 && c.mix[i] >= overall.mix[i] * 1.6) traits.push([c.mix[i] / (overall.mix[i] || 0.01), `${DAY_GROUP_WORDS[g]} days`]); });
  if (c.avgN > overall.n * 1.5) traits.push([c.avgN / overall.n, 'Busy days']);
  traits.sort((a, b) => b[0] - a[0]);
  return traits.length ? traits[0][1] : 'Ordinary days';
}

function dayTypePattern(scope) {
  const dt = dayTypes();
  if (!dt) return null;
  const inFocus = c => c.days.filter(d => findPeriodIndex(parseISO(d.iso)) === scope.focus).length;
  // Compared with the other usual periods only. With none (right after "compare from now on", or a short history)
  // there is no "usually" to speak of, so the card just describes the kinds of day.
  const others = scope.usual.filter(k => k !== scope.focus);
  const usualCount = c => avg(others.map(k => c.days.filter(d => findPeriodIndex(parseISO(d.iso)) === k).length));
  const rows = dt.clusters.map(c => ({ c, now: inFocus(c), usual: usualCount(c) })).sort((a, b) => b.c.avgTotal - a.c.avgTotal);
  const mover = others.length ? rows.filter(r => r.c.avgTotal >= avg(rows.map(x => x.c.avgTotal))).sort((a, b) => (b.now - b.usual) * b.c.avgTotal - (a.now - a.usual) * a.c.avgTotal)[0] : null;
  const extra = mover ? (mover.now - mover.usual) * mover.c.avgTotal : 0;
  const name = periodName(scope.focus);
  return {
    id: 'daytypes', type: 'spike', kind: 'Day types', tone: extra > 40 ? 'worse' : extra < -40 ? 'better' : 'same', score: Math.abs(extra) + 15,
    title: mover && Math.abs(mover.now - mover.usual) >= 1.5 ? `${mover.now} ${mover.c.name.toLowerCase()} in ${name}, usually ${Math.round(mover.usual)}` : `Your ${rows.length} kinds of day`,
    delta: extra ? signedMoney(extra) : `${rows.length} kinds`,
    text: rows.map(r => `${r.c.name}: about ${wholeMoney(r.c.avgTotal)} each, ${r.now}× in ${name}`).join('. ') + '.',
    insight: 'Found by grouping your days by what they looked like: how much, how many payments, what on, and how late. Nobody told it the kinds.',
    data: { items: rows.map(r => [`${r.c.name} · ${r.now}×`, r.c.avgTotal * r.now]), ref: [mover ? `${mover.c.name}, a usual ${periodWord()}` : 'Usual', mover ? mover.usual * mover.c.avgTotal : 0] },
    match: t => mover && dt.byDay.get(eventDate(t)) === mover.c && isSpend(t),
    actions: []
  };
}

/* ---------- 5. Click model ---------- */

const IMPRESSIONS_KEPT = 400;

function impressionFeatures(p, extra = {}) {
  const value = Math.abs(parseFloat(String(p.delta || '').replace(/[^\d.-]/g, '')) || 0);
  const c = taste().cards[p.id] || {};
  return featureVector({ ['kind:' + p.kind]: 1, ['tone:' + p.tone]: 1, ['viz:' + (p.viz || 'native')]: 1, ['part:' + dayPart()]: 1, size: Math.log1p(value) / 6, seen: Math.log1p(c.seen || 0) / 3, fresh: c.seen ? 0 : 1, merchant: p.label ? 1 : 0, ...extra });
}

function noteImpression(p, opened) {
  const t = taste();
  t.impressions = t.impressions || [];
  if (opened) { const last = [...t.impressions].reverse().find(i => i.id === p.id && i.visit === t.lastVisit); if (last) last.y = 1; return; }
  t.impressions.push({ id: p.id, visit: t.lastVisit, f: { kind: p.kind, tone: p.tone, viz: p.viz, part: dayPart(), delta: p.delta, label: !!p.label, seen: (t.cards[p.id] || {}).seen || 0 }, y: 0 });
  if (t.impressions.length > IMPRESSIONS_KEPT) t.impressions.splice(0, t.impressions.length - IMPRESSIONS_KEPT);
}

function clickModel() {
  return cached('clicks', () => {
    const imps = (taste().impressions || []);
    const pos = imps.filter(i => i.y).length;
    if (imps.length < 60 || pos < 5) return null;
    const samples = imps.map(i => {
      const value = Math.abs(parseFloat(String(i.f.delta || '').replace(/[^\d.-]/g, '')) || 0);
      return { x: featureVector({ ['kind:' + i.f.kind]: 1, ['tone:' + i.f.tone]: 1, ['viz:' + (i.f.viz || 'native')]: 1, ['part:' + i.f.part]: 1, size: Math.log1p(value) / 6, seen: Math.log1p(i.f.seen) / 3, fresh: i.f.seen ? 0 : 1, merchant: i.f.label ? 1 : 0 }), y: i.y ? 'open' : 'pass', w: i.y ? (imps.length - pos) / pos : 1 };
    });
    const model = trainSoftmax(samples, ['open', 'pass'], { epochs: 60 });
    return { predict: p => model.predict(impressionFeatures(p)).open, base: pos / imps.length, n: imps.length };
  });
}

/* ---------- 6. Slip risk ---------- */

function riskModel() {
  return cached('risk', () => {
    const s = dailySeries();
    if (!s || s.days.length < 35) return null;
    const live = s.days.filter(d => !d.away);
    const line = percentile(live.map(d => d.y), 0.75);
    if (line <= 0) return null;
    const X = [], y = [];
    s.days.forEach((d, i) => {
      if (i < 7 || d.away) return;
      const prev = s.days.slice(i - 7, i).map(x => x.y);
      X.push(dayFeatures(d.date, s.pays, avg(prev), s.days[i - 1].y).map((v, j) => (j >= 11 ? v / 5 : v)));
      y.push(d.y > line ? 1 : 0);
    });
    if (y.filter(Boolean).length < 5) return null;
    const model = trainLogistic(X, y);
    return { model, line, series: s };
  });
}

// The chance that a day ends up one of your high-spending days (top quarter), from what usually leads up to them.
function riskFor(date) {
  const r = riskModel();
  if (!r) return null;
  const { days, pays } = r.series;
  const hist = days.map(d => d.y);
  const predicted = safely('daily model', () => predictDays(date), null);
  for (let d = addDays(days[days.length - 1].date, 1); d < date; d = addDays(d, 1)) hist.push(predicted && predicted.has(toISO(d)) ? predicted.get(toISO(d)).y : avg(hist.slice(-7)));
  const x = dayFeatures(date, pays, avg(hist.slice(-7)), hist[hist.length - 1]).map((v, j) => (j >= 11 ? v / 5 : v));
  return { p: r.model.predict(x), line: r.line };
}

/* ---------- 7. Same place, different names ---------- */

const trigrams = s => { const t = ` ${plain(s).replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim()} `; const out = new Set(); for (let i = 0; i < t.length - 2; i++) out.add(t.slice(i, i + 3)); return out; };
const jaccard = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n++; return n / (a.size + b.size - n || 1); };

function sameNamePairs() {
  return cached('sameNames', () => {
    const space = merchantSpace();
    const answered = state.settings.sameAnswers || {};
    const list = [...space.merchants.values()].filter(m => /^(m|r):/.test(m.key));
    // Words many of your places share (a city, a mall) say nothing about which place it is.
    const spread = new Map();
    for (const m of list) for (const w of new Set(plain(m.label).split(/[^a-z]+/).filter(Boolean))) spread.set(w, (spread.get(w) || 0) + 1);
    const core = label => plain(label).split(/[^a-z]+/).filter(w => w.length >= 2 && (spread.get(w) || 0) < 3).join(' ');
    const grams = new Map(list.map(m => [m.key, trigrams(core(m.label))]));
    const pairs = [];
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      const id = [a.key, b.key].sort().join('~');
      if (answered[id] || grams.get(a.key).size < 3 || grams.get(b.key).size < 3) continue;
      const name = jaccard(grams.get(a.key), grams.get(b.key));
      if (name < 0.45) continue;
      const alike = likeness(a, b).score;
      // Similar names alone can be two branches of one chain; behaving alike too makes it the same place.
      const score = 0.6 * name + 0.4 * alike;
      if (score >= 0.62) pairs.push({ id, a, b, name, alike, score });
    }
    return pairs.sort((x, y) => y.score - x.score);
  }) || [];
}

function mergeMerchants(keep, drop) {
  const merged = state.settings.merged || (state.settings.merged = {});
  merged[drop.key] = keep.key;
  for (const t of state.transactions) if (txKey(t) === drop.key) { t.key = keep.key; t.name = keep.label; }
  if (!state.merchantRules[keep.key] && state.merchantRules[drop.key]) state.merchantRules[keep.key] = state.merchantRules[drop.key];
}

function sameNamePatterns() {
  const pair = sameNamePairs()[0];
  if (!pair) return [];
  const [keep, drop] = pair.a.items.length >= pair.b.items.length ? [pair.a, pair.b] : [pair.b, pair.a];
  const answer = (yes) => () => {
    (state.settings.sameAnswers || (state.settings.sameAnswers = {}))[pair.id] = yes ? 'same' : 'different';
    if (yes) mergeMerchants(keep, drop);
    save();
    render();
    showToast(yes ? `${drop.label} is now part of ${keep.label}, for future uploads too.` : 'Kept apart.');
  };
  return [{
    id: 'check:same:' + pair.id, type: 'spike', kind: 'Needs an answer', tone: 'check', score: 880,
    title: `Are ${keep.label} and ${drop.label} the same place?`,
    delta: `${Math.round(pair.score * 100)}% alike`,
    text: `The names are ${Math.round(pair.name * 100)}% alike and you pay at them in a ${pair.alike >= 0.75 ? 'very similar' : 'similar'} way. Counted as one, its habit and patterns are complete.`,
    data: { items: [[keep.label, keep.total], [drop.label, drop.total]], ref: ['Together', keep.total + drop.total] },
    match: t => txKey(t) === keep.key || txKey(t) === drop.key,
    actions: [{ label: 'Yes, the same place', run: answer(true) }, { label: 'No, different', run: answer(false) }]
  }];
}

// New uploads follow merges you've confirmed.
const mergedKey = key => ((state.settings.merged || {})[key]) || key;

/* ---------- Shared: steady randomness and rank statistics ---------- */

// The same "random" numbers every time for the same data, so ranges and tests don't flicker between visits.
const seededRandom = seed => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const dataSeed = () => state.transactions.length * 7919 + Math.round(state.transactions.reduce((s, t) => s + Math.abs(t.amount), 0));

// log(n!) from a table that grows as needed. Built by the same running sum as before, so the values are identical;
// it just isn't recomputed for every term (binomTail used to cost n² per call).
const lnFactTable = [0, 0];
const lnFact = n => {
  for (let i = lnFactTable.length; i <= n; i++) lnFactTable[i] = lnFactTable[i - 1] + Math.log(i);
  return lnFactTable[n];
};
// Chance of at least k successes in n tries at rate p: how surprising a count is.
function binomTail(k, n, p) {
  let s = 0;
  for (let i = k; i <= n; i++) s += Math.exp(lnFact(n) - lnFact(i) - lnFact(n - i) + i * Math.log(p) + (n - i) * Math.log(1 - p));
  return Math.min(1, s);
}

function rankOf(values) {
  const idx = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const r = Array(values.length);
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return r;
}

/* ---------- 8. Weekly rhythm ---------- */

const RHYTHM_GRID = [0.03, 0.08, 0.15, 0.3];
const RHYTHM_TEST_DAYS = 21;
const RHYTHM_WARMUP = 14;

// Holt-Winters without trend: a level that follows recent spending, a weekday pattern and a payday-week lift, each
// nudged by every day's surprise. Days away aren't learned from.
function runRhythm(days, pays, a, g, upto) {
  const warm = days.slice(0, RHYTHM_WARMUP).filter(d => !d.away);
  if (warm.length < 10) return null;
  let level = avg(warm.map(d => d.y));
  const season = Array(7).fill(0);
  for (let w = 0; w < 7; w++) {
    const v = warm.filter(d => wdOf(d.date) === w).map(d => d.y);
    if (v.length) season[w] = avg(v) - level;
  }
  let pay = 0, sse = 0, n = 0;
  const resid = [];
  for (let i = RHYTHM_WARMUP; i < upto; i++) {
    const d = days[i];
    if (d.away) continue;
    const w = wdOf(d.date), pw = inPaydayWeek(d.date, pays);
    const pred = Math.max(0, level + season[w] + (pw ? pay : 0));
    sse += (d.y - pred) ** 2;
    resid.push(d.y - pred);
    n++;
    const next = a * (d.y - season[w] - (pw ? pay : 0)) + (1 - a) * level;
    season[w] = g * (d.y - next - (pw ? pay : 0)) + (1 - g) * season[w];
    if (pw) pay = g * (d.y - next - season[w]) + (1 - g) * pay;
    level = next;
  }
  // Its own misses give the range around a forecast, the same way the regression's do.
  return { level, season, pay, mse: n ? sse / n : Infinity, low: percentile(resid, 0.15), high: percentile(resid, 0.85) };
}

// Smoothing strengths are picked on everything but the last three weeks; those three weeks then judge it, forecast
// in one go from where training stopped (the way the real forecast works), against plain weekday averages.
function rhythmModel() {
  return cached('rhythm', () => {
    const s = dailySeries();
    if (!s || s.days.length < RHYTHM_WARMUP + 28 + RHYTHM_TEST_DAYS) return null;
    const days = s.days;
    const cut = days.length - RHYTHM_TEST_DAYS;
    let best = null;
    for (const a of RHYTHM_GRID) for (const g of RHYTHM_GRID) {
      const r = runRhythm(days, s.pays, a, g, cut);
      if (r && (!best || r.mse < best.r.mse)) best = { a, g, r };
    }
    if (!best) return null;
    const train = days.slice(0, cut).filter(d => !d.away);
    const test = days.slice(cut).filter(d => !d.away);
    if (test.length < 10) return null;
    const wdAvg = Array.from({ length: 7 }, (_, w) => avg(train.filter(d => wdOf(d.date) === w).map(d => d.y)));
    const guess = d => Math.max(0, best.r.level + best.r.season[wdOf(d.date)] + (inPaydayWeek(d.date, s.pays) ? best.r.pay : 0));
    const mae = avg(test.map(d => Math.abs(guess(d) - d.y)));
    const baseline = avg(test.map(d => Math.abs(wdAvg[wdOf(d.date)] - d.y)));
    const full = runRhythm(days, s.pays, best.a, best.g, days.length);
    return { ...full, alpha: best.a, gamma: best.g, mae, baseline, better: mae < baseline * 0.97, series: s };
  });
}

function rhythmPredict(m, until, paydayDates) {
  const { days, pays } = m.series;
  const out = new Map();
  for (let d = addDays(days[days.length - 1].date, 1); d <= until; d = addDays(d, 1)) {
    const pw = paydayDates ? paydayDates.has(toISO(d)) : inPaydayWeek(d, pays);
    const y = Math.max(0, m.level + m.season[wdOf(d)] + (pw ? m.pay : 0));
    out.set(toISO(d), { y, low: Math.max(0, y + m.low), high: y + m.high });
  }
  return out;
}

/* ---------- 9. Forecast ranges from your real weeks ---------- */

const SIMS = 2000;

// Your recent full weeks, each day as how far it was above or below what's typical for its weekday.
function residualWeeks() {
  return cached('residualWeeks', () => {
    const s = dailySeries();
    if (!s) return null;
    const recent = s.days.slice(-140);
    const present = recent.filter(d => !d.away);
    const wdAvg = Array.from({ length: 7 }, (_, w) => avg(present.filter(d => wdOf(d.date) === w).map(d => d.y)));
    const weeks = [];
    let cur = null;
    for (const d of recent) {
      if (!cur || wdOf(d.date) === 0) { cur = { dev: Array(7).fill(null), away: false }; weeks.push(cur); }
      if (d.away) cur.away = true;
      else cur.dev[wdOf(d.date)] = d.y - wdAvg[wdOf(d.date)];
    }
    const full = weeks.filter(w => !w.away && w.dev.every(v => v !== null)).map(w => w.dev);
    return full.length >= 4 ? full : null;
  });
}

// Plays the rest of the period out many times: each day as expected, plus how one of your real weeks went on that
// weekday. Whole weeks are replayed together, so a bad week stays a bad week. Returns every run's total, sorted.
function simulateRest(perDay) {
  const weeks = residualWeeks();
  if (!weeks || !perDay.length) return null;
  const rnd = seededRandom(dataSeed());
  const expected = perDay.reduce((s, x) => s + x.amount, 0);
  const runs = [];
  for (let s = 0; s < SIMS; s++) {
    let total = 0, week = null, lastWd = -1;
    for (const x of perDay) {
      const wd = wdOf(parseISO(x.iso));
      if (!week || wd < lastWd) week = weeks[Math.floor(rnd() * weeks.length)];
      lastWd = wd;
      total += Math.max(0, x.amount + week[wd]);
    }
    runs.push(total);
  }
  // A day can't go below zero, which nudges every run up a little: centred back on the expected total.
  const shift = expected - avg(runs);
  return runs.map(v => Math.max(0, v + shift)).sort((a, b) => a - b);
}

// The share of runs at or below a total.
const chanceAtMost = (runs, v) => { let lo = 0, hi = runs.length; while (lo < hi) { const m = (lo + hi) >> 1; if (runs[m] <= v) lo = m + 1; else hi = m; } return lo / runs.length; };

/* ---------- 10. Spending chains ---------- */

const CHAIN_WINDOW_MIN = 120;
const CHAIN_MERGE_MIN = 30;
const CHAIN_MIN_TIMES = 5;
const CHAIN_SKIP = ['other', 'transfers', 'home'];

// What tends to follow what: after a stop (a place you go often, or else a kind of spending), which other stop
// starts within two hours, how often, and how much more often than after any other stop. Only links that would
// rarely happen by chance count, with the bar raised for how many links were tried.
function spendingChains() {
  return cached('chains', () => {
    const regular = regularKeys();
    const events = state.transactions.filter(t => isSpend(t) && t.time && !t.oneOff && t.amount < BIG_PAYMENT && !regular.has(txKey(t)))
      .map(t => ({ t, at: parseISO(eventDate(t)).getTime() / 60000 + Number(t.time.slice(0, 2)) * 60 + Number(t.time.slice(3, 5)) }))
      .sort((a, b) => a.at - b.at);
    if (events.length < 40) return [];
    const visits = new Map();
    for (const e of events) visits.set(txKey(e.t), (visits.get(txKey(e.t)) || 0) + 1);
    const labels = new Map();
    for (const e of events) {
      const key = txKey(e.t);
      const kind = groupOf(e.t, regular);
      e.node = visits.get(key) >= CHAIN_MIN_TIMES ? 'm:' + key : CHAIN_SKIP.includes(kind) ? null : 'g:' + kind;
      if (e.node && !labels.has(e.node)) labels.set(e.node, e.node.startsWith('m:') ? displayName(e.t.name) : groupLabel(kind));
    }
    // Payments at one stop close together count once.
    const stops = [];
    const open = new Map();
    for (const e of events.filter(x => x.node)) {
      const o = open.get(e.node);
      if (o && e.at - o.end <= CHAIN_MERGE_MIN) { o.end = e.at; o.amount += e.t.amount; o.items.push(e.t); continue; }
      const stop = { node: e.node, at: e.at, end: e.at, amount: e.t.amount, items: [e.t] };
      stops.push(stop);
      open.set(e.node, stop);
    }
    const next = stops.map((o, i) => {
      const found = new Map();
      for (let j = i + 1; j < stops.length && stops[j].at - o.end <= CHAIN_WINDOW_MIN; j++) {
        if (stops[j].node !== o.node && !found.has(stops[j].node)) found.set(stops[j].node, stops[j]);
      }
      return found;
    });
    const months = Math.max(1, (stops[stops.length - 1].at - stops[0].at) / 60 / 24 / 30.4);
    // Counted once instead of per pair: where each stop's visits are, and how often each stop is followed by each
    // other one. Every pair below is then arithmetic, not a scan of every stop (this used to take seconds).
    const byNode = new Map();
    stops.forEach((o, i) => { if (!byNode.has(o.node)) byNode.set(o.node, []); byNode.get(o.node).push(i); });
    const followedBy = new Map();
    const followedFrom = new Map();
    stops.forEach((o, i) => {
      for (const b of next[i].keys()) {
        followedBy.set(b, (followedBy.get(b) || 0) + 1);
        const row = followedFrom.get(o.node) || new Map();
        row.set(b, (row.get(b) || 0) + 1);
        followedFrom.set(o.node, row);
      }
    });
    const nodes = [...byNode.keys()];
    const tried = [];
    for (const a of nodes) {
      const fromA = byNode.get(a);
      if (fromA.length < CHAIN_MIN_TIMES) continue;
      for (const b of nodes) {
        if (a === b) continue;
        const hits = fromA.filter(i => next[i].has(b));
        if (hits.length < 3) continue;
        // Stops other than a and b, and how many of them b followed. b never follows itself.
        const others = stops.length - fromA.length - byNode.get(b).length;
        const othersFollowed = (followedBy.get(b) || 0) - ((followedFrom.get(a) || new Map()).get(b) || 0);
        const base = (othersFollowed + 1) / (others + 2);
        tried.push({ a, b, fromA, hits, base, conf: hits.length / fromA.length, raw: binomTail(hits.length, fromA.length, base) });
      }
    }
    return tried
      .map(c => ({ ...c, p: Math.min(1, c.raw * tried.length) }))
      .filter(c => c.conf >= 0.3 && c.conf / c.base >= 1.5 && c.p < 0.05)
      .map(c => {
        const follows = c.hits.map(i => next[i].get(c.b));
        const spent = follows.reduce((s, o) => s + o.amount, 0);
        return { a: c.a, b: c.b, from: labels.get(c.a), to: labels.get(c.b), n: c.fromA.length, hits: c.hits.length, conf: c.conf, base: c.base, lift: c.conf / c.base, p: c.p,
          perMonth: spent / months, each: spent / c.hits.length, gap: median(c.hits.map(i => next[i].get(c.b).at - stops[i].end)),
          keys: [...new Set(follows.flatMap(o => o.items.map(txKey)))] };
      })
      .sort((x, y) => y.perMonth - x.perMonth);
  }) || [];
}

function chainPatterns() {
  return spendingChains().slice(0, 2).map(c => ({
    id: `chain:${c.a}>${c.b}`, type: 'chain', kind: 'Chain', tone: c.perMonth >= 15 ? 'worse' : 'same', score: c.perMonth + 40,
    title: `After ${c.from}, ${c.to} often follows`,
    delta: `${Math.round(c.conf * 100)}%`,
    text: `${c.hits} of ${c.n} times, usually within ${Math.max(5, Math.round(c.gap / 5) * 5)} minutes, about ${wholeMoney(c.each)} each. After anything else it's ${Math.round(c.base * 100)}% of the time. Around ${wholeMoney(c.perMonth)} a month comes with that first stop.`,
    data: { from: c.from, to: c.to, conf: c.conf, base: c.base, gap: c.gap },
    match: t => isSpend(t) && c.keys.includes(txKey(t)),
    actions: []
  }));
}

/* ---------- 11. Change points ---------- */

// How far apart the two sides of a split are, in standard errors of the rank-sum (Mann-Whitney).
function splitStat(r1, n, s) {
  const n1 = s, n2 = n - s;
  const u = r1 - n1 * (n1 + 1) / 2;
  return Math.abs(u - n1 * n2 / 2) / Math.sqrt(n1 * n2 * (n + 1) / 12);
}

// The most likely moment a series changed level, and how likely that is to be chance: the best split is compared
// with the best split of the same values shuffled, hundreds of times. Ranks, so one big week can't fake a change.
function changePoint(values, minSeg = 3, perms = 299) {
  const n = values.length;
  if (n < minSeg * 2) return null;
  // One pass keeps the running rank sum, so each split costs the same as before without re-adding the left side.
  const bestSplit = r => {
    let top = null;
    let r1 = 0;
    for (let s = 1; s <= n - minSeg; s++) {
      r1 += r[s - 1];
      if (s < minSeg) continue;
      const z = splitStat(r1, n, s);
      if (!top || z > top.z) top = { at: s, z };
    }
    return top;
  };
  const ranks = rankOf(values);
  const found = bestSplit(ranks);
  const rnd = seededRandom(n * 7919 + Math.round(values.reduce((a, b) => a + b, 0) * 100));
  const shuffled = ranks.slice();
  let beat = 0;
  for (let k = 0; k < perms; k++) {
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
    if (bestSplit(shuffled).z >= found.z) beat++;
  }
  return { at: found.at, before: avg(values.slice(0, found.at)), after: avg(values.slice(found.at)), p: (beat + 1) / (perms + 1) };
}

// A steady amount that moved to a new steady amount (a pay rise, a price change): the latest split where both
// sides hold still. Works however many payments have come at the new amount.
function stepChange(amounts, tol) {
  const steady = (xs, m) => xs.every(x => Math.abs(x - m) <= Math.max(0.01, m * tol));
  for (let s = amounts.length - 1; s >= 2; s--) {
    const a = amounts.slice(Math.max(0, s - 6), s), b = amounts.slice(s);
    const ma = median(a), mb = median(b);
    if (steady(a, ma) && steady(b, mb) && Math.abs(mb - ma) > Math.max(0.01, ma * tol)) return { at: s, before: ma, after: mb };
  }
  return null;
}

// Everyday spending week by week (Monday to Sunday). A week partly away is scaled up from the days you were home.
function weeklyEveryday() {
  const s = dailySeries();
  if (!s) return null;
  const first = s.days.findIndex(d => wdOf(d.date) === 0);
  if (first < 0) return null;
  const weeks = [];
  for (let i = first; i + 7 <= s.days.length; i += 7) {
    const home = s.days.slice(i, i + 7).filter(d => !d.away);
    weeks.push({ start: s.days[i].date, v: home.length >= 4 ? home.reduce((t, d) => t + d.y, 0) * 7 / home.length : null });
  }
  return weeks.filter(w => w.v !== null);
}

// Everyday spending moved to a new level and stayed there: a new normal, worth comparing against from now on.
function levelShiftPattern() {
  const weeks = weeklyEveryday();
  if (!weeks || weeks.length < 8) return null;
  const cp = changePoint(weeks.map(w => w.v), 3);
  if (!cp || cp.p >= 0.05) return null;
  const diff = cp.after - cp.before;
  if (Math.abs(diff) < Math.max(30, cp.before * 0.15)) return null;
  const since = weeks[cp.at].start;
  const id = 'life:level:' + toISO(since);
  // "Yes" moves "usual" to the start of the period the shift falls in, so that is what counts as answered.
  const fromPeriod = toISO(periodStart(findPeriodIndex(since)));
  if (lifeSeen().includes(id) || (state.settings.usualFrom && state.settings.usualFrom >= fromPeriod)) return null;
  const up = diff > 0;
  const held = weeks.length - cp.at;
  return {
    id, type: 'shift', kind: 'Needs an answer', tone: 'check', score: 860,
    title: `A new normal since ${dayShort(since)}?`,
    delta: `${signedMoney(diff)}/wk`,
    text: `Everyday spending went from about ${wholeMoney(cp.before)} to ${wholeMoney(cp.after)} a week around ${dayShort(since)}, and it has held for ${plural(held, 'week')}. A shift this clear comes up by chance less than 1 time in ${Math.round(1 / cp.p)}.`,
    insight: up ? 'If something changed in your life then, the months before aren\'t a fair "usual" any more.' : 'If this is how you live now, comparing with the pricier months before makes every month look good.',
    data: { values: weeks.map(w => w.v), at: cp.at, before: cp.before, after: cp.after, start: weeks[0].start, money: true },
    match: t => isSpend(t) && !t.oneOff,
    actions: [
      { label: `Yes, compare from ${dayShort(since)}`, run: () => startFreshFrom(toISO(since)) },
      { label: 'No, just a phase', run: () => markLifeSeen(id) }
    ]
  };
}

/* ---------- What the models learned, in words ---------- */

function mlFacts() {
  const facts = [];
  const dm = dailyModel();
  const rm = rhythmModel();
  const pick = bestDailyModel();
  if (pick) facts.push(`Forecast model: the ${pick.name === 'rhythm' ? 'weekly-rhythm model' : 'daily regression'} won on your last three weeks, off by about ${wholeMoney(pick.mae)} a day against ${wholeMoney(pick.baseline)} for plain weekday averages, so forecasts use it.`);
  else if (dm || rm) facts.push(`Forecast models aren't beating plain weekday averages on your last three weeks yet (best ${wholeMoney(Math.min(dm ? dm.mae : Infinity, rm ? rm.mae : Infinity))} vs ${wholeMoney((rm || dm).baseline)} a day off), so forecasts use the averages.`);
  const weeks = residualWeeks();
  if (weeks) facts.push(`Forecast ranges: your ${weeks.length} most recent full weeks are replayed ${SIMS.toLocaleString()} times to see how the rest of the ${periodWord()} could go.`);
  const chains = spendingChains();
  if (chains.length) facts.push(`Spending chains: ${chains.length === 1 ? 'one link' : `${chains.length} links`} between kinds of spending that happen together far more than chance.`);
  const dt = dayTypes();
  if (dt) facts.push(`Your days fall into ${dt.clusters.length} kinds: ${dt.clusters.map(c => c.name.toLowerCase()).join(', ')}.`);
  const ck = clickModel();
  if (ck) facts.push(`Card model: learned from ${ck.n} cards you saw which ones you open, and orders the feed by it.`);
  const gm = typeof groupModel === 'function' ? groupModel() : null;
  if (gm) facts.push(`Group model: learned from ${plural(gm.tests, 'place')} where each kind of spending goes. Tested on places it never saw, its first guess is right ${Math.round(gm.top1 * 100)}% of the time${trustGuess(gm) ? ', so it now sorts the places it is sure about by itself' : '; it sorts a place by itself only when it is very sure'}.`);
  return facts;
}

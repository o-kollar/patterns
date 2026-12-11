/* Group questions: now and then one card asks what a place in "Other" or a big transfer is.
   The answer buttons are the likeliest groups, ranked from what the app knows about places that already have one:
   - the groups you use most;
   - habits: payment size, time of day and weekday vs weekend, per group;
   - similar places: paid at the same times and amounts, alongside the same shops (merchant embeddings).
   The app keeps scoring its own guesses on the places you've answered. Only once its first pick is right most of
   the time does the card ask "Eating out?" with a single yes; until then it offers the top three.
   An answer also moves near-identical places still in "Other", with an undo, if that has proven right before. */

const GROUP_ASK_TRANSFER_MIN = 100;
const GROUP_ASK_PLACE_MIN = 10;
const GROUP_GUESS_GROUPS = ['groceries', 'eating', 'transport', 'travel', 'tobacco', 'shopping', 'fun', 'health'];
const GROUP_TRUST_AT = 0.7;
const GROUP_TRUST_MIN_TESTS = 15;
const AMOUNT_BINS = [5, 15, 40, 100];
const HOUR_BINS = [11, 15, 18];
let groupQualityCache = null;

const binOf = (v, edges) => { let i = 0; while (i < edges.length && v >= edges[i]) i++; return i; };
const habitFeatures = t => ({
  amount: binOf(t.amount, AMOUNT_BINS),
  hour: t.time ? binOf(Number(t.time.slice(0, 2)), HOUR_BINS) : null,
  weekend: [0, 6].includes(parseISO(eventDate(t)).getDay()) ? 1 : 0
});
const share = (arr, i) => arr[i] / arr.reduce((s, x) => s + x, 0);
const UNIFORM_HABITS = { amount: Array(AMOUNT_BINS.length + 1).fill(1), hour: Array(HOUR_BINS.length + 1).fill(1), weekend: [1, 1] };
const isCardPlace = key => /^(m|r):/.test(key);

// Places that already have a group, by name or because you picked it: the examples to learn from.
function knownGroups() {
  const known = new Map();
  for (const t of state.transactions) {
    if (!isSpend(t)) continue;
    const key = txKey(t);
    if (known.has(key)) continue;
    const g = directGroup(t);
    if (g && g !== 'cash') known.set(key, g);
  }
  return known;
}

function spendByKey() {
  const byKey = new Map();
  for (const t of state.transactions) {
    if (!isSpend(t)) continue;
    const k = txKey(t);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(t);
  }
  return byKey;
}

// Habits per group. Every place counts the same, however often you go, so one daily shop can't drown the rest.
function habitModel(known, byKey, leaveOut) {
  const model = {};
  for (const [key, g] of known) {
    if (key === leaveOut || !isCardPlace(key) || !byKey.has(key)) continue;
    const m = model[g] || (model[g] = { places: 0, amount: Array(AMOUNT_BINS.length + 1).fill(1), hour: Array(HOUR_BINS.length + 1).fill(1), weekend: [1, 1] });
    const items = byKey.get(key);
    const w = 3 / items.length;
    m.places++;
    for (const t of items) {
      const f = habitFeatures(t);
      m.amount[f.amount] += w;
      if (f.hour !== null) m.hour[f.hour] += w;
      m.weekend[f.weekend] += w;
    }
  }
  return model;
}

// Groups from likeliest to least likely for one place.
function rankGroups(key, items, known, model, leaveOut) {
  const transfer = !isCardPlace(key);
  // The learned model ranks card places once there's enough to learn from; groups it has never seen come last.
  const gm = !transfer && leaveOut === undefined ? groupModel() : null;
  if (gm) {
    const p = gm.predict(key);
    return GROUP_GUESS_GROUPS.slice().sort((a, b) => (p[b] ?? -1) - (p[a] ?? -1));
  }
  const pool = transfer ? ['home', 'transfers', ...GROUP_GUESS_GROUPS] : GROUP_GUESS_GROUPS;
  const used = {};
  for (const [k, g] of known) if (k !== leaveOut && isCardPlace(k) === !transfer) used[g] = (used[g] || 0) + 1;
  const score = {};
  for (const g of pool) {
    // A transfer is most often just that, or rent and bills, until your answers say otherwise.
    score[g] = Math.log((used[g] || 0) + 1) + (transfer && (g === 'transfers' || g === 'home') ? 2 : 0);
    if (transfer) continue;
    const m = model[g] || UNIFORM_HABITS;
    let ll = 0;
    for (const t of items) {
      const f = habitFeatures(t);
      ll += Math.log(share(m.amount, f.amount)) + Math.log(share(m.weekend, f.weekend)) + (f.hour !== null ? Math.log(share(m.hour, f.hour)) : 0);
    }
    score[g] += ll / items.length * Math.min(3, items.length);
  }
  if (merchantSpace().merchants.has(key)) {
    for (const x of nearestMerchants(key, m => m.key !== leaveOut && known.has(m.key) && isCardPlace(m.key) === !transfer, 8)) {
      const g = known.get(x.m.key);
      if (g in score) score[g] += 4 * Math.max(0, x.score - 0.6);
    }
  }
  // A group with no places of yours yet can't be guessed from your habits, so it only fills the slots left over.
  // Without this, empty groups (no fit to score) came first and every question offered the same unused groups.
  const hasPlaces = g => (used[g] || 0) > 0 || (transfer && (g === 'transfers' || g === 'home'));
  return Object.entries(score).sort((a, b) => hasPlaces(b[0]) - hasPlaces(a[0]) || b[1] - a[1]).map(([g]) => g);
}

/* ---------- Learned groups ----------
   One small model for which group a place belongs to, trained on every place that already has one: your answers
   count three times, names the app recognises once. It reads the words in the name (and their first four letters,
   so "pizzeria" helps with "pizza"), the usual amount, time of day, weekends, how often you go, and the groups of
   the places that behave most like it. Every place is judged by a model that never saw it (five folds), which gives
   an honest score. It sorts a place by itself only when it's sure; otherwise it asks, with its likeliest groups as
   the answers, and every answer retrains it. */

const GROUP_MODEL_FOLDS = 5;
const GROUP_SURE = 0.9;
const GROUP_SURE_TRUSTED = 0.75;
const GROUP_STOP = new Set(['the', 'and', 'for', 'with', 'from', 'payment', 'platba', 'card', 'karta', 'purchase', 'transfer', 'prevod', 'bratislava', 'praha', 'wien', 'vienna', 'kosice', 'sro', 'spol', 'gmbh', 'shop']);

function placeGroupFeatures(key, items, known) {
  const f = {};
  const first = items[0] || {};
  const text = plain(`${displayName(first.name || '')} ${first.name || ''} ${keyText(key)}`);
  for (const w of new Set(text.split(/[^a-z]+/).filter(w => w.length >= 3 && !GROUP_STOP.has(w)))) {
    f['w:' + w] = 1;
    if (w.length >= 5) f['s:' + w.slice(0, 4)] = 1;
  }
  if (items.length) {
    f['a:' + binOf(median(items.map(t => t.amount)), AMOUNT_BINS)] = 1;
    const timed = items.filter(t => t.time);
    for (const t of timed) { const k = 'h:' + binOf(Number(t.time.slice(0, 2)), HOUR_BINS); f[k] = (f[k] || 0) + 1 / timed.length; }
    f.weekend = items.filter(t => [0, 6].includes(parseISO(eventDate(t)).getDay())).length / items.length;
    const months = new Set(items.map(t => (t.date || '').slice(0, 7))).size || 1;
    f.often = Math.min(1, items.length / months / 12);
  }
  // The groups of the places it behaves most like; its own label is never among them.
  if (merchantSpace().merchants.has(key)) {
    for (const x of nearestMerchants(key, m => known.has(m.key) && isCardPlace(m.key), 5)) {
      if (x.score > 0.6) { const k = 'n:' + known.get(x.m.key); f[k] = (f[k] || 0) + (x.score - 0.6) * 2.5; }
    }
  }
  return f;
}

function groupModel() {
  return cached('groupModel', () => {
    const known = knownGroups();
    const byKey = spendByKey();
    const picked = state.settings.groups || {};
    const examples = [...known]
      .filter(([key, g]) => isCardPlace(key) && byKey.has(key) && GROUP_GUESS_GROUPS.includes(g))
      .map(([key, g]) => ({ key, y: g, x: featureVector(placeGroupFeatures(key, byKey.get(key), known)), w: picked[key] ? 3 : 1 }));
    const classes = [...new Set(examples.map(e => e.y))];
    if (examples.length < 6 || classes.length < 2) return null;
    const fit = list => trainSoftmax(list, classes, { epochs: 60, rate: 0.6 });
    const held = new Map();
    for (let f = 0; f < GROUP_MODEL_FOLDS; f++) {
      const test = examples.filter((_, i) => i % GROUP_MODEL_FOLDS === f);
      if (!test.length) continue;
      const m = fit(examples.filter((_, i) => i % GROUP_MODEL_FOLDS !== f));
      for (const e of test) held.set(e.key, m.predict(e.x));
    }
    const full = fit(examples);
    const best = p => Object.entries(p).sort((a, b) => b[1] - a[1])[0][0];
    const right = examples.filter(e => best(held.get(e.key)) === e.y).length;
    const predictions = new Map();
    return {
      classes, tests: examples.length, top1: right / examples.length, held,
      // Places with a group are judged by the fold that never saw them; others by the full model.
      predict(key) {
        if (held.has(key)) return held.get(key);
        if (!predictions.has(key)) predictions.set(key, full.predict(featureVector(placeGroupFeatures(key, byKey.get(key) || [], known))));
        return predictions.get(key);
      }
    };
  });
}

// The group the model is sure of for a place nobody named, or null. Decided once per place per render: groupOf()
// asks for every transaction.
function learnedGroup(key) {
  if (!isCardPlace(key)) return null;
  const gm = groupModel();
  if (!gm) return null;
  if (!gm.decided) gm.decided = new Map();
  if (gm.decided.has(key)) return gm.decided.get(key);
  const [g, p] = Object.entries(gm.predict(key)).sort((a, b) => b[1] - a[1])[0];
  const found = p >= (trustGuess(gm) ? GROUP_SURE_TRUSTED : GROUP_SURE) ? g : null;
  gm.decided.set(key, found);
  return found;
}

// How unsure the model is about a place: 0 when it's certain, near 1 when it has no idea.
function groupDoubt(key) {
  const gm = isCardPlace(key) ? groupModel() : null;
  return gm ? 1 - Math.max(...Object.values(gm.predict(key))) : 1;
}

// How often the first pick is right, tested on answered places by hiding each one in turn. Also whether places
// that look near-identical really share a group, which decides if an answer may move them too.
function groupQuality() {
  const known = knownGroups();
  const stamp = `${state.transactions.length}|${JSON.stringify(state.settings.groups || {})}`;
  if (groupQualityCache && groupQualityCache.stamp === stamp) return groupQualityCache;
  const byKey = spendByKey();
  const tests = [...known].filter(([k, g]) => isCardPlace(k) && GROUP_GUESS_GROUPS.includes(g) && byKey.has(k)).slice(-40);
  // With the learned model, its own score on places it never saw; before that, the habit ranking left out in turn.
  const gm = groupModel();
  let right = 0;
  if (!gm) {
    for (const [key, g] of tests) {
      const rank = rankGroups(key, byKey.get(key), known, habitModel(known, byKey, key), key);
      if (rank[0] === g) right++;
    }
  }
  let pairs = 0, same = 0;
  for (const [key, g] of tests) {
    for (const x of nearestMerchants(key, m => known.has(m.key), 3).filter(x => x.score >= SURE_AT)) {
      pairs++;
      if (known.get(x.m.key) === g) same++;
    }
  }
  groupQualityCache = {
    stamp,
    tests: gm ? gm.tests : tests.length,
    top1: gm ? gm.top1 : tests.length ? right / tests.length : 0,
    lookalikes: pairs >= 5 ? same / pairs : 0
  };
  return groupQualityCache;
}

const trustGuess = q => q.tests >= GROUP_TRUST_MIN_TESTS && q.top1 >= GROUP_TRUST_AT;

// Places in "Other" and big transfers, the most money first. Each is asked once; skips are remembered.
function groupCandidates() {
  const scope = patternScope();
  const periods = new Set([...scope.usual.slice(-3), scope.cur]);
  const regular = limitRegularKeys();
  const picked = state.settings.groups || {};
  const skipped = state.settings.groupSkipped || {};
  const twoWay = twoWayAccounts();
  const own = new Set(safely('own accounts', () => ownAccountCandidates().map(c => c.iban), []));
  const asking = new Set(safely('needs questions', needsQuestions, []).map(q => q.id.slice('check:need:'.length)));
  const byKey = new Map();
  for (const t of state.transactions) {
    if (!isSpend(t) || t.oneOff || !periods.has(findPeriodIndex(parseISO(t.date)))) continue;
    const key = txKey(t);
    if (picked[key] || skipped[key]) continue;
    const iban = accountIban(key);
    // A transfer still waiting on its "fixed cost?" question gets that one first.
    if (iban && (twoWay.has(iban) || own.has(iban) || asking.has(iban))) continue;
    const g = groupOf(t, regular);
    if (g !== 'other' && g !== 'transfers') continue;
    const c = byKey.get(key) || { key, items: [], total: 0, periods: periods };
    c.items.push(t);
    c.total += t.amount;
    byKey.set(key, c);
  }
  // The answers worth the most first: money at stake times how unsure the model is about it.
  return [...byKey.values()]
    .filter(c => c.total >= (accountIban(c.key) ? GROUP_ASK_TRANSFER_MIN : GROUP_ASK_PLACE_MIN))
    .map(c => ({ ...c, value: c.total * Math.max(0.1, safely('group doubt', () => groupDoubt(c.key), 1)) }))
    .sort((a, b) => b.value - a.value);
}

// A few plain facts, so you can tell which place it is.
function placeFacts(items) {
  const hours = items.filter(t => t.time).map(t => Number(t.time.slice(0, 2)));
  const when = hours.length >= Math.max(1, items.length / 2)
    ? ['in the morning', 'around midday', 'in the afternoon', 'in the evening'][binOf(median(hours), HOUR_BINS)] : '';
  const last = items.reduce((a, t) => (t.date > a ? t.date : a), '');
  return `${plural(items.length, 'payment')}, usually about ${wholeMoney(median(items.map(t => t.amount)))}${when ? `, mostly ${when}` : ''}. Last one on ${dayShort(parseISO(last))}.`;
}

function groupQuestions() {
  const c = groupCandidates()[0];
  if (!c) return [];
  const known = knownGroups();
  const byKey = spendByKey();
  const all = byKey.get(c.key);
  const rank = rankGroups(c.key, all, known, habitModel(known, byKey));
  const quality = groupQuality();
  const sure = isCardPlace(c.key) && trustGuess(quality);
  const label = displayName(all[all.length - 1].name);
  const transfer = !isCardPlace(c.key);
  const recent = c.items.slice().sort((x, y) => y.date.localeCompare(x.date)).slice(0, 3);
  const pick = g => ({ label: g === 'transfers' ? 'Just a transfer' : groupLabel(g), run: () => answerGroup(c.key, label, g) });
  const other = { label: 'Something else…', run: () => openSheet(merchantSheet(c.key, label, findPeriodIndex(parseISO(recent[0].date)))) };
  const skip = { label: 'Skip', run: () => skipGroupQuestion(c.key) };
  const name = g => groupLabel(g).toLowerCase();
  return [{
    id: 'check:group:' + c.key, type: 'spike', kind: 'Needs an answer', tone: 'check', score: 880,
    title: sure ? `${label}: ${name(rank[0])}?` : transfer ? `What was ${label} for?` : `What is ${label}?`,
    delta: wholeMoney(c.total),
    text: `${placeFacts(all)} Counted as ${transfer ? 'a transfer' : '"Other"'} for now.${sure ? '' : ' Each answer teaches the app your groups.'}`,
    insight: sure ? `Its first guess has been right ${percent(quality.top1 * quality.tests, quality.tests)}% of the time.` : '',
    data: { items: recent.map(t => [dayShort(parseISO(t.date)), t.amount]), ref: [`Usual ${periodWord()} here`, c.total / c.periods.size] },
    match: t => txKey(t) === c.key,
    actions: sure
      ? [{ label: `Yes, ${name(rank[0])}`, run: () => answerGroup(c.key, label, rank[0]) }, other, skip]
      : [...rank.slice(0, 3).map(pick), other, skip]
  }];
}

function skipGroupQuestion(key) {
  (state.settings.groupSkipped || (state.settings.groupSkipped = {}))[key] = toISO(today());
  save();
  render();
}

// Your answer, plus near-identical places still in "Other", when look-alikes have proven to share a group.
function answerGroup(key, label, group) {
  const quality = groupQuality();
  const groups = state.settings.groups || (state.settings.groups = {});
  groups[key] = group;
  const regular = limitRegularKeys();
  const sample = k => state.transactions.find(t => txKey(t) === k && isSpend(t));
  const alike = group === 'transfers' || quality.lookalikes < GROUP_TRUST_AT ? [] : safely('similar places', () => nearestMerchants(key, m => !groups[m.key] && isCardPlace(m.key), 10)
    .filter(x => x.score >= SURE_AT && sample(x.m.key) && groupOf(sample(x.m.key), regular) === 'other'), []);
  for (const x of alike) groups[x.m.key] = group;
  save();
  render();
  const name = group === 'transfers' ? 'a transfer' : groupLabel(group).toLowerCase();
  if (!alike.length) return showToast(`${label} is ${name} now. Remembered for every upload.`);
  showToast(`${label} is ${name} now, and ${plural(alike.length, 'similar place')} too.`, {
    label: 'Undo',
    run: () => { for (const x of alike) delete groups[x.m.key]; save(); render(); showToast(`Only ${label} moved.`); }
  });
}

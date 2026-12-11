/* Your feed, tuned to you. Like a streaming app, it learns from what you do rather than from buttons:
   which cards you scroll past, which you open and read, what you act on, and above all which ones helped,
   meaning the spending they were about went down after you looked. Everything stays on this device. */

const TASTE_SEEN_MS = 1200;
const TASTE_READ_CAP_MS = 120000;
const TASTE_MAX_CARDS = 250;
const TASTE_MIN_SIGNALS = 8;
const HELP_MIN_DAYS = 14;
const HELP_WINDOW_DAYS = 28;
const HELP_DROP = 0.15;

const seenThisVisit = new Set();
let tasteSaveTimer = null;
let reading = null;

function taste() {
  const s = state.settings;
  if (!s.taste || typeof s.taste !== 'object') s.taste = {};
  const t = s.taste;
  t.cards = t.cards || {};
  t.topics = t.topics || {};
  t.sections = t.sections || {};
  t.expands = t.expands || 0;
  t.when = t.when || {};
  t.visitsAt = t.visitsAt || {};
  return t;
}

/* ---------- When you use what ---------- */

const dayPart = (d = new Date()) => { const h = d.getHours(); return h >= 5 && h < 11 ? 'morning' : h >= 11 && h < 17 ? 'day' : h >= 17 && h < 23 ? 'evening' : 'night'; };
const dayType = (d = new Date()) => (d.getDay() === 0 || d.getDay() === 6 ? 'weekend' : 'weekday');
const PART_NAMES = { morning: 'in the morning', day: 'during the day', evening: 'in the evening', night: 'at night' };

function noteWhen(topic) {
  const r = taste().when[topic] || (taste().when[topic] = {});
  bump(r, dayPart()); bump(r, dayType()); bump(r, 'all');
}

// How much more you use something at this time of day and week than at other times. Starts from the app's own
// assumption (prior) and moves towards what you actually do as visits at this time add up.
function timeLift(topic, prior = 1) {
  const t = taste();
  const r = t.when[topic];
  const v = t.visitsAt;
  if (!r || !v.all) return prior;
  const part = dayPart(), type = dayType();
  const overall = ((r.all || 0) + 1) / (v.all + 2);
  const share = k => ((r[k] || 0) + 1) / ((v[k] || 0) + 2) / overall;
  const learned = Math.max(0.6, Math.min(1.6, Math.sqrt(share(part) * share(type))));
  const w = (v[part] || 0) / ((v[part] || 0) + 6);
  return Math.pow(prior, 1 - w) * Math.pow(learned, w);
}

// How easily a section gets into your feed. Shown but scrolled past raises its bar; opening it yourself when it
// wasn't there lowers it.
function sectionBar(id, base) {
  const r = taste().sections[id] || {};
  const seen = r.seen || 0;
  const used = Math.min(r.used || 0, seen);
  const ignored = (seen - used + 1) / (seen + 2);
  return Math.max(0.15, Math.min(0.7, base * (0.6 + 0.8 * ignored) / (1 + 0.25 * (r.pulled || 0))));
}

// Whether you skim cards or dig into them, judged once you've seen enough of them.
function readingStyle() {
  const cards = Object.values(taste().cards);
  const seen = cards.reduce((s, c) => s + (c.seen || 0), 0);
  const opened = cards.reduce((s, c) => s + (c.opened || 0), 0);
  if (seen < 30) return 'normal';
  return opened / seen < 0.05 ? 'skim' : opened / seen > 0.25 ? 'deep' : 'normal';
}

// Signals come in often (every card you scroll past), so they're saved in one go a moment later.
function saveTasteSoon() {
  clearTimeout(tasteSaveTimer);
  tasteSaveTimer = setTimeout(() => safely('saving what was learned', save), 1500);
}

const cardTopics = p => [p.kind && 'kind:' + p.kind, p.label && 'label:' + p.label].filter(Boolean);
const bump = (rec, field, by = 1) => { rec[field] = (rec[field] || 0) + by; };

function noteCard(p, field, by = 1) {
  if (!p || !p.id) return;
  const t = taste();
  const c = t.cards[p.id] || (t.cards[p.id] = { firstSeen: new Date().toISOString() });
  bump(c, field, by);
  c.last = new Date().toISOString();
  c.kind = p.kind;
  if (field === 'seen') c.delta = p.delta || '';
  for (const topic of cardTopics(p)) bump(t.topics[topic] || (t.topics[topic] = {}), field, by);
  if ((field === 'opened' || field === 'acted') && p.kind) noteWhen('kind:' + p.kind);
  if (typeof noteViz === 'function') noteViz(p, field);
  if (typeof noteImpression === 'function' && (field === 'seen' || field === 'opened' || field === 'acted')) noteImpression(p, field !== 'seen');
  // Opening or acting on a card about spending starts a check on whether it helped.
  if ((field === 'opened' || field === 'acted') && !c.watch && p.match && p.tone === 'worse') {
    const from = dataAsOf();
    if (from) c.watch = { from: toISO(from), before: matchRate(p.match, addDays(from, -HELP_WINDOW_DAYS + 1), from) };
  }
  saveTasteSoon();
}

function noteSection(id, field) {
  const t = taste();
  bump(t.sections[id] || (t.sections[id] = {}), field);
  if (field === 'used') noteWhen(id);
  if (typeof addSectionExample === 'function') {
    if (field === 'seen') addSectionExample(id);
    if (field === 'used') markSectionUsed(id);
  }
  saveTasteSoon();
}

// Spending a pattern covers, per day, between two dates.
function matchRate(match, from, to) {
  const a = toISO(from), b = toISO(to);
  const days = Math.max(1, Math.round((to - from) / DAY_MS) + 1);
  return state.transactions.filter(t => t.date && t.date >= a && t.date <= b && isSpend(t) && safely('pattern filter', () => match(t), false))
    .reduce((s, t) => s + t.amount, 0) / days;
}

// Did spending on what a card was about go down in the weeks after you looked? Judged once enough new data is in.
function judgeOutcomes(patterns) {
  const asOf = dataAsOf();
  if (!asOf) return;
  const t = taste();
  for (const p of patterns) {
    const c = t.cards[p.id];
    if (!c || !c.watch || c.helped !== undefined || !p.match) continue;
    const from = parseISO(c.watch.from);
    const days = Math.round((asOf - from) / DAY_MS);
    if (days < HELP_MIN_DAYS) continue;
    const after = matchRate(p.match, addDays(from, 1), addDays(from, Math.min(days, HELP_WINDOW_DAYS)));
    c.helped = c.watch.before > 0 && after <= c.watch.before * (1 - HELP_DROP);
    c.drop = c.watch.before > 0 ? 1 - after / c.watch.before : 0;
    for (const topic of cardTopics(p)) bump(t.topics[topic] || (t.topics[topic] = {}), c.helped ? 'helped' : 'notHelped');
    saveTasteSoon();
  }
}

// How much more than average you engage with a topic: opening counts, reading longer counts more, acting most.
// A few views say little, so every topic starts at average and moves as evidence comes in.
function topicLift(t, topic, base) {
  const r = t.topics[topic];
  if (!r) return 1;
  const engaged = (r.opened || 0) + 2 * (r.acted || 0) + Math.min(r.readMs || 0, 10 * TASTE_READ_CAP_MS) / 60000;
  const rate = (engaged + base * 3) / ((r.seen || 0) + 3);
  const helped = ((r.helped || 0) + 0.5) / ((r.helped || 0) + (r.notHelped || 0) + 1);
  return Math.min(2, Math.max(0.6, rate / base)) * (0.8 + 0.4 * helped);
}

function totalSignals(t) {
  return Object.values(t.cards).reduce((s, c) => s + (c.seen || 0) + (c.opened || 0) + (c.acted || 0), 0);
}

// Reorders the feed by what you engage with and what has helped, and says why a card is up.
// Questions waiting for your answer stay first: they make everything else more accurate.
// One slot per visit goes to something you rarely see, so the feed keeps learning.
function personalise(patterns) {
  return rankForYou(patterns);
}

function rankForYou(patterns) {
  const t = taste();
  judgeOutcomes(patterns);
  for (const p of patterns) delete p.why;
  if (totalSignals(t) < TASTE_MIN_SIGNALS) return patterns;
  const all = Object.entries(t.topics).filter(([k]) => k.startsWith('kind:')).map(([, r]) => r);
  const seen = all.reduce((s, r) => s + (r.seen || 0), 0);
  const engaged = all.reduce((s, r) => s + (r.opened || 0) + 2 * (r.acted || 0), 0);
  const base = Math.max(0.05, (engaged + 1) / (seen + 4));
  const since = t.prevVisit || '';

  const scored = patterns.map((p, i) => {
    const c = t.cards[p.id];
    const kindLift = topicLift(t, 'kind:' + p.kind, base);
    const labelLift = p.label ? topicLift(t, 'label:' + p.label, base) : 1;
    const nowLift = timeLift('kind:' + p.kind);
    let factor = kindLift * Math.sqrt(labelLift) * nowLift;
    // Once there's enough history, the click model's estimate takes over from the hand-made topic lifts.
    const clicks = typeof clickModel === 'function' ? clickModel() : null;
    const pOpen = clicks ? clicks.predict(p) : null;
    if (pOpen !== null) factor = Math.max(0.4, Math.min(2.5, Math.pow(pOpen / Math.max(0.02, clicks.base), 0.7))) * nowLift;
    let why = '';
    // Passed many times without a look: it sinks, unless it changed since.
    const ignored = c && !c.opened && !c.acted && c.delta === (p.delta || '') ? Math.max(0, (c.seen || 0) - 2) : 0;
    if (ignored) factor *= Math.max(0.4, Math.pow(0.85, ignored));
    const fresh = !c || (since && c.firstSeen > since);
    if (fresh && p.tone !== 'same') { factor *= 1.3; why = 'New since your last visit'; }
    if (labelLift > 1.25 && p.label) why = `Because you often look at ${p.label}`;
    else if (pOpen !== null && pOpen > clicks.base * 1.6) why = 'You tend to open cards like this';
    else if (kindLift > 1.25) why = `Because you often open ${p.kind.toLowerCase()} cards`;
    else if (nowLift > 1.3) why = `You usually look at ${p.kind.toLowerCase()} cards ${PART_NAMES[dayPart()]}`;
    const helpedBefore = Object.values(t.cards).find(x => x.helped && x.kind === p.kind);
    if (c && c.helped) { factor *= 1.4; why = `This helped: down ${Math.round(c.drop * 100)}% since you looked at it`; }
    else if (helpedBefore && kindLift >= 1) { factor *= 1.15; why = why || `${p.kind} cards have helped you before`; }
    const rank = p.tone === 'check' ? 0 : 1;
    return { p, rank, value: factor / (1 + i * 0.15), why, factor };
  });
  scored.sort((a, b) => a.rank - b.rank || b.value - a.value);
  for (const s of scored) if (s.why && (s.factor >= 1.15 || s.why.startsWith('This helped'))) s.p.why = s.why;
  return scored.map(s => s.p);
}

// How much more than your other sections you use this one: 0.7 to 1.4, neutral until there's enough to go on.
function sectionLift(id) {
  const t = taste();
  const recs = HOME_SECTIONS.map(s => t.sections[s] || {});
  const seen = recs.reduce((s, r) => s + (r.seen || 0), 0);
  if (seen < 10) return 1;
  const avgRate = (recs.reduce((s, r) => s + (r.used || 0), 0) + 1) / (seen + 2);
  const r = t.sections[id] || {};
  const rate = ((r.used || 0) + avgRate * 3) / ((r.seen || 0) + 3);
  return Math.max(0.7, Math.min(1.4, rate / avgRate));
}

function tasteSummary() {
  const t = taste();
  if (totalSignals(t) < TASTE_MIN_SIGNALS) return '';
  const top = Object.entries(t.topics).filter(([k, r]) => k.startsWith('kind:') && (r.opened || r.acted))
    .sort((a, b) => ((b[1].opened || 0) + 2 * (b[1].acted || 0)) - ((a[1].opened || 0) + 2 * (a[1].acted || 0)))
    .slice(0, 2).map(([k]) => k.slice(5).toLowerCase());
  const helped = Object.values(t.cards).filter(c => c.helped).length;
  return `Ordered for you${top.length ? `: you look at ${top.join(' and ')} most` : ''}${helped ? `, and ${plural(helped, 'card')} helped you spend less` : ''}.`;
}

// What the app changed about itself because of you, in plain words. Only things with enough behind them.
const SECTION_NAMES = { hero: 'Your month', health: 'Next best action', bills: 'Coming up', week: 'Your week', plan: 'Your plan', whatif: 'What if' };
function learnedFacts() {
  const t = taste();
  const v = t.visitsAt;
  const facts = [];
  if ((v.all || 0) >= 5) {
    const part = Object.keys(PART_NAMES).sort((a, b) => (v[b] || 0) - (v[a] || 0))[0];
    const type = (v.weekend || 0) / v.all > 2 / 7 * 1.5 ? 'often at the weekend' : (v.weekday || 0) / v.all > 5 / 7 * 1.1 ? 'mostly on weekdays' : '';
    facts.push(`You usually check in ${PART_NAMES[part]}${type ? `, ${type}` : ''}, so the time-of-day picks follow your habits rather than guesses.`);
  }
  for (const [id, name] of Object.entries(SECTION_NAMES)) {
    const r = t.sections[id] || {};
    const bar = sectionBar(id, ABOVE_AT);
    if (r.pulled >= 2 && bar < ABOVE_AT * 0.85) facts.push(`${name} shows up more easily: you often open it yourself.`);
    else if ((r.seen || 0) >= 5 && bar > ABOVE_AT * 1.15) facts.push(`${name} only shows when it's pressing: you usually scroll past it.`);
    const w = t.when[id];
    if (w && w.all >= 4) {
      const part = Object.keys(PART_NAMES).sort((a, b) => ((w[b] || 0) / ((v[b] || 0) + 1)) - ((w[a] || 0) / ((v[a] || 0) + 1)))[0];
      if ((w[part] || 0) >= 3) facts.push(`You use ${name} most ${PART_NAMES[part]}, so it comes up more then.`);
    }
  }
  const style = readingStyle();
  if (style === 'skim') facts.push('You skim more than you open details, so cards are shorter.');
  if (style === 'deep') facts.push('You like the details, so your feed is longer and cards show everything.');
  if (t.expands >= 3) facts.push('You often open all patterns, so more of them show from the start.');
  const helped = Object.values(t.cards).filter(c => c.helped);
  if (helped.length) facts.push(`${plural(helped.length, 'card')} helped you spend less afterwards, so cards like ${helped.length === 1 ? 'it' : 'them'} come first.`);
  if (typeof learnFacts === 'function') facts.push(...safely('learned facts', learnFacts, []));
  return facts;
}

function renderTasteNote() {
  const note = $('taste-note');
  if (!note) return;
  document.body.dataset.reading = readingStyle();
  const facts = learnedFacts();
  const text = tasteSummary() || (facts.length ? 'Your app is adapting to you.' : '');
  note.hidden = !text;
  $('taste-text').textContent = text;
  $('taste-more').hidden = !facts.length;
  $('taste-learned-summary').textContent = facts.length
    ? (tasteSummary() || 'Your feed is adapting to how you use it.')
    : 'Nothing yet. The app learns from which cards you open, act on and skip.';
  $('taste-list').hidden = !facts.length;
  $('taste-list').replaceChildren(...facts.map((f, i) => {
    const li = htmlEl('li', '', escapeHtml(f));
    if (i >= TASTE_FACTS_SHOWN && !tasteAll) li.hidden = true;
    return li;
  }));
  $('taste-all').hidden = tasteAll || facts.length <= TASTE_FACTS_SHOWN;
  $('taste-all').textContent = `Show all ${facts.length}`;
  $('taste-reset').hidden = !facts.length;
}
const TASTE_FACTS_SHOWN = 3;
let tasteAll = false;

/* ---------- Listening ---------- */

const cardById = id => (lastPatterns && lastPatterns.patterns || []).find(p => p.id === id);

// A card counts as seen once most of it stayed on screen for a moment, once per visit.
const seenTimers = new Map();
const tasteObserver = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
  for (const e of entries) {
    const key = e.target.dataset.id || e.target.id;
    if (e.isIntersecting) {
      if (seenThisVisit.has(key) || seenTimers.has(key)) continue;
      seenTimers.set(key, setTimeout(() => {
        seenTimers.delete(key);
        seenThisVisit.add(key);
        if (e.target.dataset.id) noteCard(cardById(e.target.dataset.id), 'seen');
        else noteSection(e.target.id, 'seen');
      }, TASTE_SEEN_MS));
    } else if (seenTimers.has(key)) {
      clearTimeout(seenTimers.get(key));
      seenTimers.delete(key);
    }
  }
}, { threshold: 0.6 }) : null;

function watchFeed() {
  if (!tasteObserver) return;
  for (const card of $('pattern-feed').children) if (card.dataset.id) tasteObserver.observe(card);
}

function watchSections() {
  if (!tasteObserver) return;
  for (const id of HOME_SECTIONS) if ($(id)) tasteObserver.observe($(id));
}

// Opening a card's details, how long you read them, and the merchants you look into.
const openPatternSheetPlain = openPatternSheet;
openPatternSheet = function (p) {
  noteCard(p, 'opened');
  finishReading();
  reading = { p, at: Date.now() };
  openPatternSheetPlain(p);
};
const closeSheetPlain = closeSheet;
closeSheet = function () {
  closeSheetPlain();
  if (!sheetStack.length) finishReading();
};
function finishReading() {
  if (!reading) return;
  noteCard(reading.p, 'readMs', Math.min(TASTE_READ_CAP_MS, Date.now() - reading.at));
  reading = null;
}

// Acting on a card, choosing changes for your plan, and using a home section.
$('pattern-feed').addEventListener('click', event => {
  const card = event.target.closest('.pc');
  const button = event.target.closest('.pc-actions button');
  if (card && button && !button.classList.contains('pc-open')) noteCard(cardById(card.dataset.id), 'acted');
}, true);
const savePlanPlain = savePlan;
savePlan = function (on, offered, ...rest) {
  for (const item of on) noteCard(cardById(item.id), 'acted');
  return savePlanPlain(on, offered, ...rest);
};
for (const id of HOME_SECTIONS) {
  const section = $(id);
  if (section) section.addEventListener('click', event => { if (event.target.closest('button, a, summary, input, [tabindex]')) noteSection(id, 'used'); });
}
$('pattern-more').addEventListener('click', () => { taste().expands++; saveTasteSoon(); });

$('taste-more').addEventListener('click', () => openSettingsLearned());
$('taste-all').addEventListener('click', () => { tasteAll = true; renderTasteNote(); });

$('taste-reset').addEventListener('click', () => {
  state.settings.taste = {};
  save();
  render();
  showToast('Forgot what your feed learned. It starts fresh.');
});

// A visit starts after half an hour away; the one before it marks what counts as new.
(function startVisit() {
  const t = taste();
  const now = new Date();
  if (!t.lastVisit || now - new Date(t.lastVisit) > 30 * 60 * 1000) {
    t.prevVisit = t.lastVisit || '';
    bump(t.visitsAt, dayPart(now)); bump(t.visitsAt, dayType(now)); bump(t.visitsAt, 'all');
    // Last visit's sections, used or not, refine what matters to you.
    if (typeof fitSectionWeights === 'function') safely('learning weights', fitSectionWeights);
  }
  t.lastVisit = now.toISOString();
  // Keeps the record small: the cards seen longest ago go first.
  const ids = Object.keys(t.cards);
  if (ids.length > TASTE_MAX_CARDS) ids.sort((a, b) => (t.cards[a].last || '').localeCompare(t.cards[b].last || '')).slice(0, ids.length - TASTE_MAX_CARDS).forEach(id => delete t.cards[id]);
  saveTasteSoon();
  watchSections();
}());

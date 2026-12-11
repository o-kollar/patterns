/* The app tuning itself to you, beyond ordering:
   1. Learned weights: how much urgency, money at stake and unusualness matter to you when a section earns its place
      in the feed, fitted from what you actually use (a small online regression that stays close to sensible defaults).
   2. Learning from your answers: every yes or no to a question tunes the detector that asked, so it asks less when
      it keeps being wrong and more readily when it keeps being right.
   3. Exploration: once per visit, one card of a kind you rarely see gets a chance near the top, so the feed doesn't
      lock you into what it already knows.
   4. Charts per person: cards can show the same story as a line, columns or one big number; the form you open
      more wins, with an occasional try of another. */

/* ---------- 1. Learned section weights ---------- */

const PRIOR_WEIGHTS = [0.45, 0.35, 0.2];
const WEIGHT_RATE = 0.08;
const WEIGHT_PULL = 0.15;

const learned = () => taste();
function sectionWeights() {
  const w = learned().weights;
  return Array.isArray(w) && w.length === 3 ? w : PRIOR_WEIGHTS.slice();
}
const weightedBase = r => { const w = sectionWeights(); return w[0] * r.urgency + w[1] * r.impact + w[2] * r.unusual; };

// A section seen this visit is one example; whether you used it is the answer. Fitted at the start of the next visit.
function addSectionExample(id) {
  const s = lastSectionScores && lastSectionScores.scores[id];
  if (!s) return;
  const t = learned();
  t.pendingSections = t.pendingSections || {};
  if (!t.pendingSections[id]) t.pendingSections[id] = { x: [s.urgency, s.impact, s.unusual], used: false };
}
function markSectionUsed(id) {
  const p = (learned().pendingSections || {})[id];
  if (p) p.used = true;
}
function fitSectionWeights() {
  const t = learned();
  const pending = Object.values(t.pendingSections || {});
  if (!pending.length) return;
  const w = sectionWeights();
  for (const { x, used } of pending) {
    const err = (used ? 1 : 0) - w.reduce((s, wi, i) => s + wi * x[i], 0);
    for (let i = 0; i < 3; i++) w[i] = Math.max(0.05, w[i] + WEIGHT_RATE * err * x[i] - WEIGHT_RATE * WEIGHT_PULL * (w[i] - PRIOR_WEIGHTS[i]));
  }
  // Kept on the same scale as the defaults, so the bar for getting into the feed means the same thing.
  const sum = w.reduce((s, v) => s + v, 0);
  t.weights = w.map(v => v / sum);
  t.weightExamples = (t.weightExamples || 0) + pending.length;
  t.pendingSections = {};
}

/* ---------- 2. Learning from your answers ---------- */

const detectorOf = id => (id.startsWith('check:') ? id.split(':').slice(0, 2).join(':') : id.split(':')[0]);
const answerSign = label => (/^(no|not|just this once)\b/i.test(label) ? 'no' : /^(yes|it was|all were|new pay)\b/i.test(label) ? 'yes' : null);
const DETECTOR_NAMES = { 'check:own': 'own-account', 'check:big': 'one-off', 'check:odd': 'unusual-payment', 'check:same': 'same-place', episode: 'time-away', life: 'life-change', 'check:need': 'fixed-cost' };

function recordAnswer(id, label) {
  const sign = answerSign(label);
  if (!sign) return;
  const t = learned();
  t.answers = t.answers || {};
  const d = detectorOf(id);
  const a = t.answers[d] || (t.answers[d] = { yes: 0, no: 0 });
  a[sign]++;
  saveTasteSoon();
}

// 1 is neutral. Mostly "no" makes a detector stricter (up to 1.4), mostly "yes" lets it ask sooner (down to 0.6).
function strictness(detector) {
  const a = ((learned().answers || {})[detector]) || { yes: 0, no: 0 };
  return 0.6 + 0.8 * (a.no + 1) / (a.yes + a.no + 2);
}

// Your answer buttons on question cards.
$('pattern-feed').addEventListener('click', event => {
  const card = event.target.closest('.pc.check');
  const button = event.target.closest('.pc-actions button');
  if (card && button && !button.classList.contains('pc-open')) recordAnswer(card.dataset.id, button.textContent.trim());
}, true);

/* ---------- 3. Exploration ---------- */

const EXPLORE_AT = 2;
const EXPLORE_FROM = 5;

// The kind you know least about (fewest views, adjusted for how often you open it) earns one slot per visit.
function explore(patterns) {
  const t = learned();
  const visit = t.lastVisit || '';
  let pick = t.explore && t.explore.visit === visit ? patterns.find(p => p.id === t.explore.id) : null;
  const kinds = Object.entries(t.topics).filter(([k]) => k.startsWith('kind:'));
  const total = kinds.reduce((s, [, r]) => s + (r.seen || 0), 0) + 1;
  if (!pick) {
    const ucb = p => {
      const r = t.topics['kind:' + p.kind] || {};
      const n = r.seen || 0;
      return ((r.opened || 0) + 1) / (n + 2) + Math.sqrt(2 * Math.log(total + 1) / (n + 1));
    };
    const pool = patterns.slice(EXPLORE_FROM).filter(p => p.tone !== 'check' && p.tone !== 'same' && !patterns.slice(0, EXPLORE_FROM).some(q => q.kind === p.kind));
    pick = pool.sort((a, b) => ucb(b) - ucb(a))[0];
    if (!pick) return patterns;
    t.explore = { visit, id: pick.id };
  }
  const list = patterns.filter(p => p !== pick);
  if (patterns.indexOf(pick) <= EXPLORE_AT) return patterns;
  list.splice(EXPLORE_AT, 0, pick);
  pick.why = pick.why || `Something different: a ${pick.kind.toLowerCase()} card you rarely see`;
  return list;
}

/* ---------- 4. Charts per person ---------- */

const CHART_EXPLORE = 0.2;
const seriesOf = p => p.data && Array.isArray(p.data.values) && Array.isArray(p.data.labels) && typeof p.data.usual === 'number' ? p.data : null;

function vizVariants(p) {
  const out = VIZ[p.type] ? ['native'] : [];
  // Questions show their evidence as designed.
  if (p.tone === 'check') return out;
  const s = seriesOf(p);
  if (s && s.values.every(v => v >= 0) && s.values.length >= 2) out.push('columns');
  // A big number only makes sense with something to hold it against.
  if (p.delta && s && out.length) out.push('number');
  return out;
}

// Stable within a visit, so a card doesn't change shape while you look at it.
const visitHash = s => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0) / 4294967296; };

function chooseViz(p) {
  const variants = vizVariants(p);
  if (variants.length < 2) return variants[0] || null;
  const charts = learned().charts || {};
  const rate = v => {
    const r = charts[`${p.type}:${v}`] || {};
    // Every form starts from the same open rate as ten views' worth of evidence, the designed chart a little ahead,
    // so one stray tap doesn't switch a whole kind of card.
    return ((r.opened || 0) + (v === 'native' ? 3 : 2)) / ((r.seen || 0) + 10);
  };
  const ranked = variants.slice().sort((a, b) => rate(b) - rate(a));
  // Tries another form often while it knows little, rarely once the evidence is clear.
  const seen = variants.reduce((s, v) => s + ((charts[`${p.type}:${v}`] || {}).seen || 0), 0);
  const tryOther = seen >= 20 && rate(ranked[0]) - rate(ranked[1]) > 0.04 ? 0.05 : CHART_EXPLORE;
  return visitHash((learned().lastVisit || '') + p.id) < tryOther ? ranked[1] : ranked[0];
}

function noteViz(p, field) {
  if (!p || !p.viz || (field !== 'seen' && field !== 'opened')) return;
  const t = learned();
  t.charts = t.charts || {};
  const r = t.charts[`${p.type}:${p.viz}`] || (t.charts[`${p.type}:${p.viz}`] = {});
  r[field] = (r[field] || 0) + 1;
}

function renderViz(p, viz) {
  if (viz === 'native') return VIZ[p.type](p);
  if (viz === 'columns') {
    const s = seriesOf(p);
    const last = s.values.length - 1;
    return columnChart(s.values.map((v, i) => ({ label: s.labels[i], total: v, focus: i === last })), s.usual, wholeMoney,
      c => wholeMoney(c.total), () => '', `usual ${wholeMoney(s.usual)}`);
  }
  if (viz === 'number') {
    const s = seriesOf(p);
    return htmlEl('div', 'viz-number', `<b>${escapeHtml(p.delta)}</b><span>${escapeHtml(s ? `against a usual ${wholeMoney(s.usual)}` : p.kind)}</span>`);
  }
  return null;
}

/* ---------- What it learned, in words ---------- */

function learnFacts() {
  const t = learned();
  const facts = [];
  if ((t.weightExamples || 0) >= 10) {
    const names = ['how soon something is due', 'the money at stake', 'how unusual it is'];
    const w = sectionWeights();
    const top = w.indexOf(Math.max(...w));
    if (w[top] - PRIOR_WEIGHTS[top] > 0.05) facts.push(`What you open is driven most by ${names[top]}, so that weighs more when picking what joins your feed.`);
  }
  for (const [d, a] of Object.entries(t.answers || {})) {
    const name = DETECTOR_NAMES[d] || d;
    if (a.no >= 2 && a.no > a.yes) facts.push(`You often said no to ${name} questions, so they now need stronger evidence before asking.`);
    else if (a.yes >= 2 && a.yes > a.no) facts.push(`Your ${name} answers were usually yes, so it asks a little sooner.`);
  }
  const byType = {};
  if (typeof mlFacts === 'function') facts.push(...safely('model facts', mlFacts, []));
  for (const [k, r] of Object.entries(t.charts || {})) {
    const [type, v] = k.split(':');
    if ((r.seen || 0) < 5) continue;
    const rate = (r.opened || 0) / r.seen;
    if (!byType[type] || rate > byType[type].rate) byType[type] = { v, rate };
  }
  for (const [type, { v }] of Object.entries(byType)) {
    if (v !== 'native') facts.push(`You open ${type} cards more often as ${v === 'number' ? 'one big number' : 'columns'}, so they show that way.`);
  }
  return facts;
}

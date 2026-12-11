/* What if: the changes worth trying, priced honestly and sized to you.
   - Every estimate comes from your last few complete months (recent ones count more), without one-offs and without
     days you were away, so a single odd month or a trip doesn't inflate it.
   - A change is a cut on the payments it covers. When two changes touch the same payment, the cuts combine on that
     payment (half, then a quarter of what's left), so nothing is counted twice.
   - Each change has a chance you'll keep it, learned from how your earlier plans went, whether cards like it helped
     you before and whether you're already doing it this month. Changes are sized down when a big step hasn't stuck. */

const WHATIF_MONTHS = 3;
const WHATIF_WEIGHTS = [0.5, 0.3, 0.2];
const WHATIF_MIN = 5;
const WHATIF_SHOWN = 5;
const KEEP_PRIOR = { halve: 0.5, visits: 0.55, skip: 0.7, back: 0.5, keep: 0.6 };
const KEEP_PRIOR_WEIGHT = 3;

// Recent complete months, newest first, each with its weight.
function whatIfMonths(scope) {
  const months = scope.usual.slice(-WHATIF_MONTHS).reverse();
  const weights = WHATIF_WEIGHTS.slice(0, months.length);
  const sum = weights.reduce((s, w) => s + w, 0) || 1;
  return months.map((k, i) => ({ k, w: weights[i] / sum }));
}

// The payments a change could touch: everyday spending in those months, minus one-offs and open "time away" stretches.
function whatIfPool(scope) {
  const away = new Set(safely('time away', () => episodePatterns().flatMap(p => p.places.flatMap(key => state.transactions.filter(t => txKey(t) === key).map(t => t.id))), []));
  return whatIfMonths(scope).flatMap(({ k, w }) => itemsInPeriod(k).filter(t => isSpend(t) && !t.oneOff && !away.has(t.id)).map(t => ({ t, w })));
}

/* ---------- What you've managed before ---------- */

// Every finished month of a plan, per item: kept or not. Remembered, so it survives the plan being changed.
function recordPlanOutcomes() {
  const plan = state.settings.plan;
  const log = state.settings.planLog || (state.settings.planLog = {});
  if (!plan) return log;
  const cur = currentIndex();
  let added = false;
  for (let k = findPeriodIndex(parseISO(plan.since)); k < cur; k++) {
    for (const item of plan.items) {
      const id = `${item.id}|${toISO(periodStart(k))}`;
      if (log[id]) continue;
      log[id] = { type: item.type || changeType(item.id), kept: planProgress(item, k).status !== 'over' };
      added = true;
    }
  }
  if (added) save();
  return log;
}

const changeType = id => (id.startsWith('leak:') ? 'halve' : id.startsWith('habit:') ? 'visits' : id.startsWith('new:') ? 'skip' : 'back');

// The chance you keep a change of this kind: a starting rate, moved by your own record and by what's happening now.
function keepChance(type, c, log) {
  const tries = Object.values(log).filter(x => x.type === type);
  const kept = tries.filter(x => x.kept).length;
  let base = (KEEP_PRIOR[type] * KEEP_PRIOR_WEIGHT + kept) / (KEEP_PRIOR_WEIGHT + tries.length);
  const reasons = [];
  if (tries.length) reasons.push(`you kept ${kept} of ${tries.length} like this before`);
  const card = typeof taste === 'function' ? taste().cards[c.id] : null;
  if (card && card.helped) { base += 0.1; reasons.push('this card helped you before'); }
  if (c.onPaceNow) { base += 0.1; reasons.push(`you're already below it this ${periodWord()}`); }
  return { base: Math.max(0.05, Math.min(0.95, base)), reasons, tries: tries.length, kept };
}

// The chance falls as the cut gets bigger.
const chanceAt = (base, r) => Math.max(0.05, Math.min(0.95, base + 0.3 * (0.5 - r)));

/* ---------- The changes ---------- */

// For each pattern you can act on: the payments it covers and the sizes of cut on offer, biggest first.
function changeCandidates(patterns, pool) {
  const out = [];
  for (const p of patterns) {
    if (!p.rule || p.tone === 'check') continue;
    if (p.kind === 'Discovered' && !/(^|\|)(m|g):/.test(p.rule.slice)) continue;
    const match = safely('plan rule', () => ruleMatch(p.rule));
    if (!match) continue;
    const items = pool.filter(x => match(x.t));
    const base = items.reduce((s, x) => s + x.t.amount * x.w, 0);
    if (base < WHATIF_MIN) continue;
    const label = p.label || '';
    let type, levels;
    if (p.type === 'leak' && p.tone === 'worse') {
      type = 'halve';
      levels = [[0.5, 'Halve the small buys'], [0.25, 'Cut small buys by a quarter']];
    } else if (p.type === 'habit' && p.tone === 'worse') {
      type = 'visits';
      const perMonth = items.reduce((s, x) => s + x.w, 0);
      levels = [[Math.min(1, 2 * 4.35 / perMonth), `Two fewer ${label} visits a week`], [Math.min(1, 4.35 / perMonth), `One fewer ${label} visit a week`]];
    } else if (p.type === 'cluster') {
      type = 'skip';
      levels = [[1, `Skip ${p.title.split(',')[0].replace(/ is new$/, '')}`]];
    } else if (p.type === 'trend' && p.tone === 'worse' && p.data.usual < base) {
      type = 'back';
      const gap = 1 - p.data.usual / base;
      levels = [[gap, `Bring ${label} back to usual`], [gap / 2, `Bring ${label} halfway back`]];
    } else if (p.type === 'trend' && p.tone === 'better' && p.level < base) {
      type = 'keep';
      const gap = 1 - p.level / base;
      levels = [[gap, `Keep ${label} at this level`], [gap / 2, `Keep ${label} near this level`]];
    } else continue;
    out.push({ id: p.id, type, rule: p.rule, match, items, base, levels: levels.filter(([r]) => r > 0.02), pattern: p });
  }
  return out.filter(c => c.levels.length);
}

// Picks the size of each change: the biggest you're likely to keep. A step that hasn't stuck before is offered smaller.
function sizeChange(c, log, scope) {
  // Already below the smallest target this month, by today's pace?
  const cur = scope.cur;
  const share = elapsedDays(cur) / periodDays(cur);
  const soFar = sumOf(itemsInPeriod(cur).filter(c.match));
  c.onPaceNow = share >= 0.2 && soFar <= c.base * (1 - c.levels[c.levels.length - 1][0]) * share;
  const chance = keepChance(c.type, c, log);
  const cap = 0.2 + 0.8 * chance.base;
  const fits = c.levels.filter(([r]) => r <= cap);
  const [r, title] = fits.length ? fits[0] : c.levels[c.levels.length - 1];
  const p = chanceAt(chance.base, r);
  const sizedDown = r < c.levels[0][0];
  return {
    id: c.id, type: c.type, rule: c.rule, match: c.match, items: c.items, title, r, p,
    amount: c.base * r,
    target: c.base * (1 - r),
    base: c.base,
    why: [sizedDown ? (chance.tries ? 'sized down to a step you can keep' : 'sized to a step you\'re likely to keep') : '', ...chance.reasons].filter(Boolean).join(', '),
    on: p >= 0.45
  };
}

// The whole set: what you'd save if you kept everything switched on, and what you'd likely save, each payment counted once.
function combineChanges(changes, on) {
  const cuts = new Map();
  for (const c of changes) {
    if (!on.has(c.id)) continue;
    for (const x of c.items) {
      const e = cuts.get(x.t.id) || { x, full: 1, likely: 1 };
      e.full *= 1 - c.r;
      e.likely *= 1 - c.r * c.p;
      cuts.set(x.t.id, e);
    }
  }
  let full = 0, likely = 0;
  for (const { x, full: f, likely: l } of cuts.values()) { full += x.t.amount * x.w * (1 - f); likely += x.t.amount * x.w * (1 - l); }
  const separate = changes.filter(c => on.has(c.id)).reduce((s, c) => s + c.amount, 0);
  return { full, likely, overlap: Math.max(0, separate - full) };
}

function whatIfModel(scope, patterns) {
  const pool = whatIfPool(scope);
  const log = recordPlanOutcomes();
  return changeCandidates(patterns, pool)
    .map(c => sizeChange(c, log, scope))
    .filter(c => c.amount >= WHATIF_MIN)
    // Ranked by what you'd most likely actually save.
    .sort((a, b) => b.amount * b.p - a.amount * a.p)
    .slice(0, WHATIF_SHOWN);
}

const chanceLabel = p => (p >= 0.65 ? 'Likely' : p >= 0.4 ? 'Doable' : 'Stretch');

/* ---------- Every way to improve, in one list ---------- */

// The pattern a mined rule is about, so the advice can point at it.
const RULE_PATTERN = { small: () => 'leak:small', payday: () => 'payday', late: () => 'timeofday', weekday: () => 'rhythm', visits: r => 'habit:' + r.param, hours: () => 'timeofday' };
// A rule made for one pattern (from its triggers) belongs to that pattern.
const rulePatternId = r => r.pattern || (RULE_PATTERN[r.kind] ? RULE_PATTERN[r.kind](r) : '');

// Cuts sized to you and rules mined from your days and weeks, ranked by what you'd most likely actually save.
// What if offers three of them; the next best action picks one.
function improvementIdeas(scope, patterns) {
  const changes = whatIfModel(scope, patterns);
  // Caps aimed at what sets a habit off come first; a general rule of the same kind and day gives way to them.
  const aimed = typeof triggerRules === 'function' ? safely('triggers', () => triggerRules(patterns), []) || [] : [];
  const aimedKeys = new Set(aimed.map(r => r.kind + '|' + r.param));
  const ruleIdeas = [...aimed, ...(safely('suggesting rules', suggestRules, []) || []).filter(r => !aimedKeys.has(r.kind + '|' + r.param))];
  const plan = state.settings.plan;
  const planned = new Set(plan ? plan.items.map(i => i.id) : []);
  const dismissed = new Set(state.settings.whatifDismissed || []);
  const rulesOn = typeof rules === 'function' ? rules() : [];
  const inModel = new Set(changes.map(c => c.id));
  const byId = id => (patterns || []).find(p => p.id === id) || null;
  const ideas = [
    ...changes.filter(c => planned.has(c.id) || !dismissed.has(c.id)).map(c => {
      const pattern = byId(c.id);
      return {
        key: c.id, kind: c.type, title: c.title, amount: c.amount, p: c.p, on: planned.has(c.id), pattern,
        meta: `${wholeMoney(c.base)} → ${wholeMoney(c.target)}`,
        why: `${Math.round(c.p * 100)}% chance you keep it${c.why ? `: ${c.why}` : ''}.`,
        evidence: pattern ? pattern.text : '',
        toggle: on => (on ? savePlan([c], [c], true) : removePlanItem(c.id, true)),
        add: () => savePlan([c], [c]),
        dismiss: () => { (state.settings.whatifDismissed || (state.settings.whatifDismissed = [])).push(c.id); save(); refreshWays(); }
      };
    }),
    // Plan items whose pattern isn't on offer any more still count, and can be switched off here.
    ...(plan ? plan.items.filter(i => !inModel.has(i.id)) : []).map(i => ({
      key: i.id, title: i.title, amount: i.amount || 0, p: 0.5, on: true, pattern: byId(i.id),
      meta: i.target >= 1 ? `target ${wholeMoney(i.target)} a ${periodWord()}` : `none this ${periodWord()}`,
      why: 'Part of your plan.',
      toggle: on => (on ? null : removePlanItem(i.id, true))
    })),
    ...rulesOn.map(r => ({
      key: 'rule:' + r.kind + '|' + r.param, title: RULE_KINDS[r.kind].title(r), amount: r.monthly || 0, p: r.chance || r.kept || 0.55, on: true,
      pattern: byId(rulePatternId(r)),
      meta: 'a rule',
      why: 'An if-then rule. It adjusts itself as you go.',
      toggle: on => (on ? null : removeRule(rules().indexOf(r), true))
    })),
    ...ruleIdeas.map(r => ({
      key: 'rule:' + r.kind + '|' + r.param, kind: 'rule:' + r.kind, title: RULE_KINDS[r.kind].title(r), amount: r.monthly, p: Math.min(0.95, Math.max(0.05, r.chance != null ? r.chance : r.kept)), on: false,
      pattern: byId(rulePatternId(r)),
      meta: r.trigger ? `aimed at ${r.trigger.label} · you manage it ${Math.round(r.kept * 100)}% of the time now` : `a rule · you manage it ${Math.round(r.kept * 100)}% of the time now`,
      why: `The cap with the best expected saving for you: strict enough to matter, easy enough that you'll likely keep it. It adjusts itself as you go.`,
      evidence: r.trigger
        ? `"${r.patternTitle}" happens mostly ${r.trigger.label}: ${Math.round(r.trigger.share * 100)}% of it, ${r.trigger.lift.toFixed(1)}× ${r.trigger.vs}. A cap aimed there, at a level you already manage on ${Math.round(r.kept * 100)}% of ${RULE_KINDS[r.kind].unit}s, is worth about ${wholeMoney(r.monthly)} a ${periodWord()}.`
        : `You already stay under it on ${Math.round(r.kept * 100)}% of ${RULE_KINDS[r.kind].unit}s. Holding to it on the rest is worth about ${wholeMoney(r.monthly)} a ${periodWord()}.`,
      toggle: on => (on ? addRule(r, true) : null),
      add: () => addRule(r),
      dismiss: () => dismissRule(r)
    }))
  ];
  return { ideas, changes, rulesOn, plan, planned, inModel };
}

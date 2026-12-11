/* Cards that evolve: every pattern has a life, and its card tells where it is in it.
     new → growing → being fixed → working → fixed
   The stage comes from the pattern's own spending over your last periods (how many in a row above your usual,
   still rising or easing), from whether a fix for it is in your plan, and from how that fix is doing against the
   level you started from. What the app saw before is remembered, so a card can say "3rd month in a row" or
   "€140 kept since you started", moves up the feed when its stage changes, and a fixed pattern comes back once
   as a win. */

const LIFE_WINDOW = 6;
const LIFE_NEW_DAYS = 14;
const LIFE_WIN_DAYS = 30;
const LIFE_MIN_EUR = 10;
const LIFE_LABEL = { new: 'New', growing: 'Growing', fixing: 'Being fixed', working: 'Working', fixed: 'Fixed', easing: 'Easing', back: 'Back to usual' };

const lifeStore = () => state.settings.patternLife || (state.settings.patternLife = {});
const ordinal = n => `${n}${n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th'}`;
const medianOf = list => { const s = list.slice().sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0; };

// How much this pattern normally moves between periods: a robust spread of its own history (one odd month doesn't
// stretch it), blended with the app's cautious default while the history is short. Not less than €10.
function lifeNoise(history, base) {
  const n = Math.max(0, history.length - 1);
  const w = n / (n + PRIOR_WEIGHT);
  const mad = 1.4826 * medianOf(history.map(v => Math.abs(v - base)));
  return Math.max(LIFE_MIN_EUR, w * mad + (1 - w) * Math.abs(base) * PRIOR_SWING);
}
// A running period is only partly seen, so its pace needs a wider margin before it counts.
const noiseAt = (noise, w) => noise / Math.sqrt(Math.max(0.25, Math.min(1, w)));

// What the pattern's payments came to in each of your recent periods; the running one scaled to a whole period.
function lifeSeries(match, scope) {
  const first = firstDataIndex();
  const ks = [];
  for (let k = scope.focus - LIFE_WINDOW + 1; k <= scope.focus; k++) if (k >= first) ks.push(k);
  const test = t => { try { return isSpend(t) && match(t); } catch (e) { return false; } };
  const vals = ks.map(k => {
    const v = sumOf(itemsInPeriod(k).filter(test));
    return k === scope.focus && scope.partial ? v / Math.max(scope.scale, 0.15) : v;
  });
  const ws = ks.map(k => (k === scope.focus && scope.partial ? scope.scale : 1));
  return { ks, vals, ws };
}

// How many periods in a row, up to now, the pattern was clearly above (or below) its usual level: further off than
// it normally moves.
function streak(vals, ws, base, noise, dir) {
  let n = 0;
  for (let i = vals.length - 1; i >= 0; i--) {
    const off = dir * (vals[i] - base) > noiseAt(noise, ws[i]);
    if (!off) break;
    n++;
  }
  return n;
}

// Fixes in your plan, by the pattern they fix.
function fixesByPattern() {
  const out = new Map();
  const plan = state.settings.plan;
  if (plan) for (const i of plan.items) out.set(i.id, { title: i.title, rule: i.rule, since: plan.since });
  if (typeof rules === 'function' && typeof RULE_PATTERN !== 'undefined') {
    for (const r of rules()) out.set(rulePatternId(r), { title: RULE_KINDS[r.kind].title(r), since: r.since });
  }
  return out;
}

// Habits you can change have a life; overviews (your weekly rhythm, fixed costs, payday) don't.
const LIFE_KINDS = /^(trend|habit|leak|new|find|shift|price|cluster):/;

// The pattern's spending in each period since a fix started: whole periods, and the running one by its pace once
// your file covers a week of it.
function sinceFix(match, fixSince, scope) {
  const test = t => { try { return isSpend(t) && match(t); } catch (e) { return false; } };
  const out = [];
  for (let k = findPeriodIndex(parseISO(fixSince)); k <= scope.cur; k++) {
    const v = sumOf(itemsInPeriod(k).filter(test));
    if (k < scope.cur) out.push({ k, v, w: 1 });
    else if (elapsedDays(k) >= 7) { const w = elapsedDays(k) / periodDays(k); out.push({ k, v: v / w, w, running: true }); }
  }
  return out;
}

// Money a fix kept: below the level you started from, in every period since, the running one up to today.
const keptSince = (e, after) => after.reduce((s, x) => s + Math.max(0, e.before - x.v) * x.w, 0);

// Your level before a fix: the last two whole periods before it started.
function levelBefore(match, fixSince) {
  const test = t => { try { return isSpend(t) && match(t); } catch (e) { return false; } };
  const k0 = findPeriodIndex(parseISO(fixSince));
  const ks = [k0 - 2, k0 - 1].filter(k => k >= firstDataIndex());
  return ks.length ? avg(ks.map(k => sumOf(itemsInPeriod(k).filter(test)))) : 0;
}

function lifeOf(p, scope, fixes, store, todayKey) {
  if (!p.match || p.tone === 'check' || !LIFE_KINDS.test(p.id + ':')) return null;
  const series = lifeSeries(p.match, scope);
  if (series.vals.length < 3) return null;
  const vals = series.vals;
  const now = vals[vals.length - 1];
  const history = vals.slice(0, -1);
  const base = medianOf(history);
  const noise = lifeNoise(history, base);
  const nowNoise = noiseAt(noise, series.ws[series.ws.length - 1]);
  const up = streak(vals, series.ws, base, noise, 1);
  const down = streak(vals, series.ws, base, noise, -1);
  const rising = vals.length >= 2 && now - vals[vals.length - 2] > nowNoise / 2;

  const e = store[p.id] || (store[p.id] = { since: todayKey });
  e.title = p.title;
  e.label = p.label || e.label || '';
  if (p.rule) e.rule = p.rule;
  e.seen = todayKey;
  const fix = fixes.get(p.id);
  if (fix && !e.fixSince) {
    e.fixSince = fix.since && fix.since < todayKey ? fix.since : todayKey;
    e.before = levelBefore(p.match, e.fixSince) || base;
    e.noise = noise;
    e.fixTitle = fix.title;
    if (fix.rule) e.rule = fix.rule;
  }
  if (!fix && e.fixSince && e.stage !== 'fixed') { delete e.fixSince; delete e.before; delete e.noise; }
  if (e.fixSince && !e.noise) e.noise = noise;

  const period = periodWord();
  let stage, story, kept = 0;
  if (e.fixSince) {
    const after = sinceFix(p.match, e.fixSince, scope);
    const done = after.filter(x => !x.running);
    kept = keptSince(e, after);
    const keptText = kept >= 5 ? ` ${wholeMoney(kept)} kept so far.` : '';
    const start = shortDate(parseISO(e.fixSince));
    const latest = after[after.length - 1];
    if (done.length >= 2 && done.slice(-2).every(x => e.before - x.v > e.noise)) {
      stage = 'fixed';
      story = `Below your old ${wholeMoney(e.before)} a ${period} for ${plural(done.length, period)} since ${start}, by more than its usual ups and downs.${keptText}`;
    } else if (latest && e.before - latest.v > noiseAt(e.noise, latest.w) / 2) {
      stage = 'working';
      story = `About ${wholeMoney(e.before - latest.v)} a ${period} lower than before ${start}${latest.running ? ', going by this ' + period + ' so far' : ''}.${keptText}`;
    } else if (latest) {
      stage = 'fixing';
      story = `In your plan since ${start}. Not lower yet: about ${wholeMoney(latest.v)} a ${period}, ${wholeMoney(e.before)} before.`;
    } else {
      stage = 'fixing';
      story = `In your plan since ${start}, from ${wholeMoney(e.before)} a ${period}. The first check comes once your uploads cover a week of it.`;
    }
  } else if (p.tone === 'worse' && todayKey < toISO(addDays(parseISO(e.since), LIFE_NEW_DAYS)) && up <= 1 && (p.id.startsWith('new:') || base < LIFE_MIN_EUR)) {
    stage = 'new';
    story = `First spotted ${e.since === todayKey ? 'today' : shortDate(parseISO(e.since))}. Not part of your usual ${period}s yet.`;
  } else if (p.tone === 'worse' && up >= 1) {
    stage = 'growing';
    story = up >= 2 ? `${ordinal(up)} ${period} in a row above your usual ${wholeMoney(base)}${rising ? ', and still rising' : ', but levelling off'}.`
      : e.wasHigh ? `Up again after a quieter ${period}.` : `Above your usual ${wholeMoney(base)} this ${period}, more than its normal ±${wholeMoney(noise)}.`;
  } else if (p.tone === 'better' && down >= 1) {
    stage = 'easing';
    story = down >= 2 ? `Down ${down} ${period}s running, under your usual ${wholeMoney(base)}.` : `Below your usual ${wholeMoney(base)} this ${period}, more than its normal ±${wholeMoney(noise)}.`;
  } else if (e.wasHigh && now - base <= nowNoise / 2) {
    // Only a pattern this app saw growing can be back to usual.
    stage = 'back';
    story = `Back to your usual ${wholeMoney(base)} after a high stretch.`;
  } else return null;
  if (stage === 'growing' || stage === 'new') e.wasHigh = true;

  // A stage the card hasn't shown before is news: it moves the card up and says so.
  const changed = !!e.stage && e.stage !== stage;
  if (e.stage !== stage) { e.stage = stage; e.stageAt = todayKey; }
  return { stage, story, changed, fresh: changed || stage === 'new' || todayKey < toISO(addDays(parseISO(e.stageAt), 3)) && e.stageAt !== e.since, streak: up, kept };
}

// A fix that worked keeps a card even after its pattern leaves the feed: once, as a win.
function winCards(seenIds, scope, store, todayKey) {
  const out = [];
  for (const [id, e] of Object.entries(store)) {
    if (seenIds.has(id) || !e.fixSince || !e.rule || !e.before) continue;
    const match = safely('plan rule', () => ruleMatch(e.rule));
    if (!match) continue;
    const after = sinceFix(match, e.fixSince, scope);
    const done = after.filter(x => !x.running);
    if (!done.length || !done.every(x => e.before - x.v > (e.noise || e.before * PRIOR_SWING))) continue;
    if (!e.winAt) e.winAt = todayKey;
    if (todayKey > toISO(addDays(parseISO(e.winAt), LIFE_WIN_DAYS))) continue;
    const kept = keptSince(e, after);
    const name = e.label || e.fixTitle || e.title;
    out.push({
      id: 'win:' + id, type: 'note', kind: 'Win', tone: 'better', score: 60 + kept,
      title: `${name}: fixed`,
      delta: kept >= 5 ? `+${wholeMoney(kept)}` : '',
      text: `It was above your usual before you took it on, ${shortDate(parseISO(e.fixSince))}. Since then it has stayed below ${wholeMoney(e.before)} a ${periodWord()}${kept >= 5 ? `, and you kept about ${wholeMoney(kept)}` : ''}.`,
      match: t => isSpend(t) && match(t),
      life: { stage: 'fixed', story: 'No longer a pattern in your feed.', changed: e.stage !== 'fixed', fresh: todayKey < toISO(addDays(parseISO(e.winAt), 3)) },
      actions: []
    });
    if (e.stage !== 'fixed') { e.stage = 'fixed'; e.stageAt = todayKey; }
  }
  return out;
}

// Gives every pattern its stage and story, adds the wins, and lifts cards whose stage just changed.
function evolvePatterns(patterns, scope) {
  if (!patterns.length) return patterns;
  const store = lifeStore();
  const before = JSON.stringify(store);
  const todayKey = toISO(today());
  const fixes = fixesByPattern();
  for (const p of patterns) {
    const life = safely('pattern life', () => lifeOf(p, scope, fixes, store, todayKey));
    if (!life) continue;
    p.life = life;
    if (life.stage === 'growing') p.score = (p.score || 0) * (1 + 0.15 * Math.min(4, life.streak));
    if (life.fresh) p.score = (p.score || 0) * 1.4 + 20;
  }
  const wins = safely('wins', () => winCards(new Set(patterns.map(p => p.id)), scope, store, todayKey), []) || [];
  if (JSON.stringify(store) !== before) save();
  return [...patterns, ...wins];
}

// After your feed is ranked for you: a fix that just worked goes first, a card whose stage just changed near the
// top, so the news isn't buried under what you usually look at.
function liftEvolved(patterns) {
  // The label on top says what changed; it wins over the feed's own reasons.
  for (const p of patterns) {
    if (!p.life || !p.life.fresh) continue;
    if (p.id.startsWith('win:')) p.why = 'A fix that worked';
    else if (p.life.changed) p.why = `Now: ${LIFE_LABEL[p.life.stage].toLowerCase()}`;
    else if (p.life.stage === 'new' && !p.why) p.why = 'New pattern';
  }
  const list = patterns.slice();
  const lift = (p, to) => { const i = list.indexOf(p); if (i > to) { list.splice(i, 1); list.splice(to, 0, p); } };
  list.filter(p => p.life && p.life.changed && !p.id.startsWith('win:')).slice(0, 2).forEach((p, i) => lift(p, 1 + i));
  list.filter(p => p.id.startsWith('win:') && p.life.fresh).forEach(p => lift(p, 0));
  return list;
}

/* ---------- On the card ---------- */

// One label on the card's top line: where the pattern is in its life, in its stage colour. It replaces the kind,
// which the title already says.
function lifeBadge(life) {
  return `<span class="life-badge life-${life.stage}${life.fresh ? ' is-fresh' : ''}" title="${escapeHtml(life.story)}">${escapeHtml(LIFE_LABEL[life.stage])}</span>`;
}

// The full story, in the pattern's details.
function lifeElement(life) {
  const wrap = htmlEl('div', `pc-life life-${life.stage}${life.fresh ? ' is-fresh' : ''}`);
  wrap.append(htmlEl('span', 'life-pill', escapeHtml(LIFE_LABEL[life.stage])), ' ', htmlEl('span', 'life-story', escapeHtml(life.story)));
  return wrap;
}

/* Financial health and the next best step.
   Four numbers say how safe your money is, all worked out from your own complete periods:
   how much of your income you keep, how many months of essentials your savings cover, how much of your income
   is already spoken for by fixed costs, and how often you finish a period with money left.
   The next best step is the first thing on a fixed list of priorities that applies to you: closing a gap
   comes before building a buffer, a buffer before a higher savings rate. A step you don't want now is put
   aside for a week and the next one takes its place. */

const HEALTH_PERIODS = 6;
const HEALTH_MIN_PERIODS = 2;
const SNOOZE_DAYS = 7;
const RATE_TARGET = 0.2;
const BUFFER_FIRST = 1;
const BUFFER_TARGET = 3;
const BUFFER_STRONG = 6;
const FIXED_HIGH = 0.65;
const BUFFER_MONTHS_TO_REACH = 6;
// Spending within 5% above income is noise, not a deficit.
const DEFICIT_SLACK = 0.05;

const healthClamp = v => Math.max(0, Math.min(1, v));

/* ---------- The numbers ---------- */

function healthMetrics(scope, patterns) {
  const rows = scope.usual.slice(-HEALTH_PERIODS).map(k => {
    const items = itemsInPeriod(k);
    return {
      k,
      days: periodDays(k),
      income: receivedAt(k),
      spent: sumOf(items.filter(isSpend)),
      saved: savedAt(k),
      needs: sumOf(items.filter(t => t.cat === 'needs')),
      unsorted: sumOf(items.filter(t => t.cat === 'none' && t.amount > 0))
    };
  }).filter(r => r.income > 0);
  if (rows.length < HEALTH_MIN_PERIODS) return null;

  const income = avg(rows.map(r => r.income));
  const saved = avg(rows.map(r => r.saved));
  const needs = avg(rows.map(r => r.needs));
  const spent = avg(rows.map(r => r.spent));
  const perMonth = 30.44 / avg(rows.map(r => r.days));
  const essentials = needs * perMonth;

  const s = state.settings;
  let cushion = null;
  let months = null;
  if (Number.isFinite(s.savingsBalance) && s.savingsBalance >= 0) {
    const since = s.savingsBalanceDate || '';
    cushion = s.savingsBalance + sumOf(state.transactions.filter(t => t.cat === 'savings' && t.date > since));
    if (essentials >= 1) months = Math.max(0, cushion) / essentials;
  }

  const rate = saved / income;
  const fixed = needs / income;
  const period = periodWord();

  // Targets sized to you, not textbook numbers:
  // - the next savings step is half way to what you already reach in your better months, at most your goal;
  // - the goal is the one you set in Goals, otherwise 20%;
  // - the buffer you want grows with how much your income and spending swing: steady months need 3, choppy ones 6.
  const rates = rows.map(r => r.saved / r.income);
  const goalShare = Number.isFinite(s.savingsGoal) && income > 0 ? Math.max(0.05, Math.min(0.5, s.savingsGoal / income)) : RATE_TARGET;
  const rateGoal = Math.round(goalShare * 100) / 100;
  // Half way from where you are to what you reach in your better months, at least 2 points, at most your goal.
  const good = percentile(rates, 0.75);
  const rateStep = Math.min(rateGoal, Math.max(0.05, Math.round((rate + Math.max(0.02, (good - rate) / 2)) * 100) / 100));
  const cv = list => { const m = avg(list); return m > 0 ? stdDev(list) / m : 0; };
  const incomeSwing = cv(rows.map(r => r.income));
  const spendSwing = cv(rows.map(r => r.spent));
  const swingAll = Math.max(incomeSwing, spendSwing);
  const bufferTarget = Math.max(BUFFER_TARGET, Math.min(BUFFER_STRONG, Math.round((BUFFER_TARGET + swingAll * 6) * 2) / 2));
  const bufferWhy = swingAll >= 0.15 ? `your ${incomeSwing >= spendSwing ? 'income' : 'spending'} swings about ${Math.round(swingAll * 100)}% month to month` : 'your months are fairly steady';
  const over = r => r.spent > r.income * (1 + DEFICIT_SLACK);
  const surplusPeriods = rows.filter(r => !over(r)).length;
  const recent = rows.slice(-3);
  const deficits = recent.filter(over);
  const half = Math.floor(rows.length / 2);
  const trend = rows.length >= 4
    ? avg(rows.slice(-half).map(r => r.saved / r.income)) - avg(rows.slice(0, half).map(r => r.saved / r.income))
    : null;

  const metrics = [
    {
      id: 'rate', label: 'Savings rate', weight: 0.3, value: `${Math.round(rate * 100)}%`,
      score: healthClamp(rate / rateGoal),
      note: `of income kept, your goal ${Math.round(rateGoal * 100)}%${trend !== null && Math.abs(trend) >= 0.03 ? `, ${trend > 0 ? 'up' : 'down'} lately` : ''}`
    },
    months === null
      ? { id: 'buffer', label: 'Safety buffer', weight: 0.3, value: '?', score: null, note: 'add your savings balance to see it' }
      : {
        id: 'buffer', label: 'Safety buffer', weight: 0.3, value: `${months < 10 ? months.toFixed(1) : Math.round(months)} mo`,
        score: healthClamp(months / bufferTarget), note: `of essentials covered, ${bufferTarget} is right for you: ${bufferWhy}`
      },
    {
      id: 'fixed', label: 'Fixed costs', weight: 0.2, value: `${Math.round(fixed * 100)}%`,
      score: healthClamp((0.8 - fixed) / 0.3), note: 'of income goes to needs, under 50% is comfortable'
    },
    {
      id: 'surplus', label: 'Money left over', weight: 0.2, value: `${surplusPeriods} of ${rows.length}`,
      score: surplusPeriods / rows.length, note: `${period}s you didn't spend more than came in`
    }
  ];
  for (const m of metrics) m.status = m.score === null ? 'unknown' : m.score >= 0.75 ? 'good' : m.score >= 0.4 ? 'ok' : 'low';

  const known = metrics.filter(m => m.score !== null);
  const total = known.reduce((a, m) => a + m.weight, 0);
  const score = Math.round(known.reduce((a, m) => a + m.score * m.weight, 0) / total * 100);
  const unsortedShare = spent > 0 ? avg(rows.map(r => r.unsorted)) / spent : 0;

  // Open questions about own accounts make money that only moved look like spending.
  const ownOpen = (patterns || []).some(p => p.id.startsWith('check:own:'));

  return {
    rows, metrics, score, partial: known.length < metrics.length,
    label: score >= 75 ? 'Solid' : score >= 50 ? 'Getting there' : 'Fragile',
    income, saved, needs, spent, essentials, cushion, months, rate, fixed, perMonth, trend,
    rateStep, rateGoal, bufferTarget, bufferWhy,
    deficits, approximate: unsortedShare > 0.2 || ownOpen
  };
}

/* ---------- The next best step ---------- */

const roundUp10 = v => Math.max(10, Math.ceil(v / 10) * 10);

// What it takes to cover `target` months of essentials: a monthly amount you could move and how long it would take.
function bufferPlan(h, target) {
  const need = Math.max(0, target * h.essentials - (h.cushion || 0));
  const room = h.income - h.spent;
  let amount = roundUp10(need / BUFFER_MONTHS_TO_REACH);
  if (room > 10) amount = Math.min(amount, Math.max(10, Math.floor(room / 10) * 10));
  const eta = Math.max(1, Math.ceil(need / (amount * h.perMonth)));
  return { need, amount, eta };
}

function bestLever(scope, patterns) {
  const [top] = safely('ways to save', () => whatIfModel(scope, patterns), []) || [];
  return top && top.amount * top.p >= 10 ? top : null;
}

const goalsAction = ['Set a savings goal', openGoals];
const waysAction = ['See ways to save', () => scrollToSection('whatif')];
const balanceAction = ['Add savings balance', () => {
  openSetup(true);
  setTimeout(() => { $('setup-balance').scrollIntoView({ block: 'center' }); $('setup-balance').focus({ preventScroll: true }); }, 50);
}];

/* ---------- The action: one thing from your patterns ---------- */

// Why the action matters, by the part of your financial health it's aimed at.
const FRAME_REASON = {
  gap: () => 'to stop spending more than comes in',
  buffer1: () => 'for your first month of safety',
  buffer3: h => `to grow your buffer to ${h.bufferTarget} months`,
  rate10: h => `to lift your ${Math.max(0, Math.round(h.rate * 100))}% savings rate`,
  rate20: h => `to lift your ${Math.round(h.rate * 100)}% savings rate`,
  steady: () => 'to keep improving'
};

/* ---------- Learning which suggestions you take on ---------- */

// What you do with each kind of suggestion (halve a habit, fewer visits, a weekday cap, a late-evening cap…):
// shown, taken on, passed over. A small bandit: kinds you take on rank higher, kinds you keep passing over drop,
// and a kind you've rarely been offered still gets a chance.
const ACTION_EXPLORE = 0.25;
const actionLog = () => state.settings.actionLog || (state.settings.actionLog = {});
function noteAction(kind, field) {
  if (!kind) return;
  const r = actionLog()[kind] || (actionLog()[kind] = { shown: 0, acted: 0, passed: 0 });
  r[field] = (r[field] || 0) + 1;
  save();
}
function takeRate(kind) {
  const r = actionLog()[kind] || {};
  const shown = r.shown || 0, acted = r.acted || 0, passed = r.passed || 0;
  // Seen and left alone counts a little against it; passed over with "Not now" counts fully.
  const ignored = Math.max(0, shown - acted - passed) * 0.3;
  return (acted + 1) / (acted + passed + ignored + 2) + ACTION_EXPLORE / Math.sqrt(1 + shown);
}

// The best option from your patterns you haven't taken on or put aside: what it's worth, how likely you keep it,
// and how likely you are to take on something like it at all.
function pickAction(scope, patterns) {
  const list = safely('ways to improve', () => improvementIdeas(scope, patterns).ideas, []) || [];
  const value = i => i.amount * i.p * takeRate(i.kind);
  return list.filter(i => !i.on && i.add && !snoozed('idea:' + i.key))
    .sort((a, b) => value(b) - value(a))[0] || null;
}

// What keeping it would do for the part of your health that needs it most.
function actionEffect(frame, likely, h) {
  const period = periodWord();
  if (frame.id === 'gap') {
    const gap = avg(h.deficits.map(r => r.spent - r.income));
    return gap > 0 ? `That closes ${likely >= gap ? 'all' : `about ${percent(likely, gap)}%`} of the ${wholeMoney(gap)} a ${period} going out on top of what comes in.` : '';
  }
  if (frame.id === 'buffer1' || frame.id === 'buffer3') {
    const target = frame.id === 'buffer1' ? BUFFER_FIRST : h.bufferTarget;
    const need = Math.max(0, target * h.essentials - (h.cushion || 0));
    const now = Math.max(0, h.saved) * h.perMonth;
    const after = (Math.max(0, h.saved) + likely) * h.perMonth;
    if (!need || after <= 0) return '';
    return `Your buffer would reach ${plural(target, 'month')} of essentials around ${aroundMonth(need / after)}${now > 0 ? ` instead of ${aroundMonth(need / now)}` : ''}.`;
  }
  if (h.income > 0) return `Your savings rate would go from ${Math.max(0, Math.round(h.rate * 100))}% to ${Math.round((h.saved + likely) / h.income * 100)}%.`;
  return '';
}

function actionStep(frame, idea, h) {
  const likely = idea.amount * idea.p;
  const record = actionLog()[idea.kind];
  const track = record && record.acted >= 2 ? ` You've taken on ${record.acted} steps like this before.` : '';
  return {
    ...frame, idea,
    tone: frame.tone === 'better' ? 'same' : frame.tone,
    reason: FRAME_REASON[frame.id] ? FRAME_REASON[frame.id](h) : '',
    title: idea.title,
    text: (idea.evidence || idea.why) + track,
    impact: `About +${wholeMoney(likely)} a ${periodWord()} if you keep it (${Math.round(idea.p * 100)}% likely). ${actionEffect(frame, likely, h)}`.trim(),
    actions: [['Do it', () => { noteAction(idea.kind, 'acted'); idea.add(); }]],
    money: likely
  };
}

function healthSteps(h, scope, patterns) {
  const steps = [];
  const lever = bestLever(scope, patterns);
  const leverLine = lever ? `The change worth most: ${lever.title.charAt(0).toLowerCase()}${lever.title.slice(1)}, about ${wholeMoney(lever.amount * lever.p)} a ${periodWord()} if you keep it.` : '';
  const period = periodWord();

  if (h.deficits.length >= 2) {
    const gap = avg(h.deficits.map(r => r.spent - r.income));
    steps.push({
      id: 'gap', tone: 'worse', title: `Spending beat income in ${h.deficits.length} of the last ${h.rows.slice(-3).length} ${period}s`,
      text: `About ${wholeMoney(gap)} more went out than came in. Closing that gap comes before saving more, because a deficit eats into savings or builds debt.${h.approximate ? ' Some payments or transfers aren\'t sorted yet, so check those first.' : ''}`,
      impact: leverLine, actions: [waysAction], money: gap, done: 'Spending back under income'
    });
  }
  if (h.months === null) {
    steps.push({
      id: 'balance', tone: 'check', title: 'Tell me what you have saved', money: h.income * 0.05, done: 'Savings balance added',
      text: 'Without it I can\'t say how many months of essentials you could cover. That one number says most about how safe you are.',
      impact: '', actions: [balanceAction]
    });
  }
  if (h.months !== null && h.months < BUFFER_FIRST) {
    const p = bufferPlan(h, BUFFER_FIRST);
    steps.push({
      id: 'buffer1', tone: 'worse', title: 'Build a first month of safety',
      text: `Your savings cover ${h.months.toFixed(1)} months of essentials (${wholeMoney(h.essentials)} a month). One month is the first goal: it keeps a surprise bill from becoming debt.`,
      impact: `Moving about ${wholeMoney(p.amount)} a ${period} gets you there in roughly ${plural(p.eta, 'month')}.`, actions: [goalsAction],
      money: p.amount, done: 'A first month of safety'
    });
  }
  if (h.rate < h.rateStep) {
    const more = Math.max(10, (h.rateStep - h.rate) * h.income);
    steps.push({
      id: 'rate10', tone: 'worse', title: `You keep ${Math.max(0, Math.round(h.rate * 100))}% of what comes in`,
      text: `Your next step is ${Math.round(h.rateStep * 100)}%, half way to what you reach in your better ${period}s. That's about ${wholeMoney(more)} more a ${period}. Move it the day your pay arrives, so it isn't left to willpower.`,
      impact: leverLine, actions: lever ? [waysAction, goalsAction] : [goalsAction], money: more, done: `Saving ${Math.round(h.rateStep * 100)}% of income`
    });
  }
  if (h.fixed > FIXED_HIGH) {
    const fixedCard = (patterns || []).find(p => p.id === 'fixed');
    steps.push({
      id: 'fixed', tone: 'worse', title: `Fixed costs take ${Math.round(h.fixed * 100)}% of your income`,
      text: 'That leaves little room to adjust, and trimming small buys won\'t change it. The levers are the biggest regular bills: a cheaper plan, a new offer, or a rate you can renegotiate.',
      impact: '', actions: fixedCard ? [['See fixed costs', () => openPatternSheet(fixedCard)]] : [],
      money: h.needs * 0.1, done: `Fixed costs under ${Math.round(FIXED_HIGH * 100)}% of income`
    });
  }
  if (h.months !== null && h.months < h.bufferTarget) {
    const p = bufferPlan(h, h.bufferTarget);
    steps.push({
      id: 'buffer3', tone: 'same', title: `Grow your buffer to ${h.bufferTarget} months`,
      text: `You\'re at ${h.months.toFixed(1)} months of essentials. ${h.bufferTarget} months is right for you because ${h.bufferWhy}.`,
      impact: `About ${wholeMoney(p.amount)} a ${period} gets you there in roughly ${plural(p.eta, 'month')}.`, actions: [goalsAction],
      money: p.amount, done: `${h.bufferTarget} months of safety`
    });
  }
  if (h.rate < h.rateGoal) {
    const more = (h.rateGoal - h.rate) * h.income;
    steps.push({
      id: 'rate20', tone: 'same', title: `Take your savings rate from ${Math.round(h.rate * 100)}% to ${Math.round(h.rateGoal * 100)}%`,
      text: `That is about ${wholeMoney(more)} more a ${period} to reach your goal. Going up in small steps you keep beats one big step you miss.`,
      impact: leverLine, actions: lever ? [waysAction, goalsAction] : [goalsAction], money: more, done: `Saving ${Math.round(h.rateGoal * 100)}% of income`
    });
  }
  const weakest = h.metrics.filter(m => m.score !== null).sort((a, b) => a.score - b.score)[0];
  steps.push({
    id: 'steady', tone: 'better', title: 'You\'re in good shape. Keep it steady',
    text: h.months !== null && h.months >= h.bufferTarget * 1.5
      ? `${h.months.toFixed(1)} months of essentials is a strong buffer. Savings above that can go towards longer-term goals instead of sitting idle.`
      : `Nothing needs fixing. The number to watch is ${weakest ? weakest.label.toLowerCase() : 'your savings'}, which is your weakest at the moment.`,
    impact: '', actions: [goalsAction], money: 0
  });
  return steps;
}

/* ---------- Following one step through ---------- */

// The step you're on is remembered with where you started, so the card can show progress instead of the same
// advice on every visit. A step that no longer applies was reached. What you last saw is kept, so an unchanged
// step stays out of the feed until something moves.
const DONE_SHOWN_DAYS = 14;
let adviceCache;

function resetHealth() { adviceCache = undefined; }

function adviceState() {
  const a = state.settings.advice;
  if (a && a.starts) return a;
  return (state.settings.advice = { starts: {}, reached: null, seen: null });
}

const monthsBetween = (from, to) => (to - from) / DAY_MS / 30.44;
const aroundMonth = months => {
  const d = addDays(today(), Math.round(months * 30.44));
  return d.toLocaleDateString(undefined, d.getFullYear() === today().getFullYear() ? { month: 'long' } : { month: 'long', year: 'numeric' });
};

// Where you stand on the step now, measured from the day you started it.
function stepProgress(step, h, start, scope) {
  const since = parseISO(start.since);
  const elapsed = monthsBetween(since, today());
  const sinceText = shortDate(since);
  const period = periodWord();
  const cur = scope.cur;

  if (step.id === 'buffer1' || step.id === 'buffer3') {
    const target = (step.id === 'buffer1' ? BUFFER_FIRST : h.bufferTarget) * h.essentials;
    const now = h.cushion || 0;
    const gained = now - (Number.isFinite(start.cushion) ? start.cushion : now);
    let note = `Counting from ${sinceText}. Every transfer to savings moves this bar.`;
    if (elapsed >= 0.5 && gained >= 10) note = `+${wholeMoney(gained)} since ${sinceText}. At this pace you get there around ${aroundMonth((target - now) / (gained / elapsed))}.`;
    else if (elapsed >= 1 && gained < 10) note = `No change since ${sinceText}. A standing order on payday does this without you thinking about it.`;
    return { label: 'Safety buffer', value: `${wholeMoney(now)} of ${wholeMoney(target)}`, share: now / target, status: gained >= 10 || elapsed < 1 ? 'good' : 'ok', note, key: Math.round(now / 10) };
  }

  if (step.id === 'rate10' || step.id === 'rate20') {
    const target = (step.id === 'rate10' ? h.rateStep : h.rateGoal) * h.income;
    const saved = Math.max(0, savedAt(cur));
    const share = elapsedDays(cur) / periodDays(cur);
    const last = h.rows[h.rows.length - 1];
    // Only a period that started after you took the step on says whether it worked.
    const judged = last && periodStart(last.k) >= since;
    const note = judged
      ? `${periodName(last.k)}: ${Math.round(last.saved / last.income * 100)}% kept, ${Math.round(start.rate * 100)}% when you started.`
      : saved >= target ? `Done for ${periodName(cur)}. Anything more is a head start.`
        : `${wholeMoney(target - saved)} to go in ${periodName(cur)}, day ${elapsedDays(cur)} of ${periodDays(cur)}.`;
    return { label: `Saved in ${periodName(cur)}`, value: `${wholeMoney(saved)} of ${wholeMoney(target)}`, share: saved / target, status: saved >= target * Math.min(1, share + 0.2) ? 'good' : 'ok', note, key: Math.round(saved / 10) };
  }

  if (step.id === 'gap') {
    const income = periodIncomeAt(cur).amount;
    const spent = sumOf(itemsInPeriod(cur).filter(isSpend));
    const share = elapsedDays(cur) / periodDays(cur);
    const note = spent <= income
      ? `Keep spending under ${wholeMoney(income - spent)} for the rest of ${periodName(cur)} to come out even.`
      : `${wholeMoney(spent - income)} more went out than came in this ${period} already.`;
    return { label: `Out vs in, ${periodName(cur)}`, value: `${wholeMoney(spent)} of ${wholeMoney(income)}`, share: income > 0 ? spent / income : 1, status: spent <= income * Math.max(share, 0.5) ? 'good' : spent <= income ? 'ok' : 'low', note, key: Math.round(spent / 50) };
  }

  if (step.id === 'fixed') {
    const was = Math.round(start.fixed * 100), now = Math.round(h.fixed * 100);
    return { label: 'Fixed costs', value: `${now}% of income`, share: h.fixed, status: now < was ? 'good' : 'ok', note: now === was ? `The same as when you started on ${sinceText}.` : `${was}% when you started on ${sinceText}.`, key: now };
  }
  return null;
}

// The step to show, how far along you are, and whether anything changed since you last looked. Worked out once per render.
function healthAdvice(scope, patterns) {
  if (adviceCache !== undefined) return adviceCache;
  adviceCache = null;
  const h = healthMetrics(scope, patterns);
  if (!h) return null;
  // The savings balance is asked for in the health panel; the card is for actions.
  const all = healthSteps(h, scope, patterns).filter(s => s.id !== 'balance');
  const open = all.filter(s => !snoozed(s.id));
  const frame = open[0];
  // Fixed costs are about bills, not habits; everything else gets the best option from your patterns.
  const idea = frame.id === 'fixed' ? null : pickAction(scope, patterns);
  // When everything real is put aside, say so rather than claiming all is well.
  const step = idea ? actionStep(frame, idea, h)
    : open.length === 1 && all.length > 1
      ? { ...open[0], id: 'aside', title: 'Nothing new for now', text: `You've put the other steps aside for ${SNOOZE_DAYS} days. They come back after that.` }
      : frame;
  const next = !idea && open[1] && open[1].id !== 'steady' ? open[1] : null;

  const a = adviceState();
  const todayKey = toISO(today());
  let changed = false;
  for (const id of Object.keys(a.starts)) {
    if (all.some(s => s.id === id)) continue;
    // Older versions asked for the balance here; that isn't a milestone until it's actually added.
    if (!(id === 'balance' && h.months === null)) a.reached = { id, title: a.starts[id].done, at: todayKey };
    delete a.starts[id];
    changed = true;
  }
  if (step.done && !a.starts[step.id]) {
    a.starts[step.id] = { since: todayKey, done: step.done, cushion: h.cushion, rate: h.rate, fixed: h.fixed };
    changed = true;
  }
  if (changed) save();

  const start = a.starts[step.id] || null;
  const progress = start ? safely('health progress', () => stepProgress(step, h, start, scope)) : null;
  const reached = a.reached && monthsBetween(parseISO(a.reached.at), today()) * 30.44 <= DONE_SHOWN_DAYS ? a.reached : null;
  // A new option counts as a new step, so a fresh action earns its place in the feed.
  const sid = step.idea ? `${step.id}|${step.idea.key}` : step.id;
  const key = `${sid}:${progress ? progress.key : h.score}`;
  const seen = a.seen;
  const reachedNew = !!reached && (!seen || seen.reached !== reached.at);
  const isNewStep = !seen || seen.id !== sid;
  // Seen today still counts as fresh, so the card doesn't vanish mid-visit.
  const fresh = isNewStep || reachedNew || seen.key !== key || seen.day === todayKey;
  adviceCache = { h, all, step, next, start, progress, reached, reachedNew, isNewStep, fresh, key, sid };
  return adviceCache;
}

function markAdviceSeen() {
  const c = adviceCache;
  if (!c) return;
  const a = adviceState();
  const todayKey = toISO(today());
  // An offer counts as shown once a day, for what the app learns about which suggestions you take on.
  if (c.step.idea && (!a.seen || a.seen.id !== c.sid || a.seen.day !== todayKey)) noteAction(c.step.idea.kind, 'shown');
  a.seen = { id: c.sid, key: c.key, day: todayKey, reached: c.reached ? c.reached.at : (a.seen && a.seen.reached) || null };
}

// The card counts as seen the same way the feed counts any section: mostly on screen for a moment.
if (typeof noteSection === 'function') {
  const noteSectionPlain = noteSection;
  noteSection = function (id, field) {
    if (id === 'health' && field === 'seen') safely('health seen', markAdviceSeen);
    return noteSectionPlain(id, field);
  };
}

/* ---------- Earning a place in the feed ---------- */

// Urgent steps first, money at stake against a usual month, and something new to say. An unchanged step drops out
// to the chips below the feed; a deficit keeps a place even then.
const STEP_URGENCY = { gap: 0.9, buffer1: 0.7, balance: 0.5, rate10: 0.5, fixed: 0.4, buffer3: 0.35, rate20: 0.3, steady: 0.05, aside: 0.05 };

function healthSectionScore(scope, usualMonth) {
  const c = healthAdvice(scope, lastPatterns ? lastPatterns.patterns : []);
  if (!c) return null;
  const { step, progress } = c;
  let urgency = STEP_URGENCY[step.id] !== undefined ? STEP_URGENCY[step.id] : 0.3;
  if (!c.fresh) urgency *= step.id === 'gap' ? 0.6 : 0.35;
  if (c.reachedNew) urgency = Math.max(urgency, 0.9);
  return {
    urgency,
    // Nothing new to say: the money at stake counts for less too, so an unchanged step doesn't hold its place.
    impact: clamp01((step.money || 0) / (usualMonth * 0.1)) * (c.fresh ? 1 : 0.5),
    unusual: c.reachedNew || c.isNewStep ? 0.8 : c.fresh && progress ? 0.4 : 0,
    why: c.reachedNew ? 'You reached a milestone' : c.isNewStep ? (step.idea ? 'One thing to do now' : 'A new step for you')
      : c.fresh && progress ? 'Progress since you last looked' : ''
  };
}

/* ---------- Putting a step aside ---------- */

function snoozed(id) {
  const until = (state.settings.adviceSnoozed || {})[id];
  return !!until && until > toISO(today());
}

function snoozeStep(id, kind) {
  const map = state.settings.adviceSnoozed || (state.settings.adviceSnoozed = {});
  map[id] = toISO(addDays(today(), SNOOZE_DAYS));
  if (kind) noteAction(kind, 'passed');
  save();
  // The next action takes its place in the feed, so the card stays where you are.
  feedView.opened.add('health');
  render();
  showToast(id.startsWith('idea:') ? `Okay, here's another option. That one comes back in ${SNOOZE_DAYS} days.` : `Okay, I'll bring it back in ${SNOOZE_DAYS} days.`);
}

/* ---------- Drawing it ---------- */

function renderHealth(scope, patterns) {
  const card = $('health');
  const c = healthAdvice(scope, patterns);
  card.hidden = !c;
  if (!c) return;
  const { h, step, next, start, progress, reached } = c;

  card.className = `health health-${step.tone || 'same'}`;
  $('health-eyebrow').textContent = [step.idea ? 'Next best action' : 'Next best step', step.reason || '', start ? `since ${shortDate(parseISO(start.since))}` : ''].filter(Boolean).join(' · ');
  $('health-done').hidden = !reached;
  $('health-done').textContent = reached ? `✓ Done: ${reached.title}` : '';
  const pattern = step.idea && step.idea.pattern;
  $('health-pattern').hidden = !pattern;
  if (pattern) {
    $('health-pattern').textContent = `From your pattern: ${pattern.title} ›`;
    $('health-pattern').onclick = () => openPatternSheet(pattern);
  }
  $('health-title').textContent = step.title;
  $('health-text').textContent = step.text;
  $('health-impact').hidden = !step.impact;
  $('health-impact').textContent = step.impact;

  $('health-progress').hidden = !progress;
  if (progress) {
    $('health-progress').className = `health-progress health-metric ${progress.status}`;
    $('health-progress-label').textContent = progress.label;
    $('health-progress-value').textContent = progress.value;
    $('health-progress-bar').style.width = `${Math.max(3, Math.min(100, progress.share * 100))}%`;
    $('health-progress-note').textContent = progress.note;
  }

  $('health-actions').replaceChildren(...step.actions.map(([label, run], i) => {
    const b = htmlEl('button', `btn ${i === 0 ? 'btn-primary' : 'btn-secondary'} btn-sm`, escapeHtml(label));
    b.type = 'button';
    b.addEventListener('click', run);
    return b;
  }), ...(step.id === 'steady' && !step.idea || step.id === 'aside' ? [] : [(() => {
    const b = htmlEl('button', 'btn btn-ghost btn-sm', 'Not now');
    b.type = 'button';
    b.addEventListener('click', () => (step.idea ? snoozeStep('idea:' + step.idea.key, step.idea.kind) : snoozeStep(step.id)));
    return b;
  })()]));
  $('health-next').hidden = !next;
  $('health-next').textContent = next ? `Next up: ${next.title}` : '';
  $('health-balance').hidden = h.months !== null;

  $('health-score').textContent = String(h.score);
  $('health-label').textContent = h.label;
  $('health-score-note').textContent = [
    `Based on your last ${plural(h.rows.length, 'full ' + periodWord())}.`,
    h.partial ? 'Add your savings balance for the full picture.' : '',
    h.approximate ? 'Some payments or transfers aren\'t sorted yet, so this is approximate.' : ''
  ].filter(Boolean).join(' ');
  $('health-metrics').replaceChildren(...h.metrics.map(m => {
    const li = htmlEl('li', `health-metric ${m.status}`);
    li.innerHTML = `<div class="health-top"><strong>${escapeHtml(m.label)}</strong><span>${escapeHtml(m.value)}</span></div>`
      + `<div class="health-bar"><i style="width:${m.score === null ? 0 : Math.max(3, m.score * 100)}%"></i></div>`
      + `<small>${escapeHtml(m.note)}</small>`;
    return li;
  }));
}

$('health-balance').addEventListener('click', balanceAction[1]);

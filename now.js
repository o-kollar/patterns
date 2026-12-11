/* The home adapts to your month. It reads where you stand, picks the moment you're in
   (payday, a fresh month, running hot, the last days, or calm), puts the sections that help most first
   and says the one thing worth doing now. */

const HOME_SECTIONS = ['now', 'hero', 'health', 'bills', 'week', 'plan', 'patterns-section', 'whatif'];
const PAYDAY_WINDOW = 4;
const MONTH_START_DAYS = 6;
const MONTH_END_DAYS = 5;
let homeMoment = null;
let lastSectionScores = null;
const ABOVE_AT = 0.4;
const clamp01 = v => Math.max(0, Math.min(1, v || 0));

/* ---------- Your situation right now ---------- */

// Time of day, weekday and where you are between paydays and in the month.
function homeContext(scope) {
  const now = new Date();
  const hour = now.getHours();
  const up = safely('coming up', upcomingBills);
  const paid = safely('payday', lastPayday);
  const cur = scope.cur;
  return {
    hour,
    part: hour >= 5 && hour < 11 ? 'morning' : hour < 17 && hour >= 11 ? 'day' : hour >= 17 && hour < 23 ? 'evening' : 'night',
    weekend: now.getDay() === 0 || now.getDay() === 6,
    weekday: now.toLocaleDateString('en', { weekday: 'long' }).toLowerCase(),
    toPayday: up && up.payday ? Math.round((up.payday - today()) / DAY_MS) : null,
    sincePayday: paid ? Math.round((today() - paid.date) / DAY_MS) : null,
    dayOfPeriod: elapsedDays(cur),
    leftInPeriod: periodDays(cur) - elapsedDays(cur),
    up
  };
}

// The same section matters more at some moments: what's due and today's budget in the morning, looking back in the
// evening, planning at the weekend, right after payday and at the start of a month, and how much is left near the end.
const CONTEXT_BOOSTS = [
  [c => c.part === 'morning', { bills: 1.3, hero: 1.2 }],
  [c => c.part === 'evening' || c.part === 'night', { week: 1.3, plan: 1.2 }],
  [c => c.weekend, { whatif: 1.3, plan: 1.2, week: 1.15, health: 1.2 }],
  [c => c.sincePayday !== null && c.sincePayday <= 4, { plan: 1.25, whatif: 1.25, health: 1.3 }],
  [c => c.toPayday !== null && c.toPayday <= 5, { hero: 1.3, bills: 1.25 }],
  [c => c.dayOfPeriod <= 6, { whatif: 1.25, plan: 1.15, health: 1.2 }],
  [c => c.leftInPeriod <= 5, { hero: 1.3, plan: 1.3 }]
];

/* ---------- How much each section has for you today ---------- */

// Each section is scored on urgency, the money at stake against a usual month and how unusual things are for you,
// then weighed by the moment, the time and how much you use it. Only clear winners go above your patterns.
function sectionScores(m, scope) {
  const ctx = homeContext(scope);
  const usualMonth = Math.max(1, avg(scope.usual.map(k => sumOf(itemsInPeriod(k).filter(isSpend)))));
  const regular = safely('regular payments', regularKeys, new Set());
  const b = safely('budget', () => everydayBudget(scope, regular));
  const plan = state.settings.plan;
  const raw = {};

  if (b) {
    const ahead = b.pace;
    raw.hero = {
      urgency: 0.2 + 0.5 * clamp01(1 - ctx.leftInPeriod / 10),
      impact: clamp01(Math.abs(ahead) / (usualMonth * 0.1)),
      unusual: clamp01((Math.abs(ahead) - b.normalSwing) / (b.normalSwing * 2) + 0.5) * (Math.abs(ahead) > b.normalSwing ? 1 : 0.4),
      why: ahead > b.normalSwing ? `${wholeMoney(ahead)} ahead of a usual ${periodWord()}` : 'Where the month stands'
    };
  }

  const up = ctx.up;
  if (up && up.items.length) {
    const daysTo = x => Math.round((x.due - up.now) / DAY_MS);
    const soon = up.items.filter(x => x.overdue || x.notYet || daysTo(x) <= 7);
    const late = up.items.some(x => x.overdue || x.notYet);
    const first = soon[0];
    raw.bills = {
      urgency: late ? 1 : first ? clamp01(1 - (daysTo(first) - 1) / 9) : 0,
      impact: clamp01(soon.reduce((s, x) => s + x.amount, 0) / (usualMonth * 0.15)),
      unusual: late ? 1 : 0,
      why: late ? 'A bill is late' : first ? `${first.label} due ${daysTo(first) <= 1 ? 'tomorrow' : `in ${daysTo(first)} days`}` : ''
    };
  }

  // Older imports didn't record the upload day; the last day in the file is the next best thing.
  const imported = state.settings.lastImportAt || (dataAsOf() && toISO(dataAsOf()));
  if (imported) {
    const age = (today() - parseISO(imported)) / DAY_MS;
    const asOf = dataAsOf();
    const everyday = t => isSpend(t) && !t.oneOff && t.amount < BIG_PAYMENT;
    const from = toISO(addDays(asOf, -6));
    const week = sumOf(state.transactions.filter(t => t.date && t.date >= from && t.date <= toISO(asOf) && everyday(t)));
    const usual7 = avg(scope.usual.map(k => sumOf(itemsInPeriod(k).filter(everyday)) / periodDays(k))) * 7;
    const diff = week - usual7;
    raw.week = {
      urgency: clamp01(1 - age / 4),
      impact: clamp01(Math.abs(diff) / (usualMonth * 0.1)),
      unusual: usual7 > 0 ? clamp01(Math.abs(diff) / (usual7 * 0.5)) : 0,
      why: usual7 > 0 && Math.abs(diff) > usual7 * 0.2 ? `Last week was ${wholeMoney(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than usual` : 'Your latest upload'
    };
  }

  // Your plan: monthly targets and if-then rules together. Pressing when something is over or slipping, or a rule is for today.
  const ruleList = typeof rules === 'function' ? rules() : [];
  const statuses = ruleList.map(r => safely('rule status', () => ruleStatus(r), null)).filter(Boolean);
  const todayRule = statuses.some(s => s.today);
  const slipped = statuses.filter(s => s.lastKept === false).length;
  if ((plan && plan.items.length) || ruleList.length) {
    const rows = plan ? plan.items.map(i => planProgress(i, scope.cur)) : [];
    const off = rows.reduce((s, r) => s + Math.max(0, r.spent - r.pace), 0);
    const over = rows.some(r => r.status === 'over');
    const ahead = rows.some(r => r.status === 'ahead');
    const parts = rows.length + statuses.length;
    const todayValue = todayRule ? ruleList.reduce((s, r) => s + (r.monthly || 0), 0) : 0;
    raw.plan = {
      urgency: over ? 1 : todayRule ? 0.8 : ahead ? 0.6 : slipped ? 0.6 : 0.1,
      impact: clamp01(off / (usualMonth * 0.05) + (todayValue + slipped * 20) / (usualMonth * 0.08)),
      unusual: parts ? (rows.filter(r => r.status !== 'ok').length + slipped) / parts : 0,
      why: over ? 'Part of your plan is over' : todayRule ? 'One of your rules is for today' : ahead ? 'Part of your plan is slipping'
        : slipped ? `${plural(slipped, 'rule')} slipped last time` : 'Your plan is on track'
    };
  }

  // Ways to save: worth a look when there's no plan yet, or ideas worth real money.
  const worse = ((lastPatterns && lastPatterns.patterns) || []).filter(p => p.tone === 'worse').length;
  const ideas = safely('suggesting rules', suggestRules, []);
  const ideaValue = ideas.reduce((s, r) => s + r.monthly, 0);
  const hasPlan = (plan && plan.items.length) || ruleList.length;
  raw.whatif = {
    urgency: hasPlan ? 0.1 : 0.5,
    impact: clamp01(worse / 5 + ideaValue / (usualMonth * 0.15)) * (hasPlan ? 0.4 : 1),
    unusual: clamp01(worse / 8),
    why: hasPlan ? 'More ways to save' : ideaValue ? `Ideas worth about ${wholeMoney(ideaValue)} a ${periodWord()}` : 'No plan yet for this month'
  };

  // Your next best step: urgent when there's a gap, new when the step or its progress changed since you last looked.
  const health = typeof healthSectionScore === 'function' ? safely('health score', () => healthSectionScore(scope, usualMonth)) : null;
  if (health) raw.health = health;

  // Options fit when you're planning: a new month, payday, the weekend, and no plan yet. Otherwise one action fits
  // better, and always when money is tight (the action's own urgency is high then).
  const planning = ctx.dayOfPeriod <= 6 || ctx.weekend || (ctx.sincePayday !== null && ctx.sincePayday <= 4);
  if (planning && !hasPlan && raw.whatif) {
    raw.whatif.urgency = Math.max(raw.whatif.urgency, 0.65);
    raw.whatif.why = ctx.dayOfPeriod <= 6 ? `Plan ${periodName(scope.cur)}: pick what to try` : ctx.weekend ? 'A good moment to plan' : 'Payday: pick what to try';
  }

  const feedAt = m.order.indexOf('patterns-section');
  const scores = {};
  for (const [id, r] of Object.entries(raw)) {
    // How much urgency, money and unusualness count is learned from what you use; it starts at 45/35/20.
    const base = typeof weightedBase === 'function' ? weightedBase(r) : 0.45 * r.urgency + 0.35 * r.impact + 0.2 * r.unusual;
    // The moment knows what this time of the month is about; it puts some sections first.
    const momentWants = m.order.indexOf(id) > 0 && m.order.indexOf(id) < feedAt ? 1.2 : 0.85;
    // The app's starting assumption about this time of day, replaced by your own habits as they show.
    const prior = CONTEXT_BOOSTS.reduce((f, [when, boost]) => (when(ctx) && boost[id] ? f * boost[id] : f), 1);
    const time = typeof timeLift === 'function' ? timeLift(id, prior) : prior;
    // Habits shape the order, but never hide something urgent like a bill due tomorrow.
    const learned = typeof sectionLift === 'function' ? sectionLift(id) : 1;
    const lift = r.urgency >= 0.9 ? Math.max(1, learned) : learned;
    scores[id] = { ...r, base, momentWants, time, lift, score: base * momentWants * time * lift };
  }
  // Planning without a plan: the options go first, unless the action is about money running out.
  if (planning && !hasPlan && scores.whatif && scores.health && scores.health.urgency < 0.7) {
    scores.whatif.score = Math.max(scores.whatif.score, scores.health.score + 0.01);
  }
  return { ctx, scores };
}

// Patterns about right now move up: Friday spending on a Friday, late evenings in the evening, payday in payday week.
const TIME_WORDS = {
  morning: [/morning|breakfast|coffee/, 'This morning'],
  day: [/lunch|midday|afternoon/, 'Around now'],
  evening: [/evening|after work|dinner/, 'This evening'],
  night: [/night|late evening/, 'Tonight']
};
const TIMELY_LIFT = 4;

function timelyPatterns(patterns, ctx) {
  const reason = p => {
    const text = `${p.title} ${p.label || ''}`.toLowerCase();
    if (text.includes(ctx.weekday)) return `It's ${ctx.weekday.charAt(0).toUpperCase()}${ctx.weekday.slice(1)}`;
    if (ctx.weekend ? /weekend/.test(text) : /weekdays/.test(text)) return ctx.weekend ? "It's the weekend" : 'A weekday';
    const [rx, label] = TIME_WORDS[ctx.part];
    if (rx.test(text)) return label;
    if (ctx.sincePayday !== null && ctx.sincePayday <= 7 && (p.id === 'payday' || /payday/.test(text))) return 'Payday week';
    if (ctx.leftInPeriod <= 5 && /end of the month|month end/.test(text)) return 'End of the month';
    return '';
  };
  const list = patterns.slice();
  const firstFree = list.filter(p => p.tone === 'check').length;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.tone === 'check' || p.tone === 'same') continue;
    const why = reason(p);
    if (!why) continue;
    if (!p.why) p.why = why;
    const to = Math.max(firstFree, i - TIMELY_LIFT);
    if (to < i) { list.splice(i, 1); list.splice(to, 0, p); }
  }
  return list;
}

// A pattern title inside a sentence: lower-case the first letter, unless it starts with a merchant's name.
const inSentence = p => (p.label && p.title.startsWith(p.label) ? p.title : p.title.charAt(0).toLowerCase() + p.title.slice(1));

// Everyday spending (no bills, no big one-offs) against what a usual period allows, minus what your plan saves.
function everydayBudget(scope, regular) {
  const cur = scope.cur;
  const everyday = t => isSpend(t) && !t.oneOff && t.amount < BIG_PAYMENT && !regular.has(txKey(t));
  const usual = avg(scope.usual.map(k => sumOf(itemsInPeriod(k).filter(everyday))));
  const plan = state.settings.plan;
  const planSaving = plan ? plan.items.reduce((s, i) => s + (i.amount || 0), 0) : 0;
  const budget = Math.max(usual * 0.5, usual - planSaving);
  const spent = sumOf(itemsInPeriod(cur).filter(everyday));
  const days = periodDays(cur);
  const elapsed = elapsedDays(cur);
  const bills = findRecurring().filter(r => r.kind === 'bill' && !itemsInPeriod(cur).some(t => r.keys.includes(txKey(t))));
  // Which merchant is furthest ahead of where it usually is by this day.
  const share = elapsed / days;
  const driver = groupOutflow(itemsInPeriod(cur).filter(everyday))
    .map(g => ({ g, extra: g.total - avg(scope.usual.map(k => sumOf(itemsInPeriod(k).filter(t => txKey(t) === g.key && everyday(t))))) * share }))
    .sort((a, b) => b.extra - a.extra)[0];
  // How far apart your usual months already are by this day: being ahead by less than that is normal for you.
  const byNow = cumulativeAt(scope.usual, Math.max(1, elapsed), everyday);
  // Ahead or behind: against where your usual months really stood by this day (not a straight line, so a heavy
  // start of the month isn't "ahead"), lowered in proportion when a plan sets money aside.
  const usualByNow = byNow.length ? avg(byNow) * (usual > 0 ? budget / usual : 1) : budget * share;
  // The calendar decides the moment, not where your file stops. Days your file doesn't cover yet count as probably
  // spent (from the daily model), not as days without spending.
  const dayNow = Math.max(1, Math.min(days, Math.round((today() - periodStart(cur)) / DAY_MS) + 1));
  const leftNow = Math.max(0, days - dayNow + 1);
  const unseen = typeof unseenSpend === 'function' ? (safely('days not uploaded', () => unseenSpend(periodStart(cur)), null) || { y: 0 }).y : 0;
  return {
    usual, budget, spent, days, elapsed, dayNow, left: leftNow, unseen,
    perDay: leftNow ? (budget - spent - unseen) / leftNow : 0,
    pace: spent - usualByNow,
    normalSwing: Math.max(20, swing(byNow, avg(byNow))),
    driver: driver && driver.extra >= 20 ? driver : null,
    billsLeft: bills.reduce((s, r) => s + r.amount * r.perPeriod, 0),
    billNames: bills.slice(0, 2).map(r => r.label)
  };
}

// When the salary last arrived, from your regular income.
function lastPayday() {
  const salary = findRecurring().filter(r => r.kind === 'income' && r.perPeriod === 1).sort((a, b) => b.amount - a.amount)[0];
  if (!salary) return null;
  const paid = state.transactions.filter(t => t.cat === 'income' && salary.keys.includes(txKey(t)) && Math.abs(t.amount) >= salary.amount * 0.5)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  return paid ? { date: parseISO(paid.date), amount: Math.abs(paid.amount) } : null;
}

// A saving step you can reach: the first round share of income above what you usually save, below your goal.
function savingStep(scope) {
  const income = avg(scope.usual.map(receivedAt));
  const base = avg(scope.usual.map(savedAt));
  const goal = savingsGoal();
  const step = [0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5].map(f => f * income).find(v => v > base && v < goal) || goal;
  return Math.ceil(step / 10) * 10;
}

// Brings a section into the feed if it isn't there yet, then goes to it.
function scrollToSection(id) {
  const node = $(id);
  if (!node || node.hidden) return;
  if (node.parentElement !== $('pattern-feed')) openSectionCard(id, false);
  node.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Picks the moment. Earlier checks win: missing data and payday matter more than how the month is going.
function pickMoment(scope, patterns) {
  const regular = regularKeys();
  const b = everydayBudget(scope, regular);
  const asOf = dataAsOf() || today();
  const now = today();
  const cur = scope.cur;
  const curName = periodName(cur);
  const worse = patterns.filter(p => p.tone === 'worse' && p.match);
  const better = patterns.filter(p => p.tone === 'better' && p.match);
  const perDay = { value: wholeMoney(Math.max(0, b.perDay)), label: `a day for everyday spending, ${plural(b.left, 'day')} left` };
  const openPattern = p => () => openPatternSheet(p);
  const fc = forecastPeriod(scope);
  const fcLine = fc && b.left > 0
    ? ` At your usual rhythm ${curName} ends around ${wholeMoney(fc.total)}, ${Math.abs(fc.diff) <= fc.range ? 'close to' : fc.diff > 0 ? `${wholeMoney(fc.diff)} more than` : `${wholeMoney(-fc.diff)} less than`} a usual ${periodWord()}.`
    : '';

  const staleDays = Math.round((now - asOf) / DAY_MS);
  if (staleDays > personal.staleDays) return {
    id: 'stale', eyebrow: 'Catch up',
    title: `Your bank file ends ${shortDate(asOf)}`,
    text: `${plural(staleDays, 'day')} of spending is missing, so everything below is out of date. Upload this week's CSV and I'll catch up.`,
    actions: [['Upload CSV', () => pickAndImport()]],
    order: ['now', 'hero', 'week', 'plan', 'patterns-section', 'whatif'], show: 3, boost: []
  };

  const payday = lastPayday();
  if (payday && (now - payday.date) / DAY_MS <= PAYDAY_WINDOW && findPeriodIndex(payday.date) >= cur - 1) {
    const step = savingStep(scope);
    const saved = savedAt(cur);
    const done = saved >= step * 0.9;
    const paydayPattern = patterns.find(p => p.id === 'payday');
    return {
      id: 'payday', eyebrow: `Payday · ${shortDate(payday.date)}`,
      big: done ? { value: wholeMoney(saved), label: `already moved to savings this ${periodWord()}` } : { value: wholeMoney(step), label: 'to move to savings now' },
      title: done ? 'Savings done. Now the risky week.' : `${wholeMoney(payday.amount)} arrived. Pay yourself first.`,
      text: done
        ? `${paydayPattern && paydayPattern.tone === 'worse' ? `The week after payday usually costs you about ${wholeMoney((paydayPattern.data.first - paydayPattern.data.rest) * PAYDAY_WEEK)} more than other weeks. ` : ''}About ${wholeMoney(Math.max(0, b.perDay))} a day keeps everyday spending at your usual level.`
        : `Moving it the day the money arrives is the easiest way to keep it. It's a step towards your ${wholeMoney(savingsGoal())} goal you can actually keep.`,
      actions: [
        ...(paydayPattern ? [['Why this week matters', openPattern(paydayPattern)]] : []),
        [state.settings.plan ? 'See your plan' : 'Make a plan for this month', () => scrollToSection(state.settings.plan ? 'plan' : 'whatif')]
      ],
      order: ['now', 'health', 'plan', 'whatif', 'hero', 'week', 'patterns-section'], show: 3, boost: ['payday', 'windfall', 'subs', 'trend:saved']
    };
  }

  if (b.dayNow <= MONTH_START_DAYS && scope.focus < cur) {
    const plan = state.settings.plan;
    const kept = plan ? plan.items.filter(i => planProgress(i, scope.focus).status !== 'over').length : null;
    const lastName = periodName(scope.focus);
    return {
      id: 'start', eyebrow: `New ${periodWord()} · ${lastName} in short`,
      title: worse[0] ? worse[0].title : `${lastName} went as usual`,
      text: [
        worse[0] ? `${worse[0].delta} against a usual ${periodWord()}.` : '',
        better[0] ? `Went well: ${inSentence(better[0])} (${better[0].delta}).` : '',
        plan ? `Your plan: kept ${kept} of ${plan.items.length}.` : `Pick one or two changes for ${curName} below.`
      ].filter(Boolean).join(' '),
      actions: [
        ...(worse[0] ? [['See what happened', openPattern(worse[0])]] : []),
        [plan ? 'Adjust your plan' : `Plan ${curName}`, () => scrollToSection('whatif')]
      ],
      order: ['now', 'health', 'patterns-section', 'whatif', 'plan', 'hero', 'week'], show: 5, boost: []
    };
  }

  // Pace is judged on the days your file covers, so it needs a week of them, not just a week of calendar.
  if (b.dayNow >= 7 && b.elapsed >= 7 && b.left > 0 && b.pace > b.normalSwing) {
    const d = b.driver;
    const over = b.spent - b.budget;
    return {
      id: 'hot', eyebrow: `Running hot · ${curName}`,
      big: over < 0 ? { value: wholeMoney(b.perDay), label: `a day gets you back to usual, ${plural(b.left, 'day')} left` } : { value: wholeMoney(over), label: `over a usual ${periodWord()} already` },
      title: `${wholeMoney(b.pace)} ahead of your usual pace`,
      text: `${d ? `Mostly ${d.g.label}: ${wholeMoney(d.g.total)} so far, about ${wholeMoney(d.extra)} more than usual by now. ` : ''}${over < 0 ? `Keeping to about ${wholeMoney(b.perDay)} a day for the rest of ${curName} brings it back.` : 'Every day without spending from now on helps.'} Your ${periodWord()}s usually differ by about ${wholeMoney(b.normalSwing)} at this point, so this is more than your normal ups and downs.`,
      actions: [
        ...(d ? [[`See ${d.g.label}`, () => openSheet(merchantSheet(d.g.key, d.g.label, cur))]] : []),
        ['What to do', () => scrollToSection('health')]
      ],
      order: ['now', 'patterns-section', 'hero', 'plan', 'whatif', 'week'], show: 4, boost: worse.slice(0, 3).map(p => p.id), filter: 'worse'
    };
  }

  // Not over yet, but what's still to come (payday week, bills) takes the month over your usual.
  if (fc && b.dayNow >= 5 && b.left > MONTH_END_DAYS && fc.diff > Math.max(fc.range, 50)) {
    const reasons = [
      fc.paydayExtra ? `the week after payday (about ${wholeMoney(fc.paydayExtra)} extra)` : '',
      fc.upcoming.length ? `${fc.upcoming.slice(0, 2).map(x => x.label).join(' and ')} still to come (${wholeMoney(fc.billsLeft)})` : ''
    ].filter(Boolean);
    return {
      id: 'ahead', eyebrow: `Looking ahead · ${curName}`,
      big: { value: wholeMoney(fc.total), label: `expected by the end of ${curName}, usual ${wholeMoney(fc.usualTotal)}` },
      title: `Heading for ${wholeMoney(fc.diff)} more than usual`,
      text: `${reasons.length ? `What's still ahead: ${reasons.join(', and ')}. ` : ''}Keeping everyday spending to about ${wholeMoney(Math.max(0, b.perDay))} a day closes most of the gap.`,
      actions: [['What to do', () => scrollToSection('health')]],
      order: ['now', 'hero', 'whatif', 'plan', 'patterns-section', 'week'], show: 4, boost: worse.slice(0, 2).map(p => p.id)
    };
  }

  if (b.left <= MONTH_END_DAYS && b.left > 0) return {
    id: 'end', eyebrow: `Last ${plural(b.left, 'day')} of ${curName}`,
    big: perDay,
    title: b.perDay > 0 ? 'Finish the month on track' : 'Over a usual month already',
    text: `${b.billsLeft ? `Still to pay: ${b.billNames.join(', ')}${b.billNames.length < 2 ? '' : ' and more'}, about ${wholeMoney(b.billsLeft)}. ` : ''}${state.settings.plan ? 'Your plan is below.' : ''}`.trim() || 'Nothing else is due.',
    actions: state.settings.plan ? [['See your plan', () => scrollToSection('plan')]] : [],
    order: ['now', 'plan', 'hero', 'week', 'patterns-section', 'whatif'], show: 3, boost: []
  };

  return {
    id: 'calm', eyebrow: `On track · ${curName}`,
    big: perDay,
    title: 'Nothing needs you today',
    text: `${b.pace > 10 ? `${wholeMoney(b.pace)} ahead of a usual ${periodWord()}, within your normal ups and downs of about ${wholeMoney(b.normalSwing)}.` : `Spending is in line with a usual ${periodWord()}.`}${fcLine}${better[0] ? ` Going well: ${inSentence(better[0])}.` : ''}`,
    actions: [],
    order: ['now', 'hero', 'plan', 'week', 'patterns-section', 'whatif'], show: 3, boost: better.slice(0, 1).map(p => p.id)
  };
}

function renderNow(scope, patterns) {
  const m = pickMoment(scope, patterns);
  const changed = !homeMoment || homeMoment.id !== m.id;
  homeMoment = m;
  const card = $('now');
  card.className = `now now-${m.id}`;
  card.hidden = false;
  $('now-eyebrow').textContent = m.eyebrow;
  $('now-big').hidden = !m.big;
  if (m.big) $('now-big').innerHTML = `<b>${escapeHtml(m.big.value)}</b><span>${escapeHtml(m.big.label)}</span>`;
  $('now-title').textContent = m.title;
  $('now-text').textContent = m.text;
  $('now-actions').replaceChildren(...m.actions.map(([label, run], i) => {
    const b = htmlEl('button', `btn ${i === 0 ? 'btn-primary' : 'btn-secondary'} btn-sm`, escapeHtml(label));
    b.type = 'button';
    b.addEventListener('click', run);
    return b;
  }));
  // Only when the moment changes, so your own choice of filter isn't overridden on every render.
  if (changed && m.filter) feedView.filter = m.filter;
  // The home is one feed. Your month, bills, week, plan and what-if wait out of sight until the feed has a reason to show them.
  lastSectionScores = safely('section scores', () => sectionScores(m, scope), { scores: {} });
  $('app').append($('now'), $('patterns-section'));
  parkSections();
  return m;
}

// Patterns the moment cares about come first.
function boostPatterns(patterns, moment) {
  const rank = p => (moment.boost.includes(p.id) ? 0 : 1);
  return patterns.map((p, i) => [p, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(x => x[0]);
}

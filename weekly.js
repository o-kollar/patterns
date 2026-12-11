/* The weekly check-in: about a minute, once a week. It is put together from what is waiting for you right now
   (your week, a question, how your rules went, one focus for next week), and it learns:
   when it's due follows the day and time you actually do your check-ins, and steps you keep skipping
   are dropped until there's more reason to show them. */

const WEEKLY_EVERY_DAYS = 6;
const weeklyState = { steps: [], index: 0 };
const checkins = () => state.settings.checkins || (state.settings.checkins = []);

// The day and hour you tend to check in, from your past check-ins; Sunday evening until there's a habit.
function checkinHabit() {
  const past = checkins().slice(-8).map(s => new Date(s));
  if (past.length < 2) return { weekday: 6, hour: 19, learned: false };
  const days = Array(7).fill(0);
  for (const d of past) days[wdOf(d)]++;
  return { weekday: days.indexOf(Math.max(...days)), hour: Math.round(median(past.map(d => d.getHours()))), learned: true };
}

function nextCheckin() {
  const last = checkins().length ? new Date(checkins()[checkins().length - 1]) : null;
  const habit = checkinHabit();
  let d = last ? addDays(new Date(last.getFullYear(), last.getMonth(), last.getDate()), WEEKLY_EVERY_DAYS) : today();
  while (wdOf(d) !== habit.weekday) d = addDays(d, 1);
  if (!last && d > addDays(today(), 3)) d = today();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), habit.hour);
}
const checkinDue = () => state.transactions.length > 0 && new Date() >= nextCheckin();

// Steps you skipped at least 3 of the last 4 times are left out; one with something new comes back.
function stepWanted(id, urgent) {
  const r = (taste().checkinSteps || {})[id];
  return urgent || !r || r.shown < 4 || r.done / r.shown > 0.25;
}
function noteStep(id, done) {
  const t = taste();
  t.checkinSteps = t.checkinSteps || {};
  const r = t.checkinSteps[id] || (t.checkinSteps[id] = { shown: 0, done: 0 });
  r.shown++;
  if (done) r.done++;
  saveTasteSoon();
}

function buildSteps() {
  const scope = lastPatterns.scope;
  const steps = [];
  const asOf = dataAsOf();
  // 1. Your week in three numbers.
  steps.push({ id: 'week', title: 'Your week', render: body => {
    const from = toISO(addDays(asOf, -6));
    const everyday = t => isSpend(t) && !t.oneOff && t.amount < BIG_PAYMENT;
    const week = state.transactions.filter(t => t.date && eventDate(t) >= from && everyday(t));
    const total = sumOf(week);
    const usual = avg(scope.usual.map(k => sumOf(itemsInPeriod(k).filter(everyday)) / periodDays(k))) * 7;
    const top = groupOutflow(week).slice(0, 3);
    const safe = safely('safe to spend', () => safeToSpend(scope));
    body.innerHTML = `<div class="weekly-big"><b>${wholeMoney(total)}</b><span>everyday spending, ${usual ? `${wholeMoney(Math.abs(total - usual))} ${total > usual ? 'more' : 'less'} than a usual week` : 'last 7 days'}</span></div>`
      + `<ul class="weekly-top">${top.map(g => `<li><span>${escapeHtml(g.label)}</span><b>${wholeMoney(g.total)}</b></li>`).join('')}</ul>`
      + (safe ? `<p class="weekly-note">Safe to spend today: <b>${wholeMoney(safe.today)}</b>, ${wholeMoney(Math.max(0, safe.left))} left until payday.</p>` : '');
    return true;
  } });
  // 3. One question, answered right here.
  const question = lastPatterns.patterns.find(p => p.tone === 'check' && p.actions.length);
  if (question && stepWanted('question', false)) steps.push({ id: 'question', title: 'One question', render: body => {
    body.innerHTML = `<p class="weekly-q">${escapeHtml(question.title)}</p><p class="weekly-note">${escapeHtml(question.text)}</p>`;
    const row = htmlEl('div', 'weekly-choices');
    question.actions.forEach(a => {
      const b = htmlEl('button', 'btn btn-secondary btn-sm', escapeHtml(a.label));
      b.type = 'button';
      b.addEventListener('click', () => {
        if (typeof recordAnswer === 'function') recordAnswer(question.id, a.label);
        a.run();
        weeklyState.steps[weeklyState.index].done = true;
        nextWeeklyStep();
      });
      row.append(b);
    });
    body.append(row);
    return false;
  } });
  // 4. How your rules went.
  if (rules().length) steps.push({ id: 'rules', title: 'Your rules this week', render: body => {
    body.innerHTML = `<ul class="weekly-rules">${rules().map(r => {
      const s = ruleStatus(r);
      const mark = s.lastKept === null ? '·' : s.lastKept ? '✓' : '✗';
      return `<li class="${s.lastKept === false ? 'miss' : s.lastKept ? 'ok' : ''}"><i>${mark}</i><span>${escapeHtml(RULE_KINDS[r.kind].short(r))}<small>${s.done ? `kept ${s.kept} of ${s.done}` : 'not judged yet'}</small></span></li>`;
    }).join('')}</ul>`;
    return true;
  } });
  // 5. One focus for next week, from the rules your data suggests.
  const ideas = safely('suggesting rules', suggestRules, []);
  if (ideas.length && stepWanted('focus', !rules().length)) steps.push({ id: 'focus', title: 'One focus for next week', render: body => {
    body.innerHTML = '<p class="weekly-note">Pick one. A single rule you keep beats three you forget.</p>';
    for (const r of ideas) {
      const b = htmlEl('button', 'weekly-idea', `<strong>${escapeHtml(RULE_KINDS[r.kind].title(r))}</strong><small>about ${wholeMoney(r.monthly)} a ${periodWord()}</small>`);
      b.type = 'button';
      b.addEventListener('click', () => { addRule(r); weeklyState.steps[weeklyState.index].done = true; nextWeeklyStep(); });
      body.append(b);
    }
    return false;
  } });
  return steps;
}

function openWeekly() {
  if (!state.transactions.length) return;
  weeklyState.steps = buildSteps();
  weeklyState.index = 0;
  $('weekly').showModal();
  showWeeklyStep();
}

function showWeeklyStep() {
  const { steps, index } = weeklyState;
  const step = steps[index];
  $('weekly-progress').textContent = `Weekly check-in · ${index + 1} of ${steps.length}`;
  $('weekly-bar-fill').style.width = (index / steps.length * 100) + '%';
  $('weekly-title').textContent = step.title;
  const body = $('weekly-body');
  body.replaceChildren();
  const simple = safely('check-in step', () => step.render(body), true);
  step.done = step.done || false;
  $('weekly-next').textContent = index === steps.length - 1 ? 'Done' : 'Next';
  $('weekly-skip').hidden = simple;
  step.simple = simple;
}

function nextWeeklyStep(skipped) {
  const step = weeklyState.steps[weeklyState.index];
  if (step) noteStep(step.id, !skipped && (step.done || step.simple));
  weeklyState.index++;
  if (weeklyState.index < weeklyState.steps.length) showWeeklyStep();
  else finishWeekly();
}

function finishWeekly() {
  checkins().push(new Date().toISOString());
  if (checkins().length > 20) checkins().splice(0, checkins().length - 20);
  save();
  $('weekly').close();
  render();
  const next = nextCheckin();
  showToast(`Check-in done. Next one ${next.toLocaleDateString(undefined, { weekday: 'long' })}${checkinHabit().learned ? ', your usual day' : ''}.`);
}

$('weekly-next').addEventListener('click', () => nextWeeklyStep(false));
$('weekly-skip').addEventListener('click', () => nextWeeklyStep(true));
$('weekly-close').addEventListener('click', () => $('weekly').close());
$('weekly-open').addEventListener('click', openWeekly);

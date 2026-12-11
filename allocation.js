/* Goals: how much you want to save each month, and where you'd like to spend less. One slider each, every change
   saved as you make it. The suggestions come from your own months: what you save now plus the part of
   "Ways to save more" you'd likely keep, and for spending, a fifth less than you usually spend there. */

const GOAL_SKIP_GROUPS = ['other', 'transfers', 'home'];

const roundTo = (v, step) => Math.max(0, Math.round(v / step) * step);
const euroStep = max => (max > 3000 ? 50 : max > 600 ? 10 : 5);

// The income the goals are measured against: what you entered, otherwise your average from the bank file.
function goalIncome() {
  const entered = state.settings.expectedIncome > 0 ? state.settings.expectedIncome : 0;
  if (entered) return entered;
  const info = periodIncomeAt(findPeriodIndex(today()));
  return info.average || info.amount || 0;
}

// The savings goal in money. Older versions stored it as a share of income, which still works as a starting point.
function savingsGoal() {
  const s = state.settings;
  if (Number.isFinite(s.savingsGoal)) return s.savingsGoal;
  return goalIncome() * ((s.split && s.split.savings) || 0) / 100;
}
const savingsGoalShare = () => { const income = goalIncome(); return income > 0 ? Math.round(savingsGoal() / income * 100) : 0; };

// What you save now (recent months count more) and a step you'd likely keep.
function savingsNowAndStep() {
  const scope = patternScope();
  const months = whatIfMonths(scope);
  if (!months.length) return null;
  const now = months.reduce((s, { k, w }) => s + w * Math.max(0, savedAt(k)), 0);
  const changes = safely('ways to save', () => whatIfModel(scope, lastPatterns ? lastPatterns.patterns : []), []);
  const likely = changes.reduce((s, c) => s + c.amount * c.p, 0);
  const step = roundTo(now + Math.max(likely, goalIncome() * 0.02), 10);
  return { now, step, likely };
}

/* ---------- Spend less on ---------- */

function goalCategories() {
  return [
    ...SPEND_GROUPS.filter(g => !GOAL_SKIP_GROUPS.includes(g.id)).map(g => ({ scope: 'group:' + g.id, name: g.label })),
    { scope: 'bucket:wants', name: 'All wants' },
    { scope: 'all', name: 'All spending' }
  ];
}

// What you usually spend on something in a period.
const usualFor = scope => { const usual = patternScope().usual; return usual.length ? avg(usual.map(k => limitSpentAt({ scope }, k))) : 0; };

// Places you spend the most at, for a goal about one place.
function goalPlaces() {
  const usual = patternScope().usual;
  const items = usual.flatMap(itemsInPeriod).filter(t => isSpend(t) && !t.oneOff && t.key);
  return groupOutflow(items).filter(g => g.total > 0).sort((a, b) => b.total - a.total).slice(0, 40)
    .map(g => ({ scope: 'key:' + g.key, name: g.label, usual: g.total / Math.max(1, usual.length) }));
}

function addGoal(scope, name) {
  if (state.limits.some(l => l.scope === scope)) return;
  const usual = usualFor(scope);
  const step = euroStep(usual * 1.5);
  const amount = usual > 0 ? roundTo(usual * 0.8, step) || step : 50;
  state.limits.push({ id: makeId(), name, scope, amount });
  save();
  render();
  const row = document.querySelector(`#goal-limits [data-scope="${CSS.escape(scope)}"] .amber-capsule-slider`);
  if (row) { row.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); row.focus({ preventScroll: true }); }
}

function removeGoal(limit) {
  state.limits = state.limits.filter(l => l.id !== limit.id);
  save();
  render();
  showToast(`${limit.name} removed from your goals.`);
}

// The capsule slider markup, for sliders made on the fly.
function capsuleMarkup(id, label) {
  const wrap = el('div', 'amber-capsule-slider');
  wrap.id = id;
  wrap.setAttribute('aria-label', label);
  wrap.innerHTML = '<div class="amber-capsule-fill"></div><div class="amber-capsule-layer"><div class="amber-capsule-icon-box"></div><span class="amber-capsule-readout"></span></div>';
  return wrap;
}

function goalLimitRow(limit) {
  const usual = usualFor(limit.scope);
  const top = Math.max(usual * 1.5, limit.amount * 1.2, 20);
  const step = euroStep(top);
  const li = el('li', 'goal-limit');
  li.dataset.scope = limit.scope;
  const head = el('div', 'goal-limit-head');
  const remove = el('button', 'goal-remove', '×');
  remove.type = 'button';
  remove.setAttribute('aria-label', `Remove ${limit.name}`);
  remove.addEventListener('click', () => removeGoal(limit));
  head.append(el('strong', '', limit.name), remove);
  const slider = capsuleMarkup('goal-limit-' + limit.id, `At most per ${periodWord()} on ${limit.name}`);
  const note = el('p', 'goal-limit-note');
  const describe = amount => {
    const { spent } = limitProgress({ ...limit, amount });
    const less = usual - amount;
    note.textContent = `Usually ${wholeMoney(usual)}${less >= 1 ? ` · ${wholeMoney(less)} less` : less <= -1 ? ` · ${wholeMoney(-less)} more than usual` : ''} · ${wholeMoney(spent)} so far this ${periodWord()}`;
    note.classList.toggle('over', spent > amount);
  };
  createCapsuleSlider(slider, {
    min: 0, max: roundTo(top, step) || step, step, value: limit.amount, format: v => `${wholeMoney(v)} a ${periodWord()}`,
    onChange: v => { limit.amount = v; describe(v); },
    onEnd: () => { save(); render(); }
  });
  describe(limit.amount);
  li.append(head, slider, note);
  return li;
}

/* ---------- Searchable picker (design system combobox) ---------- */

const goalPick = { open: false, active: -1, options: [], visible: [] };

function goalPickOptions() {
  const taken = new Set(state.limits.map(l => l.scope));
  const per = `a ${periodWord()}`;
  const categories = goalCategories().filter(c => !taken.has(c.scope)).map(c => {
    const usual = usualFor(c.scope);
    return { ...c, meta: `Category · ${usual >= 1 ? `usually ${wholeMoney(usual)} ${per}` : 'nothing yet'}` };
  });
  const places = goalPlaces().filter(p => !taken.has(p.scope)).map(p => ({ ...p, meta: `Place · usually ${wholeMoney(p.usual)} ${per}` }));
  return [...categories, ...places];
}

function renderGoalPicker() {
  const input = $('goal-pick-input');
  const list = $('goal-pick-list');
  const query = input.value.trim().toLocaleLowerCase();
  const visible = goalPick.options.filter(o => o.name.toLocaleLowerCase().includes(query));
  goalPick.visible = visible;
  if (goalPick.active >= visible.length) goalPick.active = -1;
  list.replaceChildren(...visible.map((o, i) => {
    const option = el('div', 'amber-combo-option' + (i === goalPick.active ? ' is-active' : ''));
    option.id = 'goal-pick-opt-' + i;
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', 'false');
    const copy = el('span', 'amber-combo-option-copy');
    copy.append(el('strong', '', o.name), el('small', '', o.meta));
    option.append(copy);
    option.addEventListener('mousedown', event => event.preventDefault());
    option.addEventListener('click', () => pickGoal(o));
    return option;
  }));
  const show = goalPick.open && visible.length > 0;
  list.hidden = !show;
  $('goal-pick-empty').hidden = !(goalPick.open && !visible.length);
  $('goal-pick-clear').hidden = !input.value;
  input.setAttribute('aria-expanded', String(show));
  if (show && goalPick.active >= 0) input.setAttribute('aria-activedescendant', 'goal-pick-opt-' + goalPick.active);
  else input.removeAttribute('aria-activedescendant');
}

function openGoalPicker() {
  const opening = !goalPick.open;
  if (opening) goalPick.options = goalPickOptions();
  goalPick.open = true;
  renderGoalPicker();
  if (opening) revealGoalPicker();
}

// Keep the open list on screen, above a phone's keyboard too.
function revealGoalPicker() {
  const list = $('goal-pick-list');
  if (list.hidden) return;
  const view = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  if (list.getBoundingClientRect().bottom > view - 8) $('goal-pick').scrollIntoView({ block: 'start', behavior: 'smooth' });
}

function closeGoalPicker() {
  goalPick.open = false;
  goalPick.active = -1;
  renderGoalPicker();
}

function pickGoal(option) {
  $('goal-pick-input').value = '';
  goalPick.open = false;
  goalPick.active = -1;
  addGoal(option.scope, option.name);
}

function moveGoalPick(index) {
  const count = goalPick.visible.length;
  if (!count) return;
  goalPick.active = (index + count) % count;
  renderGoalPicker();
  const active = $('goal-pick-opt-' + goalPick.active);
  if (active) active.scrollIntoView({ block: 'nearest' });
}

/* ---------- The panel ---------- */

// Made on first draw: the money format it shows comes from a script loaded after this one.
let saveSlider = null;
const makeSaveSlider = () => createCapsuleSlider($('goal-save'), {
  min: 0, max: 1000, step: 10, format: v => `${wholeMoney(v)} a ${periodWord()}`,
  onChange: v => { state.settings.savingsGoal = v; describeSavings(); },
  onEnd: () => { save(); render(); }
});

function describeSavings() {
  const income = goalIncome();
  const goal = savingsGoal();
  const info = safely('savings now', savingsNowAndStep, null);
  $('goal-save-share').textContent = income > 0 ? `${savingsGoalShare()}% of income` : '';
  $('goal-save-note').textContent = info
    ? `You save about ${wholeMoney(info.now)} a ${periodWord()} now. A realistic next step: ${wholeMoney(info.step)}.${goal > Math.max(info.step * 2, info.now * 3) ? ` ${wholeMoney(goal)} is ${Math.round(goal / Math.max(1, info.now))} times what you save now, so most months will miss it.` : ''}`
    : 'Once a full month is in, you\'ll see what you save now and a realistic step.';
  const use = $('goal-save-use');
  use.hidden = !info || Math.abs(goal - info.step) < 5;
  if (info) {
    use.textContent = `Use ${wholeMoney(info.step)}`;
    use.onclick = () => { state.settings.savingsGoal = info.step; save(); render(); };
  }
}

const pickInput = $('goal-pick-input');
pickInput.addEventListener('focus', openGoalPicker);
pickInput.addEventListener('click', openGoalPicker);
pickInput.addEventListener('input', () => { goalPick.active = -1; openGoalPicker(); });
pickInput.addEventListener('keydown', event => {
  const count = goalPick.open ? goalPick.visible.length : 0;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (!goalPick.open) openGoalPicker();
    const i = goalPick.active;
    moveGoalPick(event.key === 'ArrowDown' ? (i < 0 ? 0 : i + 1) : (i < 0 ? -1 : i - 1));
  } else if ((event.key === 'Home' || event.key === 'End') && count) {
    event.preventDefault();
    moveGoalPick(event.key === 'Home' ? 0 : count - 1);
  } else if (event.key === 'Enter' && count) {
    event.preventDefault();
    pickGoal(goalPick.visible[Math.max(0, goalPick.active)]);
  } else if (event.key === 'Escape' && goalPick.open) {
    event.preventDefault();
    closeGoalPicker();
  }
});
$('goal-pick-clear').addEventListener('click', () => { pickInput.value = ''; pickInput.focus(); openGoalPicker(); });
$('goal-pick').addEventListener('focusout', event => { if (!$('goal-pick').contains(event.relatedTarget)) closeGoalPicker(); });
if (window.visualViewport) window.visualViewport.addEventListener('resize', () => { if (goalPick.open) revealGoalPicker(); });

let incomeTimer = 0;
$('alloc-income').addEventListener('input', event => {
  const typed = event.target.value.trim();
  const value = parseFloat(typed);
  if (typed !== '' && !(value >= 0)) return;
  state.settings.expectedIncome = value > 0 ? Math.round(value * 100) / 100 : null;
  clearTimeout(incomeTimer);
  incomeTimer = setTimeout(() => { save(); render(); }, 500);
});

function renderGoalsPanel() {
  const income = goalIncome();
  const goal = savingsGoal();
  const info = safely('savings now', savingsNowAndStep, null);
  const top = Math.max(income * 0.6, goal * 1.2, info ? info.step * 2 : 0, 100);
  const step = euroStep(top);
  if (!saveSlider) saveSlider = makeSaveSlider();
  saveSlider.configure({ max: roundTo(top, step), step });
  saveSlider.setValue(goal, false);
  describeSavings();

  $('goal-limits').replaceChildren(...state.limits.map(goalLimitRow));
  $('goal-limits-empty').hidden = state.limits.length > 0;
  if (goalPick.open) { goalPick.options = goalPickOptions(); renderGoalPicker(); }

  const perWord = isMonthly() ? 'month' : 'paycheck';
  const average = periodIncomeAt(findPeriodIndex(today())).average || 0;
  const entered = state.settings.expectedIncome > 0 ? state.settings.expectedIncome : 0;
  $('alloc-income-label').textContent = `Per ${perWord}`;
  $('alloc-income-currency').textContent = state.settings.currency;
  $('alloc-income').placeholder = average > 0 ? `Automatic · ${wholeMoney(average)}` : 'Automatic';
  if (document.activeElement !== $('alloc-income')) $('alloc-income').value = entered > 0 ? entered : '';
  $('alloc-income-footer').textContent = entered > 0
    ? `Goals use ${wholeMoney(entered)} per ${perWord}. Clear the field to use your average instead.`
    : average > 0
      ? `Left empty, your average of ${wholeMoney(average)} per ${perWord} from the bank file is used.`
      : `No income found in your bank file yet. Enter what you expect to earn per ${perWord}.`;
  $('goal-income-sum').textContent = `Income: ${wholeMoney(income)} a ${perWord}`;
}

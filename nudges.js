/* Reminders, timed by your own habits:
   - payday (when your pay usually lands) to move a saving step first,
   - a bill due tomorrow,
   - a rule's day, an hour before you usually start spending on that weekday,
   - your weekly check-in, at the day and hour you usually do it,
   - an upload, once your file is older than you usually let it get.
   They're shown while the app is open, and by the installed app in the background where the browser allows
   (periodic background sync). Each kind of reminder you keep ignoring is switched off on its own. */

const NUDGE_CACHE = 'money-nudges';
const NUDGE_MIN_SHOWN = 4;
const NUDGE_MIN_CLICK = 0.15;
const PART_HOURS = { morning: 8, day: 12, evening: 19, night: 22 };
const nudgeTimers = [];

const nudgesOn = () => !!state.settings.nudges && 'Notification' in window && Notification.permission === 'granted';

// The hour you usually open the app, from your visits.
function usualHour() {
  const v = taste().visitsAt || {};
  const part = Object.keys(PART_HOURS).sort((a, b) => (v[b] || 0) - (v[a] || 0))[0];
  return (v[part] || 0) ? PART_HOURS[part] : 19;
}

// When on a given weekday you usually make your first payment.
function firstSpendHour(weekday) {
  const byDay = new Map();
  for (const t of state.transactions) {
    if (!t.time || !isSpend(t)) continue;
    const d = parseISO(eventDate(t));
    if (wdOf(d) !== weekday) continue;
    const h = Number(t.time.slice(0, 2)) + Number(t.time.slice(3, 5)) / 60;
    const k = eventDate(t);
    if (!byDay.has(k) || h < byDay.get(k)) byDay.set(k, h);
  }
  return byDay.size >= 3 ? Math.floor(median([...byDay.values()])) : null;
}

const at = (date, hour) => new Date(date.getFullYear(), date.getMonth(), date.getDate(), Math.max(6, Math.min(22, hour)));
const nudgeKindOff = type => {
  const r = ((taste().nudges || {})[type]) || {};
  return (r.shown || 0) >= NUDGE_MIN_SHOWN && (r.clicked || 0) / r.shown < NUDGE_MIN_CLICK;
};

function planNudges() {
  const scope = lastPatterns && lastPatterns.scope;
  if (!scope || !state.transactions.length) return [];
  const out = [];
  const now = new Date();
  const hour = usualHour();
  const up = safely('coming up', upcomingBills);
  if (up && up.payday) {
    const step = safely('saving step', () => savingStep(scope), 0);
    out.push({ type: 'payday', at: at(up.payday, hour), title: 'Payday', body: step ? `Your pay should be in. Moving ${wholeMoney(step)} to savings first is the easiest way to keep it.` : 'Your pay should be in today.' });
  }
  if (up) for (const b of up.items.filter(b => b.kind === 'bill' && !b.overdue)) {
    out.push({ type: 'bill', at: at(addDays(b.due, -1), hour), title: `${b.label} tomorrow`, body: `About ${money(b.amount)} is due tomorrow.` });
  }
  for (const r of rules()) {
    if (RULE_KINDS[r.kind].unit !== 'day') continue;
    const ctx = { pays: salaryDates() };
    for (let i = 0, d = today(); i < 8; i++, d = addDays(d, 1)) {
      if (!RULE_KINDS[r.kind].applies(r, d, ctx)) continue;
      const h = firstSpendHour(wdOf(d));
      out.push({ type: 'rule', at: at(d, h === null ? hour : h - 1), title: RULE_KINDS[r.kind].short(r), body: `Your rule for today: ${RULE_KINDS[r.kind].title(r).toLowerCase()}.` });
      break;
    }
  }
  if (typeof nextCheckin === 'function') out.push({ type: 'checkin', at: nextCheckin(), title: 'Weekly check-in', body: 'About a minute: your week, what\'s new and one focus for the next one.' });
  // Days the slip-risk model expects to run high, an hour before you usually start spending.
  if (typeof riskFor === 'function') for (let i = 0, d = today(); i < 3; i++, d = addDays(d, 1)) {
    const r = safely('slip risk', () => riskFor(d), null);
    if (!r || r.p < 0.55) continue;
    const h = firstSpendHour(wdOf(d));
    out.push({ type: 'risk', at: at(d, h === null ? hour : h - 1), title: `${d.toLocaleDateString(undefined, { weekday: 'long' })} often runs high`, body: `${Math.round(r.p * 100)}% chance it becomes one of your bigger days (over ${wholeMoney(r.line)}). Deciding a number up front helps.` });
  }
  const asOf = dataAsOf();
  // How old you usually let your file get before uploading, learned from your upload gaps.
  const stale = personal.staleDays || 7;
  if (asOf) out.push({ type: 'upload', at: at(addDays(asOf, stale + 1), hour), title: 'Time for this week\'s CSV', body: 'Your bank file is getting old, so the numbers are too.' });
  return out.filter(n => n.at > addDays(now, -1) && !nudgeKindOff(n.type))
    .map(n => ({ ...n, id: `${n.type}|${toISO(n.at)}`, at: n.at.toISOString() }))
    .sort((a, b) => a.at.localeCompare(b.at));
}

async function showNudge(n) {
  const reg = await navigator.serviceWorker.getRegistration();
  if (reg) reg.showNotification(n.title, { body: n.body, tag: n.id, icon: 'icon.svg', badge: 'icon.svg', data: { id: n.id, type: n.type } });
  else new Notification(n.title, { body: n.body, tag: n.id });
}

// Hands the plan to the service worker (through the cache, which it can read) and times the ones due soon.
async function scheduleNudges() {
  nudgeTimers.splice(0).forEach(clearTimeout);
  const button = $('nudges-toggle');
  if (button) button.textContent = nudgesOn() ? 'Turn off' : 'Turn on';
  if (!('caches' in window)) return;
  const plan = nudgesOn() ? planNudges() : [];
  const cache = await caches.open(NUDGE_CACHE);
  const shownRes = await cache.match('shown.json');
  const shown = shownRes ? await shownRes.json() : [];
  countShown(shown);
  await cache.put('plan.json', new Response(JSON.stringify(plan), { headers: { 'Content-Type': 'application/json' } }));
  const now = Date.now();
  for (const n of plan) {
    const wait = new Date(n.at).getTime() - now;
    if (shown.includes(n.id) || wait > 12 * 3600 * 1000) continue;
    nudgeTimers.push(setTimeout(async () => {
      const c = await caches.open(NUDGE_CACHE);
      const r = await c.match('shown.json');
      const list = r ? await r.json() : [];
      if (list.includes(n.id)) return;
      list.push(n.id);
      await c.put('shown.json', new Response(JSON.stringify(list.slice(-100))));
      if (document.visibilityState === 'visible') showToast(`${n.title}: ${n.body}`);
      else showNudge(n);
      countShown(list);
    }, Math.max(0, wait)));
  }
}

// Every reminder shown counts once per kind, so ignored kinds can be switched off.
function countShown(list) {
  const t = taste();
  t.nudges = t.nudges || {};
  t.nudgesCounted = t.nudgesCounted || [];
  for (const id of list) {
    if (t.nudgesCounted.includes(id)) continue;
    const type = id.split('|')[0];
    (t.nudges[type] || (t.nudges[type] = { shown: 0, clicked: 0 })).shown++;
    t.nudgesCounted.push(id);
  }
  t.nudgesCounted = t.nudgesCounted.slice(-200);
  saveTasteSoon();
}

async function toggleNudges() {
  if (!('Notification' in window)) { showToast('This browser can\'t show reminders.'); return; }
  if (state.settings.nudges) { state.settings.nudges = false; save(); scheduleNudges(); showToast('Reminders off.'); return; }
  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission !== 'granted') { showToast('Reminders need permission for notifications.'); return; }
  state.settings.nudges = true;
  save();
  await scheduleNudges();
  // In the background where the installed app is allowed to wake up now and then.
  try {
    const reg = await navigator.serviceWorker.ready;
    if (reg.periodicSync) await reg.periodicSync.register('money-nudges', { minInterval: 6 * 3600 * 1000 });
  } catch (e) { /* not supported or not installed: reminders still show while the app is open */ }
  const next = planNudges()[0];
  showToast(next ? `Reminders on. Next: ${next.title}, ${new Date(next.at).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}.` : 'Reminders on.');
}

// Opened from a reminder: that kind of reminder was useful.
(function noteNudgeClick() {
  const type = new URLSearchParams(location.search).get('nudge');
  if (!type) return;
  const t = taste();
  t.nudges = t.nudges || {};
  (t.nudges[type] || (t.nudges[type] = { shown: 0, clicked: 0 })).clicked++;
  saveTasteSoon();
  if (type === 'checkin') setTimeout(() => safely('check-in', openWeekly), 600);
}());

$('nudges-toggle').addEventListener('click', toggleNudges);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') safely('reminders', scheduleNudges); });

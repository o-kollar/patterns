/* Right now, inside the top card: the app keeps going between uploads.
   Your bank file stops on the day you exported it, but your days don't. From what your history says about this
   weekday and hour, this card tells you what is probably happening now and what usually comes next:
   - the hours your money usually goes on this weekday, and where (learned from card payment times),
   - what today will likely cost, from the daily spending model, and the chance it runs high (slip-risk model),
   - what has probably been spent since your file ends,
   - the rule from your plan that is for today.
   It redraws itself as the day moves on, and the whole feed re-orders when the part of the day changes. */

const LIVE_REFRESH_MS = 5 * 60 * 1000;
const LIVE_PEAK_HOURS = 3;
const LIVE_MIN_TIMED = 0.4;
const LIVE_QUIET = 5;
const partOfDay = h => (h < 5 || h >= 23 ? 'night' : h < 11 ? 'morning' : h < 17 ? 'afternoon' : 'evening');
const hourText = h => `${String(h % 24).padStart(2, '0')}:00`;

// Everyday spending by weekday and hour: what an average Monday at 18:00 costs you, from payments with a time.
function hourProfile() {
  const s = typeof dailySeries === 'function' ? dailySeries() : null;
  if (!s) return null;
  const regular = regularKeys();
  const everyday = t => isSpend(t) && !t.oneOff && t.amount < BIG_PAYMENT && !regular.has(txKey(t));
  const items = state.transactions.filter(everyday);
  const timed = items.filter(t => t.time);
  if (!items.length || timed.length / items.length < LIVE_MIN_TIMED) return null;
  const days = Array(7).fill(0);
  const dayTotal = Array(7).fill(0);
  for (const d of s.days) if (!d.away) { days[wdOf(d.date)]++; dayTotal[wdOf(d.date)] += d.y; }
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
  const byHour = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => []));
  for (const t of timed) {
    const d = parseISO(eventDate(t));
    const w = wdOf(d), h = Number(t.time.slice(0, 2));
    if (!(h >= 0 && h < 24)) continue;
    grid[w][h] += t.amount;
    byHour[w][h].push(t);
  }
  for (let w = 0; w < 7; w++) for (let h = 0; h < 24; h++) grid[w][h] /= Math.max(1, days[w]);
  // Payments without a time still count towards the day; the hours are scaled up to the whole day.
  const share = timed.reduce((a, t) => a + t.amount, 0) / items.reduce((a, t) => a + t.amount, 0);
  return { grid, byHour, days, dayAvg: dayTotal.map((v, w) => v / Math.max(1, days[w])), share };
}

// Everyday spending on the days after your file ends and before today (probably spent, just not uploaded yet),
// and what today will likely cost: from the daily model, or your weekday averages until it has proved itself.
// The top card's daily amount and its facts both use this, so they agree.
function unseenSpend(from, scope) {
  const asOf = dataAsOf();
  if (!asOf) return null;
  scope = scope || patternScope();
  const day = today();
  const predicted = typeof predictDays === 'function' ? safely('daily model', () => predictDays(day), null) : null;
  const regular = regularKeys();
  const rates = weekdayRates(scope, t => isSpend(t) && !t.oneOff && t.amount < BIG_PAYMENT && !regular.has(txKey(t)));
  const guess = d => {
    const p = predicted && predicted.get(toISO(d));
    const r = rates[wdOf(d)] || 0;
    return p || { y: r, low: r * 0.4, high: r * 1.8 };
  };
  const start = from && from > addDays(asOf, 1) ? from : addDays(asOf, 1);
  let y = 0, spread = 0, days = 0;
  for (let d = start; d < day; d = addDays(d, 1)) {
    const g = guess(d);
    y += g.y;
    spread += ((g.high - g.low) / 2) ** 2;
    days++;
  }
  return { y, spread: Math.sqrt(spread), days, today: asOf < day ? guess(day) : null };
}

// The busiest stretch of a few hours still ahead today (or the one you're in).
function peakAhead(row, from) {
  let best = null;
  for (let a = Math.max(0, from - LIVE_PEAK_HOURS + 1); a <= 24 - LIVE_PEAK_HOURS; a++) {
    if (a + LIVE_PEAK_HOURS <= from) continue;
    const v = row.slice(a, a + LIVE_PEAK_HOURS).reduce((s, x) => s + x, 0);
    if (!best || v > best.v) best = { a, b: a + LIVE_PEAK_HOURS, v };
  }
  return best;
}

function liveState(scope) {
  const asOf = dataAsOf();
  if (!asOf || !scope.usual.length) return null;
  const now = new Date();
  const day = today();
  const hour = now.getHours();
  const wd = wdOf(day);
  const weekday = day.toLocaleDateString(undefined, { weekday: 'long' });
  const prof = safely('hour profile', hourProfile);
  const est = unseenSpend(null, scope) || { y: 0, spread: 0, days: 0, today: null };
  const todayGuess = est.today;
  const unseen = est.y, spread = est.spread, unseenDays = est.days;
  const risk = asOf < day && typeof riskFor === 'function' ? safely('slip risk', () => riskFor(day), null) : null;

  // The rest of today, hour by hour, scaled to what the model expects of today.
  let rest = null, peak = null, places = [], row = null;
  if (prof) {
    const usualDay = prof.dayAvg[wd] || 0;
    const factor = todayGuess && usualDay > 0 ? Math.max(0.5, Math.min(2, todayGuess.y / usualDay)) : 1;
    row = prof.grid[wd].map(v => v / prof.share * factor);
    rest = row.slice(hour).reduce((s, v) => s + v, 0);
    peak = peakAhead(row, hour);
    if (peak) {
      const inPeak = [];
      for (let h = peak.a; h < peak.b; h++) inPeak.push(...prof.byHour[wd][h]);
      places = groupOutflow(inPeak).slice(0, 2).map(g => g.label);
    }
  }

  // The rule from your plan that is for today; late-evening and weekly caps count from the afternoon on.
  let rule = null;
  for (const r of typeof rules === 'function' ? rules() : []) {
    const s = safely('rule status', () => ruleStatus(r), null);
    if (!s) continue;
    if (s.today || (r.kind === 'late' && hour >= 15)) { rule = { r, s }; break; }
  }

  return { now, day, hour, wd, weekday, part: partOfDay(hour), asOf, prof, row, rest, peak, places, todayGuess, unseen, spread, unseenDays, risk, rule };
}

/* ---------- Drawing it ---------- */

function renderLive(scope) {
  const card = $('live');
  const L = safely('right now', () => liveState(scope));
  card.hidden = !L || (!L.row && !L.todayGuess && !L.unseenDays);
  if (card.hidden) return;
  const { hour, weekday, part, peak, rest, places, todayGuess, risk, rule } = L;

  // The top card's moment, with the clock: it moves on while you have the app open.
  const clock = `${weekday} ${hourText(hour).slice(0, 2)}:${String(L.now.getMinutes()).padStart(2, '0')}`;
  $('now-eyebrow').textContent = homeMoment ? `${homeMoment.eyebrow} · ${clock}` : clock;

  // The headline follows the clock: your usual peak coming up, you're in it, or a quiet rest of the day.
  let title, text;
  const where = places.length ? `, mostly ${places.join(' and ')}` : '';
  if (peak && peak.v >= LIVE_QUIET) {
    const inside = hour >= peak.a && hour < peak.b;
    const soon = !inside && peak.a - hour <= 2;
    const peakLeft = L.row.slice(Math.max(hour, peak.a), peak.b).reduce((s, v) => s + v, 0);
    title = inside ? `You're in your usual ${weekday} peak` : soon ? `Your ${weekday} peak starts at ${hourText(peak.a)}` : `On ${weekday}s, your money goes most ${hourText(peak.a)}–${hourText(peak.b)}`;
    text = inside
      ? `Usually about ${wholeMoney(peakLeft)} more before ${hourText(peak.b)}${where}. The rest of today comes to about ${wholeMoney(rest)}.`
      : `About ${wholeMoney(peak.v)} between ${hourText(peak.a)} and ${hourText(peak.b)}${where}. The rest of today usually comes to ${wholeMoney(rest)}.`;
  } else if (rest !== null) {
    title = rest < LIVE_QUIET ? `A quiet rest of the ${part === 'night' ? 'night' : 'day'}` : `About ${wholeMoney(rest)} more today`;
    text = rest < LIVE_QUIET ? `From now on, ${weekday}s usually cost you less than ${wholeMoney(LIVE_QUIET)}.` : `That's what the rest of a usual ${weekday} costs you from this hour.`;
  } else {
    title = todayGuess ? `Today usually costs about ${wholeMoney(todayGuess.y)}` : `Your ${weekday}`;
    text = 'Card payments with a time would let me follow your day hour by hour.';
  }
  $('live-title').textContent = title;
  $('live-text').textContent = text;

  // A strip of today's hours: what's behind you, where you are, and your usual peak.
  const strip = $('live-hours');
  strip.hidden = !L.row;
  if (L.row) {
    const max = Math.max(...L.row, 1);
    strip.replaceChildren(...L.row.map((v, h) => {
      const b = htmlEl('i', [h < hour ? 'lh-past' : '', h === hour ? 'lh-now' : '', peak && h >= peak.a && h < peak.b ? 'lh-peak' : ''].filter(Boolean).join(' '));
      b.style.height = `${Math.max(4, v / max * 100)}%`;
      b.title = `${hourText(h)}: about ${wholeMoney(v)} on a usual ${weekday}`;
      return b;
    }));
    strip.setAttribute('aria-label', `Your usual ${weekday} by the hour${peak ? `, busiest ${hourText(peak.a)} to ${hourText(peak.b)}` : ''}.`);
  }

  const facts = [];
  if (todayGuess) facts.push(`<b>Today</b> about ${wholeMoney(todayGuess.y)} expected (${wholeMoney(todayGuess.low)}–${wholeMoney(todayGuess.high)})${risk && risk.p >= 0.35 ? ` · <em class="risk">${Math.round(risk.p * 100)}% chance it runs high</em>` : ''}`);
  if (L.unseenDays > 0) facts.push(`<b>Since ${dayShort(L.asOf)}</b> probably ${wholeMoney(Math.max(0, L.unseen - L.spread))}–${wholeMoney(L.unseen + L.spread)} spent over ${plural(L.unseenDays, 'day')} your file doesn't cover yet`);
  if (rule) facts.push(`<b>Your rule</b> ${escapeHtml(RULE_KINDS[rule.r.kind].title(rule.r))}${rule.s.now && !/^Today/.test(rule.s.now) ? ` · ${escapeHtml(rule.s.now)}` : ''}`);
  $('live-facts').innerHTML = facts.map(f => `<li>${f}</li>`).join('');
}

/* ---------- Keeping up with the clock ---------- */

let liveClock = { part: partOfDay(new Date().getHours()), day: toISO(today()) };

// Every few minutes the card redraws; when the part of the day or the day itself changes, the whole home does,
// so the feed re-orders for the new moment.
function tickLive() {
  if (document.visibilityState !== 'visible' || $('app').hidden || !lastPatterns || !state.transactions.length) return;
  const part = partOfDay(new Date().getHours());
  const day = toISO(today());
  if (part !== liveClock.part || day !== liveClock.day) {
    liveClock = { part, day };
    if (!document.body.classList.contains('sheet-open')) render();
    return;
  }
  safely('right now', () => renderLive(lastPatterns.scope));
}
setInterval(tickLive, LIVE_REFRESH_MS);
document.addEventListener('visibilitychange', tickLive);

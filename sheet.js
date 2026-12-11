/* Diving deeper: a full-screen sheet for one pattern or merchant (months, numbers, calendar, where it went,
   the transactions themselves), and an explorer to search every transaction. */

const SHEET_PERIODS = 6;
const SHEET_ROWS = 200;
const SHEET_BUCKETS = {
  needs: ['Needs', 'var(--cat-needs)'], wants: ['Wants', 'var(--cat-wants)'], savings: ['Savings', 'var(--cat-savings)'],
  none: ['To sort', 'var(--border-strong)'], income: ['Income', 'var(--success)'], ignore: ['Not counted', 'var(--surface-hover)']
};
const SHEET_SORT = ['needs', 'wants', 'savings', 'ignore'];
const sheetStack = [];
const sheetView = { day: null, open: null, query: '', period: 'all' };

const txLabel = t => displayName(t.name) + (t.label ? ` · ${t.label}` : '');
const longDay = d => d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });

function sheetPeriods() {
  const cur = currentIndex();
  const list = [];
  for (let k = Math.max(firstDataIndex(), cur - SHEET_PERIODS + 1); k <= cur; k++) list.push(k);
  return list;
}

function openSheet(spec) {
  sheetStack.push(spec);
  sheetView.day = null;
  sheetView.open = null;
  history.pushState({ sheet: sheetStack.length }, '');
  showSheet();
}

function openPatternSheet(p) {
  openSheet({ title: p.label && p.type === 'habit' ? p.label : p.title, kind: p.kind, tone: p.tone, match: p.match, index: lastPatterns.scope.focus, pattern: p });
}

// What the feed card leaves out: the whole explanation, the tip and where the pattern is in its life.
function patternAbout(p) {
  const sec = sheetSection('');
  sec.classList.add('sec-about');
  if (p.text) sec.append(htmlEl('p', 'note-lead', escapeHtml(p.text)));
  const triggers = typeof triggerSection === 'function' ? safely('triggers', () => triggerSection(p)) : null;
  if (triggers) sec.append(triggers);
  if (p.insight) sec.append(htmlEl('p', 'pc-insight', escapeHtml(p.insight)));
  if (p.life && typeof lifeElement === 'function') sec.append(lifeElement(p.life));
  return sec.children.length ? sec : null;
}
const merchantSheet = (key, label, index) => ({ title: label, kind: 'Merchant', tone: 'same', key, match: t => txKey(t) === key, index });
const openExplorer = () => openSheet({ explore: true, title: 'All transactions' });

function closeSheet() {
  sheetStack.pop();
  sheetView.day = null;
  sheetView.open = null;
  if (sheetStack.length) showSheet();
  else {
    $('sheet').hidden = true;
    document.body.classList.remove('sheet-open');
  }
}

window.addEventListener('popstate', () => { if (sheetStack.length) closeSheet(); });
$('sheet-back').addEventListener('click', () => history.back());
$('sheet').addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); history.back(); } });

// Called after every render, so a sort or a one-off shows up straight away.
function refreshSheet() {
  if (sheetStack.length && !$('sheet').hidden) showSheet(true);
}

function showSheet(keepScroll) {
  const spec = sheetStack[sheetStack.length - 1];
  const sheet = $('sheet');
  const body = $('sheet-body');
  const scroll = body.scrollTop;
  sheet.hidden = false;
  document.body.classList.add('sheet-open');
  sheet.style.setProperty('--tone', { worse: 'var(--warning)', better: 'var(--success)' }[spec.tone] || 'var(--text)');
  $('sheet-title').textContent = spec.title;
  const about = spec.pattern && !spec.explore ? safely('pattern story', () => patternAbout(spec.pattern)) : null;
  body.replaceChildren(...(about ? [about] : []), ...(spec.explore ? explorerParts() : detailParts(spec)));
  body.scrollTop = keepScroll ? scroll : 0;
  if (!keepScroll) $('sheet-back').focus();
}

function sheetSection(title) {
  const sec = htmlEl('section', 'sec');
  if (title) sec.append(htmlEl('h3', 'sec-title', escapeHtml(title)));
  return sec;
}

/* ---------- One pattern or merchant ---------- */

function detailParts(spec) {
  const periods = sheetPeriods();
  const cur = currentIndex();
  if (!periods.includes(spec.index)) spec.index = periods[periods.length - 1];
  const at = k => itemsInPeriod(k).filter(spec.match);
  const usualPeriods = periods.filter(k => k < cur && itemsInPeriod(k).some(isSpend));
  const totals = periods.map(k => sumOf(at(k)));
  const usual = avg(usualPeriods.map(k => sumOf(at(k))));
  const usualCount = avg(usualPeriods.map(k => at(k).length));
  const k = spec.index;
  const items = at(k).sort((a, b) => (eventDate(b) + (b.time || '')).localeCompare(eventDate(a) + (a.time || '')));
  const sum = sumOf(items);
  const partial = k === cur;
  const out = [];

  // How this period compares, and every period as a bar you can tap.
  const head = sheetSection(`${spec.kind} · ${periodName(k)}${partial ? ' so far' : ''}`);
  const diff = sum - usual;
  head.append(htmlEl('div', 'sheet-big', `<b>${wholeMoney(sum)}</b><span>${partial || !usualPeriods.length ? (partial ? 'so far' : '') : `${signedMoney(diff)} against a usual ${wholeMoney(usual)}`}</span>`));
  const max = Math.max(...totals.map(Math.abs), usual, 1);
  const bars = htmlEl('div', 'mbars');
  bars.style.setProperty('--n', periods.length);
  periods.forEach((p, i) => {
    const b = htmlEl('button', p === cur ? 'part' : '', `<small>${wholeMoney(totals[i])}</small><b style="height:${Math.max(3, Math.abs(totals[i]) / max * 78)}%"></b><span>${trendLabel(p)}</span>`);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(p === k));
    b.setAttribute('aria-label', `${periodLabelText(p)}: ${wholeMoney(totals[i])}`);
    b.addEventListener('click', () => { spec.index = p; sheetView.day = null; sheetView.open = null; showSheet(true); });
    bars.append(b);
  });
  if (usualPeriods.length) {
    const line = htmlEl('div', 'usual-line', `<span>usual ${wholeMoney(usual)}</span>`);
    line.style.bottom = `calc(${usual / max * 78}% + 22px)`;
    bars.append(line);
  }
  head.append(bars);
  out.push(head);

  // For a merchant: its name and how it's sorted, for this one and every future import.
  if (spec.key && canRename(spec.key)) {
    const sec = sheetSection('Name');
    const form = htmlEl('form', 'sheet-rename');
    const input = Object.assign(document.createElement('input'), { type: 'text', className: 'sheet-search', value: spec.title, maxLength: 40, autocomplete: 'off' });
    input.setAttribute('aria-label', 'Name');
    const button = htmlEl('button', 'btn btn-secondary btn-sm', 'Save');
    button.type = 'submit';
    form.append(input, button);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name || name === spec.title) return;
      renameMerchant(spec.key, name);
      spec.title = name;
      save();
      render();
      showToast(`Renamed to ${name}. Future imports use this name too.`);
    });
    sec.append(form);
    out.push(sec);
  }
  if (spec.key) {
    const sample = state.transactions.find(t => txKey(t) === spec.key && isSpend(t));
    if (sample) {
      const sec = sheetSection('Group');
      const select = htmlEl('select', 'sheet-select');
      select.setAttribute('aria-label', `Group for ${spec.title}`);
      const current = groupOf(sample, regularKeys());
      for (const g of SPEND_GROUPS) select.append(Object.assign(document.createElement('option'), { value: g.id, textContent: g.label, selected: g.id === current }));
      select.addEventListener('change', () => setMerchantGroup(spec.key, select.value));
      sec.append(select);
      out.push(sec);
    }
  }
  if (spec.key) {
    const similar = safely('similar merchants', () => similarSection(spec));
    if (similar) out.push(similar);
  }
  if (spec.key) {
    const sec = sheetSection(`Always sort ${spec.title} as`);
    const all = state.transactions.filter(t => txKey(t) === spec.key && t.cat !== 'income');
    const current = state.merchantRules[spec.key] || (all.length && all.every(t => t.cat === all[0].cat) ? all[0].cat : null);
    sec.append(segmented(current, cat => {
      for (const t of all) setCategory(t, cat);
      state.merchantRules[spec.key] = cat;
      save();
      render();
      showToast(`${spec.title}: ${plural(all.length, 'payment')} sorted as ${SHEET_BUCKETS[cat][0].toLowerCase()}. Remembered for next imports.`);
    }));
    out.push(sec);
  }

  if (!items.length) {
    out.push(htmlEl('p', 'sheet-empty', `Nothing here in ${periodName(k)}.`));
    return out;
  }

  // The numbers behind it.
  const spend = items.filter(t => t.amount > 0);
  const biggest = spend.length ? spend.reduce((a, b) => (b.amount > a.amount ? b : a)) : null;
  const byWeekday = Array(7).fill(0);
  spend.forEach(t => { byWeekday[parseISO(eventDate(t)).getDay()] += t.amount; });
  const busiest = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'][byWeekday.indexOf(Math.max(...byWeekday))];
  const hours = items.filter(t => t.time).map(t => Number(t.time.slice(0, 2)));
  const hourCounts = {};
  hours.forEach(hr => { hourCounts[hr] = (hourCounts[hr] || 0) + 1; });
  const topHour = hours.length >= 3 ? Number(Object.entries(hourCounts).sort((a, b) => b[1] - a[1])[0][0]) : null;
  const countDiff = items.length - usualCount;
  const stats = sheetSection('The numbers');
  const grid = htmlEl('div', 'sheet-stats');
  const stat = (label, value, extra) => grid.append(htmlEl('div', '', `<small>${label}</small><b>${value}</b>${extra || ''}`));
  stat('Transactions', items.length, partial || !usualPeriods.length ? '' : `<em class="${countDiff > 0 ? 'up' : 'down'}">${countDiff >= 0 ? '+' : ''}${Math.round(countDiff)} vs usual</em>`);
  stat('Average', money(sum / items.length));
  if (biggest) stat('Largest', money(biggest.amount), `<small>${escapeHtml(spec.key ? dayShort(parseISO(eventDate(biggest))) : txLabel(biggest))}</small>`);
  if (spend.length) stat('Busiest on', busiest);
  stat('Most often at', topHour === null ? '–' : `${topHour}:00–${topHour + 1}:00`);
  if (usualPeriods.length) stat(`A usual ${periodWord()}`, wholeMoney(usual), `<small>${plural(Math.round(usualCount), 'transaction')}</small>`);
  stats.append(grid);
  out.push(stats);

  // Day by day: tap a day to see only that day.
  const start = periodStart(k);
  const days = periodDays(k);
  const perDay = {};
  const earlier = [];
  for (const t of items) {
    const d = Math.round((parseISO(eventDate(t)) - start) / DAY_MS) + 1;
    if (d < 1 || d > days) earlier.push(t);
    else perDay[d] = (perDay[d] || 0) + Math.abs(t.amount);
  }
  const peak = Math.max(1, ...Object.values(perDay));
  const cal = sheetSection('Day by day · tap a day');
  const heat = htmlEl('div', 'heat');
  for (const d of ['M', 'T', 'W', 'T', 'F', 'S', 'S']) heat.append(htmlEl('span', '', d));
  for (let i = 0; i < (start.getDay() + 6) % 7; i++) heat.append(htmlEl('i'));
  for (let d = 1; d <= days; d++) {
    const v = perDay[d] || 0;
    const date = addDays(start, d - 1);
    const b = htmlEl('button', v ? 'has' : '', String(date.getDate()));
    b.type = 'button';
    if (v) {
      b.style.background = `color-mix(in srgb, var(--tone) ${20 + v / peak * 70}%, var(--surface-alt))`;
      b.setAttribute('aria-label', `${longDay(date)}: ${money(v)}`);
    } else b.disabled = true;
    b.setAttribute('aria-pressed', String(sheetView.day === d));
    b.addEventListener('click', () => { sheetView.day = sheetView.day === d ? null : d; sheetView.open = null; showSheet(true); });
    heat.append(b);
  }
  cal.append(heat);
  if (earlier.length) cal.append(htmlEl('p', 'note', `Plus ${plural(earlier.length, 'payment')} made earlier and booked in ${periodName(k)}.`));
  out.push(cal);

  // Where it went, when it covers more than one merchant.
  const groups = groupOutflow(items);
  if (groups.length > 1) {
    const sec = sheetSection(`Where it went · ${plural(groups.length, 'merchant')}`);
    const ul = htmlEl('ul', 'merchants');
    const top = Math.max(...groups.map(g => Math.abs(g.total)), 1);
    for (const g of groups.slice(0, 8)) {
      const b = htmlEl('button', '', `<span>${escapeHtml(g.label)}</span><span>${wholeMoney(g.total)}</span><small>${g.items.length}× · ${percent(g.total, sum)}%</small><i style="width:${Math.abs(g.total) / top * 100}%"></i>`);
      b.type = 'button';
      b.addEventListener('click', () => openSheet(merchantSheet(g.key, g.label, k)));
      const li = htmlEl('li');
      li.append(b);
      ul.append(li);
    }
    sec.append(ul);
    if (groups.length > 8) sec.append(htmlEl('p', 'note', `And ${groups.length - 8} more in the list below.`));
    out.push(sec);
  }

  const shown = sheetView.day ? items.filter(t => Math.round((parseISO(eventDate(t)) - start) / DAY_MS) + 1 === sheetView.day) : items;
  out.push(transactionSection(shown, sheetView.day ? longDay(addDays(start, sheetView.day - 1)) : null, groups.length > 1));
  return out;
}

function segmented(current, onPick) {
  const seg = htmlEl('div', 'seg');
  for (const id of SHEET_SORT) {
    const b = htmlEl('button', '', SHEET_BUCKETS[id][0]);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(current === id));
    b.addEventListener('click', () => { if (current !== id) onPick(id); });
    seg.append(b);
  }
  return seg;
}

// The transactions, grouped by day. Each one opens to sort it, mark it as a one-off or edit it.
function transactionSection(list, filtered, manyMerchants) {
  const sec = sheetSection(plural(list.length, 'transaction'));
  if (filtered) {
    const note = htmlEl('div', 'filter-note', `<span>Only ${escapeHtml(filtered)}</span>`);
    const clear = htmlEl('button', '', 'Show all');
    clear.type = 'button';
    clear.addEventListener('click', () => { sheetView.day = null; showSheet(true); });
    note.append(clear);
    sec.append(note);
  }
  const ul = htmlEl('ul', 'txlist');
  let lastDay = '';
  for (const t of list.slice(0, SHEET_ROWS)) {
    const day = eventDate(t);
    if (day !== lastDay) { ul.append(htmlEl('li', 'txday', escapeHtml(longDay(parseISO(day))))); lastDay = day; }
    const li = htmlEl('li', 'tx');
    const [bucket, color] = SHEET_BUCKETS[t.cat] || ['', ''];
    const credit = t.cat === 'income' || t.amount < 0;
    const row = htmlEl('button', '', `<span class="tx-name">${escapeHtml(txLabel(t))}</span><span class="tx-amt${credit ? ' is-in' : ''}">${credit ? '+' : ''}${money(Math.abs(t.amount))}</span>`
      + `<span class="tx-meta">${t.time ? escapeHtml(t.time.slice(0, 5)) + ' · ' : ''}<span class="bpill" style="--c:${color}">${bucket}</span>${t.oneOff ? '<span class="tag">one-off</span>' : ''}${t.spentOn && t.spentOn !== t.date ? `<span>booked ${escapeHtml(dayShort(parseISO(t.date)))}</span>` : ''}</span>`);
    row.type = 'button';
    row.setAttribute('aria-expanded', String(sheetView.open === t.id));
    row.addEventListener('click', () => { sheetView.open = sheetView.open === t.id ? null : t.id; showSheet(true); });
    li.append(row);
    if (sheetView.open === t.id) {
      const more = htmlEl('div', 'tx-more');
      if (t.cat !== 'income') {
        more.append(segmented(t.cat, cat => {
          setCategory(t, cat);
          save();
          render();
          showToast(`${displayName(t.name)} sorted as ${SHEET_BUCKETS[cat][0].toLowerCase()}.`);
        }));
      }
      const actions = htmlEl('div', 'tx-actions');
      const add = (label, run) => { const b = htmlEl('button', '', escapeHtml(label)); b.type = 'button'; b.addEventListener('click', run); actions.append(b); };
      if (isSpend(t) || t.oneOff) add(t.oneOff ? 'Not a one-off' : 'Mark as one-off', () => markOneOffs([t], !t.oneOff));
      if (manyMerchants || sheetStack[sheetStack.length - 1].explore) add(`All ${displayName(t.name)}`, () => openSheet(merchantSheet(txKey(t), displayName(t.name), findPeriodIndex(parseISO(t.date)))));
      add('Edit', () => { const name = t.name; sheetStack.length = 0; $('sheet').hidden = true; document.body.classList.remove('sheet-open'); openSettingsTransactions(name); });
      more.append(actions);
      li.append(more);
    }
    ul.append(li);
  }
  if (list.length > SHEET_ROWS) ul.append(htmlEl('li', 'note', `Showing the first ${SHEET_ROWS} of ${list.length}.`));
  sec.append(ul);
  return sec;
}

/* ---------- Explore: search everything, open any merchant ---------- */

function explorerParts() {
  const search = Object.assign(document.createElement('input'), { type: 'search', className: 'sheet-search', placeholder: 'Search a merchant or an amount', value: sheetView.query });
  search.setAttribute('aria-label', 'Search transactions');
  const periods = sheetPeriods();
  const chips = htmlEl('div', 'fchips');
  for (const p of ['all', ...periods.slice(-4)]) {
    const c = htmlEl('button', 'fchip', p === 'all' ? 'All' : escapeHtml(periodName(p)));
    c.type = 'button';
    c.setAttribute('aria-pressed', String(sheetView.period === p));
    c.addEventListener('click', () => { sheetView.period = p; showSheet(true); });
    chips.append(c);
  }
  const results = sheetSection();
  const draw = () => {
    const q = sheetView.query.trim().toLowerCase();
    const pool = sheetView.period === 'all' ? state.transactions : itemsInPeriod(sheetView.period);
    const list = pool.filter(t => !q || txLabel(t).toLowerCase().includes(q) || (t.name || '').toLowerCase().includes(q)
      || money(Math.abs(t.amount)).toLowerCase().includes(q) || String(Math.abs(t.amount)).includes(q));
    const groups = groupOutflow(list).sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
    const top = groups.length ? Math.abs(groups[0].total) : 1;
    results.replaceChildren(htmlEl('h3', 'sec-title', `${plural(groups.length, 'merchant')} · ${plural(list.length, 'transaction')}`));
    const ul = htmlEl('ul', 'merchants');
    for (const g of groups.slice(0, 80)) {
      const [bucket, color] = SHEET_BUCKETS[g.cat] || ['', ''];
      const latest = g.items.reduce((a, b) => (b.date > a.date ? b : a));
      // Money coming back from an account gets its own row; say so, or it reads like the same account twice.
      const incoming = g.items.every(t => isCredit(t));
      const label = incoming && /^Payment to /.test(g.label) ? g.label.replace(/^Payment to /, 'From ') : g.label;
      const b = htmlEl('button', '', `<span>${escapeHtml(label)}</span><span>${g.cat === 'income' || incoming ? '+' : ''}${wholeMoney(Math.abs(g.total))}</span><small>${g.items.length}× · <span class="bpill" style="--c:${color}">${bucket}</span></small><i style="width:${Math.abs(g.total) / top * 100}%;background:${color}"></i>`);
      b.type = 'button';
      b.addEventListener('click', () => openSheet(merchantSheet(g.key, label, findPeriodIndex(parseISO(latest.date)))));
      const li = htmlEl('li');
      li.append(b);
      ul.append(li);
    }
    if (!groups.length) ul.append(htmlEl('li', 'sheet-empty', 'Nothing matches.'));
    if (groups.length > 80) ul.append(htmlEl('li', 'note', `Showing the biggest 80. Search to find the rest.`));
    results.append(ul);
  };
  search.addEventListener('input', () => { sheetView.query = search.value; draw(); });
  draw();
  return [search, chips, results];
}

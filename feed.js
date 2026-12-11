/* Home: this period at a glance, your patterns as cards (each kind with its own chart) and what changing them would do. */

const FEED_SHOWN = 5;
const FEED_FILTERS = [['all', 'All'], ['worse', 'Running high'], ['better', 'Improving'], ['check', 'Needs an answer']];
const feedView = { filter: 'all', expanded: false, whatIf: {}, opened: new Set() };
const SVG_NS = 'http://www.w3.org/2000/svg';
let lastPatterns = { patterns: [], scope: null };

function svgEl(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const k in attrs) node.setAttribute(k, attrs[k]);
  if (text != null) node.textContent = text;
  return node;
}
function htmlEl(tag, cls, html) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (html != null) node.innerHTML = html;
  return node;
}
const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- One chart per kind of pattern ---------- */

// Columns per period, the period in focus coloured, your usual level dashed.
function columnChart(columns, usual, fmt, tip, sub, usualLabel) {
  const max = Math.max(...columns.map(c => c.total), usual, 1);
  const chart = htmlEl('div', 'scols');
  columns.forEach((c, i) => {
    const col = htmlEl('div', c.focus ? 'on' : '');
    const track = htmlEl('div', 'scol-track');
    const bar = htmlEl('b', 'scol growy');
    bar.style.cssText = `height:${c.total / max * 100}%;--i:${i}`;
    bar.title = `${c.label}: ${tip(c)}`;
    track.append(bar, htmlEl('span', 'scol-v', fmt(c.total)));
    track.lastChild.style.bottom = `calc(${c.total / max} * (100% - 18px) + 3px)`;
    col.append(track, htmlEl('span', 'scol-l', `${escapeHtml(c.label)}<small>${escapeHtml(sub(c))}</small>`));
    chart.append(col);
  });
  const line = htmlEl('div', 'scol-usual');
  line.style.bottom = `calc(35px + ${usual / max} * (100% - 53px))`;
  chart.append(line);
  const wrap = htmlEl('div');
  wrap.append(chart, htmlEl('div', 'vlegend', `<span><i class="dash"></i>${escapeHtml(usualLabel)}</span>`));
  return wrap;
}

const VIZ = {
  // Visits on a calendar of the period: a dot per day, a ring for two or more.
  habit(p) {
    const { start, days, visits } = p.data;
    const cal = htmlEl('div', 'pcal');
    for (const d of ['M', 'T', 'W', 'T', 'F', 'S', 'S']) cal.append(htmlEl('span', 'h', d));
    for (let i = 0; i < (start.getDay() + 6) % 7; i++) cal.append(htmlEl('span'));
    const counts = {};
    visits.forEach(d => { counts[d] = (counts[d] || 0) + 1; });
    let i = 0;
    for (let d = 1; d <= days; d++) {
      const cell = htmlEl('span');
      const c = counts[d] || 0;
      const date = addDays(start, d - 1);
      if (c) {
        const b = htmlEl('b', c > 1 ? 'x2' : '', c > 1 ? String(c) : '');
        b.style.setProperty('--i', i++);
        b.title = `${dayShort(date)}: ${plural(c, 'visit')}`;
        cell.append(b);
      } else cell.append(htmlEl('i'));
      cal.append(cell);
    }
    return cal;
  },
  // Small buys per period as columns, the period in focus coloured, your usual level dashed.
  leak(p) {
    const { columns, usual } = p.data;
    return columnChart(columns, usual, wholeMoney, c => `${plural(c.count, 'buy')}, ${money(c.total)}`, c => `${c.count}×`, `usual ${wholeMoney(usual)} a ${periodWord()}`);
  },
  // Days without spending per period.
  days(p) {
    const { columns, usual } = p.data;
    const usualText = Math.round(usual * 10) / 10;
    return columnChart(columns, usual, v => String(v), c => plural(c.total, 'day'), c => c.note || '', `usual ${usualText} a ${periodWord()}`);
  },
  // Spending by hour of the day; the busiest part of the day coloured.
  hours(p) {
    const { perHour, peak } = p.data;
    const w = 260, hgt = 96, base = 76, max = Math.max(...perHour, 1);
    const bw = w / 24;
    const svg = svgEl('svg', { viewBox: `0 0 ${w} ${hgt}`, role: 'img', 'aria-label': `Spending by hour, most between ${peak[0]}:00 and ${peak[1]}:00` });
    const accent = p.tone === 'same' ? 'var(--text)' : 'var(--tone)';
    svg.append(svgEl('rect', { x: peak[0] * bw - 2, y: 2, width: (peak[1] - peak[0]) * bw + 4, height: base - 2, rx: 7, fill: accent, 'fill-opacity': 0.1 }));
    perHour.forEach((v, h) => {
      if (!v) return;
      const y = base - v / max * (base - 10);
      const bar = svgEl('rect', { x: h * bw + 1.5, y, width: bw - 3, height: base - y, rx: 2, fill: h >= peak[0] && h < peak[1] ? accent : 'var(--border-strong)', class: 'fade' });
      bar.style.animationDelay = 200 + h * 20 + 'ms';
      bar.append(svgEl('title', {}, `${h}:00–${h + 1}:00: ${wholeMoney(v)} a ${periodWord()}`));
      svg.append(bar);
    });
    svg.append(svgEl('line', { x1: 0, x2: w, y1: base, y2: base, stroke: 'var(--border-strong)' }));
    for (const h of [0, 6, 12, 18, 24]) svg.append(svgEl('text', { x: Math.min(w, h * bw), y: hgt - 4, 'text-anchor': h === 0 ? 'start' : h === 24 ? 'end' : 'middle' }, `${h}:00`));
    return svg;
  },
  // Amounts as bars, against a reference (a whole usual period, or your limit).
  spike(p) {
    const max = Math.max(...p.data.items.map(x => x[1]), p.data.ref[1], 1);
    const box = htmlEl('div', 'hbars');
    p.data.items.forEach(([label, v], i) => {
      const row = htmlEl('div', 'hbar', `<span>${escapeHtml(label)}</span><span>${wholeMoney(v)}</span>`);
      const bar = htmlEl('i', 'grow');
      bar.style.cssText = `width:${v / max * 100}%;--i:${i}`;
      row.append(bar);
      box.append(row);
    });
    const ref = htmlEl('div', 'hbar', `<span>${escapeHtml(p.data.ref[0])}</span><span>${wholeMoney(p.data.ref[1])}</span>`);
    const bar = htmlEl('i', 'ref grow');
    bar.style.cssText = `width:${p.data.ref[1] / max * 100}%;--i:${p.data.items.length}`;
    ref.append(bar);
    box.append(ref);
    return box;
  },
  // A burst in time: the new merchant's spending per day above the line, your usual habit mirrored below it.
  cluster(p) {
    const { days, visits, totals, other, start, label, otherLabel } = p.data;
    const w = 260, mid = 64, up = 54, down = other ? 30 : 0, hgt = mid + down + 20;
    const bw = w / days;
    const max = Math.max(...totals, 1);
    const first = visits[0], last = visits[visits.length - 1];
    const svg = svgEl('svg', { viewBox: `0 0 ${w} ${hgt}`, role: 'img', 'aria-label': `${plural(visits.length, 'visit')} between day ${first} and ${last}` });
    svg.append(svgEl('rect', { x: (first - 1) * bw - 3, y: 2, width: (last - first + 1) * bw + 6, height: mid - 2 + down, rx: 7, fill: 'var(--tone)', 'fill-opacity': 0.12 }));
    totals.forEach((v, i) => {
      if (!v) return;
      const h = Math.max(3, v / max * up);
      const bar = svgEl('rect', { x: i * bw + 1, y: mid - h, width: Math.max(2, bw - 2), height: h, rx: 2, fill: 'var(--tone)', class: 'fade' });
      bar.style.animationDelay = 300 + i * 15 + 'ms';
      bar.append(svgEl('title', {}, `${dayShort(addDays(start, i))}: ${money(v)}`));
      svg.append(bar);
    });
    if (other) {
      const otherMax = Math.max(...other, 1);
      other.forEach((v, i) => {
        if (!v) return;
        const bar = svgEl('rect', { x: i * bw + 1, y: mid + 3, width: Math.max(2, bw - 2), height: Math.max(4, v / otherMax * down), rx: 2, fill: 'var(--border-strong)' });
        bar.append(svgEl('title', {}, `${dayShort(addDays(start, i))}: ${money(v)}`));
        svg.append(bar);
      });
    }
    svg.append(svgEl('line', { x1: 0, x2: w, y1: mid + 1, y2: mid + 1, stroke: 'var(--border-strong)' }));
    for (const [d, anchor] of [[1, 'start'], [Math.ceil(days / 2), 'middle'], [days, 'end']]) svg.append(svgEl('text', { x: anchor === 'start' ? 0 : anchor === 'end' ? w : (d - 0.5) * bw, y: hgt - 2, 'text-anchor': anchor }, dayShort(addDays(start, d - 1))));
    const rightSide = last * bw + 6 < w - 60;
    svg.append(svgEl('text', { x: rightSide ? last * bw + 6 : (first - 1) * bw - 6, y: 14, 'text-anchor': rightSide ? 'start' : 'end' }, `${dayShort(addDays(start, first - 1))}–${addDays(start, last - 1).getDate()}`));
    const wrap = htmlEl('div');
    wrap.append(svg);
    if (other) wrap.append(htmlEl('div', 'vlegend', `<span><i style="background:var(--tone)"></i>${escapeHtml(label)}</span><span><i style="background:var(--border-strong)"></i>${escapeHtml(otherLabel)}</span>`));
    return wrap;
  },
  // More or less than usual: a line over the periods, usual dashed, goal dotted.
  trend(p) {
    const { values, labels, usual, goal, exact } = p.data;
    const fmt = exact ? money : wholeMoney;
    const w = 260, hgt = 110, top = 18, bottom = 18, left = 10, right = exact ? 64 : 50;
    const max = Math.max(...values, usual, goal || 0, 1) * 1.12;
    const x = i => left + i * (w - left - right) / Math.max(1, values.length - 1);
    const y = v => hgt - bottom - Math.max(0, v) / max * (hgt - top - bottom);
    const svg = svgEl('svg', { viewBox: `0 0 ${w} ${hgt}`, role: 'img', 'aria-label': `${labels.map((l, i) => `${l} ${fmt(values[i])}`).join(', ')}; ${exact ? 'before' : 'usual'} ${fmt(usual)}` });
    const id = 'grad-' + p.id.replace(/[^\w-]/g, '');
    const defs = svgEl('defs');
    const grad = svgEl('linearGradient', { id, x1: 0, x2: 0, y1: 0, y2: 1 });
    grad.append(svgEl('stop', { offset: 0, 'stop-color': 'var(--tone)', 'stop-opacity': 0.35 }), svgEl('stop', { offset: 1, 'stop-color': 'var(--tone)', 'stop-opacity': 0 }));
    defs.append(grad);
    svg.append(defs);
    const pts = values.map((v, i) => `${x(i)},${y(v)}`).join(' ');
    svg.append(svgEl('polygon', { points: `${x(0)},${y(0)} ${pts} ${x(values.length - 1)},${y(0)}`, fill: `url(#${id})`, class: 'fade' }));
    const ref = (v, dash, label) => {
      svg.append(svgEl('line', { x1: left, x2: w - right + 6, y1: y(v), y2: y(v), stroke: 'var(--text-muted)', 'stroke-width': 1.2, 'stroke-dasharray': dash }));
      svg.append(svgEl('text', { x: w - right + 10, y: y(v) + 3 }, label));
    };
    ref(usual, '4 3', `${exact ? 'before' : 'usual'} ${fmt(usual)}`);
    if (goal) ref(goal, '1 3', `goal ${wholeMoney(goal)}`);
    svg.append(svgEl('polyline', { points: pts, fill: 'none', stroke: 'var(--tone)', 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'draw' }));
    values.forEach((v, i) => {
      const last = i === values.length - 1;
      svg.append(svgEl('circle', { cx: x(i), cy: y(v), r: last ? 5.5 : 3.5, fill: last ? 'var(--tone)' : 'var(--surface)', stroke: 'var(--tone)', 'stroke-width': 2 }));
      svg.append(svgEl('text', { x: last ? x(i) - 9 : x(i), y: last ? y(v) + 4 : y(v) - 9, 'text-anchor': last ? 'end' : 'middle', class: last ? 'v' : '' }, fmt(v)));
      svg.append(svgEl('text', { x: x(i), y: hgt - 3, 'text-anchor': 'middle' }, labels[i]));
    });
    return svg;
  },
  // A regular payment's amounts over time, to the cent.
  price(p) { return VIZ.trend(p); },
  // One kind of spending leading to another: how often after it, against after anything else.
  chain(p) {
    const { from, to, conf, base, gap } = p.data;
    const box = htmlEl('div', 'chain');
    box.append(htmlEl('div', 'chain-path', `<span>${escapeHtml(from)}</span><i>within ~${Math.max(5, Math.round(gap / 5) * 5)} min</i><span>${escapeHtml(to)}</span>`));
    const bars = htmlEl('div', 'hbars');
    [[`After ${from}`, conf, ''], ['After anything else', base, 'ref']].forEach(([label, v, cls], i) => {
      const row = htmlEl('div', 'hbar', `<span>${escapeHtml(label)}</span><span>${Math.round(v * 100)}%</span>`);
      const bar = htmlEl('i', `grow ${cls}`.trim());
      bar.style.cssText = `width:${v * 100}%;--i:${i}`;
      row.append(bar);
      bars.append(row);
    });
    box.append(bars);
    return box;
  },
  // An average pay cycle day by day: the first week after payday tinted, the rest of the cycle's daily average dashed.
  payday(p) {
    const { perDay, first, rest } = p.data;
    const w = 260, hgt = 100, base = 78, max = Math.max(...perDay, 1);
    const bw = w / perDay.length;
    const y = v => base - v / max * (base - 10);
    const svg = svgEl('svg', { viewBox: `0 0 ${w} ${hgt}`, role: 'img', 'aria-label': `About ${money(first)} a day in the week after payday, ${money(rest)} a day after that` });
    svg.append(svgEl('rect', { x: 0, y: 2, width: bw * PAYDAY_WEEK, height: base - 2, rx: 8, fill: 'var(--tone)', 'fill-opacity': 0.12 }));
    perDay.forEach((v, i) => {
      const bar = svgEl('rect', { x: i * bw + 1, y: y(v), width: Math.max(1, bw - 2), height: base - y(v), rx: 1.5, fill: i < PAYDAY_WEEK ? 'var(--tone)' : 'var(--border-strong)', class: 'fade' });
      bar.style.animationDelay = 200 + i * 18 + 'ms';
      svg.append(bar);
    });
    svg.append(svgEl('line', { x1: 0, x2: w, y1: base, y2: base, stroke: 'var(--border-strong)' }));
    svg.append(svgEl('line', { x1: bw * PAYDAY_WEEK, x2: w, y1: y(rest), y2: y(rest), stroke: 'var(--text-muted)', 'stroke-width': 1.2, 'stroke-dasharray': '4 3' }));
    svg.append(svgEl('text', { x: 2, y: hgt - 4 }, 'Payday'));
    svg.append(svgEl('text', { x: w - 2, y: hgt - 4, 'text-anchor': 'end' }, 'next payday'));
    return svg;
  },
  // Where it moved: this period in colour, the usual one as a thin grey bar under it.
  compare(p) {
    const max = Math.max(...p.data.rows.flatMap(r => [r[1], r[2]]), 1);
    const box = htmlEl('div', 'hbars');
    p.data.rows.forEach(([label, now, usual, open], i) => {
      const row = htmlEl(open ? 'button' : 'div', open ? 'hbar is-link' : 'hbar', `<span>${escapeHtml(label)}${open ? ' <small>›</small>' : ''}</span><span>${wholeMoney(now)} <small>/ ${wholeMoney(usual)}</small></span>`);
      if (open) {
        row.type = 'button';
        row.addEventListener('click', event => { event.stopPropagation(); open(); });
      }
      const a = htmlEl('i', 'grow');
      a.style.cssText = `width:${now / max * 100}%;--i:${i}`;
      const b = htmlEl('i', 'faint grow');
      b.style.cssText = `width:${usual / max * 100}%;--i:${i}`;
      row.append(a, b);
      box.append(row);
    });
    box.append(htmlEl('span', 'pc-text', 'Colour: this period · grey: usual'));
    return box;
  },
  // What is already committed, as one stacked bar.
  fixed(p) {
    const total = p.data.items.reduce((s, x) => s + x[1], 0) || 1;
    const shades = [100, 78, 60, 46, 36, 28, 22, 18];
    const wrap = htmlEl('div');
    const stack = htmlEl('div', 'stack');
    const legend = htmlEl('div', 'stack-legend');
    p.data.items.forEach(([label, v], i) => {
      const color = `color-mix(in srgb, var(--text) ${shades[Math.min(i, shades.length - 1)]}%, var(--surface-alt))`;
      const b = htmlEl('b', 'grow');
      b.style.cssText = `width:${v / total * 100}%;background:${color};--i:${i}`;
      stack.append(b);
      legend.append(htmlEl('span', '', `<i style="background:${color}"></i>${escapeHtml(label)}`), htmlEl('span', '', wholeMoney(v)));
    });
    wrap.append(stack, legend);
    return wrap;
  },
  // Spending by weekday: the busiest in amber, the quietest in green.
  rhythm(p) {
    const d = p.data.days, max = Math.max(...d, 1), min = Math.min(...d);
    const week = htmlEl('div', 'pweek');
    ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].forEach((name, i) => {
      const col = htmlEl('div', d[i] === max ? 'hi' : d[i] === min ? 'lo' : '');
      const b = htmlEl('b', 'growy');
      b.style.cssText = `height:${d[i] / max * 100}%;--i:${i}`;
      b.title = wholeMoney(d[i]);
      col.append(b, name);
      week.append(col);
    });
    return week;
  },
  // Each subscription with what it costs a month and a year.
  subs(p) {
    const list = htmlEl('ul', 'subs');
    for (const s of p.data.rows) {
      const li = htmlEl('li');
      const monthly = s.amount * s.perPeriod;
      li.append(htmlEl('div', 'subs-name', `<strong>${escapeHtml(s.label)}</strong><small>${money(monthly)} a ${periodWord()}</small>`), htmlEl('b', 'subs-year', `${wholeMoney(monthly * p.data.perYear)}<small> a year</small>`));
      list.append(li);
    }
    return list;
  },
  // Week by week: grey before the change, coloured after it, each side's average as a step line.
  shift(p) {
    const { values, at, before, after, start, money: isMoney } = p.data;
    const w = 260, hgt = 104, top = 14, base = 84;
    const bw = w / values.length;
    const max = Math.max(...values, before, after, 1);
    const y = v => base - v / max * (base - top);
    const svg = svgEl('svg', { viewBox: `0 0 ${w} ${hgt}`, role: 'img', 'aria-label': `About ${before.toFixed(1)} a week before ${dayShort(addDays(start, at * 7))}, ${after.toFixed(1)} after` });
    values.forEach((v, i) => {
      if (!v) return;
      const r = svgEl('rect', { x: i * bw + 1, y: y(v), width: Math.max(2, bw - 2), height: base - y(v), rx: 2, fill: i >= at ? 'var(--tone)' : 'var(--border-strong)', class: 'fade' });
      r.style.animationDelay = 200 + i * 25 + 'ms';
      r.append(svgEl('title', {}, `Week of ${dayShort(addDays(start, i * 7))}: ${isMoney ? money(v) : plural(Math.round(v), 'visit')}`));
      svg.append(r);
    });
    svg.append(svgEl('line', { x1: 0, x2: w, y1: base, y2: base, stroke: 'var(--border-strong)' }));
    svg.append(svgEl('polyline', { points: `0,${y(before)} ${at * bw},${y(before)} ${at * bw},${y(after)} ${w},${y(after)}`, fill: 'none', stroke: 'var(--text)', 'stroke-width': 1.8, 'stroke-dasharray': '4 3', class: 'draw' }));
    const fmt = v => (isMoney ? wholeMoney(v) : `${v >= 1.5 ? Math.round(v) : v.toFixed(1)}×`);
    svg.append(svgEl('text', { x: 2, y: y(before) - 5 }, `${fmt(before)} a week`));
    const afterTop = Math.max(after, ...values.slice(at));
    svg.append(svgEl('text', { x: w - 2, y: Math.max(10, y(afterTop) - 5), 'text-anchor': 'end', class: 'v' }, `${fmt(after)} a week`));
    svg.append(svgEl('text', { x: Math.min(w - 40, at * bw + 3), y: hgt - 4 }, dayShort(addDays(start, at * 7))));
    svg.append(svgEl('text', { x: 0, y: hgt - 4 }, dayShort(start)));
    return svg;
  },
  // Each cycle on a timeline: past visits as dots, the next expected one as a ring, late ones marked.
  cycles(p) {
    const { rows, asOf } = p.data;
    const days = 90, from = addDays(asOf, -days + 21), to = addDays(asOf, 21);
    const w = 260, rowH = 30;
    const x = d => 4 + (d - from) / DAY_MS / ((to - from) / DAY_MS) * (w - 8);
    const svg = svgEl('svg', { viewBox: `0 0 ${w} ${rows.length * rowH + 16}`, role: 'img', 'aria-label': rows.map(r => `${r.label} every ${r.every} days`).join(', ') });
    svg.append(svgEl('line', { x1: x(asOf), x2: x(asOf), y1: 0, y2: rows.length * rowH, stroke: 'var(--text)', 'stroke-width': 1, 'stroke-dasharray': '2 2' }));
    rows.forEach((r, i) => {
      const cy = i * rowH + 20;
      svg.append(svgEl('text', { x: 4, y: cy - 9 }, `${r.label} · every ${r.every} days`));
      svg.append(svgEl('line', { x1: 4, x2: w - 4, y1: cy, y2: cy, stroke: 'var(--border-strong)' }));
      r.dates.filter(d => d >= from).forEach(d => svg.append(svgEl('circle', { cx: x(d), cy, r: 3.5, fill: 'var(--text)' })));
      const next = r.next > to ? to : r.next;
      const ring = svgEl('circle', { cx: x(next), cy, r: 5, fill: 'none', stroke: r.late ? 'var(--warning)' : 'var(--tone)', 'stroke-width': 2, 'stroke-dasharray': r.late ? '2 2' : '' });
      ring.append(svgEl('title', {}, r.late ? `Expected ${dayShort(r.next)}, ${r.since - r.every} days late` : `Next around ${dayShort(r.next)}`));
      svg.append(ring);
    });
    svg.append(svgEl('text', { x: x(asOf), y: rows.length * rowH + 12, 'text-anchor': 'middle' }, 'today'));
    return svg;
  },
  note() { return null; }
};

/* ---------- Cards ---------- */

function patternCard(p) {
  const card = htmlEl('article', `pc ${p.tone}`);
  card.tabIndex = 0;
  card.dataset.id = p.id;
  card.setAttribute('aria-label', `${p.title}. ${p.delta || ''}. Open details.`);
  // Only news earns a label on the card: a stage that just changed, a new pattern, a fix that worked. Why the feed
  // picked a card for you stays in its tooltip.
  const news = p.life && p.life.fresh && p.why;
  if (news) card.append(htmlEl('div', 'pc-why', escapeHtml(p.why)));
  else if (p.why) card.title = p.why;
  const viz = typeof chooseViz === 'function' ? safely('chart choice', () => chooseViz(p), 'native') : 'native';
  p.viz = viz;
  // One label and the change on the top line: the pattern's stage when it has one, otherwise its kind.
  // The big-number form already shows the change.
  const stage = p.life && typeof lifeBadge === 'function' ? lifeBadge(p.life) : '';
  card.append(htmlEl('div', 'pc-head', `<span class="pc-kind${stage ? ' has-stage' : ''}">${stage || escapeHtml(p.kind)}</span>${p.delta && viz !== 'number' ? `<span class="pc-delta">${escapeHtml(p.delta)}</span>` : ''}`));
  card.append(htmlEl('h3', '', escapeHtml(p.title)));
  const chart = viz ? safely('chart: ' + p.id, () => (typeof renderViz === 'function' ? renderViz(p, viz) : VIZ[p.type](p))) : null;
  if (chart) { const viz = htmlEl('div', 'viz'); viz.append(chart); card.append(viz); }
  // One line of text: while a fix is running, how it's going; for a habit running high, what sets it off;
  // otherwise what the pattern is. The rest is in Details.
  const fixing = p.life && ['fixing', 'working', 'fixed'].includes(p.life.stage);
  card.append(htmlEl('p', 'pc-text', escapeHtml(fixing ? p.life.story : p.triggerLine || p.text) + (p.approx ? ' <span class="tag">approximate</span>' : '')));
  // A question keeps its explanation, because the answer depends on it.
  if (p.insight && p.tone === 'check') card.append(htmlEl('p', 'pc-insight', escapeHtml(p.insight)));

  const actions = htmlEl('div', 'pc-actions');
  const button = (label, run, cls) => {
    const b = htmlEl('button', cls || '', escapeHtml(label));
    b.type = 'button';
    b.addEventListener('click', event => { event.stopPropagation(); run(); });
    actions.append(b);
  };
  p.actions.forEach((a, i) => button(a.label, a.run, i === 0 ? 'is-primary' : ''));
  if (p.actions.length && p.match) button('Details ›', () => openPatternSheet(p), 'pc-open');
  if (actions.children.length) card.append(actions);
  if (p.match) {
    card.classList.add('opens');
    card.addEventListener('click', () => openPatternSheet(p));
    card.addEventListener('keydown', event => { if (event.key === 'Enter' && event.target === card) openPatternSheet(p); });
  }
  return card;
}

const feedObserver = 'IntersectionObserver' in window
  ? new IntersectionObserver(entries => entries.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); feedObserver.unobserve(e.target); } }), { threshold: 0.2 })
  : null;

function renderPatternFeed() {
  const { patterns, scope } = lastPatterns;
  const count = t => patterns.filter(p => p.tone === t).length;
  const parts = [];
  if (count('worse')) parts.push(`<em class="w">${count('worse')} running high</em>`);
  if (count('better')) parts.push(`<em class="b">${count('better')} improving</em>`);
  if (count('check')) parts.push(`<em class="c">${count('check')} ${count('check') === 1 ? 'needs' : 'need'} your answer</em>`);
  const name = periodName(scope.focus);
  $('story').innerHTML = parts.length
    ? `${name}${scope.partial ? ' so far' : ''}: ${parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' : ''}${parts[parts.length - 1]}.`
    : `Nothing unusual in ${name}.`;
  $('story-eyebrow').textContent = `For you · ${name}${scope.partial ? ' so far' : ''} vs usual`;

  if (feedView.filter !== 'all' && !count(feedView.filter)) feedView.filter = 'all';
  $('pattern-chips').replaceChildren(...FEED_FILTERS.filter(([id]) => id === 'all' || count(id)).map(([id, label]) => {
    const b = htmlEl('button', 'fchip', `${label}<i>${id === 'all' ? patterns.length : count(id)}</i>`);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(feedView.filter === id));
    b.addEventListener('click', () => { feedView.filter = id; renderPatternFeed(); });
    return b;
  }));

  const list = patterns.filter(p => feedView.filter === 'all' || p.tone === feedView.filter);
  // Someone who keeps opening the full list, or digs into details, gets a longer feed from the start.
  const learned = typeof taste === 'function' ? (taste().expands >= 3 ? 2 : 0) + (readingStyle() === 'deep' ? 2 : 0) : 0;
  const limit = (homeMoment ? homeMoment.show : FEED_SHOWN) + learned;
  const shown = feedView.filter === 'all' && !feedView.expanded ? list.slice(0, limit) : list;
  const feed = $('pattern-feed');
  parkSections();
  feed.replaceChildren(...shown.map(p => safely('card: ' + p.id, () => patternCard(p))).filter(Boolean));
  for (const card of feed.children) feedObserver ? feedObserver.observe(card) : card.classList.add('in');
  if (feedView.filter === 'all') safely('feed sections', placeSections);
  renderJump();
  if (typeof watchFeed === 'function') safely('your feed', watchFeed);

  const more = $('pattern-more');
  more.hidden = feedView.filter !== 'all' || list.length <= limit;
  more.textContent = feedView.expanded ? 'Show fewer' : `Show more (${list.length - limit})`;
}

$('pattern-more').addEventListener('click', () => { feedView.expanded = !feedView.expanded; renderPatternFeed(); });
$('explore').addEventListener('click', () => openExplorer());

/* ---------- Sections as cards in the feed ---------- */

const SECTION_CARDS = [['hero', 'Your month'], ['health', 'Next action'], ['bills', 'Coming up'], ['week', 'Your week'], ['plan', 'Your plan'], ['whatif', 'Ways to save']];
const SECTION_MAX_SLOT = 6;
// Both answer "what should I do?": the next best action with one thing, What if with three options.
// Only the one that fits the moment goes in the feed; the other waits as a chip.
const RIVAL_SECTIONS = ['health', 'whatif'];

// Out of sight, but kept, so each section can still be drawn and later brought back into the feed.
function parkSections() {
  $('section-park').append(...SECTION_CARDS.map(([id]) => $(id)));
}

// A section joins the feed when it has something for you right now, as high up as that is worth, with the reason on top.
// Your month always has a place; the rest stay out until they matter or you open them.
function placeSections() {
  const feed = $('pattern-feed');
  const scores = (lastSectionScores && lastSectionScores.scores) || {};
  const n = feed.children.length;
  const picks = [];
  for (const [id] of SECTION_CARDS) {
    const node = $(id);
    if (!node || node.hidden) continue;
    const s = scores[id];
    const opened = feedView.opened.has(id);
    const relevant = s && s.score >= (typeof sectionBar === 'function' ? sectionBar(id, ABOVE_AT) : ABOVE_AT);
    if (!opened && !relevant && id !== 'hero') continue;
    const slot = opened ? 0 : relevant ? Math.max(0, Math.min(n, Math.round((0.9 - s.score) * SECTION_MAX_SLOT))) : n;
    picks.push({ id, node, slot, score: opened ? 9 : s ? s.score : 0, why: relevant ? s.why : '' });
  }
  const rivals = picks.filter(p => RIVAL_SECTIONS.includes(p.id));
  if (rivals.length === 2) {
    // The one you opened wins; otherwise the one worth more right now.
    const opened = rivals.filter(p => feedView.opened.has(p.id));
    if (opened.length < 2) {
      const keep = opened[0] || rivals.slice().sort((a, b) => b.score - a.score)[0];
      picks.splice(picks.indexOf(rivals.find(p => p !== keep)), 1);
    }
  } else if (!rivals.length) {
    // Neither stands out today: the better of the two still has a place, below your patterns.
    const best = RIVAL_SECTIONS.filter(id => $(id) && !$(id).hidden && scores[id]).sort((a, b) => scores[b].score - scores[a].score)[0];
    if (best) picks.push({ id: best, node: $(best), slot: n, score: scores[best].score, why: '' });
  }
  picks.sort((a, b) => a.slot - b.slot || b.score - a.score);
  picks.forEach((p, i) => {
    let label = p.node.querySelector(':scope > .sec-why');
    if (!label) { label = htmlEl('div', 'pc-why sec-why'); p.node.prepend(label); }
    label.textContent = p.why;
    label.style.display = p.why ? '' : 'none';
    feed.insertBefore(p.node, feed.children[p.slot + i] || null);
  });
}

// Everything that isn't in the feed right now is one tap away.
function renderJump() {
  const jump = $('jump');
  const feed = $('pattern-feed');
  const left = SECTION_CARDS.filter(([id]) => $(id) && !$(id).hidden && $(id).parentElement !== feed);
  jump.hidden = !left.length || !state.transactions.length;
  jump.replaceChildren(...left.map(([id, label]) => {
    const b = htmlEl('button', 'fchip', escapeHtml(label));
    b.type = 'button';
    b.addEventListener('click', () => openSectionCard(id, true));
    return b;
  }));
}

function openSectionCard(id, scroll) {
  feedView.opened.add(id);
  if (feedView.filter !== 'all') feedView.filter = 'all';
  // Wanted but not in the feed: next time it gets in more easily.
  if (typeof noteSection === 'function') { noteSection(id, 'pulled'); noteSection(id, 'used'); }
  renderPatternFeed();
  if (scroll) $(id).scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ---------- This period at a glance ---------- */

// Everyday spending added up day by day. Big payments are left out so one rent payment doesn't hide the trend.
function cumulative(index, length) {
  const start = periodStart(index);
  const days = Array(length).fill(0);
  for (const t of itemsInPeriod(index)) {
    if (!isSpend(t) || t.oneOff || t.amount >= BIG_PAYMENT) continue;
    const d = Math.min(length, Math.max(1, Math.round((parseISO(eventDate(t)) - start) / DAY_MS) + 1));
    days[d - 1] += t.amount;
  }
  let sum = 0;
  return days.map(v => (sum += v));
}

/* ---------- Where the money went: needs, wants, savings and unsorted against a usual month at the same day ---------- */

const SPLIT_PARTS = [['needs', 'Needs'], ['wants', 'Wants'], ['savings', 'Savings'], ['none', 'To sort']];

function splitAt(index, dayCount) {
  const start = periodStart(index);
  const out = { needs: 0, wants: 0, savings: 0, none: 0 };
  for (const t of itemsInPeriod(index)) {
    if (!(t.cat in out)) continue;
    if (Math.round((parseISO(eventDate(t)) - start) / DAY_MS) >= dayCount) continue;
    out[t.cat] += t.amount;
  }
  for (const id in out) out[id] = Math.max(0, out[id]);
  return out;
}

function renderHeroSplit(scope, elapsed, totals) {
  const mine = { needs: totals.needs, wants: totals.wants, savings: totals.savings, none: totals.none };
  for (const id in mine) mine[id] = Math.max(0, mine[id] || 0);
  const runs = scope.usual.map(k => splitAt(k, elapsed));
  const usual = runs.length ? Object.fromEntries(SPLIT_PARTS.map(([id]) => [id, avg(runs.map(r => r[id]))])) : null;
  const sum = s => SPLIT_PARTS.reduce((a, [id]) => a + s[id], 0);
  const scale = Math.max(sum(mine), usual ? sum(usual) : 0, 1);
  const bar = (s, label, cls) => `<div class="hs-row ${cls}"><span>${label}</span><b>${wholeMoney(sum(s))}</b>`
    + `<div class="hs-bar">${SPLIT_PARTS.map(([id, name]) => s[id] >= 0.5 ? `<i class="hs-${id}" style="width:${(s[id] / scale * 100).toFixed(2)}%" title="${name}: ${wholeMoney(s[id])}"></i>` : '').join('')}</div></div>`;
  const box = $('hero-split');
  box.innerHTML = bar(mine, `This ${periodWord()}`, 'hs-now') + (usual ? bar(usual, `Usual by day ${elapsed}`, 'hs-usual') : '');
  box.setAttribute('aria-label', SPLIT_PARTS.map(([id, name]) => `${name} ${wholeMoney(mine[id])}${usual ? `, usually ${wholeMoney(usual[id])}` : ''}`).join('; '));

  const legend = SPLIT_PARTS.filter(([id]) => mine[id] >= 0.5 || (usual && usual[id] >= 0.5))
    .map(([id, name]) => `<span><i class="hs-dot hs-${id}"></i>${name} <b>${wholeMoney(mine[id])}</b></span>`).join('');
  box.insertAdjacentHTML('beforeend', `<div class="hs-legend">${legend}</div>`);
}

function renderHero(scope) {
  const cur = scope.cur;
  const fc = forecastPeriod(scope);
  const days = periodDays(cur);
  const elapsed = Math.max(1, elapsedDays(cur));
  const items = itemsInPeriod(cur);
  const totals = { none: sumOf(items.filter(i => i.cat === 'none')) };
  for (const c of CATEGORIES) totals[c.id] = sumOf(items.filter(i => i.cat === c.id));
  const asOf = dataAsOf();

  $('hero-period').textContent = `${periodName(cur)} · day ${elapsed} of ${days}`;
  const uploaded = state.settings.lastImportAt ? parseISO(state.settings.lastImportAt) : asOf;
  const since = uploaded ? Math.round((today() - uploaded) / DAY_MS) : 0;
  $('hero-asof').textContent = asOf ? `Data until ${dayShort(asOf)}` : '';
  $('hero-saved').textContent = wholeMoney(totals.savings);

  const now = cumulative(cur, days);
  const usualRuns = scope.usual.map(k => cumulative(k, days));
  const usual = usualRuns.length ? now.map((_, i) => avg(usualRuns.map(r => r[i]))) : null;
  let sentence = '';
  if (usual) {
    // The same "ahead" the rest of the app uses, so this card never shows two different amounts.
    const b = typeof everydayBudget === 'function' ? safely('budget', () => everydayBudget(scope, regularKeys())) : null;
    const diff = b ? b.pace : now[elapsed - 1] - usual[elapsed - 1];
    const biggest = items.filter(t => isSpend(t) && t.amount < BIG_PAYMENT).sort((a, b) => b.amount - a.amount)[0];
    const near = Math.abs(diff) < Math.max(20, usual[elapsed - 1] * 0.1);
    sentence = near
      ? `Spending is about where a usual ${periodWord()} is by day ${elapsed}.`
      : `Spending is ${wholeMoney(Math.abs(diff))} ${diff > 0 ? 'ahead of' : 'behind'} a usual ${periodWord()} by day ${elapsed}${diff > 0 && biggest && biggest.amount > diff * 0.5 ? `, mostly ${displayName(biggest.name)}` : ''}.`;
    sentence += ` A usual ${periodWord()} ends around ${wholeMoney(usual[days - 1])} of everyday spending.`;
  } else {
    sentence = `${wholeMoney(now[elapsed - 1])} of everyday spending so far. After your first full ${periodWord()} you'll see how it compares.`;
  }
  $('hero-text').textContent = sentence;
  renderHeroSplit(scope, elapsed, totals);

  $('hero-upload').classList.toggle('pulse', since >= 7);
  $('hero-upload-note').textContent = asOf ? `Uploaded ${relativeDay(since)}${since >= 7 ? ' · time for this week\'s CSV' : ''}` : '';

  const facts = $('hero-forecast');
  $('hero-forecast-sum').textContent = fc ? `Forecast · ≈ ${wholeMoney(fc.total)}` : 'Forecast';
  if (!fc) facts.replaceChildren(htmlEl('p', 'fc-empty', 'Too early to tell. A few more weeks of history and the forecast appears here.'));
  else facts.replaceChildren(...forecastSummary(fc));
  $('hero-forecast-note').textContent = [
    fc ? `Played out from how your ${periodWord()}s usually go${fc.paydayExtra ? ', including the costlier week after payday' : ''}, with bills on their usual day.` : '',
    'Marking one-offs makes it sharper.'
  ].filter(Boolean).join(' ');
}


// The headline, how it compares, and where the money goes: spent, everyday still to come, bills still to come.
function forecastSummary(fc) {
  const diff = fc.total - fc.usualTotal;
  const tone = diff > fc.range ? 'worse' : diff < -fc.range ? 'better' : 'same';
  const head = htmlEl('div', 'fc-head', `<span title="${fc.simulated ? 'Eight in ten runs replaying your real weeks end in this range.' : 'How much your months usually differ.'}">by ${dayShort(periodEnd(fc.cur))} · likely ${wholeMoney(fc.low)}–${wholeMoney(fc.high)}</span>`
    + `<em class="fc-chip ${tone}">${tone === 'same' ? 'About a usual month' : `${wholeMoney(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than usual`}</em>`);
  const parts = [
    ['spent', 'Spent so far', fc.spentNow],
    ['next', 'Everyday still to come', fc.everydayLeft],
    ['bill', `Bills still to come${fc.upcoming.length ? ` (${fc.upcoming.length})` : ''}`, fc.billsLeft]
  ].filter(p => p[2] > 0.5);
  const sum = parts.reduce((s, p) => s + p[2], 0) || 1;
  const stack = htmlEl('div', 'fc-stack');
  for (const [cls, label, v] of parts) {
    const seg = htmlEl('i', cls);
    seg.style.width = `${v / sum * 100}%`;
    seg.title = `${label}: ${wholeMoney(v)}`;
    stack.append(seg);
  }
  const rows = htmlEl('ul', 'fc-rows');
  for (const [cls, label, v] of parts) rows.append(htmlEl('li', '', `<i class="${cls}"></i><span>${escapeHtml(label)}</span><b>${wholeMoney(v)}</b>`));
  if (fc.bigNow) rows.append(htmlEl('li', 'muted', `<i class="big"></i><span>Big one-offs, on top</span><b>${wholeMoney(fc.bigNow)}</b>`));
  const out = [head, stack, rows];
  if (fc.odds) {
    const pct = v => `${Math.round(v * 100)}%`;
    const lines = [`<li><span>Chance to stay under a usual ${periodWord()} (${wholeMoney(fc.usualTotal)})</span><b>${pct(fc.odds.underUsual)}</b></li>`];
    if (fc.odds.goal !== null) lines.push(`<li><span>Chance to reach your savings goal (${wholeMoney(fc.odds.goalAmount)})</span><b>${pct(fc.odds.goal)}</b></li>`);
    out.push(htmlEl('ul', 'fc-odds', lines.join('')));
  }
  if (fc.income) out.push(htmlEl('p', 'fc-left', `${wholeMoney(fc.income)} coming in · <b class="${fc.leftOver < 0 ? 'neg' : ''}">${wholeMoney(fc.leftOver)}</b> left after ${wholeMoney(fc.savedNow)} saved`));
  return out;
}

$('hero-upload').addEventListener('click', () => pickAndImport());

/* ---------- Ways to save: what-if changes and if-then rules in one list (models in whatif.js and rules.js) ---------- */

function renderWhatIf(scope, patterns) {
  const income = avg(scope.usual.map(receivedAt));
  const base = avg(scope.usual.map(savedAt));
  const { ideas, changes, rulesOn, plan, planned, inModel } = improvementIdeas(scope, patterns);
  const section = $('whatif');

  // Three options. What was already in your plan when you opened the app lives in Your plan; what you tick now
  // stays here (ticked) and keeps its place, so the list doesn't jump while you choose.
  if (!feedView.waysOnAtStart) feedView.waysOnAtStart = new Set(ideas.filter(i => i.on).map(i => i.key));
  const inPlan = ideas.filter(i => i.on && feedView.waysOnAtStart.has(i.key)).length;
  const order = waysOrder(ideas);
  const options = ideas.filter(i => !(i.on && feedView.waysOnAtStart.has(i.key))).sort((a, b) => order(a) - order(b));
  const WAYS_SHOWN = 3;
  ideas.splice(0, ideas.length, ...options.slice(0, WAYS_SHOWN));
  const hiddenOn = inPlan;

  section.hidden = !scope.usual.length || !ideas.length;
  if (section.hidden) return;
  $('whatif-title').textContent = ideas.length === 1 ? 'One way to save more' : `${ideas.length} ways to save more`;

  // What your plan is worth: changes on the same payments counted once, plus your rules.
  const plannedChanges = changes.filter(c => planned.has(c.id));
  const sum = combineChanges(plannedChanges, new Set(plannedChanges.map(c => c.id)));
  const outside = plan ? plan.items.filter(i => !inModel.has(i.id)).reduce((s, i) => s + (i.amount || 0), 0) : 0;
  const ruleSum = rulesOn.reduce((s, r) => s + (r.monthly || 0), 0);
  const withPlan = sum.full + outside + ruleSum;
  const likely = sum.likely + outside * 0.5 + ruleSum * 0.55;
  const total = base + withPlan;

  const goal = savingsGoal();
  const step = [0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5].map(f => f * income).find(v => v > base && v < goal);
  const reach = Math.max((total + ideas.reduce((s, i) => s + i.amount, 0)) * 1.3, (step || 0) * 1.2, base * 1.5, 1);
  const scaleMax = goal <= reach ? goal : Math.ceil(reach / 100) * 100;
  const pct = v => Math.max(0, Math.min(100, v / scaleMax * 100));

  $('whatif-amount').textContent = wholeMoney(total);
  $('whatif-sub').textContent = withPlan ? `a ${periodWord()} with what you picked · +${wholeMoney(withPlan)} on now · ${percent(total, income)}% of income` : `a ${periodWord()} now · ${percent(total, income)}% of income. Tick an idea to see what it adds.`;
  // A tap that changes the total briefly shows by how much.
  const prev = feedView.waysTotal;
  feedView.waysTotal = total;
  if (prev !== undefined && Math.round(prev) !== Math.round(total)) {
    const big = $('whatif-amount');
    big.dataset.change = `${total > prev ? '+' : '−'}${wholeMoney(Math.abs(total - prev))}`;
    big.classList.remove('bump');
    void big.offsetWidth;
    big.classList.add('bump');
  }
  $('whatif-base').style.width = pct(base) + '%';
  $('whatif-fill').style.width = pct(total) + '%';
  $('whatif-likely').style.width = pct(base + likely) + '%';
  $('whatif-step').hidden = !step;
  if (step) $('whatif-step').style.left = pct(step) + '%';
  $('whatif-scale').innerHTML = `<span style="left:${pct(base)}%">${wholeMoney(base)}<br>now</span>`
    + (step && Math.abs(pct(step) - pct(base)) > 14 ? `<span style="left:${pct(step)}%">${wholeMoney(step)}<br>${percent(step, income)}%</span>` : '')
    + `<span class="end" style="left:100%">${scaleMax === goal ? `${wholeMoney(goal)}<br>goal` : `${wholeMoney(scaleMax)} →<br>goal ${wholeMoney(goal)}`}</span>`;
  $('whatif-real').hidden = !withPlan;
  $('whatif-real').textContent = withPlan ? `≈ ${wholeMoney(base + likely)} realistically` : '';
  $('whatif-real').title = withPlan ? `Going by how likely you are to keep each part of your plan, about +${wholeMoney(likely)} instead of +${wholeMoney(withPlan)}.${sum.overlap >= 5 ? ` ${wholeMoney(sum.overlap)} is shared between changes on the same payments and counted once.` : ''}` : '';

  $('whatif-ideas-head').hidden = !ideas.length;
  $('whatif-list').replaceChildren(...ideas.map(idea => {
    const li = htmlEl('li', 'wi-row wi-card' + (idea.on ? ' on' : ''));
    li.title = idea.why;
    const label = htmlEl('label', 'wi-pick');
    const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: idea.on });
    box.addEventListener('change', () => { idea.toggle(box.checked); refreshWays(); });
    const chance = chanceLabel(idea.p);
    label.append(box,
      htmlEl('span', 'wi-text', `<strong>${escapeHtml(idea.title)}</strong><small>${escapeHtml(idea.meta)} · <em class="wi-chance ${chance.toLowerCase()}">${chance}</em></small>`),
      htmlEl('span', 'plus', `+${wholeMoney(idea.amount)}`));
    li.append(label);
    // Swipe left (or press Delete) to remove: out of your plan if it's on, and not suggested again.
    const remove = () => {
      if (idea.on) idea.toggle(false);
      if (idea.dismiss) idea.dismiss();
      else refreshWays();
    };
    attachSwipe(li, label, remove);
    box.addEventListener('keydown', event => { if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); remove(); } });
    return li;
  }));
  $('whatif-empty').hidden = hiddenOn <= 0;
  if (hiddenOn > 0) $('whatif-empty').textContent = `${hiddenOn === 1 ? '1 more is' : `${hiddenOn} more are`} already in your plan.`;

  $('whatif-goal').textContent = `Goal ${wholeMoney(goal)} a ${periodWord()} · ${savingsGoalShare()}%`;
  $('whatif-goal').title = base > 0 && goal > base * 2
    ? `${Math.round(goal / base)} times what you usually save. A smaller step you keep beats a big one you miss.` : '';
}

// The order is fixed for the visit, so ticking a card never moves it.
function waysOrder(ideas) {
  const known = feedView.waysOrder || (feedView.waysOrder = []);
  for (const i of ideas.slice().sort((a, b) => b.amount * b.p - a.amount * a.p)) if (!known.includes(i.key)) known.push(i.key);
  return i => known.indexOf(i.key);
}

// After a tick: only this card and your plan are redrawn, so the page stays where you are.
function refreshWays() {
  save();
  const { scope, patterns } = lastPatterns;
  safely('section: whatif', () => renderWhatIf(scope, patterns));
  safely('section: plan', () => renderPlan(scope));
}

// Drag a card sideways to remove it. Only a clearly horizontal drag counts, so scrolling the page still works;
// past the threshold it slides away, otherwise it springs back. The tap that ends a drag doesn't toggle the card.
const SWIPE_REMOVE_PX = 100;
function attachSwipe(row, layer, onRemove) {
  let start = null;
  let dx = 0;
  let swiping = false;
  let ignoreClickUntil = 0;
  layer.addEventListener('pointerdown', e => { start = { x: e.clientX, y: e.clientY, id: e.pointerId }; dx = 0; swiping = false; });
  layer.addEventListener('pointermove', e => {
    if (!start) return;
    const mx = e.clientX - start.x, my = e.clientY - start.y;
    if (!swiping) {
      if (Math.abs(my) > 10 && Math.abs(my) > Math.abs(mx)) { start = null; return; }
      if (Math.abs(mx) < 8 || Math.abs(mx) < Math.abs(my) * 1.5) return;
      swiping = true;
      row.classList.add('swiping');
      try { layer.setPointerCapture(start.id); } catch (err) { /* capture not available */ }
    }
    dx = Math.min(0, mx);
    layer.style.transform = `translateX(${dx}px)`;
    row.style.setProperty('--reveal', Math.min(1, -dx / SWIPE_REMOVE_PX).toFixed(2));
  });
  const end = () => {
    if (!start) return;
    start = null;
    if (!swiping) return;
    swiping = false;
    ignoreClickUntil = Date.now() + 400;
    row.classList.remove('swiping');
    if (-dx >= Math.min(SWIPE_REMOVE_PX, layer.offsetWidth * 0.4)) {
      row.classList.add('gone');
      layer.style.transform = 'translateX(-110%)';
      setTimeout(onRemove, 220);
    } else {
      layer.style.transform = '';
      row.style.removeProperty('--reveal');
    }
  };
  layer.addEventListener('pointerup', end);
  layer.addEventListener('pointercancel', end);
  layer.addEventListener('click', e => { if (Date.now() < ignoreClickUntil) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
}

$('whatif-goals').addEventListener('click', openGoals);

/* ---------- Your plan: following the changes you chose ---------- */

const PLAN_SLACK = 0.1;
// The first days of a period say little about the pace, so only going over the whole target counts then.
const PLAN_PACE_FROM_DAY = 7;

// Changes still on offer replace their earlier version; plan items whose pattern is gone stay until you remove them.
function savePlan(on, offered, quiet) {
  const old = state.settings.plan;
  const offeredIds = new Set(offered.map(c => c.id));
  const kept = old ? old.items.filter(i => !offeredIds.has(i.id)) : [];
  const items = [...kept, ...on.map(({ id, type, title, rule, target, amount }) => ({ id, type, title, rule, target: Math.round(target * 100) / 100, amount: Math.round(amount * 100) / 100 }))];
  state.settings.plan = items.length ? { since: old ? old.since : toISO(periodStart(currentIndex())), items } : null;
  if (quiet) return;
  save();
  // What you just took on stays in view for this visit.
  feedView.opened.add('plan');
  render();
  showToast(old ? 'Added to your plan.' : `Plan started. I'll follow it through ${periodName(currentIndex())}.`);
}

function planProgress(item, index) {
  const spent = sumOf(itemsInPeriod(index).filter(ruleMatch(item.rule)));
  const days = periodDays(index);
  const elapsed = elapsedDays(index);
  const pace = item.target * elapsed / days;
  const slack = Math.max(5, item.target * PLAN_SLACK);
  const status = spent > item.target + slack ? 'over' : elapsed >= PLAN_PACE_FROM_DAY && spent > pace + slack ? 'ahead' : 'ok';
  return { spent, pace, status, left: item.target - spent };
}

function renderPlan(scope) {
  const plan = state.settings.plan;
  const section = $('plan');
  safely('adapting rules', adaptRules);
  const ruleList = typeof rules === 'function' ? rules() : [];
  section.hidden = (!plan || !plan.items.length) && !ruleList.length;
  if (section.hidden) return;
  const cur = scope.cur;
  const rows = plan ? plan.items.map(item => ({ item, ...planProgress(item, cur) })) : [];
  const ruleRows = ruleList.map((r, i) => ({ r, i, s: ruleStatus(r) }));
  const ok = rows.filter(r => r.status === 'ok').length + ruleRows.filter(x => x.s.lastKept !== false).length;
  const count = rows.length + ruleRows.length;
  $('plan-eyebrow').textContent = `Your plan · ${periodName(cur)}, day ${elapsedDays(cur)} of ${periodDays(cur)}`;
  $('plan-title').textContent = ok === count
    ? (count === 1 ? 'On track' : count === 2 ? 'On track with both' : `On track with all ${count}`)
    : `On track with ${ok} of ${count}`;

  // How the plan went in the periods already finished.
  const past = [];
  if (plan) for (let k = findPeriodIndex(parseISO(plan.since)); k < cur; k++) {
    const kept = plan.items.filter(item => planProgress(item, k).status !== 'over').length;
    past.push(`${periodName(k)}: kept ${kept} of ${plan.items.length}`);
  }
  const worth = (plan ? plan.items.reduce((s, i) => s + (i.amount || 0), 0) : 0) + ruleList.reduce((s, r) => s + (r.monthly || 0), 0);
  $('plan-past').textContent = [past.slice(-2).join(' · '), worth ? `Worth about ${wholeMoney(worth)} a ${periodWord()} if you keep it.` : ''].filter(Boolean).join('. ');

  // The row is the track and its face slides away on a swipe left (or Delete), like the cards in What if.
  const swipeable = (li, face, label, run, open) => {
    face.tabIndex = 0;
    face.setAttribute('role', 'button');
    face.setAttribute('aria-label', `${label}. Swipe left or press Delete to remove it from your plan.`);
    attachSwipe(li, face, run);
    face.addEventListener('keydown', event => {
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); run(); }
      else if (open && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); open(); }
    });
    if (open) face.addEventListener('click', open);
    li.append(face);
  };
  $('plan-list').replaceChildren(...rows.map(({ item, spent, pace, status, left }) => {
    const li = htmlEl('li', `plan-row ${status}`);
    const face = htmlEl('div', 'plan-face');
    const scale = Math.max(item.target, spent, 1);
    const note = item.target < 1
      ? (spent < 1 ? 'None so far' : `${wholeMoney(spent)} so far, the plan was none`)
      : status === 'over' ? `${wholeMoney(-left)} over for the ${periodWord()}`
        : status === 'ahead' ? `Ahead of pace: ${wholeMoney(spent - pace)} more than planned by today`
          : `${wholeMoney(Math.max(0, left))} left`;
    face.innerHTML = `<div class="plan-top"><strong>${escapeHtml(item.title)}</strong><span>${wholeMoney(spent)}${item.target >= 1 ? ` <small>/ ${wholeMoney(item.target)}</small>` : ''}</span></div>`
      + `<div class="plan-bar"><i style="width:${Math.min(100, spent / scale * 100)}%"></i>${item.target >= 1 ? `<b style="left:${Math.min(100, pace / scale * 100)}%" title="Where you would be on pace today"></b>` : ''}</div>`
      + `<small class="plan-note">${escapeHtml(note)}</small>`;
    swipeable(li, face, item.title, () => removePlanItem(item.id),
      () => openSheet({ title: item.title, kind: 'Your plan', tone: status === 'ok' ? 'better' : 'worse', match: ruleMatch(item.rule), index: cur }));
    return li;
  }), ...ruleRows.map(({ r, i, s }) => {
    // Rules are judged day by day or week by week, so they show their record instead of a monthly bar.
    const li = htmlEl('li', `plan-row rule-row ${s.lastKept === false ? 'over' : s.today ? 'ahead' : 'ok'}`);
    const face = htmlEl('div', 'plan-face');
    const title = RULE_KINDS[r.kind].title(r);
    face.innerHTML = `<div class="plan-top"><strong>${escapeHtml(title)}</strong><span>${s.done ? `${s.kept}<small>/${s.done} kept</small>` : '<small>new</small>'}</span></div>`
      + `<small class="plan-note">${escapeHtml([s.done ? '' : 'Starts with your next upload', s.now, r.note].filter(Boolean).join(' · '))}</small>`;
    swipeable(li, face, title, () => removeRule(i));
    return li;
  }));
}

function removePlanItem(id, quiet) {
  const plan = state.settings.plan;
  if (!plan) return;
  plan.items = plan.items.filter(i => i.id !== id);
  if (!plan.items.length) state.settings.plan = null;
  if (quiet) return;
  save();
  render();
  showToast(state.settings.plan ? 'Removed from your plan.' : 'Plan stopped.');
}

$('plan-change').addEventListener('click', () => scrollToSection('whatif'));
$('plan-stop').addEventListener('click', () => {
  if (!confirm('Stop following your plan and your rules?')) return;
  state.settings.plan = null;
  state.settings.rules = [];
  save();
  render();
  showToast('Plan stopped.');
});

function openGoals() {
  openSetup(true);
  setupTabs.reveal($('goal-save'));
}

/* ---------- Your week: what the latest upload brought ---------- */

const WEEK_MAX_DAYS = 14;

function renderWeek(scope) {
  const asOf = dataAsOf();
  const card = $('week');
  card.hidden = !asOf;
  if (!asOf) return;
  // The window is what your last upload added; for history imported before that was tracked, the last 7 days of data.
  const latest = state.settings.lastImportAt;
  const fresh = latest ? state.transactions.filter(t => t.importedAt === latest && t.date) : [];
  let start = addDays(asOf, -6);
  let fromUpload = false;
  if (fresh.length) {
    const first = parseISO(fresh.map(eventDate).sort()[0]);
    start = first > addDays(asOf, -(WEEK_MAX_DAYS - 1)) ? first : addDays(asOf, -(WEEK_MAX_DAYS - 1));
    fromUpload = true;
  }
  const days = Math.round((asOf - start) / DAY_MS) + 1;
  const inWindow = t => { const d = parseISO(eventDate(t)); return d >= start && d <= asOf; };
  const items = state.transactions.filter(t => isSpend(t) && inWindow(t));
  const everyday = items.filter(t => !t.oneOff && t.amount < BIG_PAYMENT);
  const big = items.filter(t => !everyday.includes(t));
  const total = sumOf(everyday);
  const usual = avg(scope.usual.map(k => sumOf(itemsInPeriod(k).filter(t => isSpend(t) && !t.oneOff && t.amount < BIG_PAYMENT)) / periodDays(k))) * days;
  const span = `${dayShort(start)} – ${dayShort(asOf)}`;

  $('week-eyebrow').textContent = `${fromUpload ? 'Since your last upload' : `Your last ${days} days`} · ${span}`;
  $('week-title').textContent = `${wholeMoney(total)} of everyday spending`;
  const diff = total - usual;
  const parts = [`${plural(everyday.length, 'payment')}`];
  if (usual > 0) parts.push(Math.abs(diff) < Math.max(15, usual * 0.1) ? `about usual for ${days} days` : `${wholeMoney(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than usual for ${days} days`);
  if (big.length) parts.push(`plus ${plural(big.length, 'big payment')} of ${wholeMoney(sumOf(big))}`);
  const firstSeen = new Map();
  for (const t of state.transactions) if (isSpend(t)) { const k = txKey(t); if (!firstSeen.has(k) || t.date < firstSeen.get(k)) firstSeen.set(k, t.date); }
  const newOnes = [...new Set(items.filter(t => parseISO(firstSeen.get(txKey(t))) >= start).map(t => displayName(t.name)))];
  $('week-text').textContent = `${parts.join(', ')}.${newOnes.length ? ` New: ${newOnes.slice(0, 3).join(', ')}${newOnes.length > 3 ? ` and ${newOnes.length - 3} more` : ''}.` : ''}`;

  // Day by day, the biggest day in amber.
  const perDay = Array(days).fill(0);
  for (const t of everyday) perDay[Math.round((parseISO(eventDate(t)) - start) / DAY_MS)] += t.amount;
  const max = Math.max(...perDay, 1);
  const week = $('week-days');
  week.style.gridTemplateColumns = `repeat(${days}, 1fr)`;
  week.replaceChildren(...perDay.map((v, i) => {
    const date = addDays(start, i);
    const col = htmlEl('div', v === max && v > 0 ? 'hi' : '');
    const b = htmlEl('b', 'growy');
    b.style.cssText = `height:${Math.max(2, v / max * 100)}%;--i:${i}`;
    b.title = `${dayShort(date)}: ${wholeMoney(v)}`;
    col.append(b, days <= 7 ? date.toLocaleDateString(undefined, { weekday: 'short' }) : String(date.getDate()));
    return col;
  }));
  card.classList.add('in');

  const groups = groupOutflow(items).slice(0, 3);
  const top = groups.length ? groups[0].total : 1;
  $('week-top').replaceChildren(...groups.map(g => {
    const b = htmlEl('button', '', `<span>${escapeHtml(g.label)}</span><span>${wholeMoney(g.total)}</span><small>${g.items.length}×</small><i style="width:${g.total / top * 100}%"></i>`);
    b.type = 'button';
    b.addEventListener('click', () => openSheet(merchantSheet(g.key, g.label, findPeriodIndex(parseISO(g.items[0].date)))));
    const li = htmlEl('li');
    li.append(b);
    return li;
  }));

  const watch = lastPatterns.patterns.find(p => p.tone === 'worse');
  $('week-watch').hidden = !watch;
  if (watch) $('week-watch').textContent = `Watch: ${watch.title} (${watch.delta}).`;
}

/* ---------- Everything at once ---------- */

function renderHome() {
  const has = state.transactions.length > 0;
  $('empty-import').hidden = has;
  for (const id of ['hero', 'patterns-section']) $(id).hidden = !has;
  if (!has) { for (const id of ['whatif', 'week', 'plan', 'now', 'bills', 'jump', 'health', 'live']) $(id).hidden = true; return; }
  lastPatterns = safely('patterns', findPatterns) || { scope: patternScope(), patterns: [] };
  if (typeof annotateTriggers === 'function') safely('triggers', () => annotateTriggers(lastPatterns.patterns));
  if (typeof evolvePatterns === 'function') lastPatterns.patterns = safely('pattern life', () => evolvePatterns(lastPatterns.patterns, lastPatterns.scope), lastPatterns.patterns);
  lastPatterns.patterns = safely('your feed', () => personalise(lastPatterns.patterns), lastPatterns.patterns);
  lastPatterns.patterns = safely('right now', () => timelyPatterns(lastPatterns.patterns, homeContext(lastPatterns.scope)), lastPatterns.patterns);
  const moment = safely('section: now', () => renderNow(lastPatterns.scope, lastPatterns.patterns));
  if (moment) lastPatterns.patterns = safely('moment order', () => boostPatterns(lastPatterns.patterns, moment), lastPatterns.patterns);
  else { $('now').hidden = true; homeMoment = null; }
  safely('safe to spend', () => renderSafe(lastPatterns.scope));
  // Your weekly check-in joins whatever the moment is, once it's due by your own rhythm.
  if (moment && typeof checkinDue === 'function' && safely('check-in', checkinDue, false)) {
    const b = htmlEl('button', 'btn btn-secondary btn-sm', 'Weekly check-in · 1 min');
    b.type = 'button';
    b.addEventListener('click', openWeekly);
    $('now-actions').append(b);
  }
  // Last of all, one slot for something you rarely see.
  if (typeof explore === 'function') lastPatterns.patterns = safely('exploring', () => explore(lastPatterns.patterns), lastPatterns.patterns);
  // After every other ordering, so a fix that worked or a stage that just changed isn't pushed back down.
  if (typeof liftEvolved === 'function') lastPatterns.patterns = safely('pattern life', () => liftEvolved(lastPatterns.patterns), lastPatterns.patterns);
  const { scope } = lastPatterns;
  for (const [id, run] of [
    ['hero', () => renderHero(scope)],
    ['live', () => renderLive(scope)],
    ['bills', () => renderBills(scope)],
    ['week', () => renderWeek(scope)],
    ['health', () => renderHealth(scope, lastPatterns.patterns)],
    ['whatif', () => renderWhatIf(scope, lastPatterns.patterns)],
    ['plan', () => renderPlan(scope)],
    // Last, so it knows which sections have something to show.
    ['patterns-section', renderPatternFeed]
  ]) {
    // A section that fails is hidden rather than left half drawn.
    if (!safely('section: ' + id, () => { run(); return true; }, false)) $(id).hidden = true;
  }
  $('plan-change').hidden = $('whatif').hidden;
  renderSkipped();
  safely('your feed', renderTasteNote);
  if (typeof scheduleNudges === 'function') scheduleNudges().catch(err => console.error('Patterns: reminders were skipped.', err));
  safely('details sheet', refreshSheet);
}

// Says so quietly when something was left out, instead of failing silently.
function renderSkipped() {
  const note = $('skipped-note');
  if (!note) return;
  note.hidden = !skippedParts.length;
  note.textContent = skippedParts.length
    ? `${plural(skippedParts.length, 'insight')} couldn't be worked out from this data and ${skippedParts.length === 1 ? 'is' : 'are'} left out. Everything else is up to date.`
    : '';
}

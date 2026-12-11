/* How your data is processed: the path from a bank file to the feed, drawn from your own history.
   Lives in Settings → Data. The charts use small stand-ins for the real models so they stay quick and readable:
   a 2D projection of how you pay at each place, k-means day types, median/MAD outliers and a scored list of places
   that changed. Nothing here changes your data. */

const renderPipeline = (function () {
  const NS = 'http://www.w3.org/2000/svg';
  const S = (tag, attrs = {}, text) => {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    return n;
  };
  const H = (tag, cls, html) => { const n = document.createElement(tag); if (cls) n.className = cls; if (html != null) n.innerHTML = html; return n; };
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sum = a => a.reduce((s, v) => s + v, 0);
  const mean = a => (a.length ? sum(a) / a.length : 0);
  const mid = a => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
  const spread = a => { const m = mean(a); return Math.sqrt(mean(a.map(v => (v - m) ** 2))) || 1; };
  const two = n => String(n).padStart(2, '0');
  const iso = d => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  const day = s => new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  const shift = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const count = n => Math.round(n).toLocaleString();
  const money = n => (typeof wholeMoney === 'function' ? wholeMoney(n) : count(n));
  const CAT_COLOR = { needs: 'var(--cat-needs)', wants: 'var(--cat-wants)', savings: 'var(--cat-savings)', income: 'var(--chart-4)', ignore: 'var(--text-faint)', none: 'var(--chart-3)' };
  const CAT_LABEL = { needs: 'Needs', wants: 'Wants', savings: 'Savings', income: 'Income', ignore: 'Ignored', none: 'To sort' };
  const catOf = t => (CAT_COLOR[t.cat] ? t.cat : 'none');
  const SPEND = ['needs', 'wants', 'none'];
  const EVERYDAY = ['wants', 'none'];

  // Starts after the chart is in the page and painted once, so the transition has a first state to leave.
  const later = fn => requestAnimationFrame(() => requestAnimationFrame(fn));
  const grow = (node, axis, delay) => {
    node.style.transformBox = 'fill-box';
    node.style.transformOrigin = axis === 'scaleY' ? 'bottom' : 'left';
    node.style.transform = `${axis}(0)`;
    later(() => { node.style.transition = `transform 600ms var(--ease-out) ${delay}ms`; node.style.transform = 'none'; });
  };

  /* ---------- What each step produces, worked out from the current history ---------- */

  function compute() {
    const tx = state.transactions.filter(t => t && t.date && Number.isFinite(t.amount)).sort((a, b) => (a.date < b.date ? -1 : 1));
    if (!tx.length) return null;
    const first = day(tx[0].date), last = day(tx[tx.length - 1].date);
    const span = Math.max(1, Math.round((last - first) / 86400000) + 1);

    const byPlace = new Map();
    for (const t of tx) {
      const k = t.key || 'n:' + t.name;
      if (!byPlace.has(k)) byPlace.set(k, { key: k, name: (typeof displayName === 'function' ? displayName(t.name) : t.name) || k, cats: {}, tx: [] });
      const p = byPlace.get(k);
      p.tx.push(t);
      p.cats[catOf(t)] = (p.cats[catOf(t)] || 0) + 1;
    }
    const places = [...byPlace.values()];
    for (const p of places) {
      p.cat = Object.entries(p.cats).sort((a, b) => b[1] - a[1])[0][0];
      p.total = sum(p.tx.map(t => Math.abs(t.amount)));
    }

    const byDay = new Map();
    for (const t of tx) if (EVERYDAY.includes(catOf(t)) && !t.credit && t.amount > 0) {
      const d = t.spentOn || t.date;
      const e = byDay.get(d) || { total: 0, count: 0 };
      e.total += t.amount; e.count++;
      byDay.set(d, e);
    }
    const days = [];
    for (let d = shift(last, -Math.min(span - 1, 89)); d <= last; d = shift(d, 1)) days.push({ date: iso(d), ...(byDay.get(iso(d)) || { total: 0, count: 0 }) });

    const odd = [];
    for (const p of places) {
      const a = p.tx.filter(t => !t.credit && t.amount > 0).map(t => t.amount);
      if (a.length < 5) continue;
      const m = mid(a), mad = mid(a.map(v => Math.abs(v - m))) || m * 0.2 || 1;
      for (const t of p.tx) if (!t.credit && t.amount > 20 && 0.6745 * (t.amount - m) / mad > 3.5) odd.push({ t, name: p.name, usual: m });
    }

    const cut = iso(shift(last, -29));
    const months = Math.max(1, (span - 30) / 30);
    const movers = [];
    for (const p of places) {
      if (!SPEND.includes(p.cat)) continue;
      const recent = sum(p.tx.filter(t => t.date >= cut).map(t => t.amount));
      const usual = sum(p.tx.filter(t => t.date < cut).map(t => t.amount)) / months;
      if (usual < 5 && recent < 20) continue;
      const change = recent - usual;
      // The feed's starting weights: surprise, money at stake, and how much history backs it.
      const score = 0.45 * Math.min(1, Math.abs(change) / Math.max(10, usual)) + 0.35 * Math.min(1, Math.abs(change) / 150) + 0.2 * Math.min(1, p.tx.length / 30);
      movers.push({ name: p.name, recent, usual, change, score });
    }
    movers.sort((a, b) => b.score - a.score);

    return { tx, first, last, span, places, days, odd, movers: movers.slice(0, 6) };
  }

  /* ---------- Small statistics for the charts ---------- */

  function placeFeatures(p, span) {
    const amounts = p.tx.map(t => Math.abs(t.amount));
    const timed = p.tx.filter(t => t.time);
    return [
      Math.log1p(mean(amounts)),
      timed.length ? mean(timed.map(t => +t.time.slice(0, 2))) / 24 : 0.5,
      mean(p.tx.map(t => (day(t.date).getDay() % 6 === 0 ? 1 : 0))),
      mean(p.tx.map(t => day(t.date).getDate() / 31)),
      Math.log1p(p.tx.length / (span / 30)),
      amounts.length > 1 ? 1 - Math.min(1, spread(amounts) / (mean(amounts) || 1)) : 1
    ];
  }

  function project2d(X) {
    const d = X[0].length;
    const mu = Array.from({ length: d }, (_, i) => mean(X.map(x => x[i])));
    const sd = Array.from({ length: d }, (_, i) => spread(X.map(x => x[i])));
    const Z = X.map(x => x.map((v, i) => (v - mu[i]) / sd[i]));
    const C = Array.from({ length: d }, (_, i) => Array.from({ length: d }, (_, j) => mean(Z.map(z => z[i] * z[j]))));
    const axes = [];
    for (let c = 0; c < 2; c++) {
      let v = Array.from({ length: d }, (_, i) => (i === c ? 1 : 0.3));
      for (let it = 0; it < 100; it++) {
        const w = C.map(row => sum(row.map((x, j) => x * v[j])));
        const n = Math.hypot(...w) || 1;
        v = w.map(x => x / n);
      }
      const lambda = sum(C.map((row, i) => v[i] * sum(row.map((x, j) => x * v[j]))));
      axes.push(v);
      for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) C[i][j] -= lambda * v[i] * v[j];
    }
    return Z.map(z => axes.map(v => sum(z.map((x, i) => x * v[i]))));
  }

  function clusters(X, k) {
    const order = X.map((x, i) => [x[0], i]).sort((a, b) => a[0] - b[0]);
    let C = Array.from({ length: k }, (_, c) => X[order[Math.floor((c + 0.5) / k * order.length)][1]].slice());
    let labels = [];
    for (let it = 0; it < 30; it++) {
      labels = X.map(x => { let best = 0, bd = Infinity; C.forEach((c, j) => { const dd = sum(c.map((v, i) => (v - x[i]) ** 2)); if (dd < bd) { bd = dd; best = j; } }); return best; });
      C = C.map((c, j) => { const m = X.filter((_, i) => labels[i] === j); return m.length ? c.map((_, i) => mean(m.map(x => x[i]))) : c; });
    }
    return { labels, C };
  }

  const legend = items => {
    const lg = H('div', 'pipe-legend');
    for (const [label, color, round] of items) lg.append(H('span', '', `<i style="background:${color}${round ? ';border-radius:50%' : ''}"></i>${esc(label)}`));
    return lg;
  };
  const caption = text => H('p', 'pipe-caption', esc(text));

  /* ---------- The five steps ---------- */

  const STEPS = [
    {
      title: 'Import', unit: 'payments', count: d => d.tx.length,
      text: 'Your bank file is decoded (UTF-8 or Windows-1250) and parsed. The date, amount, account and description columns are recognised from the header and the values, and card payments are unpacked into the real moment and place of the purchase.',
      tech: ['Column detection', 'Date order', 'Card text', 'No duplicates'],
      stats: d => [['From', d.tx[0].date], ['To', d.tx[d.tx.length - 1].date], ['With a time', count(d.tx.filter(t => t.time).length)]],
      // Not a picture of the import: the imported payments themselves, to search and re-sort.
      viz: box => box.append($('data-lists'))
    },
    {
      title: 'Sort', unit: 'places', count: d => d.places.length,
      text: 'Payments are grouped into places and accounts. Regular payments are found from the history, and a small model learns from your answers whether a place is a fixed cost (a need) or a want. Each answer retrains it.',
      tech: ['Merchant grouping', 'Regular payments', 'Needs model', 'Your answers'],
      stats: d => [['Places and accounts', count(d.places.length)], ['Still to sort', count(d.tx.filter(t => catOf(t) === 'none').length)]],
      viz: (box, d) => {
        const cats = Object.keys(CAT_COLOR);
        const totals = cats.map(c => sum(d.tx.filter(t => catOf(t) === c).map(t => Math.abs(t.amount))));
        const all = sum(totals) || 1;
        const W = 360, top = d.places.filter(p => p.cat !== 'income' && p.cat !== 'ignore').sort((a, b) => b.total - a.total).slice(0, 7);
        const svg = S('svg', { viewBox: `0 0 ${W} ${40 + top.length * 26}`, role: 'img', 'aria-label': 'Money per bucket and the biggest places' });
        let x = 0;
        cats.forEach((c, i) => {
          const w = totals[i] / all * W;
          if (w > 0) { const r = S('rect', { x, y: 0, width: Math.max(1, w - 2), height: 18, rx: 5, fill: CAT_COLOR[c] }); grow(r, 'scaleX', i * 60); svg.append(r); }
          x += w;
        });
        const max = top.length ? top[0].total : 1;
        top.forEach((p, i) => {
          const y = 36 + i * 26, w = p.total / max * (W - 160);
          svg.append(S('text', { x: 0, y: y + 12, class: 'pipe-label' }, p.name.length > 14 ? p.name.slice(0, 13) + '…' : p.name));
          const bar = S('rect', { x: 100, y, width: Math.max(2, w), height: 16, rx: 4, fill: CAT_COLOR[p.cat] });
          grow(bar, 'scaleX', 200 + i * 50);
          svg.append(bar, S('text', { x: 106 + w, y: y + 12, class: 'pipe-label' }, money(p.total)));
        });
        box.append(svg, legend(cats.filter((_, i) => totals[i] > 0).map(c => [CAT_LABEL[c], CAT_COLOR[c]])), caption('How your money splits across buckets, and the places that carry the most of it.'));
      }
    },
    {
      title: 'Map', unit: 'places mapped', count: d => d.places.filter(p => p.tx.length >= 2).length,
      text: 'Every place becomes a point in a small space learned only from your history: how you pay there (time, weekday, amount, how often) and what you pay around it. Places close together behave alike, which helps with guesses, similar places and spotting trips.',
      tech: ['Behaviour features', 'Co-occurrence (PPMI)', '8 dimensions', 'Similar names'],
      stats: d => [['Places mapped', count(d.places.filter(p => p.tx.length >= 2).length)], ['Shown in', '2 of 8 dimensions']],
      viz: (box, d) => {
        const ps = d.places.filter(p => p.tx.length >= 2);
        if (ps.length < 3) { box.append(caption('A few more places are needed before there is a map to draw.')); return; }
        const P = project2d(ps.map(p => placeFeatures(p, d.span)));
        const W = 360, Ht = 300, m = 18;
        const xs = P.map(p => p[0]), ys = P.map(p => p[1]);
        const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        const sx = v => m + (v - x0) / ((x1 - x0) || 1) * (W - 2 * m);
        const sy = v => m + (v - y0) / ((y1 - y0) || 1) * (Ht - 2 * m);
        const maxT = Math.max(...ps.map(p => p.total)) || 1;
        const svg = S('svg', { viewBox: `0 0 ${W} ${Ht}`, role: 'img', 'aria-label': 'Map of your places by how you pay there' });
        svg.append(S('rect', { x: 0, y: 0, width: W, height: Ht, rx: 12, fill: 'var(--surface-alt)' }));
        ps.forEach((_, i) => {
          let best = -1, bd = Infinity;
          P.forEach((q, j) => { if (j !== i) { const dd = Math.hypot(q[0] - P[i][0], q[1] - P[i][1]); if (dd < bd) { bd = dd; best = j; } } });
          if (best >= 0) svg.append(S('line', { x1: sx(P[i][0]), y1: sy(P[i][1]), x2: sx(P[best][0]), y2: sy(P[best][1]), stroke: 'var(--border-strong)', 'stroke-width': 1 }));
        });
        const named = new Set(ps.map((p, i) => [p.total, i]).sort((a, b) => b[0] - a[0]).slice(0, 8).map(x => x[1]));
        ps.forEach((p, i) => {
          const r = 4 + 9 * Math.sqrt(p.total / maxT), cx = sx(P[i][0]), cy = sy(P[i][1]);
          const c = S('circle', { cx, cy, r, fill: CAT_COLOR[p.cat], 'fill-opacity': 0.85, stroke: 'var(--surface)', 'stroke-width': 1.5 });
          c.append(S('title', {}, `${p.name} · ${p.tx.length} payments · ${money(p.total)}`));
          // Points fly out from the centre to where the projection puts them.
          c.style.transform = `translate(${W / 2 - cx}px, ${Ht / 2 - cy}px)`;
          later(() => { c.style.transition = `transform 800ms var(--ease-out) ${i * 15}ms`; c.style.transform = 'none'; });
          svg.append(c);
          if (named.has(i)) {
            const flip = cx > W - 90;
            svg.append(S('text', { x: flip ? cx - r - 3 : cx + r + 3, y: cy + 4, 'text-anchor': flip ? 'end' : 'start', class: 'pipe-label' }, p.name.slice(0, 14)));
          }
        });
        box.append(svg, legend([...new Set(ps.map(p => p.cat))].map(c => [CAT_LABEL[c], CAT_COLOR[c]])), caption('Each dot is a place, placed by how you pay there and drawn in 2D. Lines join each place to its closest neighbour. Bigger dots carry more money.'));
      }
    },
    {
      title: 'Models', unit: 'models', count: () => 11,
      text: 'Eleven small models retrain in milliseconds whenever your data changes: daily spending (ridge regression), unusual payments (median and MAD), day types (k-means), slip risk and card clicks (logistic regression), your weekly rhythm (Holt-Winters), forecast ranges (bootstrap) and change points (permutation test).',
      tech: ['Ridge', 'Logistic', 'k-means', 'Holt-Winters', 'Bootstrap', 'Change points'],
      stats: d => [['Days modelled', count(d.days.length)], ['Everyday spend a day', money(mean(d.days.map(x => x.total)))], ['Unusual payments', count(d.odd.length)]],
      viz: (box, d) => {
        const days = d.days.slice(-60);
        if (days.length < 7) { box.append(caption('A week of everyday spending is needed before there is anything to model.')); return; }
        const X = days.map(x => [Math.log1p(x.total), x.count]);
        const z = X[0].map((_, i) => ({ m: mean(X.map(x => x[i])), s: spread(X.map(x => x[i])) }));
        const { labels, C } = clusters(X.map(x => x.map((v, i) => (v - z[i].m) / z[i].s)), 3);
        const rank = C.map((c, j) => [c[0], j]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
        const NAMES = ['Quiet day', 'Usual day', 'Big day'], COLORS = ['var(--border-strong)', 'var(--chart-4)', 'var(--chart-1)'];
        const type = j => rank.indexOf(j);
        const W = 360, Ht = 200, top = 14, base = Ht - 24;
        const max = Math.max(...days.map(x => x.total)) || 1, bw = W / days.length;
        const y = v => base - v / max * (base - top);
        const svg = S('svg', { viewBox: `0 0 ${W} ${Ht}`, role: 'img', 'aria-label': 'Everyday spending per day, by day type' });
        days.forEach((x, i) => {
          const r = S('rect', { x: i * bw + 0.5, y: y(x.total), width: Math.max(1, bw - 1), height: base - y(x.total), rx: 1.5, fill: COLORS[type(labels[i])] });
          r.append(S('title', {}, `${x.date}: ${money(x.total)} · ${x.count} payments · ${NAMES[type(labels[i])]}`));
          grow(r, 'scaleY', i * 5);
          svg.append(r);
        });
        const avg7 = days.map((_, i) => mean(days.slice(Math.max(0, i - 6), i + 1).map(x => x.total)));
        const line = S('path', { d: avg7.map((v, i) => `${i ? 'L' : 'M'}${(i + 0.5) * bw},${y(v)}`).join(''), fill: 'none', stroke: 'var(--text)', 'stroke-width': 2, pathLength: 1 });
        line.style.strokeDasharray = 1; line.style.strokeDashoffset = 1;
        later(() => { line.style.transition = 'stroke-dashoffset 1400ms var(--ease-out)'; line.style.strokeDashoffset = 0; });
        svg.append(line);
        for (const o of d.odd) {
          const i = days.findIndex(x => x.date === (o.t.spentOn || o.t.date));
          if (i < 0) continue;
          const c = S('circle', { cx: (i + 0.5) * bw, cy: y(days[i].total) - 8, r: 4, fill: 'var(--danger)' });
          c.append(S('title', {}, `Unusual: ${o.name} ${money(o.t.amount)}, usually ${money(o.usual)}`));
          svg.append(c);
        }
        svg.append(S('line', { x1: 0, x2: W, y1: base, y2: base, stroke: 'var(--border)' }),
          S('text', { x: 0, y: Ht - 6, class: 'pipe-label' }, days[0].date),
          S('text', { x: W, y: Ht - 6, 'text-anchor': 'end', class: 'pipe-label' }, days[days.length - 1].date));
        box.append(svg, legend([
          ...NAMES.map((n, i) => [`${n} (${labels.filter(l => type(l) === i).length})`, COLORS[i]]),
          ['7-day level', 'var(--text)'], ['Unusual payment', 'var(--danger)', true]
        ]), caption('Everyday spending per day for the last 60 days, without bills or income. Bars are coloured by day type; red dots are payments far above what that place usually costs.'));
      }
    },
    {
      title: 'Feed', unit: 'cards', count: d => d.movers.length,
      text: 'Detectors turn what the models found into patterns: habits running high, what sets them off, life changes. Each card is scored on urgency, money at stake and how unusual it is, with weights that learn from what you open and what actually helped.',
      tech: ['Patterns', 'Triggers', 'Forecast', 'Learned weights'],
      stats: d => [['Starting weights', '0.45 · 0.35 · 0.20']],
      viz: (box, d) => {
        if (!d.movers.length) { box.append(caption('No place has moved enough from its usual month to make a card yet.')); return; }
        const list = H('ol', 'pipe-cards');
        d.movers.forEach((mv, i) => {
          const up = mv.change > 0;
          const li = H('li', '', `<span class="pipe-score">#${i + 1} · ${mv.score.toFixed(2)}</span><small>${up ? 'Running high' : 'Improving'}</small><b>${esc(mv.name)}</b><span><em class="${up ? 'is-up' : 'is-down'}">${up ? '+' : '−'}${money(Math.abs(mv.change))}</em> last 30 days ${money(mv.recent)}, usually ${money(mv.usual)}</span>`);
          li.style.opacity = 0; li.style.transform = 'translateY(6px)';
          setTimeout(() => { li.style.transition = 'opacity 400ms, transform 400ms'; li.style.opacity = 1; li.style.transform = 'none'; }, 70 * i);
          list.append(li);
        });
        box.append(list, caption('Places compared with their own usual month, ranked by surprise (0.45), money at stake (0.35) and how much history backs it (0.20): the weights the feed starts from before it learns yours.'));
      }
    }
  ];

  /* ---------- Drawing ---------- */

  let data = null;
  let selected = 0;
  let moreOpen = false;

  // The lists are live parts of the app; they go back to their hidden holder before the detail is rebuilt.
  const parkLists = () => { const lists = $('data-lists'); if (lists && lists.parentElement !== $('data-lists-park')) $('data-lists-park').append(lists); };

  function showStep(i) {
    selected = i;
    const root = $('pipe');
    root.querySelectorAll('.pipe-step').forEach((b, j) => { b.classList.toggle('is-selected', j === i); b.setAttribute('aria-selected', String(j === i)); });
    const st = STEPS[i];
    const detail = $('pipe-detail');
    parkLists();
    detail.replaceChildren();
    const viz = H('div', 'pipe-viz');
    detail.append(viz);
    safely('pipeline: ' + st.title, () => st.viz(viz, data));
    // The chart tells the story; the explanation stays one tap away so the Data tab doesn't run long.
    const more = H('details', 'pipe-more');
    more.append(H('summary', '', 'How this step works'));
    more.append(H('p', 'flow-sub', esc(st.text)));
    more.append(H('div', 'pipe-tech', st.tech.map(t => `<span>${esc(t)}</span>`).join('')));
    more.append(H('dl', 'pipe-stats', st.stats(data).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')));
    more.open = moreOpen;
    more.addEventListener('toggle', () => { moreOpen = more.open; });
    detail.append(more);
  }

  function render() {
    const root = $('pipe');
    if (!root) return;
    data = safely('pipeline data', compute, null);
    $('pipe-empty').hidden = !!data;
    $('pipe-body').hidden = !data;
    if (!data) { parkLists(); return; }
    const list = $('pipe-steps');
    list.replaceChildren(...STEPS.map((st, i) => {
      const b = H('button', 'pipe-step', `<small>${i + 1}</small><span>${st.title}</span><strong>${count(st.count(data))}</strong><em>${st.unit}</em>`);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.addEventListener('click', () => showStep(i));
      return b;
    }));
    showStep(Math.min(selected, STEPS.length - 1));
  }

  // Lets a link open a step directly, e.g. "Explore all transactions" opens step 1 with its lists.
  render.step = i => { render(); if (data) showStep(i); };

  return render;
})();

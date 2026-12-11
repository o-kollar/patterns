/* Split a purchase by the items you bought, for example groceries, an energy drink and cigarettes in one Billa
   receipt. Each item gets its own transaction and bucket, so every total and chart keeps working unchanged. */

const SPLIT_CATS = ['needs', 'wants', 'savings'];
const SPLIT_PART_MARK = '#split';

/* ---------- Parts of one purchase ---------- */

const purchaseParts = item => (item.split ? state.transactions.filter(t => t.split === item.split) : [item]);
const purchaseTotal = item => Math.round(sumOf(purchaseParts(item)) * 100) / 100;
const purchaseId = item => item.split || item.id;

// The part that keeps the importId from the bank file, so importing the same file again skips the purchase.
const purchaseBase = parts => parts.find(t => !String(t.importId || '').includes(SPLIT_PART_MARK)) || parts[0];

// Turns a purchase back into one transaction with the full amount.
function collapsePurchase(item) {
  const parts = purchaseParts(item);
  const base = purchaseBase(parts);
  const total = purchaseTotal(item);
  state.transactions = state.transactions.filter(t => t === base || !parts.includes(t));
  delete base.split;
  delete base.label;
  base.amount = total;
  return base;
}

// Replaces a purchase with one transaction per item. parts: [{ label, cat, amount }] adding up to the total.
function applyItems(item, { name, date, total, parts }) {
  const old = purchaseParts(item);
  const base = purchaseBase(old);
  state.transactions = state.transactions.filter(t => t === base || !old.includes(t));
  if (base.date !== date) delete base.spentOn;
  Object.assign(base, { name, date });

  const [first, ...others] = parts;
  if (!others.length) {
    delete base.split;
    delete base.label;
    base.amount = total;
    base.cat = first.cat;
    return [base];
  }

  const splitId = base.split || makeId();
  Object.assign(base, { split: splitId, cat: first.cat, amount: first.amount });
  if (first.label) base.label = first.label; else delete base.label;
  const extra = others.map((part, i) => {
    const added = { id: makeId(), name, date, key: base.key, split: splitId, cat: part.cat, amount: part.amount };
    if (part.label) added.label = part.label;
    if (base.importId) added.importId = `${base.importId}${SPLIT_PART_MARK}${i + 2}`;
    if (base.time) { added.time = base.time; added.spentOn = base.spentOn; }
    return added;
  });
  state.transactions.push(...extra);
  return [base, ...extra];
}

function removePurchase(item) {
  for (const part of purchaseParts(item)) removeTransaction(part);
}

// Every other purchase from the same merchant that is a single transaction; itemised purchases are left alone.
function otherPurchases(item) {
  const seen = new Set([purchaseId(item)]);
  const result = [];
  for (const t of state.transactions) {
    if (!item.key || t.key !== item.key || t.split || isCredit(t) !== isCredit(item) || seen.has(t.id)) continue;
    seen.add(t.id);
    result.push(t);
  }
  return result;
}

/* ---------- Editor section ---------- */

const toCents = value => Math.round(parseFloat(value) * 100);

function bucketSelect(value, label) {
  const select = el('select', 'split-input split-select');
  select.setAttribute('aria-label', label);
  for (const cat of SPLIT_CATS) select.append(new Option(BUCKET_LABELS[cat], cat));
  select.value = SPLIT_CATS.includes(value) ? value : 'needs';
  return select;
}

function buildSplitLine({ first, label, amount, cat }, onChange, onRemove) {
  const row = el('div', 'split-line' + (first ? ' is-rest' : ''));
  const name = el('input', 'split-input');
  name.type = 'text';
  name.maxLength = 40;
  name.autocomplete = 'off';
  name.value = label || '';
  name.placeholder = first ? 'Everything else' : 'Item, for example Energy drink';
  name.setAttribute('aria-label', first ? 'Name for the rest of the purchase' : 'Item name');

  const top = el('div', 'split-line-top');
  top.append(name);
  let remove = null;
  if (!first) {
    remove = el('button', 'btn btn-ghost btn-sm split-remove', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove this item');
    top.append(remove);
  }

  const bottom = el('div', 'split-line-bottom');
  let amountControl;
  if (first) {
    amountControl = el('output', 'split-input split-rest');
    amountControl.setAttribute('aria-label', 'Amount left for the rest of the purchase');
  } else {
    amountControl = el('input', 'split-input');
    amountControl.type = 'number';
    amountControl.min = '0.01';
    amountControl.step = '0.01';
    amountControl.inputMode = 'decimal';
    amountControl.placeholder = 'Amount';
    amountControl.setAttribute('aria-label', 'Item amount');
    if (amount) amountControl.value = amount;
  }
  const bucket = bucketSelect(cat, first ? 'Bucket for the rest' : 'Item bucket');
  bottom.append(amountControl, bucket);
  row.append(top, bottom);

  for (const control of [name, amountControl, bucket]) control.addEventListener('input', onChange);
  bucket.addEventListener('change', onChange);
  if (remove) remove.addEventListener('click', () => onRemove(row));
  return { row, name, amount: amountControl, bucket, first };
}

// The "Split by items" part of the transaction editor. totalOf() returns the full purchase amount in euros.
function buildSplitSection(item, totalOf, mainBucket, onToggle) {
  const parts = purchaseParts(item);
  const root = el('div', 'split-section');
  const toggle = el('button', 'btn btn-ghost btn-sm split-toggle');
  toggle.type = 'button';
  const panel = el('div', 'split-panel');
  panel.id = `split-panel-${Math.random().toString(36).slice(2, 7)}`;
  toggle.setAttribute('aria-controls', panel.id);

  const list = el('div', 'split-lines');
  const summary = el('p', 'split-summary');
  summary.setAttribute('aria-live', 'polite');
  const add = el('button', 'btn btn-secondary btn-sm', 'Add item');
  add.type = 'button';

  const lines = [];
  const update = () => {
    const rest = toCents(totalOf()) - lines.slice(1).reduce((sum, l) => sum + (toCents(l.amount.value) || 0), 0);
    lines[0].amount.textContent = money(rest / 100);
    summary.textContent = rest < 0
      ? `The items add up to ${money(-rest / 100)} more than the purchase.`
      : rest === 0 ? 'The items add up to the whole purchase.' : `${money(rest / 100)} stays in ${BUCKET_LABELS[lines[0].bucket.value]}${lines[0].name.value.trim() ? ` as ${lines[0].name.value.trim()}` : ''}.`;
    summary.classList.toggle('is-error', rest < 0);
  };
  const addLine = data => {
    const line = buildSplitLine({ first: false, ...data }, update, row => {
      lines.splice(lines.findIndex(l => l.row === row), 1);
      row.remove();
      update();
    });
    lines.push(line);
    list.append(line.row);
    return line;
  };

  const base = purchaseBase(parts);
  const firstLine = buildSplitLine({ first: true, label: parts.length > 1 ? base.label : '', cat: parts.length > 1 ? base.cat : mainBucket.value }, update);
  lines.push(firstLine);
  list.append(firstLine.row);
  for (const part of parts.filter(p => p !== base)) addLine({ label: part.label, amount: part.amount, cat: part.cat });

  add.addEventListener('click', () => { addLine({ cat: lines[0].bucket.value === 'wants' ? 'needs' : 'wants' }).name.focus(); update(); });
  panel.append(
    el('p', 'amber-form-footer', 'Bought different things in one go? Add the items that belong to another bucket. The rest stays where it is.'),
    list, summary, add
  );

  let open = parts.length > 1;
  const setOpen = value => {
    open = value;
    panel.hidden = !open;
    toggle.textContent = open ? 'Use a single bucket instead' : 'Split by items';
    toggle.setAttribute('aria-expanded', String(open));
    if (open) {
      if (parts.length === 1 && lines.length === 1) {
        lines[0].bucket.value = SPLIT_CATS.includes(mainBucket.value) ? mainBucket.value : 'needs';
        addLine({ cat: lines[0].bucket.value === 'wants' ? 'needs' : 'wants' });
      }
      update();
    }
    onToggle(open);
  };
  toggle.addEventListener('click', () => setOpen(!open));
  root.append(toggle, panel);
  setOpen(open);

  // Returns the parts to save, or an error message and the control to focus.
  const read = () => {
    const total = toCents(totalOf());
    const items = lines.slice(1);
    for (const line of items) {
      const cents = toCents(line.amount.value);
      if (!(cents > 0)) return { error: 'Enter an amount for every item, or remove the empty ones.', focus: line.amount };
    }
    const rest = total - items.reduce((sum, l) => sum + toCents(l.amount.value), 0);
    if (rest < 0) return { error: 'The items add up to more than the purchase.', focus: items[items.length - 1].amount };
    const result = items.map(l => ({ label: l.name.value.trim(), cat: l.bucket.value, amount: toCents(l.amount.value) / 100 }));
    if (rest > 0) result.unshift({ label: lines[0].name.value.trim(), cat: lines[0].bucket.value, amount: rest / 100 });
    return { parts: result };
  };

  return { root, isOpen: () => open, update, read };
}

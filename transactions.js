/* Transactions list (Settings → Data, step 1): search and inline editing. */

const TX_PAGE = 50;
// Settings shows a short list first so the Data tab stays scannable; "Show more" then adds whole pages.
const TX_FIRST = 10;
const BUCKET_LABELS = { needs: 'Needs', wants: 'Wants', savings: 'Savings', income: 'Income', ignore: 'Not counted', none: 'To review' };

const txView = { search: '', limit: TX_FIRST, editingId: null, detailKeys: new Set() };

const isCredit = item => item.credit === true || item.cat === 'income';
const txKey = item => item.key || 'n:' + item.name;

function resetTransactionView() {
  txView.limit = TX_FIRST;
  txView.editingId = null;
}

function bucketChoices(item) {
  return isCredit(item) ? ['income', 'ignore', 'savings', 'needs', 'wants'] : ['needs', 'wants', 'savings', 'ignore'];
}

function removeTransaction(item) {
  state.transactions = state.transactions.filter(t => t.id !== item.id);
  // Remember removed imports so importing the same file again does not bring them back.
  if (item.importId) state.removedImportIds.push(item.importId);
}

/* ---------- Transaction rows and editor ---------- */

function renderTxRow(item) {
  const li = el('li', 'tx-row');
  li.dataset.cat = item.cat;

  const open = el('button', 'tx-open');
  open.type = 'button';
  open.setAttribute('aria-label', `Edit ${item.name}, ${money(item.amount)}`);

  const main = el('span', 'tx-main');
  main.append(el('strong', 'tx-name', listName(item.name)));
  const meta = el('span', 'tx-meta');
  meta.append(el('span', 'tx-dot'));
  const partNote = item.split ? ` · part of ${money(purchaseTotal(item))}` : '';
  const labelNote = item.label ? ` · ${item.label}` : '';
  meta.append(`${item.date ? parseISO(item.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ' · ' : ''}${BUCKET_LABELS[item.cat] || item.cat}${labelNote}${partNote}${item.amount < 0 ? ' · money back' : ''}${item.oneOff ? ' · one-off' : ''}`);
  main.append(meta);

  const amount = el('span', 'tx-amount' + (item.cat === 'income' ? ' is-income' : item.cat === 'ignore' ? ' is-muted' : ''), (item.cat === 'income' ? '+' : '') + money(item.amount));
  open.append(main, amount);
  open.addEventListener('click', () => {
    txView.editingId = item.id;
    renderTransactions();
    const editor = document.querySelector('.tx-editor');
    if (editor) {
      editor.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      editor.querySelector('input').focus({ preventScroll: true });
    }
  });
  li.append(open);
  return li;
}

function editorRow(labelText, id, control) {
  const row = el('div', 'amber-form-row');
  const label = el('label', 'amber-form-label', labelText);
  label.htmlFor = id;
  control.id = id;
  control.classList.add('amber-control');
  row.append(label, control);
  return row;
}

function renderTxEditor(item) {
  const li = el('li', 'tx-editor');

  const date = el('input');
  date.type = 'date';
  date.value = item.date || toISO(periodStart(viewIndex));
  const name = el('input');
  name.type = 'text';
  name.maxLength = 60;
  name.value = item.name;
  name.autocomplete = 'off';
  const amount = el('input');
  amount.type = 'number';
  amount.min = '0.01';
  amount.step = '0.01';
  amount.inputMode = 'decimal';
  amount.value = isCredit(item) ? Math.abs(item.amount) : purchaseTotal(item);
  const bucket = el('select');
  for (const choice of bucketChoices(item)) bucket.append(new Option(BUCKET_LABELS[choice], choice));
  bucket.value = item.cat;

  const bucketRow = editorRow('Bucket', 'tx-edit-bucket', bucket);
  const group = el('div', 'amber-form-group');
  group.append(
    editorRow('Date', 'tx-edit-date', date),
    editorRow('Description', 'tx-edit-name', name),
    editorRow('Amount', 'tx-edit-amount', amount),
    bucketRow
  );

  const sameMerchant = item.key ? new Set(state.transactions.filter(t => t.key === item.key).map(purchaseId)).size : 0;
  let applyAll = null;
  let applyLabel = null;
  const form = el('form', 'tx-form');
  form.noValidate = true;
  form.append(group);

  // Spending can be split by the items bought; money coming in cannot.
  let splitUi = null;
  if (!isCredit(item)) {
    splitUi = buildSplitSection(item, () => Math.round(parseFloat(amount.value) * 100) / 100 || 0, bucket, open => {
      bucketRow.hidden = open;
      if (applyLabel) applyLabel.hidden = open;
    });
    amount.addEventListener('input', () => splitUi.update());
    form.append(splitUi.root);
  }

  // A one-off (a sofa, a holiday) stays in its own month but is left out of what a usual month costs.
  let oneOffBox = null;
  if (!isCredit(item)) {
    const oneOffLabel = el('label', 'import-check');
    oneOffBox = el('input');
    oneOffBox.type = 'checkbox';
    oneOffBox.checked = purchaseParts(item).some(t => t.oneOff);
    const text = el('span', '', 'One-off payment');
    text.append(el('small', '', 'Left out of your usual month, so forecasts and comparisons are not thrown off by it.'));
    oneOffLabel.append(oneOffBox, text);
    form.append(oneOffLabel);
  }

  if (sameMerchant > 1) {
    applyLabel = el('label', 'import-check');
    applyAll = el('input');
    applyAll.type = 'checkbox';
    const text = el('span', '', `Apply description and bucket to all ${sameMerchant} transactions from this merchant`);
    text.append(el('small', '', 'Also remembered for future imports.'));
    applyLabel.append(applyAll, text);
    applyLabel.hidden = !!(splitUi && splitUi.isOpen());
    form.append(applyLabel);
  }

  const error = el('p', 'amber-form-footer amber-field-error');
  error.setAttribute('role', 'alert');
  error.hidden = true;

  const actions = el('div', 'tx-actions');
  const saveBtn = el('button', 'btn btn-primary btn-sm', 'Save');
  saveBtn.type = 'submit';
  const cancel = el('button', 'btn btn-ghost btn-sm', 'Cancel');
  cancel.type = 'button';
  const remove = el('button', 'btn btn-danger btn-sm', 'Delete');
  remove.type = 'button';
  actions.append(saveBtn, cancel, remove);
  form.append(error, actions);

  cancel.addEventListener('click', () => { txView.editingId = null; renderTransactions(); });
  remove.addEventListener('click', () => {
    const parts = purchaseParts(item);
    const what = parts.length > 1 ? `"${item.name}" (${money(purchaseTotal(item))}, ${parts.length} parts)` : `"${item.name}" (${money(item.amount)})`;
    if (!confirm(`Delete ${what}?`)) return;
    removePurchase(item);
    txView.editingId = null;
    save();
    render();
    showToast('Transaction deleted');
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const newName = name.value.trim();
    const newAmount = Math.round(parseFloat(amount.value) * 100) / 100;
    const problem = !newName ? ['Enter a description.', name]
      : !(newAmount > 0) ? ['Enter an amount greater than zero.', amount]
        : !date.value ? ['Pick a date.', date] : null;
    if (problem) {
      error.textContent = problem[0];
      error.hidden = false;
      problem[1].focus();
      return;
    }

    let savedParts;
    if (splitUi && splitUi.isOpen()) {
      const split = splitUi.read();
      if (split.error) {
        error.textContent = split.error;
        error.hidden = false;
        split.focus.focus();
        return;
      }
      // An edited date replaces the original purchase date used for the weekday patterns.
      savedParts = applyItems(item, { name: newName, date: date.value, total: newAmount, parts: split.parts });
    } else {
      const base = collapsePurchase(item);
      if (base.date !== date.value) delete base.spentOn;
      Object.assign(base, { name: newName, amount: newAmount, date: date.value });
      setCategory(base, bucket.value);
      savedParts = [base];
      if (applyAll && applyAll.checked) {
        for (const other of otherPurchases(base)) {
          other.name = newName;
          setCategory(other, bucket.value);
        }
        if (bucket.value !== 'none') state.merchantRules[base.key] = bucket.value;
      }
    }
    if (oneOffBox) {
      for (const part of savedParts) {
        if (oneOffBox.checked) part.oneOff = true;
        else delete part.oneOff;
      }
    }
    txView.editingId = null;
    save();
    render();
    showToast('Transaction saved');
  });

  li.append(form);
  return li;
}

/* ---------- Rendering ---------- */

// Every transaction, newest first. Search narrows it down; no month to step through and no filters.
function renderTransactions() {
  const allTx = state.transactions.filter(t => t.date);

  const list = $('tx-list');
  const more = $('tx-more');
  const q = txView.search.trim().toLowerCase();
  list.replaceChildren();

  if (txView.editingId && !state.transactions.some(t => t.id === txView.editingId)) txView.editingId = null;

  let total = 0;
  let shown = 0;
  let summary = '';
  let emptyText = '';

  {
    const rows = allTx
      .filter(i => !q || i.name.toLowerCase().includes(q) || displayName(i.name).toLowerCase().includes(q) || (i.label || '').toLowerCase().includes(q))
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.name.localeCompare(b.name));
    for (const item of rows.slice(0, txView.limit)) list.append(item.id === txView.editingId ? renderTxEditor(item) : renderTxRow(item));
    shown = Math.min(rows.length, txView.limit);
    total = rows.length;
    // A search sums what it found, e.g. everything at one place.
    summary = rows.length ? `${rows.length} ${rows.length === 1 ? 'transaction' : 'transactions'}${q ? ' · ' + money(sumOf(rows)) : ''}` : '';
    emptyText = state.transactions.length === 0 ? 'No transactions yet. Import your bank CSV to get started.' : 'No transactions match.';
  }

  if (shown === 0) {
    const empty = el('li', 'tx-empty', emptyText);
    list.append(empty);
  }
  $('tx-summary').textContent = summary;
  more.hidden = total <= shown;
  more.textContent = `Show more (${total - shown} left)`;
}

$('tx-search').addEventListener('input', event => {
  txView.search = event.target.value;
  txView.limit = TX_PAGE;
  renderTransactions();
});

$('tx-more').addEventListener('click', () => {
  txView.limit += TX_PAGE;
  renderTransactions();
});

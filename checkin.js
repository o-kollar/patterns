/* One-offs, one at a time. */

/* ---------- One-offs, one at a time ---------- */

const oneOffState = { items: [], index: 0, answered: 0 };

function openOneOffRound(items) {
  oneOffState.items = items.slice();
  oneOffState.index = 0;
  oneOffState.answered = 0;
  if (!items.length) return;
  $('oneoff').showModal();
  showOneOff();
}

function showOneOff() {
  const { items, index } = oneOffState;
  const t = items[index];
  $('oneoff-progress').textContent = `${index + 1} of ${items.length}`;
  $('oneoff-bar-fill').style.width = (index / items.length * 100) + '%';
  $('oneoff-name').textContent = displayName(t.name);
  $('oneoff-meta').textContent = `${parseISO(t.date).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'long' })} · ${money(t.amount)}`;
  const others = state.transactions.filter(o => o !== t && txKey(o) === txKey(t) && o.amount > 0 && SPEND_ONLY.includes(o.cat));
  const usual = lastPatterns.scope && lastPatterns.scope.usual.length ? lastPatterns.scope.usual.length : ESTIMATE_PERIODS;
  $('oneoff-context').textContent = (others.length
    ? `You paid them ${plural(others.length, 'other time')}, usually about ${money(median(others.map(o => o.amount)))}. `
    : 'The only payment to them in your history. ')
    + `As a one-off, your usual ${periodWord()} gets about ${money(t.amount / usual)} cheaper.`;
  const choices = [
    { label: 'One-off', hint: 'Won\'t come back. Leave it out of your usual month.', run: () => { for (const p of purchaseParts(t)) p.oneOff = true; } },
    { label: 'Regular', hint: 'Part of normal life. Keep counting it.', run: () => { t.oneOffChecked = true; } }
  ];
  $('oneoff-choices').replaceChildren(...choices.map(c => {
    const b = el('button', 'sorter-choice');
    b.type = 'button';
    b.append(el('strong', '', c.label), el('span', '', c.hint));
    b.addEventListener('click', () => {
      c.run();
      if (typeof recordAnswer === 'function') recordAnswer('check:big', c.label === 'One-off' ? 'Yes' : 'No');
      oneOffState.answered++;
      nextOneOff();
    });
    return b;
  }));
  $('oneoff-choices').firstChild.focus();
}

function nextOneOff() {
  oneOffState.index++;
  if (oneOffState.index < oneOffState.items.length) showOneOff();
  else $('oneoff').close();
}

$('oneoff-skip').addEventListener('click', nextOneOff);
$('oneoff-close').addEventListener('click', () => $('oneoff').close());
$('oneoff').addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  $('oneoff').close();
});
$('oneoff').addEventListener('close', () => {
  if (!oneOffState.answered) return;
  save();
  render();
  showToast(`${plural(oneOffState.answered, 'answer')} saved. Your usual month and forecast are updated.`);
  oneOffState.answered = 0;
});

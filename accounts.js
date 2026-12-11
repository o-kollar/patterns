/* Your own accounts. Money moved to your own account (or used to pay your own credit card) isn't spending,
   but in a single bank file it looks exactly like a payment. Several signs point to an own account; when enough
   of them agree the app asks once, remembers the answer and applies it to every future upload. */

const OWN_HINT = /vlastn|own account|medzi (svojimi |vlastnymi )?uct|between (my |own )?accounts|presun|prevod na|eigenes konto|ubertrag|umbuchung|sporiaci|sporenie|savings/;
const CARD_REPAY = /kreditn|credit card|kreditkarte|card repayment|splatka karty/;
const ownAccounts = () => state.settings.ownAccounts || (state.settings.ownAccounts = {});
const plainText = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// Accounts that look like yours and haven't been answered yet, strongest first.
function ownAccountCandidates() {
  const answers = ownAccounts();
  const by = new Map();
  for (const t of state.transactions) {
    const iban = accountIban(t.key);
    if (!iban || iban in answers) continue;
    const g = by.get(iban) || { iban, out: [], back: [], label: '', text: '' };
    (t.key.startsWith('in:') ? g.back : g.out).push(t);
    g.text += ' ' + plainText(t.name + ' ' + t.key);
    if (t.key.startsWith('p:')) g.label = displayName(t.name);
    by.set(iban, g);
  }
  const found = [];
  for (const g of by.values()) {
    // Only payments still counted as spending matter; an account already sorted as savings is handled.
    const spent = g.out.filter(t => SPEND_ONLY.includes(t.cat) && t.amount > 0);
    if (!spent.length) continue;
    const outTotal = sumOf(spent);
    const backTotal = g.back.reduce((s, t) => s + Math.abs(t.amount), 0);
    const reasons = [];
    let weight = 0;
    if (backTotal >= 20 && outTotal >= 20) { weight += 3; reasons.push(`money also comes back from it (${wholeMoney(backTotal)})`); }
    if (OWN_HINT.test(g.text)) { weight += 3; reasons.push('the payment text says it\'s a transfer between accounts'); }
    const card = CARD_REPAY.test(g.text);
    if (card) { weight += 2; reasons.push('it looks like a credit card bill'); }
    // Round sums to an account you've paid only a few times; even more telling without a message.
    if (g.out.length <= 3 && spent.some(t => t.amount >= BIG_PAYMENT && t.amount % 50 === 0)) {
      const bare = g.out.some(t => /^Payment to /.test(displayName(t.name)));
      weight += bare ? 2 : 1.5;
      reasons.push(`round amounts${bare ? ' with no message' : ''}, to an account you've rarely paid`);
    }
    // A question about a few euros isn't worth asking. Your earlier answers make it ask sooner or later.
    const strict = typeof strictness === 'function' ? strictness('check:own') : 1;
    if (weight >= 1.5 * strict && outTotal >= Math.min(50, BIG_PAYMENT) * strict) {
      const named = g.out.find(t => /^Payment to /.test(displayName(t.name)));
      found.push({ ...g, label: named ? displayName(named.name).replace(/^Payment to /, '') : g.label, spent, outTotal, backTotal, reasons, card, weight });
    }
  }
  return found.sort((a, b) => b.weight - a.weight || b.outTotal - a.outTotal);
}

function setOwnAccount(iban, kind, label) {
  ownAccounts()[iban] = kind;
  let changed = 0;
  if (kind !== 'no') {
    for (const t of state.transactions) {
      if (accountIban(t.key) !== iban) continue;
      setCategory(t, kind === 'savings' ? 'savings' : 'ignore');
      changed++;
    }
  }
  save();
  render();
  showToast(kind === 'no' ? `Got it, ${label} stays as spending.`
    : `${plural(changed, 'payment')} ${kind === 'savings' ? 'now count as saving' : 'no longer count as spending'}. Future uploads too.`);
}

function ownAccountPatterns() {
  const c = ownAccountCandidates()[0];
  if (!c) return [];
  const label = c.label || `account …${c.iban.slice(-4)}`;
  const reason = c.reasons.join(', and ');
  return [{
    id: 'check:own:' + c.iban, type: 'spike', kind: 'Needs an answer', tone: 'check', score: 905,
    title: c.card ? `Is ${label} your credit card bill?` : `Is ${label} your own account?`,
    delta: wholeMoney(c.outTotal),
    text: c.card
      ? `${wholeMoney(c.outTotal)} went there and counts as spending now. If you also upload that card's own statement, its purchases are already counted and this would count them twice.`
      : `${wholeMoney(c.outTotal)} went there and counts as spending now. If it's yours, it's money moved, not spent.`,
    insight: `Why I ask: ${reason}.`,
    data: { items: c.spent.sort((a, b) => b.amount - a.amount).slice(0, 4).map(t => [dayShort(parseISO(t.date)), t.amount]), ref: ['Came back from it', c.backTotal] },
    match: t => accountIban(t.key) === c.iban,
    actions: c.card
      ? [{ label: 'Yes, don\'t count it', run: () => setOwnAccount(c.iban, 'moved', label) }, { label: 'No, count it as spending', run: () => setOwnAccount(c.iban, 'no', label) }]
      : [
        { label: 'Yes, my savings', run: () => setOwnAccount(c.iban, 'savings', label) },
        { label: 'Yes, just moving money', run: () => setOwnAccount(c.iban, 'moved', label) },
        { label: 'No, it was spent', run: () => setOwnAccount(c.iban, 'no', label) }
      ]
  }];
}

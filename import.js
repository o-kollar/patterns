/* Bank CSV import: parsing, column detection, merchant grouping and category suggestions. No DOM access. */
const csvImport = (function () {
  const strip = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const titleCase = s => String(s).toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

  /* ---------- Decoding and CSV parsing ---------- */

  // Slovak banks often export Windows-1250; fall back to it when the bytes are not valid UTF-8.
  function decode(buffer) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch (e) {
      return new TextDecoder('windows-1250').decode(buffer);
    }
  }

  function parse(text) {
    text = text.replace(/^\uFEFF/, '');
    const firstLine = text.split(/\r?\n/, 1)[0];
    const delimiter = [',', ';', '\t'].map(d => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];

    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    const endField = () => { row.push(field); field = ''; };
    const endRow = () => {
      endField();
      if (row.some(cell => cell.trim() !== '')) rows.push(row);
      row = [];
    };

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (ch === '"') quoted = false;
        else field += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === delimiter) endField();
      else if (ch === '\n') endRow();
      else if (ch !== '\r') field += ch;
    }
    if (field !== '' || row.length) endRow();
    return rows;
  }

  /* ---------- Column detection ---------- */

  function findColumn(headers, patterns) {
    for (const pattern of patterns) {
      const index = headers.findIndex(h => pattern.test(h));
      if (index >= 0) return index;
    }
    return -1;
  }

  const CREDIT_WORD = /^(kredit|credit|cr|prijem|income|in)$/;
  const DEBIT_WORD = /^(debet|debit|dr|vydaj|expense|out)$/;

  // Share of the first rows whose value in a column passes a test.
  const share = (rows, i, test) => {
    const sample = rows.slice(1, 61).map(r => strip(r[i] || '').trim()).filter(Boolean);
    return sample.length ? sample.filter(test).length / sample.length : 0;
  };

  // Day-first unless a value can only be month-first (a "day" above 12 in the second place).
  function detectDateOrder(rows, i) {
    let dmy = 0, mdy = 0;
    for (const r of rows.slice(1, 200)) {
      const m = String(r[i] || '').trim().match(/^(\d{1,2})[./-](\d{1,2})[./-]\d{2,4}/);
      if (!m) continue;
      if (+m[1] > 12) dmy++;
      if (+m[2] > 12) mdy++;
    }
    return mdy > dmy ? 'mdy' : 'dmy';
  }

  function detectColumns(header, rows = []) {
    const h = header.map(strip);
    const date = findColumn(h, [/datum zuctovania/, /booking|posting|settle|value date|buchungstag/, /datum spracovania|processing/, /^date$|datum|transaction date|started date|\bdate\b|valuta/]);
    const processed = findColumn(h, [/datum spracovania|processing/]);
    const amount = findColumn(h, [/^suma$|^amount$|^castka$|^betrag$/, /\bsuma\b|\bamount\b|\bcastka\b|\bbetrag\b|\bumsatz\b/]);
    // Some banks put money out and money in in two columns instead of one signed amount.
    const out = amount >= 0 ? -1 : findColumn(h, [/paid out|money out|^debit( amount)?$|^withdrawals?$|^out$|ausgang|^soll$|vydaj/]);
    const inn = amount >= 0 ? -1 : findColumn(h, [/paid in|money in|^credit( amount)?$|^deposits?$|^in$|eingang|^haben$|prijem/]);
    // A direction column only counts when its values really say credit or debit.
    const isDirection = v => CREDIT_WORD.test(v) || DEBIT_WORD.test(v);
    let type = findColumn(h, [/^typ$|^type$|debit.?credit|^druh$|direction|^details$/]);
    if (rows.length > 1) {
      if (type >= 0 && share(rows, type, isDirection) < 0.5) type = -1;
      if (type < 0) type = h.findIndex((_, i) => ![date, amount, out, inn].includes(i) && share(rows, i, isDirection) >= 0.9);
    }
    const currency = findColumn(h, [/^mena$|currency|^waluta$|wahrung/]);
    const iban = findColumn(h, [/^iban$/, /counterparty account|cislo uctu|account number/]);
    const payee = findColumn(h, [/^payee$|^merchant|counterparty name|^counterparty$|empfanger|auftraggeber|beguenstigt|^recipient|^name$/]);
    const used = [date, amount, out, inn, type, currency, iban];
    let desc = h.map((name, i) => (/informacia|message|description|popis|details|memo|note|reference|payee|merchant|counterparty|recipient|verwendungszweck|buchungstext|empfanger|auftraggeber|narrative|purpose/.test(name) && !used.includes(i) ? i : -1)).filter(i => i >= 0);
    if (desc.length === 0) desc = h.map((_, i) => i).filter(i => !used.includes(i));
    return { date, processed: processed === date ? -1 : processed, amount, out, in: inn, type, currency, iban, payee, desc, dateOrder: date >= 0 && rows.length > 1 ? detectDateOrder(rows, date) : 'dmy' };
  }

  /* ---------- Value parsing ---------- */

  function parseAmount(raw) {
    let s = String(raw || '').replace(/[\s\u00a0]/g, '').replace(/[^\d,.\-+]/g, '');
    if (!/\d/.test(s)) return NaN;
    const negative = s.startsWith('-') || s.endsWith('-');
    s = s.replace(/[+-]/g, '');
    const comma = s.lastIndexOf(',');
    const dot = s.lastIndexOf('.');
    if (comma > -1 && dot > -1) {
      const decimal = comma > dot ? ',' : '.';
      const thousands = decimal === ',' ? /\./g : /,/g;
      s = s.replace(thousands, '').replace(decimal, '.');
    } else if (comma > -1) {
      s = s.replace(/,(?=.*,)/g, '').replace(',', '.');
    } else if ((s.match(/\./g) || []).length > 1) {
      s = s.replace(/\./g, '');
    }
    const value = parseFloat(s);
    return Number.isFinite(value) ? (negative ? -value : value) : NaN;
  }

  function parseDate(raw, order = 'dmy') {
    const s = String(raw || '').trim();
    let m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})(?!\d)/);
    let year, month, day;
    if (m) {
      [day, month] = order === 'mdy' ? [+m[2], +m[1]] : [+m[1], +m[2]];
      year = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    } else if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) { year = +m[1]; month = +m[2]; day = +m[3]; }
    else return null;
    const date = new Date(year, month - 1, day);
    if (year < 2000 || year > 2100 || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  // A time written next to the date ("2026-11-03 14:22:10"); midnight usually means "no time".
  function parseTime(raw) {
    const m = String(raw || '').match(/[ T](\d{1,2}):(\d{2})/);
    if (!m || (+m[1] === 0 && +m[2] === 0)) return null;
    return `${m[1].padStart(2, '0')}:${m[2]}`;
  }

  /* ---------- Merchant text ---------- */

  // Card payments carry "<masked card> <city> <yyyymmdd> <hh:mm:ss> [<amount>CUR] <merchant>".
  const CARD_TEXT = /(\d{8})\s+(\d{2}:\d{2}):\d{2}\s+(?:[\d.]+[A-Z]{3}\s+)?(.+)$/;

  // The card text holds the real purchase date and time; the booking date lags behind by a day or two.
  function cardMoment(match) {
    if (!match) return { spentOn: null, time: null };
    const [, ymd, time] = match;
    const spentOn = parseDate(`${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`);
    return { spentOn, time: spentOn ? time : null };
  }

  function cleanLabel(text) {
    const words = text.replace(/[*_,./\\]+/g, ' ').split(/\s+/).filter(w => w && !/^\d+$/.test(w)).slice(0, 3).join(' ');
    return titleCase(words || text).slice(0, 40);
  }

  const merchantKey = label => strip(label).replace(/[^a-z ]+/g, ' ').trim().split(/\s+/).slice(0, 2).join(' ');

  // Bank wording around the merchant in a free-text description: what kind of payment it was, references,
  // dates and times. Removing it lets the same shop get the same name every time.
  // Slovak and Czech wording too ("Platba kartou", "Prevod na", "Trvalý príkaz"…): left in, every shop the app
  // doesn't know by name would share the key "platba kartou".
  const LEAD = /^(card (payment|purchase|transaction)( to| at)?|debit card purchase|pos( purchase)?|purchase( at)?|contactless( payment)?|apple pay|google pay|kartenzahlung|sepa[- ]?lastschrift|lastschrift|direct debit|standing order|recurring payment|bill payment|faster payment|payment (to|from)|transfer (to|from)|transfer|ueberweisung|uberweisung|gutschrift|zelle (to|from)|salary|payroll|gehalt|lohn|platba kartou|platba kartu|platba|transakcia kartou|n[aá]kup( kartou)?|bezkontaktn[aá] platba|trval[yý] pr[ií]kaz|inkaso|[uú]hrada|odch[aá]dzaj[uú]ca platba|prich[aá]dzaj[uú]ca platba|odchoz[ií] platba|p[rř][ií]choz[ií] platba|pr[ií]jem|prevod (na|z|zo|do)|prevod|p[rř]evod)(?![\p{L}\d])[\s:*-]*/iu;
  const NOISE = [
    /\b(ref|mref|mandate|ppd id|id|auth|trace|txn|card|cd|kref|eref)\b[\s:.#]*[a-z0-9-]*/gi,
    /\b\d{1,2}[./-]\d{1,2}([./-]\d{2,4})?\b/g,
    /\b\d{1,2}\s?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi,
    /\b\d{1,2}:\d{2}(:\d{2})?\b/g,
    /#\S+/g,
    /\b(on|at|fp|bgc|deb|so|dd|ach (debit|credit)|purchase|payroll|salary|bargeld|pos)\b/gi,
    /\S*\d\S*/g
  ];

  function genericMerchant(text) {
    let s = String(text || '').trim();
    for (let i = 0; i < 3; i++) s = s.replace(LEAD, '');
    for (const re of NOISE) s = s.replace(re, ' ');
    s = s.replace(/[*_]+/g, ' ').replace(/\s+/g, ' ').trim();
    return s.length >= 2 ? s : String(text || '').trim();
  }

  /* ---------- Category rules (matched against accent-free, lower-case text) ---------- */

  const RULES = [
    { re: /sporenie kartou/, cat: 'savings', label: 'Card round-ups' },
    { re: /sporiac|sporici ucet|sporeni|savings account|stavebne sporenie|terminovany vklad/, cat: 'savings', label: 'Savings account' },
    { re: /trading ?212|\bxtb\b|degiro|etoro|investicn/, cat: 'savings', label: m => titleCase(m[0]) },
    { re: /vyb\.? ?hotov|\batm\b|cash withdrawal|vyber z bankomatu/, cat: 'wants', label: 'Cash withdrawal' },
    { re: /\b(billa|lidl|tesco|kaufland|terno|penny|albert|carrefour|globus|jednota|coop)\b/, cat: 'needs', label: m => titleCase(m[1]) },
    { re: /potraviny|zelenina|pekaren/, cat: 'needs', label: 'Groceries' },
    { re: /(^| )dm \d|drogeri[ae]|rossmann|teta drogerie/, cat: 'needs', label: 'Drugstore' },
    { re: /lekaren|apotek|\bbenu\b|dr\.? ?max|pharm/, cat: 'needs', label: 'Pharmacy' },
    { re: /slovnaft|\bshell\b|\bomv\b|orlen|benzina|\bmol\b|\bpetrol\b/, cat: 'needs', label: 'Fuel' },
    { re: /bolt/, cat: 'needs', label: 'Bolt' },
    { re: /leo ?express|leoexpress/, cat: 'needs', label: 'Leo Express' },
    { re: /zeleznice|\bzssk\b|regiojet|flixbus|\bdpb\b/, cat: 'needs', label: 'Trains & buses' },
    { re: /dopravny podnik|\bmhd\b/, cat: 'needs', label: 'Public transport' },
    { re: /\bgrab\b/, cat: 'needs', label: 'Grab' },
    { re: /slovanet|internet|mobil/, cat: 'needs', label: 'Internet & phone' },
    { re: /7-eleven|kavomaty|vending/, cat: 'wants', label: m => (m[0] === '7-eleven' ? '7-Eleven' : 'Vending machines') },
    { re: /\bh&m\b|new yorker|\btedi\b|\bobi\b|zara\b|reserved|deichmann|\bkik\b/, cat: 'wants', label: m => titleCase(m[0]) },
    { re: /\buber\b|taxi|parkovan|parking/, cat: 'needs', label: m => titleCase(m[0]) },
    { re: /\b(zse|ssp|vse|telekom|orange|o2|swan|upc|magio|vodarne)\b/, cat: 'needs', label: m => titleCase(m[1]) },
    { re: /najom|najomn|\brent\b|hypotek/, cat: 'needs', label: 'Rent' },
    { re: /poistovn|poistne|allianz|kooperativa|generali|uniqa/, cat: 'needs', label: 'Insurance' },
    { re: /google ?\*?one/, cat: 'wants', label: 'Google One' },
    { re: /netflix|spotify|youtube|disney|\bhbo\b|icloud|apple\.com|steam/, cat: 'wants', label: m => titleCase(m[0]) },
    { re: /tabak/, cat: 'wants', label: 'Tobacco shop' },
    { re: /\bcbd\b/, cat: 'wants', label: 'CBD shop' },
    { re: /restaur|bistro|cafe|kaviaren|pizz|burger|\bkfc\b|mcdonald|starbucks|papaya|kalifornan|\bpub\b|sushi|kebab|bufet|vietnam/, cat: 'wants' },
    { re: /\balza\b|aliexpress|amazon|zalando|\btemu\b|shein|notino|datart/, cat: 'wants', label: m => titleCase(m[0]) },
    { re: /\bkino\b|cinema|ticketportal|divadlo|fitness|\bgym\b/, cat: 'wants' }
  ];

  function classify(haystack) {
    for (const rule of RULES) {
      const match = haystack.match(rule.re);
      if (match) {
        const label = typeof rule.label === 'function' ? rule.label(match) : rule.label;
        return { cat: rule.cat, label: label || null };
      }
    }
    return null;
  }

  /* ---------- Transactions and merchant groups ---------- */

  const CREDIT = /^(kredit|credit|cr|prijem|income|in)$/;
  const DEBIT = /^(debet|debit|dr|vydaj|expense|out)$/;
  const REFUND = /navrat|refund|storno|chargeback|vratenie/;
  // Banks sometimes book a refund on the day of the original purchase, months before it arrived.
  const LATE_BOOKING_DAYS = 7;

  const daysBetween = (a, b) => Math.abs(Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10)) - Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10))) / 86400000;

  function buildTransactions(rows, map) {
    const result = { transactions: [], invalid: 0, currencies: new Set() };
    const seen = new Map();

    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      const booked = parseDate(row[map.date], map.dateOrder);
      let signed = map.amount >= 0 ? parseAmount(row[map.amount]) : NaN;
      if (map.amount < 0) {
        const paidIn = map.in >= 0 ? parseAmount(row[map.in]) : NaN;
        const paidOut = map.out >= 0 ? parseAmount(row[map.out]) : NaN;
        signed = Number.isFinite(paidIn) && paidIn !== 0 ? Math.abs(paidIn) : Number.isFinite(paidOut) ? -Math.abs(paidOut) : NaN;
      }
      if (!booked || !Number.isFinite(signed) || signed === 0) { result.invalid++; continue; }
      const processed = map.processed >= 0 && map.processed !== map.date ? parseDate(row[map.processed], map.dateOrder) : null;
      const date = processed && daysBetween(booked, processed) > LATE_BOOKING_DAYS ? processed : booked;

      const typeText = map.type >= 0 ? strip(row[map.type]).trim() : '';
      const credit = CREDIT.test(typeText) || DEBIT.test(typeText) ? CREDIT.test(typeText) : signed > 0;
      if (map.currency >= 0 && row[map.currency]) result.currencies.add(row[map.currency].trim());

      const texts = map.desc.map(i => (row[i] || '').trim()).filter(Boolean);
      const cardText = texts.map(t => t.match(CARD_TEXT)).find(Boolean);
      const others = texts.filter(t => !CARD_TEXT.test(t));
      const iban = map.iban >= 0 ? (row[map.iban] || '').replace(/\s/g, '') : '';
      // Without account numbers in the file, the merchant comes from a payee column or the cleaned-up description.
      const payee = map.payee >= 0 ? (row[map.payee] || '').trim() : '';
      const generic = !cardText && map.iban < 0;
      const merchant = cardText ? cardText[3].trim() : generic ? genericMerchant(payee || others[0] || '') : '';
      let { spentOn, time } = cardMoment(cardText);
      if (!time) {
        time = parseTime(row[map.date]);
        if (time) spentOn = booked;
      }
      // Some banks write the card time into a plain description ("Platba kartou LIDL 18:42").
      if (!time && generic && !credit) {
        time = parseTime(' ' + others.join(' '));
        if (time) spentOn = booked;
      }
      const transferLabel = texts.find(t => !CARD_TEXT.test(t) && !t.startsWith('/')) || '';
      const haystack = strip([merchant, ...others].join(' '));
      const refund = credit && REFUND.test(strip(texts.join(' ')));

      const amount = Math.round(Math.abs(signed) * 100) / 100;
      // The id uses the date as booked, so it stays the same whichever date ends up on the transaction.
      const base = [booked, amount.toFixed(2), texts.join('|')].join('|');
      const occurrence = (seen.get(base) || 0) + 1;
      seen.set(base, occurrence);

      result.transactions.push({ date, amount, credit, refund, merchant, generic, spentOn, time, transferLabel, iban, haystack, importId: `${base}|${occurrence}` });
    }
    return result;
  }

  function groupMerchants(transactions) {
    const groups = new Map();
    const savingsIbans = new Set();

    for (const tx of transactions) {
      // Money in is income, except money coming back from a savings account: that is a withdrawal from savings.
      const fromSavings = tx.credit ? classify(tx.haystack) : null;
      const rule = tx.credit ? (fromSavings && fromSavings.cat === 'savings' ? { cat: 'savings', label: null } : { cat: 'income', label: null }) : classify(tx.haystack);
      if (rule && rule.cat === 'savings' && tx.iban) savingsIbans.add(tx.iban);

      const fallback = tx.credit ? 'Incoming payment' : 'Unknown';
      const label = (rule && rule.label) || (tx.merchant ? cleanLabel(tx.merchant) : (tx.transferLabel || tx.iban || fallback));
      const key = tx.credit ? (tx.generic && tx.merchant ? 'in:|' + merchantKey(cleanLabel(tx.merchant)) : 'in:' + tx.iban + '|' + strip(tx.transferLabel || tx.merchant))
        : rule && rule.label ? 'r:' + rule.label
          : tx.merchant ? 'm:' + merchantKey(cleanLabel(tx.merchant))
            : 'p:' + tx.iban + '|' + strip(tx.transferLabel);
      tx.groupKey = key;

      // A refund points back at the merchant it came from, so it can be matched with the original payment.
      if (tx.refund) {
        const original = classify(tx.haystack);
        tx.refundKey = original && original.label ? 'r:' + original.label : tx.merchant ? 'm:' + merchantKey(cleanLabel(tx.merchant)) : null;
      }

      let group = groups.get(key);
      if (!group) {
        group = { key, label, suggested: null, count: 0, total: 0, iban: tx.iban, isCard: !!tx.merchant, transactions: [] };
        groups.set(key, group);
      }
      if (rule && !group.suggested) group.suggested = rule.cat;
      group.count++;
      group.total += tx.amount;
      group.transactions.push(tx);
    }

    // Transfers to an account that also receives round-up savings are savings too. Money coming back from that
    // account is a withdrawal from savings, which reduces what you saved.
    for (const group of groups.values()) {
      if (!group.suggested && group.iban && savingsIbans.has(group.iban)) group.suggested = 'savings';
      else if (group.suggested === 'income' && group.iban && savingsIbans.has(group.iban)) group.suggested = 'savings';
      group.total = Math.round(group.total * 100) / 100;
    }
    return [...groups.values()];
  }

  return { decode, parse, detectColumns, buildTransactions, groupMerchants, parseAmount, parseDate };
}());

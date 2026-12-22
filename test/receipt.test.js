import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeReceiptText,parseReceiptText} from '../public/receipt.js';

test('normalizes invisible and whitespace-only OCR output', () => {
  assert.equal(normalizeReceiptText(' \u200B\uFEFF\t \r\n\u200D '), '');
  assert.equal(normalizeReceiptText('  Green Cafe  \r\nGrand   Total: 450'), 'Green Cafe\nGrand Total: 450');
});

test('parses common English receipt fields', () => {
  assert.deepEqual(parseReceiptText('Green Cafe\nBill No: RC-204\nMeal\nDate: 08/12/2026\nGrand Total: INR 1,234.50'), {
    amount: '1234.5',
    bill: 'RC-204',
    cat: 'Meal',
    vendor: 'Green Cafe',
    date: '2026-12-08'
  });
});

test('parses explicitly labeled claim details without guessing missing values', () => {
  assert.deepEqual(parseReceiptText(
    'Expense receipt\nBill number: RC-204\nDate: 08-12-2026\nTotal with GST: 1,234.50\n' +
    'Amount before GST: 1,000.00\nNon-reimbursable amount: 50.00\nCity: Mysuru\n' +
    'Hotel nights: 2\nAttendees: Alex, Sam\nBusiness purpose: Client workshop\nEmployee note: Late receipt'
  ), {
    amount: '1234.5',
    exgst: '1000',
    attendees: 'Alex, Sam',
    purpose: 'Client workshop',
    note: 'Late receipt',
    bill: 'RC-204',
    cat: 'Hotel',
    vendor: 'Expense receipt',
    nights: '2',
    excluded: '50',
    date: '2026-12-08',
    city: 'Mysuru'
  });
});

test('recognizes Hindi totals and hotel category', () => {
  assert.deepEqual(parseReceiptText('होटल शुभ\nबिल संख्या: H-81\nकुल राशि: ₹ 2,450.00'), {
    amount: '2450',
    bill: 'H-81',
    cat: 'Hotel',
    vendor: 'होटल शुभ'
  });
});

test('recognizes Telugu totals and meal category', () => {
  assert.deepEqual(parseReceiptText('శ్రీ రెస్టారెంట్\nమొత్తం: ₹ 540.00'), {
    amount: '540',
    cat: 'Meal',
    vendor: 'శ్రీ రెస్టారెంట్'
  });
});

test('parses Romanized Hindi receipt labels and categories', () => {
  assert.deepEqual(parseReceiptText('Sharma Hotel\nBill Sankhya: H-81\nKul Rashi: ₹ 2,450.00\nTareekh: 08/12/2026'), {
    amount: '2450',
    bill: 'H-81',
    cat: 'Hotel',
    vendor: 'Sharma Hotel',
    date: '2026-12-08'
  });
});

test('parses Romanized Telugu receipt labels and categories', () => {
  assert.deepEqual(parseReceiptText('Sri Bhojanam\nBill Nambaru: T-11\nMottam: Rs 540.00\nTedi: 08/12/2026'), {
    amount: '540',
    bill: 'T-11',
    cat: 'Meal',
    vendor: 'Sri Bhojanam',
    date: '2026-12-08'
  });
});

test('flags common Romanized non-reimbursable items', () => {
  const parsed = parseReceiptText('Cafe\nKul Rashi: Rs 1,000.00\nSharaab 200.00');
  assert.equal(parsed.lines[0].nr, true);
  assert.equal(parsed.excluded, '200');
});

test('extracts hotel GST, excluded items, breakfast and nights', () => {
  assert.deepEqual(parseReceiptText('SRI HOTEL\nHyderabad\nSubtotal: ₹ 5,000.00\nRoom charge 5,000.00\nBeer 400.00\nGSTIN: 36AAAAA0000A1Z5\n2 nights\nBreakfast included\nGrand Total: ₹ 5,400.00'), {
    amount: '5400',
    exgst: '5000',
    cat: 'Hotel',
    vendor: 'SRI HOTEL',
    gstin: '36AAAAA0000A1Z5',
    nights: '2',
    breakfast: 'Yes',
    city: 'Hyderabad',
    lines: [{d: 'Room charge', amt: 5000, nr: false}, {d: 'Beer', amt: 400, nr: true}],
    excluded: '400'
  });
});

test('normalizes Hindi and Telugu digits in dates and totals', () => {
  assert.deepEqual(parseReceiptText('भोजन\nकुल राशि: ₹ १,२५०.००\nतारीख: ०८/१२/२०२६'), {
    amount: '1250',
    cat: 'Meal',
    vendor: 'भोजन',
    date: '2026-12-08'
  });
});

test('normalizes Telugu digits in dates', () => {
  assert.deepEqual(parseReceiptText('భోజనం\nమొత్తం: ₹ ౫౪౦.౦౦\nతేదీ: ౦౮/౧౨/౨౦౨౬'), {
    amount: '540',
    cat: 'Meal',
    vendor: 'భోజనం',
    date: '2026-12-08'
  });
});

test('reads labelled amount-in-words in English, Hindi, and Telugu', () => {
  assert.equal(parseReceiptText('Amount in words: One thousand two hundred and fifty rupees only').words, '1250');
  assert.equal(parseReceiptText('राशि शब्दों में: एक हजार दो सौ पचास रुपये').words, '1250');
  assert.equal(parseReceiptText('మొత్తం అక్షరాల్లో: ఒకటి వెయ్యి రెండు వందల యాభై రూపాయలు').words, '1250');
  assert.equal(parseReceiptText('Rashi shabdon mein: ek hazaar do sau pachaas rupaye').words, '1250');
  assert.equal(parseReceiptText('Mottam aksharallo: okati veyyi rendu vanda yaabhai rupaayalu').words, '1250');
  assert.equal(parseReceiptText('Rupees One Thousand Only').words, '1000');
});

test('does not invent a total from an unlabelled amount', () => {
  assert.deepEqual(parseReceiptText('Cafe\n₹ 450.00'), {
    cat: 'Meal',
    vendor: 'Cafe'
  });
});

test('rejects invalid calendar dates', () => {
  assert.deepEqual(parseReceiptText('Date: 31/02/2026'), {});
});

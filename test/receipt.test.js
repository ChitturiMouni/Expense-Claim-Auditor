import test from 'node:test';
import assert from 'node:assert/strict';
import {parseReceiptText} from '../public/receipt.js';

test('parses common English receipt fields', () => {
  assert.deepEqual(parseReceiptText('Green Cafe\nBill No: RC-204\nMeal\nDate: 08/12/2026\nGrand Total: INR 1,234.50'), {
    amount: '1234.5',
    bill: 'RC-204',
    cat: 'Meal',
    vendor: 'Green Cafe',
    date: '2026-12-08'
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

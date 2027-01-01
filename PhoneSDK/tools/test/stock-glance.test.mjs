import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MarketError, describeChange, fetchQuotes, isTradingNow, isUsMarketOpen, normalizeSymbol, parseResponse,
} from '../../examples/stock-glance/market.js';
import { packGray4 } from '../../examples/stock-glance/screen.js';

const bar = (close, datetime) => ({ datetime, open: '100', high: '112', low: '99', close: String(close) });
const series = (...closes) => ({
  meta: { exchange: 'NASDAQ', currency: 'USD' }, status: 'ok',
  values: closes.map((close, index) => bar(close, `2026-12-${30 - index}`)),
});

test('parses single and batch responses, newest bar first', () => {
  const single = parseResponse(series(110, 100, 90), ['AAPL'], 7).quotes.AAPL;
  assert.deepEqual([single.price, single.previousClose, single.closes, single.at], [110, 100, [90, 100, 110], 7]);
  const batch = parseResponse({
    AAPL: series(95, 100), NOPE: { code: 404, status: 'error' }, BAD: series('x', 1),
  }, ['AAPL', 'NOPE', 'BAD', 'GONE'], 7);
  assert.deepEqual(Object.keys(batch.quotes), ['AAPL']);
  assert.deepEqual(Object.keys(batch.errors), ['NOPE', 'BAD', 'GONE']);
});

test('separates whole-request failures from symbol failures', () => {
  for (const code of [401, 429]) {
    assert.throws(() => parseResponse({ code, status: 'error' }, ['AAPL'], 0), MarketError);
  }
  assert.ok(parseResponse({ code: 404, status: 'error' }, ['NOPE'], 0).errors.NOPE);
});

test('network failures never expose the API key', async () => {
  const failing = async (url) => { throw new Error(`failed ${url}`); };
  await assert.rejects(fetchQuotes(['AAPL'], 'secret', failing),
    (error) => error instanceof MarketError && !error.message.includes('secret'));
});

test('describes direction and percentage', () => {
  assert.deepEqual(describeChange({ price: 110, previousClose: 100 }), { direction: 1, arrow: '▲', amount: '+10.00', percent: '+10.00%' });
  assert.equal(describeChange({ price: 182.1, previousClose: 182.4676 }).amount, '-0.37');
  assert.equal(describeChange({ price: 95, previousClose: 100 }).percent, '-5.00%');
  assert.equal(describeChange({ price: 100, previousClose: 100 }).percent, '0.00%');
});

test('US market hours follow New York time across daylight saving', () => {
  assert.equal(isUsMarketOpen(new Date('2026-07-01T13:30:00Z')), true); // 09:30 EDT
  assert.equal(isUsMarketOpen(new Date('2026-12-01T13:30:00Z')), false); // 08:30 EST
  assert.equal(isUsMarketOpen(new Date('2026-12-01T21:03:00Z')), false); // 16:03 EST
  assert.equal(isUsMarketOpen(new Date('2026-12-01T21:03:00Z'), 5), true);
  assert.equal(isUsMarketOpen(new Date('2026-12-05T16:00:00Z')), false); // Saturday
  const holiday = new Date('2027-01-01T16:00:00Z');
  assert.equal(isTradingNow(holiday, [{ date: '2026-12-31' }]), false);
  assert.equal(isTradingNow(new Date('2026-12-31T16:00:00Z'), [{ date: '2026-12-31' }]), true);
});

test('normalizes symbols and packs GRAY_4', () => {
  assert.equal(normalizeSymbol(' brk.b '), 'BRK.B');
  assert.equal(normalizeSymbol('005930:KRX'), '005930:KRX');
  assert.equal(normalizeSymbol('AAPL,MSFT'), null);
  assert.deepEqual([...packGray4(Uint8ClampedArray.of(255, 255, 255, 255, 0, 0, 0, 255))], [0xf0]);
});

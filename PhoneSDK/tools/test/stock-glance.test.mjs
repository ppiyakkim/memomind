import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MarketError, describeChange, fetchQuotes, formatPrice, isTradingNow, isUsMarketOpen, marketOf, normalizeSymbol,
  parseAlpha, parseKorean,
} from '../../examples/stock-glance/market.js';
import { lookup } from '../../examples/stock-glance/ask.js';
import { packGray4 } from '../../examples/stock-glance/screen.js';

const bar = (close, datetime) => ({ datetime, open: '100', high: '112', low: '99', close: String(close) });
const series = (...closes) => ({
  meta: { exchange: 'NASDAQ', currency: 'USD' }, status: 'ok',
  values: closes.map((close, index) => bar(close, `2026-12-${30 - index}`)),
});
const koreanItem = (basDt, clpr, vs, extra = {}) => ({
  basDt, srtnCd: '005930', itmsNm: '삼성전자', mrktCtg: 'KOSPI', clpr, vs, mkp: '100', hipr: '120', lopr: '90', ...extra,
});
const korean = (...item) => ({ response: { header: { resultCode: '00' }, body: { items: { item } } } });
const samsung = korean(koreanItem('20261229', '100', '5'), koreanItem('20261230', '110', '-10'));
const gemini = (answer) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] });
const ALL = { twelve: 't-secret', kr: 'k-secret', alpha: 'a-secret', gemini: 'g-secret' };
// Routes each provider to a canned reply and records what was requested.
function server(replies) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(input);
    calls.push({ host: url.hostname, query: Object.fromEntries(url.searchParams), init });
    const reply = replies[url.hostname];
    if (!reply) throw new Error(`failed ${url}`);
    const { status = 200, body } = typeof reply === 'function' ? reply(url) : { body: reply };
    return { status, json: async () => body };
  };
  return { calls, fetchImpl };
}
const TWELVE = 'api.twelvedata.com';
const KR = 'apis.data.go.kr';
const GEMINI = 'generativelanguage.googleapis.com';

test('routes symbols to markets', () => {
  assert.deepEqual(['005930', '0126Z0', 'TSCO.LON', '600104.SHH', 'AAPL', 'BRK.B'].map(marketOf),
    ['KR', 'KR', 'GLOBAL', 'GLOBAL', 'US', 'US']);
  assert.deepEqual([' brk.b ', '005930.KS', 'tsco.lon', 'AAPL,MSFT', '삼성전자', '삼성전자 주가 얼마야?', ''].map(normalizeSymbol),
    ['BRK.B', '005930', 'TSCO.LON', null, null, null, null]);
});

test('reads US quotes, newest bar first, with per-symbol errors', async () => {
  const { fetchImpl } = server({ [TWELVE]: { AAPL: series(95, 100, 90), NOPE: { code: 404, status: 'error' }, BAD: series('x', 1) } });
  const { quotes, errors } = await fetchQuotes(['AAPL', 'NOPE', 'BAD', 'GONE'], ALL, fetchImpl);
  assert.deepEqual([quotes.AAPL.price, quotes.AAPL.previousClose, quotes.AAPL.closes], [95, 100, [90, 100, 95]]);
  assert.deepEqual(Object.keys(errors), ['NOPE', 'BAD', 'GONE']);
  const single = await fetchQuotes(['AAPL'], ALL, server({ [TWELVE]: series(110, 100) }).fetchImpl);
  assert.equal(single.quotes.AAPL.price, 110);
});

test('reads Korean quotes: sorts by date and uses the official change', () => {
  const { symbol, quote } = parseKorean(samsung, 7);
  assert.deepEqual([symbol, quote.name, quote.price, quote.previousClose, quote.date, quote.closes],
    ['005930', '삼성전자', 110, 120, '2026-12-30', [100, 110]]);
  const failure = (code) => ({ OpenAPI_ServiceResponse: { cmmMsgHeader: { returnReasonCode: code } } });
  assert.throws(() => parseKorean(failure('30'), 0), /키를 확인/);
  assert.throws(() => parseKorean(failure('22'), 0), /한도/);
  assert.throws(() => parseKorean(korean(), 0), /찾을 수 없/);
});

test('rejects a Korean code that only partly matches, and accepts an encoded key', async () => {
  const { fetchImpl, calls } = server({ [KR]: samsung });
  const { errors } = await fetchQuotes(['005931'], { kr: 'a%2Bb%3D%3D' }, fetchImpl);
  assert.match(errors['005931'], /찾을 수 없/);
  assert.equal(calls[0].query.serviceKey, 'a+b==');
});

test('reads Alpha Vantage quotes and tells its failures apart', () => {
  const day = (close) => ({ '1. open': '1', '2. high': '3', '3. low': '1', '4. close': close });
  const quote = parseAlpha({ 'Time Series (Daily)': { '2026-12-30': day('2'), '2026-12-31': day('3') } }, 'TSCO.LON', 0);
  assert.deepEqual([quote.price, quote.previousClose, quote.date], [3, 2, '2026-12-31']);
  assert.throws(() => parseAlpha({ Information: 'We have detected your API key as X and our rate limit is 25 requests per day' }, 'A.LON', 0), /한도/);
  assert.throws(() => parseAlpha({ 'Error Message': 'the parameter apikey is invalid or missing' }, 'A.LON', 0), /키를 확인/);
  assert.throws(() => parseAlpha({ 'Error Message': 'Invalid API call' }, 'A.LON', 0), /찾을 수 없/);
});

test('one market failing or missing a key never hides another, and keys never leak', async () => {
  const { fetchImpl } = server({ [KR]: samsung });
  const { quotes, errors } = await fetchQuotes(['AAPL', '005930', 'TSCO.LON'], { ...ALL, alpha: '' }, fetchImpl);
  assert.equal(quotes['005930'].price, 110);
  assert.match(errors.AAPL, /연결할 수 없/);
  assert.match(errors['TSCO.LON'], /키가 필요/);
  assert.ok(!JSON.stringify(errors).includes('secret'));
});

test('a spoken question finds the Korean stock by name, price from market data', async () => {
  const { fetchImpl, calls } = server({
    [GEMINI]: gemini({ found: true, market: 'KR', symbol: '999999', name: '삼성전자' }), [KR]: samsung,
  });
  const result = await lookup({ wavBase64: 'UklGRg==' }, ALL, fetchImpl);
  assert.deepEqual([result.symbol, result.quote.price], ['005930', 110]);
  assert.equal(calls[1].query.itmsNm, '삼성전자');
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.contents[0].parts, [{ inlineData: { mimeType: 'audio/wav', data: 'UklGRg==' } }]);
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'g-secret');
});

test('typed codes and exact Korean names skip the model; names that look like tickers reach it', async () => {
  const direct = server({ [TWELVE]: series(110, 100), [KR]: samsung });
  await lookup({ text: 'aapl' }, ALL, direct.fetchImpl);
  await lookup({ text: '삼성전자' }, ALL, direct.fetchImpl);
  assert.deepEqual(direct.calls.map(({ host }) => host), [TWELVE, KR]);

  const named = server({
    [TWELVE]: (url) => ({ body: url.searchParams.get('symbol') === 'AAPL' ? series(110, 100) : { code: 404, status: 'error' } }),
    [GEMINI]: gemini({ found: true, market: 'US', symbol: 'AAPL', name: 'Apple' }),
  });
  const result = await lookup({ text: 'apple' }, ALL, named.fetchImpl);
  assert.deepEqual([result.symbol, result.quote.name], ['AAPL', 'Apple']);
});

test('unclear questions and Gemini failures give clear errors', async () => {
  const ask = (reply, keys = ALL) => lookup({ text: '오늘 날씨 어때?' }, keys, server({ [GEMINI]: reply }).fetchImpl);
  await assert.rejects(ask(gemini({ found: false })), /알아듣지 못/);
  await assert.rejects(ask({ candidates: [] }), /이해하지 못/);
  await assert.rejects(ask(() => ({ status: 429, body: {} })), /한도/);
  await assert.rejects(ask(() => ({ status: 400, body: { error: { details: [{ reason: 'API_KEY_INVALID' }] } } })), /Gemini 키/);
  await assert.rejects(ask({}, { ...ALL, gemini: '' }), (error) => error instanceof MarketError && /Gemini 키가 필요/.test(error.message));
});

test('describes direction and percentage', () => {
  assert.deepEqual(describeChange({ price: 110, previousClose: 100 }), { direction: 1, arrow: '▲', amount: '+10.00', percent: '+10.00%' });
  assert.equal(describeChange({ price: 182.1, previousClose: 182.4676 }).amount, '-0.37');
  assert.equal(describeChange({ price: 95, previousClose: 100 }).percent, '-5.00%');
  assert.equal(describeChange({ price: 100, previousClose: 100 }).percent, '0.00%');
  assert.equal(describeChange({ price: 5230, previousClose: 5200, currency: 'KRW' }).amount, '+30');
  assert.equal(formatPrice(5230, { price: 5230, currency: 'KRW' }), '5,230');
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

test('packs GRAY_4', () => {
  assert.deepEqual([...packGray4(Uint8ClampedArray.of(255, 255, 255, 255, 0, 0, 0, 255))], [0xf0]);
});

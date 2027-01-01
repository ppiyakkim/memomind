import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { MarketError, RELAY, describeChange, fetchQuotes, findCompany, formatPrice } from '../../examples/stock-glance/market.js';
import { companyIn, lookup } from '../../examples/stock-glance/ask.js';
import { setLanguage, t as translate } from '../../examples/stock-glance/lang.js';
import { packGray4 } from '../../examples/stock-glance/screen.js';
import { GET, parseChart, pickNews, shortName } from '../../examples/stock-glance-relay/api/stock.mjs';

const DAY = 86_400;
const START = 1_798_675_200; // 2026-12-31 00:00 UTC
const chart = (closes, session, gmtoffset = 0) => ({ chart: { result: [{
  meta: { symbol: 'X', longName: 'Example Motor Corp', currency: 'JPY', fullExchangeName: 'Tokyo', gmtoffset, currentTradingPeriod: { regular: session } },
  timestamp: closes.map((_, i) => START + (i - closes.length + 1) * DAY),
  indicators: { quote: [{ open: closes, high: closes, low: closes, close: closes }] },
}] } });

test('relay reports the last completed session, never a price still moving', () => {
  const session = { start: START, end: START + 6 * 3600 };
  const closes = [100, null, 110, 121];
  const during = parseChart(chart(closes, session), START + 3600);
  assert.deepEqual([during.name, during.price, during.previousClose, during.date], ['Example Motor', 110, 100, '2026-12-30']);
  const after = parseChart(chart(closes, session), session.end + 3600);
  assert.deepEqual([after.price, after.previousClose, after.date, after.closes], [121, 110, '2026-12-31', [100, 110, 121]]);
  // Sydney's session starts on the previous UTC day; the date must be local.
  const sydney = chart([1, 2], undefined, 11 * 3600);
  sydney.chart.result[0].timestamp = [START - DAY - 3600, START - 3600];
  assert.equal(parseChart(sydney).date, '2026-12-31');
  assert.equal(parseChart({ chart: { result: null } }), null);
});

test('relay keeps only headlines about the company, at most four', () => {
  const item = (title, ...relatedTickers) => ({ title, relatedTickers, publisher: 'P', providerPublishTime: 1 });
  const news = pickNews([
    item('Unrelated', 'RS'), item('Sector update', 'NESN.SW'), item('Nestlé raises prices'), item('Nestlé raises prices'),
    item('NESTLE one'), item('Nestle two'), item('Nestle three'),
  ], 'Nestle', 'NESN.SW');
  assert.deepEqual(news.map(({ title }) => title), ['Nestlé raises prices', 'NESTLE one', 'Nestle two', 'Nestle three']);
  assert.deepEqual(['Samsung Electronics Co., Ltd.', 'The Coca-Cola Company', 'Nestlé S.A.', 'TOYOTA MOTOR CORP', 'Visa'].map(shortName),
    ['Samsung Electronics', 'Coca-Cola', 'Nestlé', 'TOYOTA MOTOR', 'Visa']);
});

test('relay refuses anything but its two lookups, before any upstream call', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', () => { throw new Error('offline'); });
  for (const query of ['', 'symbols=a/../b', 'symbols=A&q=B', `q=${'x'.repeat(81)}`, `symbols=${'ABCDEFGHI'.split('')}`]) {
    assert.equal((await GET(new Request(`http://x/api/stock?${query}`))).status, 400, query);
  }
  assert.equal(upstream.mock.callCount(), 0);
  const failed = await GET(new Request('http://x/api/stock?q=toyota'));
  assert.deepEqual([failed.status, failed.headers.get('cache-control')], [502, 'no-store']);
});

const quote = (name, price = 110) => ({ name, price, previousClose: 100, open: 100, high: 112, low: 99, currency: 'JPY', date: '2026-12-30', closes: [100, price] });
const json = (body, status = 200) => ({ status, json: async () => body });
const gemini = (answer) => json({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] });
// companies: {query: [symbol, name]}; records every relay query and Gemini request.
function server(companies, geminiReply) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(input);
    if (url.hostname === 'generativelanguage.googleapis.com') {
      calls.push(init);
      return geminiReply;
    }
    const q = url.searchParams.get('q');
    calls.push(q);
    const [symbol, name] = companies[q] ?? [null];
    return json({ symbol, quote: symbol && quote(name), news: [] });
  };
  return { calls, fetchImpl };
}

test('app page may only reach the configured relay and Gemini', async () => {
  const html = await readFile(new URL('../../examples/stock-glance/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes(`connect-src ${new URL(RELAY).origin} https://generativelanguage.googleapis.com;`));
});

test('watchlist separates unknown, broken and unreachable symbols', async () => {
  const body = { quotes: { A: quote('A'), BAD: { ...quote('B'), price: null } }, errors: { NOPE: 'not_found', DOWN: 'unavailable' } };
  const { quotes, errors } = await fetchQuotes(['A', 'BAD', 'NOPE', 'DOWN'], async () => json(body));
  assert.equal(quotes.A.price, 110);
  assert.deepEqual(Object.keys(errors), ['BAD', 'NOPE', 'DOWN']);
  assert.match(errors.NOPE, /not found/);
  const offline = await fetchQuotes(['A'], async () => { throw new Error('x'); });
  assert.match(offline.errors.A, /Cannot reach/);
  await assert.rejects(findCompany('A', async () => json({}, 502)), MarketError);
});

test('a spoken question resolves to the home listing and keeps the spoken name', async () => {
  const { calls, fetchImpl } = server({ '7203.T': ['7203.T', 'Toyota Motor Corporation'] },
    gemini({ found: true, symbol: '7203.T', english: 'Toyota Motor', name: '도요타' }));
  const result = await lookup({ wavBase64: 'UklGRg==' }, 'g-secret', fetchImpl);
  assert.deepEqual([result.symbol, result.quote.name], ['7203.T', '도요타']);
  assert.deepEqual(JSON.parse(calls[0].body).contents[0].parts, [{ inlineData: { mimeType: 'audio/wav', data: 'UklGRg==' } }]);
  assert.equal(calls[0].headers['x-goog-api-key'], 'g-secret');
});

test('a wrong symbol from the model never shows under the asked name', async () => {
  const answer = { found: true, symbol: '7267.T', english: 'Toyota Motor', name: '도요타' };
  const wrong = { '7267.T': ['7267.T', 'Honda Motor Co., Ltd.'] };
  const fixed = await lookup({ text: '도요타' }, 'k', server({ ...wrong, 'Toyota Motor': ['TM', 'Toyota Motor Corporation'] }, gemini(answer)).fetchImpl);
  assert.deepEqual([fixed.symbol, fixed.quote.name], ['TM', '도요타']);
  const other = await lookup({ text: '도요타' }, 'k', server({ ...wrong, 'Toyota Motor': ['8015.T', 'Tsusho'] }, gemini(answer)).fetchImpl);
  assert.equal(other.quote.name, 'Tsusho');
});

test('tickers and English names need no key; Korean does', async () => {
  const { calls, fetchImpl } = server({ toyota: ['TM', 'Toyota Motor Corporation'] });
  assert.equal((await lookup({ text: 'toyota' }, '', fetchImpl)).symbol, 'TM');
  assert.deepEqual(calls, ['toyota']);
  assert.equal((await lookup({ text: 'How much is toyota?' }, '', fetchImpl)).symbol, 'TM');
  assert.deepEqual(['Tesla stock price', "What's Apple's share price?", 'news about Nestle', 'What is the price of BP', 'the home depot'].map(companyIn),
    ['Tesla', 'Apple', 'Nestle', 'BP', 'the home depot']);
  await assert.rejects(lookup({ text: '도요타' }, '', fetchImpl), /needs a Gemini key/);
  await assert.rejects(lookup({ text: 'zzzz' }, '', fetchImpl), /not found/);
});

test('unclear questions and Gemini failures give clear errors', async () => {
  const ask = (reply) => lookup({ text: '오늘 날씨 어때?' }, 'k', server({}, reply).fetchImpl);
  await assert.rejects(ask(gemini({ found: false })), /which company/);
  await assert.rejects(ask(json({ candidates: [] })), /understand/);
  await assert.rejects(ask(json({}, 429)), /limit/);
  await assert.rejects(ask(json({ error: { details: [{ reason: 'API_KEY_INVALID' }] } }, 400)), /Gemini key/);
});

test('formats prices, changes and GRAY_4 pixels', () => {
  const change = (price, previousClose, currency) => { const { arrow, amount, percent } = describeChange({ price, previousClose, currency }); return [arrow, amount, percent]; };
  assert.deepEqual(change(95, 100, 'USD'), ['▼', '-5.00', '-5.00%']);
  assert.deepEqual(change(5230, 5200, 'KRW'), ['▲', '+30', '+0.58%']);
  assert.deepEqual(change(100, 100, 'USD'), ['–', '0.00', '0.00%']);
  assert.equal(formatPrice(3627, { price: 3627, currency: 'JPY' }), '3,627');
  assert.deepEqual([...packGray4(Uint8ClampedArray.of(255, 255, 255, 255, 0, 0, 0, 255))], [0xf0]);
});

test('English is the default and every interface text has a Korean translation', async () => {
  const read = (name) => readFile(new URL(`../../examples/stock-glance/${name}`, import.meta.url), 'utf8');
  const html = await read('index.html');
  const body = html.slice(html.indexOf('<main>')).replace(/<option[^]*?<\/option>/g, '');
  const source = (await Promise.all(['plugin.js', 'screen.js', 'ask.js', 'market.js'].map(read))).join('\n');
  const texts = [
    ...[...body.matchAll(/>([^<>]*\w[^<>]*)</g)].map(([, text]) => text.trim()),
    ...[...body.matchAll(/(?:placeholder|aria-label)="([^"]+)"/g)].map(([, text]) => text),
    ...[...source.matchAll(/(?:\bt|setStatus|setPrompt|center|MarketError)\('([^']+)'/g)].map(([, text]) => text),
  ];
  assert.ok(texts.length > 40);
  assert.equal(translate('Gemini error (500)'), 'Gemini error (500)');
  setLanguage('ko');
  try {
    assert.equal(translate('Gemini error (500)'), 'Gemini 오류 (500)');
    assert.deepEqual(texts.filter((text) => !/[가-힣]/.test(translate(text))), []);
  } finally { setLanguage('en'); }
  assert.ok(!/[가-힣]/.test(source));
});

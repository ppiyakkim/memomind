// Stateless relay for Stock Glance. Yahoo Finance (the data behind yfinance)
// sends no CORS headers, so the phone page cannot call it directly.
//   GET ?symbols=AAPL,7203.T   closing prices
//   GET ?q=toyota              one company: closing price and up to 4 headlines
// Only these fixed lookups are possible; it is not an open proxy.
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const YAHOO = 'https://query1.finance.yahoo.com';
const MAX_SYMBOLS = 8;
const MAX_NEWS = 4;
const SETTLE_SECONDS = 30 * 60; // quotes of many exchanges arrive 15-20 minutes late
const SYMBOL = /^[A-Z0-9^][A-Z0-9.^=-]{0,19}$/;

async function yahoo(path, params) {
  const response = await fetch(`${YAHOO}${path}?${new URLSearchParams(params)}`, {
    headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8_000),
  });
  // Yahoo describes an unknown symbol in a JSON 404 body.
  if (!response.ok && response.status !== 404) throw new Error(`Yahoo ${response.status}`);
  return response.json();
}
const search = (q, quotesCount, newsCount) => yahoo('/v1/finance/search', { q, quotesCount, newsCount });

// Returns the last completed session, or null when there is no usable series.
export function parseChart(payload, now = Date.now() / 1000) {
  const result = payload?.chart?.result?.[0];
  if (!result) return null;
  const { meta, timestamp = [] } = result;
  const series = result.indicators?.quote?.[0] ?? {};
  const session = meta.currentTradingPeriod?.regular;
  const bars = timestamp
    .map((time, i) => ({ time, open: series.open?.[i], high: series.high?.[i], low: series.low?.[i], close: series.close?.[i] }))
    .filter((bar) => [bar.open, bar.high, bar.low, bar.close].every(Number.isFinite)) // holidays and halts are null
    // Today's bar is not a closing price until the session has settled.
    .filter((bar) => !(session && bar.time >= session.start && now < session.end + SETTLE_SECONDS));
  if (bars.length < 2) return null;
  const last = bars.at(-1);
  return {
    name: shortName(meta.longName || meta.shortName || meta.symbol),
    exchange: meta.fullExchangeName ?? '',
    currency: meta.currency ?? '',
    price: last.close,
    previousClose: bars.at(-2).close,
    open: last.open,
    high: last.high,
    low: last.low,
    date: new Date((last.time + (meta.gmtoffset ?? 0)) * 1000).toISOString().slice(0, 10),
    closes: bars.slice(-30).map((bar) => bar.close),
  };
}

const fold = (text) => String(text).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
// "Samsung Electronics Co., Ltd." finds no articles, "Samsung Electronics" does.
export const shortName = (name) => String(name).replace(/^the /i, '')
  .replace(/,.*$/, '').replace(/( (co|corp|corporation|inc|incorporated|ltd|limited|company|plc|s\.?a|se|ag|n\.?v)\.?)+$/i, '').trim();

// Yahoo pads its results with unrelated articles. Keep those naming the
// company first, then those tagged with its symbol, and drop the rest.
// ponytail: compares only the first word of the name; weak for "Bank of America".
export function pickNews(items, name, symbol) {
  const word = fold(name).split(' ')[0];
  const seen = new Set();
  return items
    .map((item) => ({ ...item, rank: fold(item.title).includes(word) ? 2 : item.relatedTickers?.includes(symbol) ? 1 : 0 }))
    .filter(({ title, rank }) => {
      const id = fold(title).slice(0, 40);
      return rank && !seen.has(id) && seen.add(id);
    })
    .sort((a, b) => b.rank - a.rank)
    .slice(0, MAX_NEWS)
    .map(({ title, publisher, providerPublishTime }) => ({ title, publisher, at: providerPublishTime * 1000 }));
}

async function readQuotes(symbols) {
  const quotes = {};
  const errors = {};
  await Promise.all(symbols.map(async (symbol) => {
    try {
      const quote = parseChart(await yahoo(`/v8/finance/chart/${encodeURIComponent(symbol)}`, { range: '3mo', interval: '1d' }));
      if (quote) quotes[symbol] = quote; else errors[symbol] = 'not_found';
    } catch { errors[symbol] = 'unavailable'; }
  }));
  return { quotes, errors };
}

const reply = (status, body, cache) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    // The CDN answers repeats, so popular stocks cost neither quota nor Yahoo calls.
    'Cache-Control': cache ? 'public, s-maxage=600' : 'no-store',
  },
});

export async function GET(request) {
  const params = new URL(request.url).searchParams;
  const q = (params.get('q') ?? '').trim();
  const symbols = [...new Set((params.get('symbols') ?? '').toUpperCase().split(',').filter(Boolean))];
  if (Boolean(q) === Boolean(symbols.length) || q.length > 80 || symbols.length > MAX_SYMBOLS
    || !symbols.every((symbol) => SYMBOL.test(symbol))) return reply(400, { error: 'invalid_request' });
  try {
    if (!q) {
      const result = await readQuotes(symbols);
      return reply(200, result, !Object.values(result.errors).includes('unavailable'));
    }
    const found = ((await search(q, 6, 0)).quotes ?? [])
      .filter((item) => ['EQUITY', 'ETF'].includes(item.quoteType) && SYMBOL.test(item.symbol));
    const match = found.find((item) => item.symbol === q.toUpperCase()) ?? found[0];
    if (!match) return reply(200, { symbol: null }, true);
    const name = shortName(match.longname || match.shortname || match.symbol);
    const [{ quotes, errors }, news] = await Promise.all([
      readQuotes([match.symbol]),
      // null tells the app that news failed, [] that there is none.
      search(name, 1, 20).then((result) => pickNews(result.news ?? [], name, match.symbol)).catch(() => null),
    ]);
    if (errors[match.symbol] === 'unavailable') return reply(502, { error: 'unavailable' });
    return reply(200, { symbol: quotes[match.symbol] ? match.symbol : null, quote: quotes[match.symbol], news }, news !== null);
  } catch {
    return reply(502, { error: 'unavailable' });
  }
}

// `node api/stock.mjs` serves the same handler locally for Browser Studio.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createServer(async (incoming, outgoing) => {
    const response = await GET(new Request(`http://localhost${incoming.url}`));
    outgoing.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text());
  }).listen(8787, '127.0.0.1', () => console.log('Relay: http://127.0.0.1:8787/api/stock'));
}

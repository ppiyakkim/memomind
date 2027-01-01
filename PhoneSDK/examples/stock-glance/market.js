// Market data from the stock-glance-relay function, and its formatting.
// Change the address here and in the index.html CSP after deploying the relay.
export const RELAY = 'http://127.0.0.1:8787/api/stock';
export const MAX_SYMBOLS = 8; // the relay's limit per request
export const REFRESH_MS = 60 * 60_000; // closing prices change once a day per market

export class MarketError extends Error {}
export const NOT_FOUND = '종목을 찾을 수 없어요';
const UNAVAILABLE = '시세 서버에 연결할 수 없어요';

async function ask(params, fetchImpl) {
  try {
    const response = await fetchImpl(`${RELAY}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(20_000) });
    if (response.status === 200) return await response.json();
  } catch { /* reported below */ }
  throw new MarketError(UNAVAILABLE);
}

function checkQuote(quote) {
  const numbers = [quote?.price, quote?.previousClose, quote?.open, quote?.high, quote?.low, ...(quote?.closes ?? [NaN])];
  if (!numbers.every(Number.isFinite) || quote.previousClose <= 0) throw new MarketError('시세 데이터가 올바르지 않아요');
  return { ...quote, at: Date.now() };
}

// Returns {quotes, errors}, both keyed by symbol.
export async function fetchQuotes(symbols, fetchImpl = fetch) {
  const quotes = {};
  const errors = {};
  let result;
  try { result = await ask({ symbols: symbols.join(',') }, fetchImpl); } catch (error) {
    return { quotes, errors: Object.fromEntries(symbols.map((symbol) => [symbol, error.message])) };
  }
  for (const symbol of symbols) {
    if (result.quotes?.[symbol]) {
      try { quotes[symbol] = checkQuote(result.quotes[symbol]); } catch (error) { errors[symbol] = error.message; }
    } else errors[symbol] = result.errors?.[symbol] === 'not_found' ? NOT_FOUND : UNAVAILABLE;
  }
  return { quotes, errors };
}

// Returns {symbol, quote, news}; news is null when only the news failed.
export async function findCompany(query, fetchImpl = fetch) {
  const { symbol, quote, news } = await ask({ q: query.slice(0, 80) }, fetchImpl);
  if (!symbol) throw new MarketError(NOT_FOUND);
  return { symbol, quote: checkQuote(quote), news };
}

// A change is shown with the precision of the price it belongs to.
export function formatPrice(value, { price = value, currency = '' } = {}) {
  const digits = ['KRW', 'JPY'].includes(currency) && Number.isInteger(price) || price >= 10_000 ? 0 : price < 1 ? 4 : 2;
  return value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function describeChange(quote) {
  const change = quote.price - quote.previousClose;
  const direction = Math.sign(change);
  const sign = direction > 0 ? '+' : direction < 0 ? '-' : '';
  return {
    direction,
    arrow: direction > 0 ? '▲' : direction < 0 ? '▼' : '–',
    amount: sign + formatPrice(Math.abs(change), quote),
    percent: `${sign}${Math.abs((change / quote.previousClose) * 100).toFixed(2)}%`,
  };
}

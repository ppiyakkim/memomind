// Market data: request building, response validation, market hours, formatting.
export const API_ORIGIN = 'https://api.twelvedata.com';
// The free plan allows 8 credits per minute and a symbol costs one credit.
export const MAX_SYMBOLS = 8;
export const REFRESH_MS = 5 * 60_000;
const DAYS = 30;

export class MarketError extends Error {}

export function normalizeSymbol(input) {
  const symbol = String(input).trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9.\-/]{0,14}(:[A-Z0-9]{1,10})?$/.test(symbol) ? symbol : null;
}

function explain(code, message) {
  if (code === 401) return 'API 키가 올바르지 않아요';
  if (code === 403) return '현재 요금제에서 볼 수 없는 종목이에요';
  if (code === 404 || code === 400) return '종목을 찾을 수 없어요';
  if (code === 429) return 'API 사용 한도를 넘었어요. 잠시 후 다시 시도하세요';
  return `시세 서버 오류 (${code ?? message ?? '알 수 없음'})`;
}

function parseSeries(entry, at) {
  const bars = entry?.values;
  if (!Array.isArray(bars) || bars.length < 2) throw new MarketError('시세 데이터가 부족해요');
  // The API returns decimal strings, newest first.
  const [latest, previous] = bars;
  const closes = bars.map((bar) => Number.parseFloat(bar.close)).reverse();
  const quote = {
    price: Number.parseFloat(latest.close),
    previousClose: Number.parseFloat(previous.close),
    open: Number.parseFloat(latest.open),
    high: Number.parseFloat(latest.high),
    low: Number.parseFloat(latest.low),
    date: String(latest.datetime ?? ''),
    exchange: String(entry.meta?.exchange ?? ''),
    currency: String(entry.meta?.currency ?? ''),
    closes,
    at,
  };
  const numbers = [quote.price, quote.previousClose, quote.open, quote.high, quote.low, ...closes];
  if (numbers.some((value) => !Number.isFinite(value)) || quote.previousClose <= 0) {
    throw new MarketError('시세 데이터가 올바르지 않아요');
  }
  return quote;
}

// Returns {quotes, errors}, both keyed by symbol. Throws MarketError when the
// whole request failed (bad key, rate limit) rather than one symbol.
export function parseResponse(payload, symbols, at) {
  const failed = payload?.status === 'error';
  if (failed && (symbols.length > 1 || ![400, 403, 404].includes(payload.code))) {
    throw new MarketError(explain(payload.code, payload.message));
  }
  const quotes = {};
  const errors = {};
  for (const symbol of symbols) {
    // A single-symbol response is not wrapped in an object keyed by symbol.
    const entry = symbols.length === 1 ? payload : payload?.[symbol];
    try {
      if (entry?.status === 'error') throw new MarketError(explain(entry.code, entry.message));
      quotes[symbol] = parseSeries(entry, at);
    } catch (error) {
      if (!(error instanceof MarketError)) throw error;
      errors[symbol] = error.message;
    }
  }
  return { quotes, errors };
}

// One daily series per symbol carries the price, previous close, OHLC and
// chart, so a refresh costs a single credit per symbol.
export async function fetchQuotes(symbols, apiKey, fetchImpl = fetch) {
  const url = new URL('/time_series', API_ORIGIN);
  url.search = new URLSearchParams({
    symbol: symbols.join(','), interval: '1day', outputsize: String(DAYS), apikey: apiKey,
  });
  let payload;
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
    payload = await response.json();
  } catch {
    // Never surface the raw error: it can contain the URL and the API key.
    throw new MarketError('시세 서버에 연결할 수 없어요');
  }
  return parseResponse(payload, symbols, Date.now());
}

const newYork = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
});

// ponytail: ignores US holidays and early closes. They only waste free credits
// (at most 8 symbols x 79 polls = 632 of 800 a day); add a calendar if that matters.
export function isUsMarketOpen(date, graceMinutes = 0) {
  const part = Object.fromEntries(newYork.formatToParts(date).map(({ type, value }) => [type, value]));
  const minutes = Number(part.hour) * 60 + Number(part.minute);
  return !['Sat', 'Sun'].includes(part.weekday) && minutes >= 570 && minutes < 960 + graceMinutes;
}

// Trading hours alone would claim the market is open on a holiday, so the
// label also needs a bar dated today in New York.
export function isTradingNow(date, quotes) {
  const today = date.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  return isUsMarketOpen(date) && quotes.some((quote) => quote.date.startsWith(today));
}

// A change is shown with the precision of the price it belongs to.
export function formatPrice(value, reference = value) {
  const digits = reference >= 10_000 ? 0 : reference < 1 ? 4 : 2;
  return value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function describeChange({ price, previousClose }) {
  const change = price - previousClose;
  const direction = Math.sign(change);
  const sign = direction > 0 ? '+' : direction < 0 ? '-' : '';
  return {
    direction,
    arrow: direction > 0 ? '▲' : direction < 0 ? '▼' : '–',
    amount: sign + formatPrice(Math.abs(change), price),
    percent: `${sign}${Math.abs((change / previousClose) * 100).toFixed(2)}%`,
  };
}

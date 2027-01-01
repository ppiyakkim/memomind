// Market data: providers, response validation, market hours, formatting.
// Every provider is free, allows direct calls from the phone (CORS) and uses
// the user's own key, so the app needs no server.
export const MAX_SYMBOLS = 8; // Twelve Data's free plan: 8 credits a minute, 1 per symbol.
const MINUTE = 60_000;

export const PROVIDERS = {
  US: { key: 'twelve', label: 'Twelve Data', refreshMs: 5 * MINUTE },
  // Published once a day, on the next business day after 13:00 KST.
  KR: { key: 'kr', label: '공공데이터포털', refreshMs: 60 * MINUTE, eod: true },
  // 25 requests a day on the free plan.
  GLOBAL: { key: 'alpha', label: 'Alpha Vantage', refreshMs: 12 * 60 * MINUTE, eod: true },
};

export class MarketError extends Error {}

// 005930 -> KR, TSCO.LON -> GLOBAL (Alpha Vantage suffix), AAPL or BRK.B -> US
export function marketOf(symbol) {
  if (/^\d[0-9A-Z]{5}$/.test(symbol)) return 'KR';
  return /\.[A-Z]{3}$/.test(symbol) ? 'GLOBAL' : 'US';
}
export const providerOf = (symbol) => PROVIDERS[marketOf(symbol)];

export function normalizeSymbol(input) {
  const symbol = String(input).trim().toUpperCase().replace(/^(\d[0-9A-Z]{5})\.K[SQ]$/, '$1');
  const valid = marketOf(symbol) === 'KR'
    || /^[A-Z0-9-]{1,12}\.[A-Z]{3}$/.test(symbol)
    || /^[A-Z][A-Z0-9]{0,5}([.-][A-Z]{1,2})?$/.test(symbol);
  return valid ? symbol : null;
}

export const NOT_FOUND = '종목을 찾을 수 없어요';
const keyError = (provider) => new MarketError(`${provider.label} 키를 확인하세요`);
const limitError = (provider) => new MarketError(`${provider.label} 무료 한도를 넘었어요`);

async function getJson(fetchImpl, url, provider) {
  try {
    // Error responses also carry a JSON body, so the status is not checked here.
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
    return await response.json();
  } catch {
    // Never surface the raw error: it can contain the URL and the API key.
    throw new MarketError(`${provider.label}에 연결할 수 없어요`);
  }
}

// bars: [{date, open, high, low, close}] as strings or numbers, newest first.
export function toQuote(bars, extra, at) {
  if (!Array.isArray(bars) || bars.length < 2) throw new MarketError('시세 데이터가 부족해요');
  const [latest, previous] = bars;
  const number = (value) => Number.parseFloat(value);
  const quote = {
    price: number(latest.close),
    previousClose: number(previous.close),
    open: number(latest.open),
    high: number(latest.high),
    low: number(latest.low),
    date: String(latest.date),
    closes: bars.slice(0, 30).map((bar) => number(bar.close)).reverse(),
    name: '',
    exchange: '',
    currency: '',
    ...extra,
    at,
  };
  const numbers = [quote.price, quote.previousClose, quote.open, quote.high, quote.low, ...quote.closes];
  if (numbers.some((value) => !Number.isFinite(value)) || quote.previousClose <= 0) {
    throw new MarketError('시세 데이터가 올바르지 않아요');
  }
  return quote;
}

// ---- US: Twelve Data. One daily series holds price, previous close and chart. ----
export function parseTwelve(payload, symbols, at) {
  const provider = PROVIDERS.US;
  const check = ({ status, code } = {}) => {
    if (status !== 'error') return;
    if (code === 401) throw keyError(provider);
    if (code === 429) throw limitError(provider);
    throw new MarketError(code === 403 ? '무료 요금제에서 볼 수 없는 종목이에요' : NOT_FOUND);
  };
  return symbols.map((symbol) => () => {
    check(payload);
    // A single-symbol response is not wrapped in an object keyed by symbol.
    const entry = symbols.length === 1 ? payload : payload?.[symbol];
    check(entry);
    return toQuote(entry?.values?.map((bar) => ({ ...bar, date: bar.datetime })), {
      exchange: String(entry?.meta?.exchange ?? ''), currency: String(entry?.meta?.currency ?? ''),
    }, at);
  });
}

async function fetchTwelve(symbols, key, fetchImpl) {
  const url = `https://api.twelvedata.com/time_series?${new URLSearchParams({
    symbol: symbols.join(','), interval: '1day', outputsize: '30', apikey: key,
  })}`;
  return parseTwelve(await getJson(fetchImpl, url, PROVIDERS.US), symbols, Date.now());
}

// ---- Korea: Financial Services Commission open data (attribution required). ----
export function parseKorean(payload, at) {
  const error = payload?.OpenAPI_ServiceResponse?.cmmMsgHeader;
  const code = String(error?.returnReasonCode ?? payload?.response?.header?.resultCode ?? '');
  if (['20', '30', '31', '32'].includes(code)) throw keyError(PROVIDERS.KR);
  if (code === '22') throw limitError(PROVIDERS.KR);
  if (!['0', '00'].includes(code)) throw new MarketError(`공공데이터포털 오류 (${code || '응답 형식'})`);
  const found = payload.response.body?.items?.item;
  const items = (Array.isArray(found) ? found : found ? [found] : [])
    .sort((a, b) => String(b.basDt).localeCompare(String(a.basDt)));
  if (!items.length) throw new MarketError(NOT_FOUND);
  const [latest] = items;
  const symbol = String(latest.srtnCd).replace(/^A(?=.{6}$)/, '');
  const bars = items.filter((item) => item.srtnCd === latest.srtnCd).map((item) => ({
    date: String(item.basDt).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3'),
    open: item.mkp, high: item.hipr, low: item.lopr, close: item.clpr,
  }));
  // `vs` is the official change; it stays right across splits and rights issues.
  const previousClose = Number.parseFloat(latest.clpr) - Number.parseFloat(latest.vs);
  return { symbol, quote: toQuote(bars, {
    previousClose, name: String(latest.itmsNm), exchange: String(latest.mrktCtg), currency: 'KRW',
  }, at) };
}

// query: {itmsNm: exact listing name} or {likeSrtnCd: short code}
async function fetchKorean(query, key, fetchImpl) {
  const begin = new Date(Date.now() - 60 * 24 * 60 * MINUTE).toISOString().slice(0, 10).replaceAll('-', '');
  // The portal issues the key in an encoded and a decoded form; accept both.
  const serviceKey = /%[0-9A-F]{2}/i.test(key) ? decodeURIComponent(key) : key;
  const url = `https://apis.data.go.kr/1160100/GetStockSecuritiesInfoService_V3/getStockPriceInfo_V3?${new URLSearchParams({
    serviceKey, resultType: 'json', numOfRows: '60', pageNo: '1', beginBasDt: begin, ...query,
  })}`;
  return parseKorean(await getJson(fetchImpl, url, PROVIDERS.KR), Date.now());
}

export function findKorean(name, keys, fetchImpl = fetch) {
  return keys.kr ? fetchKorean({ itmsNm: name }, keys.kr, fetchImpl) : Promise.reject(keyError(PROVIDERS.KR));
}

// ---- Other exchanges: Alpha Vantage. ----
export function parseAlpha(payload, symbol, at) {
  const series = payload?.['Time Series (Daily)'];
  if (!series) {
    const message = String(payload?.['Error Message'] ?? payload?.Information ?? payload?.Note ?? '');
    if (/rate limit|per day|per second|frequency/i.test(message)) throw limitError(PROVIDERS.GLOBAL);
    throw /apikey|api key/i.test(message) ? keyError(PROVIDERS.GLOBAL) : new MarketError(NOT_FOUND);
  }
  const bars = Object.entries(series).sort(([a], [b]) => b.localeCompare(a)).map(([date, bar]) => ({
    date, open: bar['1. open'], high: bar['2. high'], low: bar['3. low'], close: bar['4. close'],
  }));
  // The series has no currency; London, for one, usually quotes in pence.
  return toQuote(bars, { exchange: symbol.split('.').pop() }, at);
}

async function fetchAlpha(symbol, key, fetchImpl) {
  const url = `https://www.alphavantage.co/query?${new URLSearchParams({ function: 'TIME_SERIES_DAILY', symbol, apikey: key })}`;
  return parseAlpha(await getJson(fetchImpl, url, PROVIDERS.GLOBAL), symbol, Date.now());
}

// Returns {quotes, errors}, both keyed by symbol. One market failing never
// hides the results of another.
export async function fetchQuotes(symbols, keys, fetchImpl = fetch) {
  const quotes = {};
  const errors = {};
  const settle = async (symbol, read) => {
    try {
      quotes[symbol] = await read();
    } catch (error) {
      if (!(error instanceof MarketError)) throw error;
      errors[symbol] = error.message;
    }
  };
  const group = { US: [], KR: [], GLOBAL: [] };
  for (const symbol of symbols) {
    const provider = providerOf(symbol);
    if (keys[provider.key]) group[marketOf(symbol)].push(symbol);
    else errors[symbol] = `${provider.label} 키가 필요해요`;
  }
  await Promise.all([
    (async () => {
      if (!group.US.length) return;
      let readers;
      try { readers = await fetchTwelve(group.US, keys.twelve, fetchImpl); } catch (error) {
        readers = group.US.map(() => () => { throw error; });
      }
      for (const [index, symbol] of group.US.entries()) await settle(symbol, readers[index]);
    })(),
    ...group.KR.map((symbol) => settle(symbol, async () => {
      const found = await fetchKorean({ likeSrtnCd: symbol }, keys.kr, fetchImpl);
      if (found.symbol !== symbol) throw new MarketError(NOT_FOUND);
      return found.quote;
    })),
    (async () => {
      for (const [index, symbol] of group.GLOBAL.entries()) {
        // The free plan also rejects bursts above one request a second.
        if (index) await new Promise((resolve) => { setTimeout(resolve, 1_200); });
        await settle(symbol, () => fetchAlpha(symbol, keys.alpha, fetchImpl));
      }
    })(),
  ]);
  return { quotes, errors };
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
export function isTradingNow(date, usQuotes) {
  const today = date.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  return isUsMarketOpen(date) && usQuotes.some((quote) => quote.date.startsWith(today));
}

// A change is shown with the precision of the price it belongs to.
export function formatPrice(value, { price = value, currency = '' } = {}) {
  const digits = currency === 'KRW' || price >= 10_000 ? 0 : price < 1 ? 4 : 2;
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

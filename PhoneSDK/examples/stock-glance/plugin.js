import { createGMPlugin } from './vendor/gm-plugin-web-sdk.esm.js';
import { compressLz4 } from './lz4.js';
import {
  MAX_SYMBOLS, REFRESH_MS, describeChange, fetchQuotes, formatPrice, isTradingNow, isUsMarketOpen, normalizeSymbol,
} from './market.js';
import { GEOMETRY, HEIGHT, WIDTH, draw, packGray4 } from './screen.js';

const gm = createGMPlugin();
const $ = (id) => document.getElementById(id);
const canvas = $('screen');
canvas.width = WIDTH;
canvas.height = HEIGHT;
const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });

const state = { symbols: ['AAPL', 'NVDA', 'TSLA'], quotes: {}, errors: {}, selected: 0, detail: false, notice: '' };
let apiKey = '';
let refreshedAt = 0;
let closed = false;

// ---- Glasses display ----
let connected = true;
let connectionEpoch = 0;
let pageReady = false;
let presenting = false;
let dirty = false;
let lz4 = true;

function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

async function sendFrame() {
  if (!pageReady) {
    await gm.display.createPage();
    pageReady = true;
  }
  const pixels = packGray4(ctx.getImageData(0, 0, WIDTH, HEIGHT).data);
  if (lz4) {
    try {
      await gm.display.updateImageLz4({ ...GEOMETRY, decodedSize: pixels.length, dataBase64: toBase64(compressLz4(pixels)) });
      return;
    } catch (error) {
      if (!['METHOD_NOT_FOUND', 'CAPABILITY_UNAVAILABLE'].includes(error.code)) throw error;
      lz4 = false;
    }
  }
  await gm.display.updateImage({ ...GEOMETRY, dataBase64: toBase64(pixels) });
}

// Sends one frame at a time; changes made meanwhile collapse into the next one.
async function present() {
  dirty = true;
  if (presenting) return;
  presenting = true;
  while (dirty && connected && !closed) {
    dirty = false;
    const epoch = connectionEpoch;
    try {
      await sendFrame();
    } catch (error) {
      pageReady = false;
      if (epoch !== connectionEpoch) dirty = true; // reconnected while sending
      else setStatus(`안경에 표시하지 못했어요 (${error.code ?? 'ERROR'})`);
    }
  }
  presenting = false;
}

// ---- Rendering ----
function setStatus(message) { $('status').textContent = message; }

function element(tag, className, content) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = content;
  return node;
}

function renderList() {
  $('list').replaceChildren(...state.symbols.map((symbol, index) => {
    const row = document.createElement('li');
    const open = element('button', 'quote', '');
    open.type = 'button';
    if (index === state.selected) open.setAttribute('aria-current', 'true');
    open.append(element('strong', '', symbol));
    const quote = state.quotes[symbol];
    if (quote) {
      const change = describeChange(quote);
      const tone = change.direction > 0 ? 'up' : change.direction < 0 ? 'down' : '';
      open.append(element('span', '', formatPrice(quote.price)), element('span', tone, `${change.arrow} ${change.percent}`));
    } else open.append(element('span', 'error', state.errors[symbol] ?? (apiKey ? '불러오는 중' : 'API 키 필요')));
    open.addEventListener('click', () => {
      state.detail = !(state.detail && state.selected === index);
      state.selected = index;
      render();
    });
    const remove = element('button', 'remove', '삭제');
    remove.type = 'button';
    remove.setAttribute('aria-label', `${symbol} 삭제`);
    remove.addEventListener('click', () => void removeSymbol(symbol));
    row.append(open, remove);
    return row;
  }));
}

function render() {
  renderList();
  draw(ctx, { ...state, hasKey: Boolean(apiKey), marketOpen: isTradingNow(new Date(), Object.values(state.quotes)) });
  void present();
}

// ---- Data ----
async function save(key, value) {
  try {
    await gm.storage.set(key, value);
  } catch (error) {
    setStatus(`저장하지 못했어요 (${error.code ?? 'ERROR'})`);
  }
}

let queue = Promise.resolve();
// Requests run one after another so results never overwrite newer ones.
function load(symbols) {
  queue = queue.then(() => loadNow(symbols));
  return queue;
}

async function loadNow(requested) {
  const symbols = requested.filter((symbol) => state.symbols.includes(symbol));
  if (!apiKey || !symbols.length || closed) return;
  $('refresh').disabled = true;
  try {
    const result = await fetchQuotes(symbols, apiKey);
    if (closed) return;
    for (const symbol of symbols) {
      if (!state.symbols.includes(symbol)) continue; // removed while loading
      delete state.errors[symbol];
      // Keep the last good quote when only this update failed.
      if (result.quotes[symbol]) state.quotes[symbol] = result.quotes[symbol];
      else state.errors[symbol] = result.errors[symbol];
    }
    if (state.symbols.every((symbol) => symbols.includes(symbol))) refreshedAt = Date.now();
    const failed = Object.keys(result.errors);
    state.notice = failed.some((symbol) => state.quotes[symbol]) ? '일부 갱신 실패' : '';
    setStatus(failed.length
      ? failed.map((symbol) => `${symbol}: ${result.errors[symbol]}`).join(' / ')
      : `${new Date().toLocaleTimeString('ko-KR')}에 갱신했어요`);
    await save('stocks.quotes', state.quotes);
  } catch (error) {
    state.notice = '갱신 실패';
    setStatus(error.message);
  } finally {
    $('refresh').disabled = closed;
    if (!closed) render();
  }
}

function refresh() {
  if (!apiKey) return setStatus('API 키를 먼저 입력하세요');
  // Repeated taps would exhaust the per-minute credits without newer data.
  if (Date.now() - refreshedAt < 60_000) return setStatus('방금 갱신했어요. 1분 뒤에 다시 시도하세요');
  void load([...state.symbols]);
}

async function removeSymbol(symbol) {
  state.symbols = state.symbols.filter((item) => item !== symbol);
  delete state.quotes[symbol];
  delete state.errors[symbol];
  state.selected = Math.max(0, Math.min(state.selected, state.symbols.length - 1));
  if (!state.symbols.length) state.detail = false;
  render();
  await save('stocks.symbols', state.symbols);
  await save('stocks.quotes', state.quotes);
}

$('add').addEventListener('submit', async (event) => {
  event.preventDefault();
  const symbol = normalizeSymbol($('symbol').value);
  if (!symbol) return setStatus('종목 코드를 확인하세요. 예: AAPL');
  if (state.symbols.includes(symbol)) return setStatus(`${symbol}은(는) 이미 있어요`);
  if (state.symbols.length >= MAX_SYMBOLS) return setStatus(`종목은 ${MAX_SYMBOLS}개까지 추가할 수 있어요`);
  state.symbols = [...state.symbols, symbol];
  $('symbol').value = '';
  render();
  await save('stocks.symbols', state.symbols);
  await load([symbol]);
});

$('key-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  apiKey = $('key').value.trim();
  if (!apiKey) return;
  $('key').value = '';
  $('settings').open = false;
  render();
  await save('stocks.apiKey', apiKey);
  await load([...state.symbols]);
});
$('refresh').addEventListener('click', refresh);

// ---- Glasses input ----
function move(step) {
  const count = state.symbols.length;
  if (!count) return;
  state.selected = (state.selected + step + count) % count;
  render();
}

const gestures = { left: -1, headRaise: -1, right: 1, headLower: 1 };
gm.device.onGesture(({ gesture, active }) => { if (active && gestures[gesture]) move(gestures[gesture]); });
gm.device.onButton(({ action }) => {
  if (action === 'single' && state.symbols.length) { state.detail = !state.detail; render(); }
  if (action === 'double') refresh();
});
gm.device.onConnection((event) => {
  connected = event.connected;
  connectionEpoch += 1;
  pageReady = false;
  if (connected) void present();
  else setStatus('안경 연결이 끊겼어요');
});

gm.on('runtime.lifecycleChanged', ({ state: lifecycle }) => {
  if (['stopped', 'failed'].includes(lifecycle)) closed = true;
  else if (lifecycle === 'running') { pageReady = false; void present(); }
});

// ---- Startup ----
async function start() {
  try {
    await gm.ready();
    const read = async (key) => (await gm.storage.get(key)).value;
    const symbols = await read('stocks.symbols');
    if (Array.isArray(symbols)) state.symbols = symbols;
    state.quotes = (await read('stocks.quotes')) ?? {};
    apiKey = (await read('stocks.apiKey')) ?? '';
  } catch (error) {
    setStatus(`시작하지 못했어요 (${error.code ?? 'ERROR'}). 권한을 확인하고 다시 여세요`);
    return;
  }
  for (const button of document.querySelectorAll('button')) button.disabled = false;
  $('settings').open = !apiKey;
  setStatus(apiKey ? '저장된 시세를 보여주는 중' : 'API 키를 입력하면 시세를 불러와요');
  render();
  try {
    await gm.device.subscribeEvents(['button', 'imuGesture', 'connection']);
  } catch {
    setStatus('안경 조작 권한이 없어요. 휴대폰에서 종목을 눌러 이동하세요');
  }
  refreshedAt = Math.min(Date.now(), ...state.symbols.map((symbol) => state.quotes[symbol]?.at ?? 0));
  if (Date.now() - refreshedAt >= REFRESH_MS) void load([...state.symbols]);
  setInterval(() => {
    // Five minutes of grace picks up the closing price.
    if (Date.now() - refreshedAt >= REFRESH_MS && isUsMarketOpen(new Date(), 5)) void load([...state.symbols]);
  }, 60_000);
}

window.addEventListener('pagehide', () => { closed = true; gm.close(); });
void start();

import { createGMPlugin } from './vendor/gm-plugin-web-sdk.esm.js';
import { opusRecordingToWav } from './vendor/recording-playback.js';
import { compressLz4 } from './lz4.js';
import { MAX_SYMBOLS, MarketError, REFRESH_MS, describeChange, fetchQuotes, findCompany, formatPrice } from './market.js';
import { lookup } from './ask.js';
import { GEOMETRY, HEIGHT, WIDTH, draw, packGray4 } from './screen.js';

const gm = createGMPlugin();
const $ = (id) => document.getElementById(id);
const canvas = $('screen');
canvas.width = WIDTH;
canvas.height = HEIGHT;
const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });

const state = {
  symbols: ['AAPL', 'NVDA', 'TSLA'], quotes: {}, errors: {}, selected: 0, notice: '',
  view: 'list', // 'list', 'news' or 'chart'
  news: {}, // symbol -> {items, at}
  asked: null, // symbol shown as the answer to a question, possibly outside the watchlist
  prompt: null, // {title, hint} covering the screen while listening, searching or failing
};
let geminiKey = '';
let triedAt = 0; // last watchlist request, so failures do not repeat every minute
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
    const quote = state.quotes[symbol];
    open.append(element('strong', '', quote?.name || symbol));
    if (quote) {
      const change = describeChange(quote);
      const tone = change.direction > 0 ? 'up' : change.direction < 0 ? 'down' : '';
      open.append(element('small', '', `${quote.date} 종가`));
      open.append(element('span', '', formatPrice(quote.price, quote)), element('span', tone, `${change.arrow} ${change.percent}`));
    } else open.append(element('span', 'error', state.errors[symbol] ?? '불러오는 중'));
    open.addEventListener('click', () => {
      const same = state.view !== 'list' && !state.asked && state.selected === index;
      state.asked = null;
      state.selected = index;
      show(same ? 'list' : 'news');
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
  $('keep').hidden = !state.asked || state.symbols.includes(state.asked);
  const symbol = state.asked ?? state.symbols[state.selected];
  const items = (state.view !== 'list' && state.news[symbol]?.items) || [];
  $('news').replaceChildren(...items.map(({ title, publisher, at }) => {
    const row = element('li', '', title);
    row.append(element('small', '', `${publisher} · ${new Date(at).toLocaleDateString('ko-KR')}`));
    return row;
  }));
  draw(ctx, state);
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

const saveQuotes = () => save('stocks.quotes',
  Object.fromEntries(Object.entries(state.quotes).filter(([symbol]) => state.symbols.includes(symbol))));

let loading = false;
async function load() {
  if (loading || closed || !state.symbols.length) return;
  loading = true;
  triedAt = Date.now();
  $('refresh').disabled = true;
  const symbols = [...state.symbols];
  const { quotes, errors } = await fetchQuotes(symbols);
  loading = false;
  if (closed) return;
  $('refresh').disabled = false;
  for (const symbol of symbols.filter((item) => state.symbols.includes(item))) { // may be removed meanwhile
    delete state.errors[symbol];
    // Keep the last good quote when only this update failed, and the name the user knows.
    if (quotes[symbol]) state.quotes[symbol] = { ...quotes[symbol], name: state.quotes[symbol]?.name || quotes[symbol].name };
    else state.errors[symbol] = errors[symbol];
  }
  state.notice = state.symbols.some((symbol) => state.errors[symbol] && state.quotes[symbol]) ? '갱신 실패' : '';
  const failed = [...new Set(Object.values(errors))];
  setStatus(failed.join(' / ') || `${new Date().toLocaleTimeString('ko-KR')}에 갱신했어요`);
  render();
  await saveQuotes();
}

function refresh() {
  if (Date.now() - triedAt < 60_000 && !Object.keys(state.errors).length) return setStatus('이미 최신 종가예요');
  void load();
}

// Changes the page and loads headlines when the news page needs them.
function show(view) {
  state.view = view;
  render();
  const symbol = state.asked ?? state.symbols[state.selected];
  if (view === 'news' && symbol && !(Date.now() - state.news[symbol]?.at < REFRESH_MS)) void loadNews(symbol);
}

async function loadNews(symbol) {
  state.news[symbol] = { at: Date.now() }; // also stops a second request while this one runs
  let items = null;
  try {
    const found = await findCompany(symbol);
    if (found.symbol === symbol) items = found.news;
  } catch { /* shown as failed news */ }
  state.news[symbol] = { items, at: items ? Date.now() : 0 };
  if (!closed) render();
}

// ---- Questions ----
let question = 0; // a newer question or a cancel makes older answers stale
let recording = null;
const RETRY = '길게 눌러 다시 묻기 · 한 번 클릭해 돌아가기';

function setPrompt(title, hint = '') {
  state.prompt = title ? { title, hint } : null;
  render();
}

function cancelQuestion() {
  question += 1;
  recording?.stop().catch(() => {});
  recording = null;
  state.asked = null;
  state.view = 'list';
  setPrompt(null);
}

async function answer(input, id) {
  setPrompt('찾는 중', input.text ?? '');
  try {
    const { symbol, quote, news } = await lookup(input, geminiKey);
    if (id !== question || closed) return;
    state.quotes[symbol] = quote;
    delete state.errors[symbol];
    state.news[symbol] = { items: news, at: news ? Date.now() : 0 };
    state.asked = symbol;
    state.view = 'news';
    setPrompt(null);
    const change = describeChange(quote);
    setStatus(`${quote.name || symbol} ${formatPrice(quote.price, quote)} (${change.percent})`);
    if (state.symbols.includes(symbol)) await saveQuotes();
  } catch (error) {
    failQuestion(error, id);
  }
}

function failQuestion(error, id) {
  if (id !== question || closed) return;
  const message = error instanceof MarketError ? error.message
    : error.code === 'PERMISSION_DENIED' ? '마이크 권한이 필요해요'
      : ['CAPABILITY_UNAVAILABLE', 'METHOD_NOT_FOUND'].includes(error.code) ? '이 기기에서는 마이크를 쓸 수 없어요'
        : `질문을 처리하지 못했어요 (${error.code ?? 'ERROR'})`;
  setStatus(message);
  setPrompt(message, RETRY);
}

async function listen() {
  if (recording) return finishListening();
  question += 1;
  const id = question;
  state.asked = null;
  if (!geminiKey) return failQuestion(new MarketError('휴대폰에서 Gemini 키를 입력하세요'), id);
  setPrompt('마이크 준비 중');
  try {
    const session = await gm.audio.openRecording({
      pickupMode: 'frontFocus', noiseReduction: true, maxDurationMs: 6000,
      onEnded: () => { if (id === question) void finishListening(); },
    });
    if (id !== question) return void session.stop().catch(() => {});
    recording = session;
    setPrompt('듣고 있어요', '예: 도요타 주가 얼마야? · 클릭하면 바로 찾기');
  } catch (error) {
    failQuestion(error, id);
  }
}

async function finishListening() {
  const session = recording;
  const id = question;
  if (!session) return;
  recording = null;
  setPrompt('찾는 중');
  try {
    const wav = await opusRecordingToWav(await session.stop());
    const wavBase64 = toBase64(new Uint8Array(await wav.arrayBuffer()));
    if (id === question) await answer({ wavBase64 }, id);
  } catch (error) {
    failQuestion(error, id);
  }
}

async function removeSymbol(symbol) {
  state.symbols = state.symbols.filter((item) => item !== symbol);
  delete state.quotes[symbol];
  delete state.errors[symbol];
  state.selected = Math.max(0, Math.min(state.selected, state.symbols.length - 1));
  if (!state.symbols.length) state.view = 'list';
  render();
  await save('stocks.symbols', state.symbols);
  await saveQuotes();
}

$('ask').addEventListener('submit', (event) => {
  event.preventDefault();
  cancelQuestion();
  void answer({ text: $('question').value }, question);
});
$('speak').addEventListener('click', () => void listen());
$('keep').addEventListener('click', async () => {
  if (state.symbols.length >= MAX_SYMBOLS) return setStatus(`관심종목은 ${MAX_SYMBOLS}개까지 추가할 수 있어요`);
  state.symbols = [...state.symbols, state.asked];
  state.selected = state.symbols.length - 1;
  state.asked = null;
  $('question').value = '';
  render();
  await save('stocks.symbols', state.symbols);
  await saveQuotes();
});

async function setKey(value) {
  geminiKey = value;
  $('key').value = '';
  $('key').placeholder = value ? '저장됨. 바꾸려면 새 키를 입력하세요' : '';
  $('settings').open = !value;
  setStatus(value ? 'Gemini 키를 저장했어요' : 'Gemini 키를 지웠어요');
  await save('stocks.geminiKey', value);
}
$('key-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void setKey($('key').value.trim());
});
$('clear-key').addEventListener('click', () => void setKey(''));
$('refresh').addEventListener('click', refresh);

// ---- Glasses input ----
function move(step) {
  const count = state.symbols.length;
  if (!count || state.prompt) return;
  state.asked = null;
  state.selected = (state.selected + step + count) % count;
  show(state.view);
}

const gestures = { left: -1, headRaise: -1, right: 1, headLower: 1 };
gm.device.onGesture(({ gesture, active }) => { if (active && gestures[gesture]) move(gestures[gesture]); });
gm.device.onButton(({ action }) => {
  if (action === 'long') void listen();
  else if (action === 'double') refresh();
  else if (action !== 'single') return;
  else if (recording) void finishListening();
  else if (state.prompt || (state.asked && state.view === 'chart')) cancelQuestion();
  else if (state.asked || state.symbols.length) show({ list: 'news', news: 'chart', chart: 'list' }[state.view]);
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
    geminiKey = (await read('stocks.geminiKey')) ?? '';
  } catch (error) {
    setStatus(`시작하지 못했어요 (${error.code ?? 'ERROR'}). 권한을 확인하고 다시 여세요`);
    return;
  }
  for (const button of document.querySelectorAll('button')) button.disabled = false;
  if (geminiKey) $('key').placeholder = '저장됨. 바꾸려면 새 키를 입력하세요';
  setStatus('저장된 종가를 보여주는 중');
  render();
  try {
    await gm.device.subscribeEvents(['button', 'imuGesture', 'connection']);
  } catch {
    setStatus('안경 조작 권한이 없어요. 휴대폰에서 종목을 눌러 이동하세요');
  }
  const loadDue = () => {
    const oldest = Math.min(...state.symbols.map((symbol) => state.quotes[symbol]?.at ?? 0));
    if (Date.now() - oldest >= REFRESH_MS && Date.now() - triedAt >= REFRESH_MS / 12) void load();
  };
  loadDue();
  setInterval(loadDue, 60_000);
}

window.addEventListener('pagehide', () => { closed = true; gm.close(); });
void start();

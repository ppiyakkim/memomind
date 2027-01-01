// Glasses screen: draws on a Canvas and packs it as one GRAY_4 tile.
import { locale, t } from './lang.js';
import { describeChange, formatPrice } from './market.js';

// 560x272 packs to 76,160 bytes, under the 81,887-byte single-tile limit, so a
// full redraw is one atomic request. Centered on the 600x350 display.
export const WIDTH = 560;
export const HEIGHT = 272;
export const GEOMETRY = { x: 20, y: 39, width: WIDTH, height: HEIGHT, stride: WIDTH / 2 };
const ROWS = 5;
const BRIGHT = '#fff';
const DIM = '#aaa';
const FAINT = '#555';

const closeLabel = (date) => `${new Date(date).toLocaleDateString(locale(), { month: 'short', day: 'numeric', timeZone: 'UTC' })} ${t('close')}`;
function text(ctx, value, x, y, { size = 20, weight = 400, color = BRIGHT, align = 'left', maxWidth } = {}) {
  ctx.font = `${weight} ${size}px system-ui, sans-serif`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.fillText(value, x, y, maxWidth);
}

function sparkline(ctx, values, x, y, width, height, lineWidth, color) {
  const min = Math.min(...values);
  const range = Math.max(...values) - min;
  ctx.beginPath();
  values.forEach((value, index) => {
    const px = x + (index / (values.length - 1)) * width;
    const py = y + (range ? 1 - (value - min) / range : 0.5) * height;
    if (index) ctx.lineTo(px, py); else ctx.moveTo(px, py);
  });
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

// Splits into at most `lines` lines and ends a cut text with an ellipsis.
function wrap(ctx, value, width, lines = 1) {
  const result = [];
  let rest = value.trim();
  while (rest && result.length < lines) {
    let end = rest.length;
    while (end > 1 && ctx.measureText(rest.slice(0, end)).width > width) end -= 1;
    if (end < rest.length) {
      if (result.length === lines - 1) {
        while (end > 1 && ctx.measureText(`${rest.slice(0, end)}…`).width > width) end -= 1;
        return [...result, `${rest.slice(0, end).trimEnd()}…`];
      }
      // Break at a space unless that would leave most of the line empty.
      const space = rest.lastIndexOf(' ', end);
      if (space > end / 2) end = space;
    }
    result.push(rest.slice(0, end).trimEnd());
    rest = rest.slice(end).trimStart();
  }
  return result;
}

function drawList(ctx, { symbols, quotes, errors, selected, notice }) {
  text(ctx, `${t('Watchlist')} · ${t('last close')}`, 12, 26, { size: 19, color: DIM });
  text(ctx, t(notice), WIDTH - 12, 26, { size: 19, align: 'right', maxWidth: 300 });
  const first = Math.floor(selected / ROWS) * ROWS;
  symbols.slice(first, first + ROWS).forEach((symbol, row) => {
    const top = 40 + row * 46;
    const baseline = top + 31;
    if (first + row === selected) {
      ctx.strokeStyle = BRIGHT;
      ctx.lineWidth = 2;
      ctx.strokeRect(2, top + 1, WIDTH - 4, 43);
    }
    const quote = quotes[symbol];
    ctx.font = '700 25px system-ui, sans-serif';
    // Many Asian symbols are only digits, so the name identifies the row better.
    const [label] = wrap(ctx, (/^\d/.test(symbol) && quote?.name) || symbol, 150);
    text(ctx, label, 14, baseline, { size: 25, weight: 700 });
    if (!quote) {
      text(ctx, t(errors[symbol] ?? 'Loading'), WIDTH - 14, baseline, { color: DIM, align: 'right', maxWidth: 370 });
      return;
    }
    const change = describeChange(quote);
    sparkline(ctx, quote.closes, 176, top + 10, 80, 24, 2, DIM);
    text(ctx, formatPrice(quote.price, quote), 408, baseline, { size: 25, align: 'right', maxWidth: 140 });
    text(ctx, `${change.arrow} ${change.percent}`, WIDTH - 14, baseline, { size: 22, weight: 700, align: 'right', maxWidth: 130 });
  });
}

function drawName(ctx, name, width) {
  ctx.font = '700 28px system-ui, sans-serif';
  text(ctx, wrap(ctx, name, width)[0], 12, 30, { size: 28, weight: 700 });
}

// Price and headlines: the answer to a question and the first page of a company.
function drawNews(ctx, symbol, quote, news) {
  const change = describeChange(quote);
  drawName(ctx, quote.name || symbol, 330);
  text(ctx, formatPrice(quote.price, quote), WIDTH - 12, 32, { size: 34, weight: 700, align: 'right', maxWidth: 200 });
  text(ctx, [symbol, quote.currency, closeLabel(quote.date)].filter(Boolean).join(' · '), 12, 62, { size: 18, color: DIM, maxWidth: 320 });
  text(ctx, `${change.arrow} ${change.amount} (${change.percent})`, WIDTH - 12, 63, { size: 21, weight: 700, align: 'right', maxWidth: 220 });
  ctx.fillStyle = FAINT;
  ctx.fillRect(12, 74, WIDTH - 24, 2);
  if (!news?.length) {
    const message = news === undefined ? 'Loading news' : news ? 'No related news' : 'Could not load news';
    text(ctx, t(message), WIDTH / 2, 180, { size: 20, color: DIM, align: 'center' });
    return;
  }
  news.slice(0, 4).forEach(({ title }, index) => {
    const top = 96 + index * 47;
    ctx.fillStyle = DIM;
    ctx.fillRect(12, top - 12, 4, 34);
    ctx.font = '400 18px system-ui, sans-serif';
    wrap(ctx, title, WIDTH - 40, 2).forEach((line, i) => text(ctx, line, 26, top + i * 21, { size: 18 }));
  });
}

function drawChart(ctx, symbol, quote, notice) {
  const change = describeChange(quote);
  drawName(ctx, quote.name || symbol, 300);
  text(ctx, [t(notice), closeLabel(quote.date)].filter(Boolean).join(' · '), WIDTH - 12, 28, { size: 19, color: DIM, align: 'right', maxWidth: 230 });
  text(ctx, formatPrice(quote.price, quote), 12, 102, { size: 58, weight: 600, maxWidth: 270 });
  text(ctx, `${change.arrow} ${change.amount} (${change.percent})`, 12, 142, { size: 25, weight: 700, maxWidth: 270 });
  text(ctx, [symbol, quote.exchange, quote.currency].filter(Boolean).join(' · '), 12, 176, { size: 18, color: DIM, maxWidth: 270 });
  sparkline(ctx, quote.closes, 304, 56, 240, 100, 3, BRIGHT);
  text(ctx, `${quote.closes.length} ${t('sessions')}`, 544, 182, { size: 17, color: DIM, align: 'right' });
  ctx.fillStyle = FAINT;
  ctx.fillRect(12, 197, WIDTH - 24, 2);
  [['Open', quote.open], ['High', quote.high], ['Low', quote.low], ['Previous', quote.previousClose]].forEach(([label, value], index) => {
    const x = 12 + index * 136;
    text(ctx, t(label), x, 224, { size: 18, color: DIM });
    text(ctx, formatPrice(value, quote), x, 254, { size: 24, maxWidth: 126 });
  });
}

export function draw(ctx, state) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const center = (title, hint) => {
    text(ctx, t(title), WIDTH / 2, 130, { size: 28, weight: 600, align: 'center', maxWidth: 520 });
    text(ctx, t(hint), WIDTH / 2, 172, { size: 20, color: DIM, align: 'center', maxWidth: 520 });
  };
  const symbol = state.asked ?? state.symbols[state.selected];
  const quote = state.quotes[symbol];
  if (state.prompt) center(state.prompt.title, state.prompt.hint);
  else if (!symbol) center('Your watchlist is empty', 'Long press to ask about a company');
  else if (state.view === 'list') drawList(ctx, state);
  else if (!quote) center(symbol, state.errors[symbol] ?? 'Loading');
  else if (state.view === 'news') drawNews(ctx, symbol, quote, state.news[symbol]?.items);
  else drawChart(ctx, symbol, quote, state.notice);
}

export function packGray4(rgba) {
  const packed = new Uint8Array(rgba.length / 8);
  // The screen is drawn only in opaque grays, so one color channel is enough.
  for (let i = 0; i < packed.length; i += 1) {
    packed[i] = (Math.round(rgba[i * 8] / 17) << 4) | Math.round(rgba[i * 8 + 4] / 17);
  }
  return packed;
}

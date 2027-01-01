// Glasses screen: draws on a Canvas and packs it as one GRAY_4 tile.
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

// A failed refresh keeps the old quote, so its time must stay visible.
const stamp = (notice, at) => [notice, at && `${clock(at)} 기준`].filter(Boolean).join(' · ');
const clock = (at) => new Date(at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });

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

function drawList(ctx, { symbols, quotes, errors, selected, notice, marketOpen }) {
  const times = symbols.flatMap((symbol) => quotes[symbol]?.at ?? []);
  text(ctx, marketOpen ? '미국 장중' : '미국 장마감', 12, 26, { size: 19, color: DIM });
  text(ctx, stamp(notice, times.length && Math.min(...times)), WIDTH - 12, 26, { size: 19, color: notice ? BRIGHT : DIM, align: 'right', maxWidth: 400 });

  const first = Math.floor(selected / ROWS) * ROWS;
  symbols.slice(first, first + ROWS).forEach((symbol, row) => {
    const top = 40 + row * 46;
    const baseline = top + 31;
    if (first + row === selected) {
      ctx.strokeStyle = BRIGHT;
      ctx.lineWidth = 2;
      ctx.strokeRect(2, top + 1, WIDTH - 4, 43);
    }
    text(ctx, symbol, 14, baseline, { size: 25, weight: 700, maxWidth: 135 });
    const quote = quotes[symbol];
    if (!quote) {
      text(ctx, errors[symbol] ?? '불러오는 중', WIDTH - 14, baseline, { color: DIM, align: 'right', maxWidth: 380 });
      return;
    }
    const change = describeChange(quote);
    sparkline(ctx, quote.closes, 162, top + 10, 90, 24, 2, DIM);
    text(ctx, formatPrice(quote.price), 408, baseline, { size: 25, align: 'right', maxWidth: 140 });
    text(ctx, `${change.arrow} ${change.percent}`, WIDTH - 14, baseline, { size: 22, weight: 700, align: 'right', maxWidth: 130 });
  });
}

function drawDetail(ctx, { symbols, quotes, errors, selected, notice }) {
  const symbol = symbols[selected];
  const quote = quotes[symbol];
  text(ctx, symbol, 12, 30, { size: 28, weight: 700, maxWidth: 250 });
  text(ctx, stamp(notice, quote?.at), WIDTH - 12, 28, {
    size: 19, color: notice ? BRIGHT : DIM, align: 'right', maxWidth: 280,
  });
  if (!quote) {
    text(ctx, errors[symbol] ?? '불러오는 중', WIDTH / 2, 145, { size: 24, align: 'center', maxWidth: 520 });
    return;
  }
  const change = describeChange(quote);
  text(ctx, formatPrice(quote.price), 12, 102, { size: 58, weight: 600, maxWidth: 270 });
  text(ctx, `${change.arrow} ${change.amount} (${change.percent})`, 12, 142, { size: 25, weight: 700, maxWidth: 270 });
  text(ctx, [quote.exchange, quote.currency, quote.date].filter(Boolean).join(' · '), 12, 176, { size: 18, color: DIM, maxWidth: 270 });

  sparkline(ctx, quote.closes, 304, 56, 240, 100, 3, BRIGHT);
  text(ctx, `최근 ${quote.closes.length}거래일`, 544, 182, { size: 17, color: DIM, align: 'right' });

  ctx.fillStyle = FAINT;
  ctx.fillRect(12, 197, WIDTH - 24, 2);
  [['시가', quote.open], ['고가', quote.high], ['저가', quote.low], ['전일', quote.previousClose]].forEach(([label, value], index) => {
    const x = 12 + index * 136;
    text(ctx, label, x, 224, { size: 18, color: DIM });
    text(ctx, formatPrice(value), x, 254, { size: 24, maxWidth: 126 });
  });
}

export function draw(ctx, state) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  if (!state.hasKey || !state.symbols.length) {
    const message = state.hasKey ? '휴대폰에서 종목을 추가하세요' : '휴대폰에서 API 키를 입력하세요';
    text(ctx, message, WIDTH / 2, HEIGHT / 2 + 8, { size: 26, align: 'center' });
  } else if (state.detail) drawDetail(ctx, state);
  else drawList(ctx, state);
}

export function packGray4(rgba) {
  const packed = new Uint8Array(rgba.length / 8);
  // The screen is drawn only in opaque grays, so one color channel is enough.
  for (let i = 0; i < packed.length; i += 1) {
    packed[i] = (Math.round(rgba[i * 8] / 17) << 4) | Math.round(rgba[i * 8 + 4] / 17);
  }
  return packed;
}

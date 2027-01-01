import { drawMap } from './map.js';

// Draws one 560x272 GRAY_4 card. The raw bitmap (76,160 bytes) fits a single Bridge
// image payload, so every update is atomic without multi-tile frames.
export const WIDTH = 560;
export const HEIGHT = 272;
const LEFT = 156;
const ANGLES = {
  LEFT: -90, RIGHT: 90, SLIGHT_LEFT: -45, SLIGHT_RIGHT: 45, SHARP_LEFT: -135, SHARP_RIGHT: 135,
};

function fitText(ctx, text, x, y, width, size, min, weight = 400) {
  let current = size;
  const font = () => { ctx.font = `${weight} ${current}px system-ui, sans-serif`; };
  font();
  while (current > min && ctx.measureText(text).width > width) { current -= 2; font(); }
  let shown = text;
  while (shown.length > 1 && ctx.measureText(shown).width > width) shown = `${shown.slice(0, -2).trimEnd()}…`;
  ctx.fillText(shown, x, y);
}

function drawIcon(ctx, icon, x = 70, y = 104, scale = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.lineWidth = 13;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (icon in ANGLES) {
    ctx.moveTo(0, 62);
    ctx.lineTo(0, 0);
    ctx.rotate((ANGLES[icon] * Math.PI) / 180);
    ctx.lineTo(0, -56);
    ctx.moveTo(-24, -32);
    ctx.lineTo(0, -56);
    ctx.lineTo(24, -32);
    ctx.stroke();
  } else if (icon === 'BOARD') {
    ctx.lineWidth = 8;
    ctx.strokeRect(-38, -54, 76, 96);
    ctx.strokeRect(-22, -36, 44, 34);
    ctx.moveTo(-26, 62); ctx.lineTo(-16, 46);
    ctx.moveTo(26, 62); ctx.lineTo(16, 46);
    ctx.stroke();
    for (const x of [-18, 18]) { ctx.beginPath(); ctx.arc(x, 22, 6, 0, Math.PI * 2); ctx.fill(); }
  } else if (icon === 'ALIGHT') {
    ctx.moveTo(0, -56); ctx.lineTo(0, 30);
    ctx.moveTo(-28, 4); ctx.lineTo(0, 32); ctx.lineTo(28, 4);
    ctx.moveTo(-42, 58); ctx.lineTo(42, 58);
    ctx.stroke();
  } else {
    ctx.arc(0, -16, 36, Math.PI * 0.85, Math.PI * 0.15);
    ctx.lineTo(0, 56);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath(); ctx.arc(0, -16, 9, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

const MAP = { x: 200, y: 0, width: WIDTH - 200, height: HEIGHT };

/** Two lines at most; the second one shrinks or is cut if it still does not fit. */
function wrapText(ctx, text, x, y, width, size, weight = 400) {
  ctx.font = `${weight} ${size}px system-ui, sans-serif`;
  const words = text.split(' ');
  let first = words.shift();
  while (words.length && ctx.measureText(`${first} ${words[0]}`).width <= width) first += ` ${words.shift()}`;
  fitText(ctx, first, x, y, width, size, size * 0.7, weight);
  if (words.length) fitText(ctx, words.join(' '), x, y + size * 1.2, width, size, size * 0.7, weight);
}

/** The rest of the ride as a line diagram, top to bottom like the strip above the train doors. */
function drawDiagram(ctx, { x, height }, rows) {
  const line = x + 30;
  const top = 30;
  const pitch = Math.min(76, (height - 2 * top) / (rows.length - 1));
  const y = (index) => top + index * pitch;
  rows.forEach((row, index) => {
    if (!index) return;
    ctx.fillStyle = '#fff';
    if (!row.more && !rows[index - 1].more) { ctx.fillRect(line - 4, y(index - 1), 8, pitch); return; }
    for (let dot = y(index - 1) + 6; dot < y(index) - 2; dot += 12) ctx.fillRect(line - 4, dot, 8, 6);
  });
  rows.forEach((row, index) => {
    const last = index === rows.length - 1;
    if (!row.more) {
      ctx.beginPath();
      ctx.arc(line, y(index), last ? 13 : 9, 0, Math.PI * 2);
      ctx.fillStyle = row.passed ? '#777' : '#000';
      ctx.fill();
      ctx.lineWidth = last ? 6 : 4;
      ctx.strokeStyle = row.passed ? '#777' : '#fff';
      ctx.stroke();
    }
    ctx.fillStyle = row.passed || row.more ? '#aaa' : '#fff';
    const text = row.more ? `${row.more} more stop${row.more === 1 ? '' : 's'}` : row.name;
    fitText(ctx, text, line + 30, y(index) + 9, WIDTH - line - 34, row.more ? 21 : 27, 18, last ? 700 : 400);
  });
  // The train, between the stop it left and the next one.
  const train = (y(0) + y(1)) / 2;
  ctx.beginPath();
  ctx.moveTo(line - 17, train - 10);
  ctx.lineTo(line + 17, train - 10);
  ctx.lineTo(line, train + 13);
  ctx.closePath();
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.fill();
}

function drawSplitCard(ctx, view, map) {
  const width = MAP.x - 20;
  if (view.icon === 'ALIGHT') {
    if (view.alert) {
      ctx.fillRect(0, 8, width + 6, 38);
      ctx.fillStyle = '#000';
    }
    fitText(ctx, view.head, 6, 36, width - 6, 26, 18, 600);
    ctx.fillStyle = '#fff';
    wrapText(ctx, view.big, 4, 78, width, 34, 700);
    ctx.fillStyle = '#ddd';
    wrapText(ctx, view.sub, 4, 166, width, 21);
  } else {
    drawIcon(ctx, view.icon, 56, 54, 0.72);
    if (view.alert) fitText(ctx, '!', 130, 66, 30, 44, 44, 800);
    fitText(ctx, view.big, 4, 148, width, 54, 24, 700);
    ctx.fillStyle = '#ddd';
    wrapText(ctx, view.alert ? view.head : view.sub, 4, 176, width, 21);
  }
  ctx.fillStyle = '#ccc';
  fitText(ctx, view.foot, 4, 236, width, 21, 15);
  fitText(ctx, view.eta, 4, 262, width, 21, 15);
  if (map) drawMap(ctx, MAP, map); else drawDiagram(ctx, MAP, view.diagram);
}

export function drawHud(ctx, view, map) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#fff';
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  if (map || view.diagram) { drawSplitCard(ctx, view, map); return; }
  drawIcon(ctx, view.icon);
  const width = WIDTH - LEFT - 8;
  fitText(ctx, view.head, LEFT, 48, width - (view.alert ? 40 : 0), 30, 20, 600);
  if (view.alert) {
    ctx.textAlign = 'right';
    fitText(ctx, '!', WIDTH - 10, 50, 30, 38, 38, 800);
    ctx.textAlign = 'left';
  }
  fitText(ctx, view.big, LEFT, 128, width, 82, 34, 700);
  ctx.fillStyle = '#ddd';
  fitText(ctx, view.sub, LEFT, 176, width, 30, 20);
  if (!view.foot && !view.eta) return;
  ctx.fillStyle = '#777';
  ctx.fillRect(8, 214, WIDTH - 16, 2);
  ctx.fillStyle = '#ccc';
  fitText(ctx, view.foot, 8, 252, 390, 26, 18);
  ctx.textAlign = 'right';
  fitText(ctx, view.eta, WIDTH - 8, 252, 140, 26, 18);
}

export function toGray4(ctx) {
  const rgba = ctx.getImageData(0, 0, WIDTH, HEIGHT).data;
  const bytes = new Uint8Array((WIDTH * HEIGHT) / 2);
  // The HUD is greyscale already, so one channel is the luminance.
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = (Math.round(rgba[i * 8] / 17) << 4) | Math.round(rgba[i * 8 + 4] / 17);
  }
  return bytes;
}

export function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

// Raw LZ4 block encoder, copied from examples/life-desk.
export function lz4CompressBlock(input) {
  const sourceLength = input.length;
  const hashTable = new Int32Array(65536);
  hashTable.fill(-1);
  const output = new Uint8Array(sourceLength + Math.ceil(sourceLength / 255) + 32);
  const matchFindLimit = sourceLength - 12;
  const matchCopyLimit = sourceLength - 5;
  let inputOffset = 0;
  let anchor = 0;
  let outputOffset = 0;

  const read32 = (offset) => (
    input[offset]
    | (input[offset + 1] << 8)
    | (input[offset + 2] << 16)
    | (input[offset + 3] << 24)
  ) >>> 0;
  const hash = (value) => (Math.imul(value, 2654435761) >>> 16) & 0xffff;
  const writeLength = (length) => {
    let remaining = length;
    while (remaining >= 255) { output[outputOffset] = 255; outputOffset += 1; remaining -= 255; }
    output[outputOffset] = remaining;
    outputOffset += 1;
  };

  while (inputOffset <= matchFindLimit) {
    const sequence = read32(inputOffset);
    const hashValue = hash(sequence);
    const reference = hashTable[hashValue];
    hashTable[hashValue] = inputOffset;
    const canMatch = reference >= 0
      && inputOffset - reference <= 65535
      && read32(reference) === sequence;
    if (!canMatch) { inputOffset += 1; continue; }

    const tokenOffset = outputOffset;
    outputOffset += 1;
    const literalLength = inputOffset - anchor;
    let token = Math.min(literalLength, 15) << 4;
    if (literalLength >= 15) writeLength(literalLength - 15);
    output.set(input.subarray(anchor, inputOffset), outputOffset);
    outputOffset += literalLength;

    const distance = inputOffset - reference;
    output[outputOffset] = distance & 0xff;
    output[outputOffset + 1] = distance >>> 8;
    outputOffset += 2;

    const matchStart = inputOffset;
    let matchReference = reference;
    inputOffset += 4;
    matchReference += 4;
    while (inputOffset < matchCopyLimit && input[inputOffset] === input[matchReference]) {
      inputOffset += 1;
      matchReference += 1;
    }
    const encodedMatchLength = inputOffset - matchStart - 4;
    token |= Math.min(encodedMatchLength, 15);
    output[tokenOffset] = token;
    if (encodedMatchLength >= 15) writeLength(encodedMatchLength - 15);
    anchor = inputOffset;
  }

  const literalLength = sourceLength - anchor;
  const tokenOffset = outputOffset;
  outputOffset += 1;
  output[tokenOffset] = Math.min(literalLength, 15) << 4;
  if (literalLength >= 15) writeLength(literalLength - 15);
  output.set(input.subarray(anchor), outputOffset);
  outputOffset += literalLength;
  return output.slice(0, outputOffset);
}

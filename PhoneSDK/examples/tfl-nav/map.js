// Route-up line map for the glasses. Streets come from OpenFreeMap vector tiles; only the
// `transportation` layer is decoded. Points are Web Mercator, scaled so the world is 1 x 1.

const ZOOM = 14; // the deepest level OpenFreeMap serves
const TILES = 2 ** ZOOM;
const WORLD_METRES = 40075016.7;
const AHEAD_METRES = 40;
const MAX_CACHED = 16;
const MAJOR = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
const MINOR = new Set(['minor', 'service', 'busway']);

export const project = ([lat, lon]) => [
  (lon + 180) / 360,
  (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2,
];

/** Visit every field of a protobuf message. Length-delimited values arrive as byte views. */
function fields(bytes, visit) {
  let at = 0;
  const varint = () => {
    let value = 0;
    let scale = 1;
    let byte;
    do { byte = bytes[at]; at += 1; value += (byte & 127) * scale; scale *= 128; } while (byte > 127);
    return value;
  };
  while (at < bytes.length) {
    const key = varint();
    const type = key & 7;
    if (type === 0) visit(key >>> 3, varint());
    else if (type === 2) { const size = varint(); visit(key >>> 3, bytes.subarray(at, at + size)); at += size; }
    else at += type === 1 ? 8 : 4;
  }
}

function packed(bytes) {
  const values = [];
  let value = 0;
  let shift = 0;
  for (const byte of bytes) {
    value |= (byte & 127) << shift;
    if (byte > 127) shift += 7; else { values.push(value >>> 0); value = 0; shift = 0; }
  }
  return values;
}

/** Mapbox Vector Tile -> [{ rank, points }], rank 2 = main road, 1 = street, 0 = footpath. */
export function parseRoads(bytes, tileX, tileY) {
  const text = new TextDecoder();
  const roads = [];
  fields(bytes, (layerField, layer) => {
    if (layerField !== 3) return;
    let name = '';
    let extent = 4096;
    const keys = [];
    const values = [];
    const features = [];
    fields(layer, (field, value) => {
      if (field === 1) name = text.decode(value);
      else if (field === 2) features.push(value);
      else if (field === 3) keys.push(text.decode(value));
      else if (field === 4) fields(value, (type, item) => { values.push(type === 1 ? text.decode(item) : item); });
      else if (field === 5) extent = value;
    });
    if (name !== 'transportation') return;
    const classKey = keys.indexOf('class');
    for (const feature of features) {
      let tags = [];
      let commands = [];
      let kind = 0;
      fields(feature, (field, value) => {
        if (field === 2) tags = packed(value);
        else if (field === 3) kind = value;
        else if (field === 4) commands = packed(value);
      });
      let road = '';
      for (let i = 0; i < tags.length; i += 2) if (tags[i] === classKey) road = values[tags[i + 1]];
      const rank = MAJOR.has(road) ? 2 : MINOR.has(road) ? 1 : road === 'path' ? 0 : -1;
      if (kind !== 2 || rank < 0) continue;
      let x = 0;
      let y = 0;
      let points = [];
      for (let i = 0; i < commands.length;) {
        const move = (commands[i] & 7) === 1;
        const count = commands[i] >>> 3;
        i += 1;
        for (let n = 0; n < count; n += 1, i += 2) {
          x += (commands[i] >>> 1) ^ -(commands[i] & 1);
          y += (commands[i + 1] >>> 1) ^ -(commands[i + 1] & 1);
          if (move) { points = []; roads.push({ rank, points }); }
          points.push([(tileX + x / extent) / TILES, (tileY + y / extent) / TILES]);
        }
      }
    }
  });
  return roads;
}

/** Closest point of a projected path: metres away from it (`off`) and metres along it (`at`). */
export function nearest(path, here) {
  const metres = WORLD_METRES / Math.cosh(Math.PI * (1 - 2 * here[1]));
  let best = { off: Infinity, at: 0, index: 0, point: path[0] };
  let walked = 0;
  for (let i = 0; i + 1 < path.length; i += 1) {
    const [ax, ay] = path[i];
    const dx = path[i + 1][0] - ax;
    const dy = path[i + 1][1] - ay;
    const length = Math.hypot(dx, dy) * metres;
    const t = Math.max(0, Math.min(1, ((here[0] - ax) * dx + (here[1] - ay) * dy) / (dx * dx + dy * dy || 1)));
    const point = [ax + dx * t, ay + dy * t];
    const off = Math.hypot(point[0] - here[0], point[1] - here[1]) * metres;
    if (off < best.off) best = { off, at: walked + length * t, index: i, point };
    walked += length;
  }
  return { ...best, metres };
}

/** Where we are on the path, and the direction (unit vector) the route leaves that point. */
export function routeAhead(path, here) {
  const best = nearest(path, here);
  let left = AHEAD_METRES / best.metres;
  let [x, y] = best.point;
  for (let i = best.index + 1; i < path.length && left > 0; i += 1) {
    const step = Math.hypot(path[i][0] - x, path[i][1] - y);
    const share = step > left ? left / step : 1;
    x += (path[i][0] - x) * share;
    y += (path[i][1] - y) * share;
    left -= step;
  }
  const size = Math.hypot(x - best.point[0], y - best.point[1]);
  return { ...best, up: size ? [(x - best.point[0]) / size, (y - best.point[1]) / size] : [0, -1] };
}

const cache = new Map();
let template = null;

async function loadTile(x, y) {
  template ??= fetch('https://tiles.openfreemap.org/planet').then(async (response) => {
    if (!response.ok) throw new Error(`Map HTTP ${response.status}`);
    return (await response.json()).tiles[0];
  });
  const url = (await template).replace('{z}', ZOOM).replace('{x}', x).replace('{y}', y);
  if (!url.startsWith('https://tiles.openfreemap.org/')) throw new Error('Unexpected map host');
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Map HTTP ${response.status}`);
  return parseRoads(new Uint8Array(await response.arrayBuffer()), x, y);
}

/** Streets already loaded around a point. Missing tiles load in the background, then call `done`. */
export function roadsNear([x, y], radiusMetres, done) {
  const reach = (radiusMetres / (WORLD_METRES / Math.cosh(Math.PI * (1 - 2 * y)))) * TILES;
  const found = [];
  for (let tx = Math.floor(x * TILES - reach); tx <= x * TILES + reach; tx += 1) {
    for (let ty = Math.floor(y * TILES - reach); ty <= y * TILES + reach; ty += 1) {
      const key = `${tx}/${ty}`;
      const entry = cache.get(key);
      if (entry?.roads) found.push(entry.roads);
      if (entry && (entry.roads || entry.loading || Date.now() < entry.retryAt)) continue;
      if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value);
      const slot = { loading: true };
      cache.set(key, slot);
      loadTile(tx, ty).then((roads) => { slot.roads = roads; done(); }, (error) => {
        // The route line is still drawn without streets, so this is not worth interrupting a walk.
        template = null;
        slot.retryAt = Date.now() + 30000;
        console.warn('Map tile unavailable', error.message);
      }).finally(() => { slot.loading = false; });
    }
  }
  return found.flat();
}

function line(ctx, points, place) {
  points.forEach((point, index) => { ctx[index ? 'lineTo' : 'moveTo'](...place(point)); });
}

/** box: panel on the canvas. map: { here, target, path, roads, scale (metres per pixel), live }. */
export function drawMap(ctx, box, { here, target, path, roads, scale, live }) {
  const { metres, up, index, point } = routeAhead(path, here);
  const k = metres / scale;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height * 0.74; // more room ahead than behind
  const place = ([x, y]) => {
    const dx = (x - here[0]) * k;
    const dy = (y - here[1]) * k;
    return [cx - dx * up[1] + dy * up[0], cy - dx * up[0] - dy * up[1]];
  };
  ctx.save();
  ctx.beginPath();
  ctx.rect(box.x, box.y, box.width, box.height);
  ctx.clip();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const reach = (Math.hypot(box.width, box.height) * scale) / metres;
  const visible = roads.filter(({ points }) => points.some(([x, y], i) => {
    const [px, py] = points[i - 1] ?? [x, y];
    return Math.min(x, px) < here[0] + reach && Math.max(x, px) > here[0] - reach
      && Math.min(y, py) < here[1] + reach && Math.max(y, py) > here[1] - reach;
  }));
  for (const [rank, colour, width] of [[0, '#555', 2], [1, '#888', 3], [2, '#999', 6]]) {
    if (rank === 0 && scale > 1.2) continue;
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (const road of visible) if (road.rank === rank) line(ctx, road.points, place);
    ctx.stroke();
  }
  // A dark edge keeps the route readable along a main road. The part already walked is dimmed.
  const ahead = [point, ...path.slice(index + 1)];
  for (const [points, colour, width] of [[path, '#000', 15], [path, '#777', 5], [ahead, '#fff', 9]]) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.beginPath();
    line(ctx, points, place);
    ctx.stroke();
  }
  const dot = (point, radius, fill) => {
    ctx.beginPath();
    ctx.arc(...place(point), radius, 0, Math.PI * 2);
    ctx.fillStyle = fill ? '#fff' : '#000';
    ctx.fill();
    ctx.strokeStyle = fill ? '#000' : '#fff';
    ctx.lineWidth = 5;
    ctx.stroke();
  };
  dot(target, 9, false);
  dot(here, 12, live);
  ctx.restore();
}

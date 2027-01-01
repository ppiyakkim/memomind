// Chase view for the glasses: the next stretch of route in perspective. Side streets come from OpenFreeMap vector tiles; only the
// `transportation` layer is decoded. Points are Web Mercator, scaled so the world is 1 x 1.

const ZOOM = 14; // the deepest level OpenFreeMap serves
const TILES = 2 ** ZOOM;
const WORLD_METRES = 40075016.7;
const AHEAD_METRES = 40;
const MAX_CACHED = 16;
const TILE_TIMEOUT_MS = 15000; // a request that hangs in a tunnel must not block the next try
const STREETS = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor']);
// Camera, in metres on foot. mapView() multiplies these by `zoom` for buses. Tune on real glasses.
const CAMERA_HEIGHT = 45;
const CAMERA_BACK = 45;
const HORIZON = -90; // pixels from the panel top; further up looks down more steeply
const VIEW_METRES = 92;
const AFTER_TURN = 16;
const HOLD_METRES = 8;
const ROUTE_WIDTH = 7;
const STREET_WIDTH = 3;
const STREET_REACH = 26; // how much of each side street to show, measured from the route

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

/** Mapbox Vector Tile -> one point list per street. Footpaths and alleys would only add clutter. */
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
      if (kind !== 2 || !STREETS.has(road)) continue;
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
          if (move) { points = []; roads.push(points); }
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
export function routeAhead(path, here, lookahead = AHEAD_METRES) {
  const best = nearest(path, here);
  let left = lookahead / best.metres;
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
  template ??= fetch('https://tiles.openfreemap.org/planet', { signal: AbortSignal.timeout(TILE_TIMEOUT_MS) }).then(async (response) => {
    if (!response.ok) throw new Error(`Map HTTP ${response.status}`);
    return (await response.json()).tiles[0];
  });
  const url = (await template).replace('{z}', ZOOM).replace('{x}', x).replace('{y}', y);
  if (!url.startsWith('https://tiles.openfreemap.org/')) throw new Error('Unexpected map host');
  const response = await fetch(url, { signal: AbortSignal.timeout(TILE_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Map HTTP ${response.status}`);
  return parseRoads(new Uint8Array(await response.arrayBuffer()), x, y);
}

// OpenFreeMap allows apps to save an area ahead of time with at most 4 parallel requests.
const MAX_PARALLEL = 4;
const waiting = [];
let running = 0;

async function inTurn(task) {
  if (running < MAX_PARALLEL) running += 1; else await new Promise((resolve) => { waiting.push(resolve); });
  try { return await task(); } finally {
    const next = waiting.shift();
    if (next) next(); else running -= 1;
  }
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
      inTurn(() => loadTile(tx, ty)).then((roads) => { slot.roads = roads; done(); }, (error) => {
        // The route line is still drawn without streets, so this is not worth interrupting a walk.
        template = null;
        slot.retryAt = Date.now() + 30000;
        console.warn('Map tile unavailable', error.message);
      }).finally(() => { slot.loading = false; });
    }
  }
  return found.flat();
}

/** The part of a [right, forward] polyline between two distances along it. */
export function slice(points, from, to) {
  const out = [];
  let walked = 0;
  for (let i = 0; i + 1 < points.length; i += 1) {
    const [ax, ay] = points[i];
    const [bx, by] = points[i + 1];
    const length = Math.hypot(bx - ax, by - ay);
    const start = Math.max(0, from - walked);
    const end = Math.min(length, to - walked);
    if (length > 0 && end > start) {
      const at = (d) => [ax + ((bx - ax) * d) / length, ay + ((by - ay) * d) / length];
      if (!out.length) out.push(at(start));
      out.push(at(end));
    }
    walked += length;
  }
  return out;
}

/** Drop the small kinks of a traced path so that only real bends are drawn. */
export function smooth(points, tolerance) {
  if (points.length < 3) return points;
  const ends = [points[0], points.at(-1)];
  let worst = { off: 0, index: 0 };
  points.forEach((point, index) => {
    const { off } = routeGap(ends, point);
    if (off > worst.off) worst = { off, index };
  });
  if (worst.off <= tolerance) return ends;
  return [...smooth(points.slice(0, worst.index + 1), tolerance).slice(0, -1), ...smooth(points.slice(worst.index), tolerance)];
}

/** Distance from a ground point to the route, and the direction of the nearest stretch. */
function routeGap(route, [x, y]) {
  let best = { off: Infinity, dx: 0, dy: 0 };
  for (let i = 0; i + 1 < route.length; i += 1) {
    const [ax, ay] = route[i];
    const dx = route[i + 1][0] - ax;
    const dy = route[i + 1][1] - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    const off = Math.hypot(ax + dx * t - x, ay + dy * t - y);
    if (off < best.off) best = { off, dx, dy };
  }
  return best;
}

/** Stop short of the turn until its step is done, so the arrow still shows which way to go. */
export function holdBefore(path, here, target, hold) {
  const goal = nearest(path, target);
  if (goal.at - nearest(path, here).at >= hold) return here;
  return slice(path, 0, (goal.at - hold) / goal.metres).at(-1) ?? path[0];
}

/** box: panel on the canvas. map: { here, target, path, roads, zoom, live }. */
export function drawMap(ctx, box, { here, target, path, roads, zoom, live }) {
  const place = holdBefore(path, here, target, HOLD_METRES * zoom);
  const turnAt = nearest(path, target).at - nearest(path, place).at;
  // Face along the street we are on, so that a corner ahead still looks like a corner.
  const { metres, up, index, point, at } = routeAhead(path, place, Math.max(8, Math.min(40, turnAt)) * zoom);
  const ground = ([x, y]) => {
    const dx = (x - point[0]) * metres;
    const dy = (y - point[1]) * metres;
    return [dy * up[0] - dx * up[1], dx * up[0] + dy * up[1]];
  };
  const back = CAMERA_BACK * zoom;
  const near = -back * 0.75;
  const horizon = box.y + HORIZON;
  const lens = ((box.height - 44 - HORIZON) * CAMERA_BACK) / CAMERA_HEIGHT;
  const screen = ([right, forward]) => {
    const depth = lens / (forward + back);
    return [box.x + box.width / 2 + right * depth, horizon + CAMERA_HEIGHT * zoom * depth];
  };
  const shape = (corners) => {
    corners.forEach((corner, i) => { ctx[i ? 'lineTo' : 'moveTo'](...screen(corner)); });
    ctx.closePath();
  };
  // A strip lying on the ground: widths are metres, so it narrows with distance.
  const strip = (points, width, colour) => {
    ctx.fillStyle = colour;
    points.forEach(([bx, by], i) => {
      if (by > near) {
        ctx.beginPath();
        shape(Array.from({ length: 12 }, (_, n) => [
          bx + (Math.cos((n * Math.PI) / 6) * width) / 2, Math.max(near, by + (Math.sin((n * Math.PI) / 6) * width) / 2),
        ]));
        ctx.fill();
      }
      if (!i) return;
      let [a, b] = [points[i - 1], [bx, by]];
      if (a[1] < near && b[1] < near) return;
      const cut = (p, q) => (p[1] >= near ? p : [p[0] + ((q[0] - p[0]) * (near - p[1])) / (q[1] - p[1]), near]);
      [a, b] = [cut(a, b), cut(b, a)];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!length) return;
      const nx = ((b[1] - a[1]) / length) * (width / 2);
      const ny = (-(b[0] - a[0]) / length) * (width / 2);
      ctx.beginPath();
      shape([[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]]
        .map(([x, y]) => [x, Math.max(near, y)]));
      ctx.fill();
    });
  };

  ctx.save();
  ctx.beginPath();
  ctx.rect(box.x, box.y, box.width, box.height);
  ctx.clip();

  let ahead = smooth([point, ...path.slice(index + 1)].map(ground), 4 * zoom);
  // Paths inside stations double back. Stop where the route passes behind us, or it fills the view.
  const behind = ahead.findIndex(([, y]) => y < -2 * zoom);
  if (behind > 0) ahead = ahead.slice(0, Math.max(2, behind));
  const turnSoon = turnAt < VIEW_METRES * zoom;
  const route = slice(ahead, 0, turnSoon ? Math.max(turnAt, 0) + AFTER_TURN * zoom : VIEW_METRES * zoom);
  const context = [...slice(path.map(ground), at - 20 * zoom, at), ...route];

  // Side streets are stubs that help count corners; anything further from the route is left out.
  const span = (VIEW_METRES + 2 * AFTER_TURN) * zoom;
  for (const road of roads) {
    const points = road.map(ground);
    if (!points.some(([x, y]) => Math.abs(x) < 2 * span && Math.abs(y) < 2 * span)) continue;
    const total = points.reduce((sum, p, i) => (i ? sum + Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) : 0), 0);
    const step = 6 * zoom;
    let run = [];
    const flush = () => {
      // A lone piece reads as a speck, not a street.
      if (run.length > 1) for (const piece of run) strip(piece, STREET_WIDTH * zoom, '#666');
      run = [];
    };
    for (let from = 0; from < total; from += step) {
      const piece = slice(points, from, from + step);
      if (!piece.length) continue;
      const { off, dx, dy } = routeGap(context, piece[0]);
      if (off > STREET_REACH * zoom) { flush(); continue; }
      // The street we are walking along is mapped beside the route; drawing both looks like a fork.
      const [px, py] = [piece.at(-1)[0] - piece[0][0], piece.at(-1)[1] - piece[0][1]];
      const parallel = Math.abs(dx * px + dy * py) > 0.8 * Math.hypot(dx, dy) * Math.hypot(px, py);
      if (!parallel || off > 18 * zoom) run.push(piece); else flush();
    }
    flush();
  }

  if (route.length > 1) {
    const width = ROUTE_WIDTH * zoom;
    const [tip, before] = [route.at(-1), slice([...route].reverse(), 0, 6 * zoom).at(-1)];
    const length = Math.hypot(tip[0] - before[0], tip[1] - before[1]) || 1;
    const [dx, dy] = [(tip[0] - before[0]) / length, (tip[1] - before[1]) / length];
    const arrow = (grow) => {
      const [long, wide] = [width * 1.3 + grow, width * 1.2 + grow];
      ctx.beginPath();
      shape([[tip[0] + dx * long, tip[1] + dy * long], [tip[0] - dy * wide, tip[1] + dx * wide], [tip[0] + dy * wide, tip[1] - dx * wide]]);
      ctx.fill();
    };
    // The dark edge separates the route from the streets it crosses.
    strip(route, width + 3 * zoom, '#000');
    arrow(3 * zoom);
    strip(route, width, '#fff');
    arrow(0);
  }

  // You: an arrowhead on the ground, hollow when this is a preview rather than a GPS position.
  const you = [[0, 5], [3.6, -4], [0, -1.8], [-3.6, -4]].map(([x, y]) => [x * zoom, y * zoom]);
  ctx.beginPath();
  shape(you);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 12;
  ctx.stroke();
  ctx.fillStyle = live ? '#fff' : '#000';
  ctx.fill();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.restore();
}

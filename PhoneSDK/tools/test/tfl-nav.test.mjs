import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { lz4CompressBlock } from '../../examples/tfl-nav/hud.js';
import { buildDemo } from '../tfl-nav-demo/build.mjs';
import { holdBefore, nearest, parseRoads, project, roadsNear, routeAhead, slice, smooth } from '../../examples/tfl-nav/map.js';
import {
  buildCards, describe, diagramRows, distance, inLondon, parseChoices, parseRoutes, pathText, pickArrivals, placeFromCommand,
  serves, track,
} from '../../examples/tfl-nav/nav.js';

// Shapes and IDs below were taken from live api.tfl.gov.uk responses.
const walk = (steps, end) => ({
  mode: { id: 'walking', name: 'walking' }, duration: 5, distance: 300,
  instruction: { steps }, departurePoint: {}, arrivalPoint: end, routeOptions: [{ name: '', directions: [''] }],
  path: { stopPoints: [] }, disruptions: [],
});
const step = (turnDirection, streetName, metres, latitude, longitude, sky) => ({
  turnDirection, streetName, distance: metres, latitude, longitude, skyDirectionDescription: sky,
});
const waterloo = { naptanId: '940GZZLUWLO', commonName: 'Waterloo Underground Station', lat: 51.503, lon: -0.1148 };
const oxford = { naptanId: '940GZZLUOXC', commonName: 'Oxford Circus Underground Station', lat: 51.515, lon: -0.1415 };
const journey = {
  legs: [
    walk([
      step('STRAIGHT', "The Queen's Walk", 100, 51.5000, -0.1200, 'NorthEast'),
      step('STRAIGHT', '', 50, 51.5009, -0.1200),
      step('LEFT', 'Belvedere Road', 110, 51.5015, -0.1200),
      step('RIGHT', 'Leake Street', 90, 51.5025, -0.1200),
    ], waterloo),
    {
      mode: { id: 'tube', name: 'tube' }, duration: 6, departureTime: '2027-01-01T16:12:00',
      departurePoint: waterloo, arrivalPoint: oxford,
      routeOptions: [{ name: 'Bakerloo', directions: ['Harrow & Wealdstone Underground Station'], lineIdentifier: { id: 'bakerloo' } }],
      path: { stopPoints: ['Embankment', 'Charing Cross', 'Piccadilly Circus', 'Oxford Circus'].map((name) => ({ name: `${name} Underground Station` })) }, disruptions: [],
    },
  ],
};
const cards = buildCards(journey);
const fix = (latitude, longitude, accuracy = 10) => ({ latitude, longitude, accuracy, timestamp: 1000 });

test('a journey becomes turn, board, ride and arrive cards', () => {
  assert.deepEqual(cards.map((card) => card.turn ?? card.kind), ['LEFT', 'RIGHT', 'ARRIVE', 'board', 'ride', 'arrive']);
  assert.equal(cards[0].meters, 150, 'straight-on steps are folded into the distance to the next turn');
  assert.equal(cards[0].along, "Head north-east on The Queen's Walk");
  assert.equal(cards[3].stop, 'Waterloo');
  assert.equal(cards[3].departs, '16:12');
});

test('buses use the pole ID, because their naptanId is often missing', () => {
  const [board] = buildCards({ legs: [{
    ...journey.legs[1], mode: { id: 'bus', name: 'bus' },
    departurePoint: { individualStopId: '490000254Z', stopLetter: 'V', commonName: 'Waterloo Station', lat: 51.5, lon: -0.1 },
  }] });
  assert.equal(board.stopId, '490000254Z');
  assert.equal(board.letter, 'V');
});

test('GPS advances a turn only after passing it', () => {
  let progress = { index: 0 };
  progress = track(progress, cards, fix(51.5010, -0.1200));
  assert.equal(progress.index, 0);
  progress = track(progress, cards, fix(51.5014, -0.1200));
  assert.equal(progress.index, 0, 'at the corner the turn must stay on screen');
  progress = track(progress, cards, fix(51.5018, -0.1200));
  assert.equal(progress.index, 1);
  assert.equal(progress.offRoute, false);
});

test('a missed turn is recovered, the station ends the walk, and vague fixes are ignored', () => {
  assert.equal(track({ index: 0 }, cards, fix(51.5025, -0.1200)).index, 1);
  assert.equal(track({ index: 0 }, cards, fix(51.5025, -0.1200, 500)).index, 0);
  assert.equal(track({ index: 2 }, cards, fix(51.503, -0.1148)).index, 3);
  assert.equal(track({ index: 0 }, cards, fix(51.5200, -0.1200)).offRoute, true);
  assert.equal(track({ index: 5 }, cards, fix(51.5200, -0.1200)).index, 5);
});

test('distance is right to within a metre over 1 km', () => {
  assert.ok(Math.abs(distance({ lat: 51.5, lon: -0.1 }, { lat: 51.509, lon: -0.1 }) - 1000.8) < 1);
});

const northern = parseRoutes('northern', { orderedLineRoutes: [
  { name: 'Edgware  &harr;  Morden  via Bank', naptanIds: ['EDG', 'CTN', 'EUS', 'BNK', 'KNG', 'MDN'] },
  { name: 'Edgware  &harr;  Morden  via Charing Cross', naptanIds: ['EDG', 'CTN', 'EUS', 'CHX', 'KNG', 'MDN'] },
  { name: 'Morden  &harr;  Edgware  via Bank', naptanIds: ['MDN', 'KNG', 'BNK', 'EUS', 'CTN', 'EDG'] },
] });
const train = (destinationNaptanId, towards, extra = {}) => ({
  lineId: 'northern', lineName: 'Northern', destinationNaptanId, towards, destinationName: towards,
  direction: 'inbound', expectedArrival: '2027-01-01T16:05:00Z', ...extra,
});

test('only trains that reach our stop are offered, whatever `direction` claims', () => {
  const card = { mode: 'tube', lineIds: ['northern'], stopId: 'CTN', alightId: 'BNK' };
  assert.equal(serves(train('MDN', 'Morden via Bank'), card, northern), true);
  assert.equal(serves(train('MDN', 'Morden via CX'), card, northern), false, 'wrong branch');
  assert.equal(serves(train('EDG', 'Edgware via Bank'), card, northern), false, 'wrong way');
  assert.equal(serves(train('EUS', 'Euston'), card, northern), false, 'terminates early');
  assert.equal(serves(train('BNK', 'Bank'), card, northern), true, 'terminates at our stop');
  assert.equal(serves(train(undefined, 'Check front of train'), card, northern), false);
  const loop = parseRoutes('circle', { orderedLineRoutes: [{ name: '', naptanIds: ['ERC', 'VIC', 'ERC', 'HSC'] }] });
  assert.equal(serves({ lineId: 'circle', destinationNaptanId: 'HSC' }, { stopId: 'ERC', alightId: 'HSC' }, loop), true);
});

test('live times replace the timetable, and the timetable returns without them', () => {
  const card = { mode: 'tube', lineIds: ['northern'], stopId: 'CTN', alightId: 'BNK' };
  const arrivals = pickArrivals([
    train('MDN', 'Morden via Bank', { vehicleId: '2', expectedArrival: '2027-01-01T16:09:30Z' }),
    train('MDN', 'Morden via Bank', { vehicleId: '1', platformName: 'Southbound - Platform 2' }),
    train('MDN', 'Morden via Bank', { vehicleId: '1' }),
    train('EDG', 'Edgware', { vehicleId: '3', expectedArrival: '2027-01-01T16:01:00Z' }),
  ], card, northern);
  const state = { cards, progress: { index: 3 }, arrive: '16:23', now: Date.parse('2027-01-01T16:03:00Z') };
  const view = describe({ ...state, arrivals });
  assert.equal(view.big, '2 min');
  assert.equal(view.sub, 'Southbound, Platform 2 · then 6 min');
  assert.equal(describe({ ...state, arrivals: [] }).big, '16:12');
  assert.match(describe({ ...state, arrivals: [] }).sub, /^Scheduled/);
});

test('the ride card warns before the stop without GPS', () => {
  const view = (minutes) => describe({ cards, progress: { index: 4, enteredAt: 0 }, arrivals: [], now: minutes * 60000 });
  assert.equal(view(1).head, 'Get off at');
  assert.equal(view(4.5).head, 'Get off soon');
  assert.match(view(20).sub, /check station signs/);
});

test('ambiguous places list stations first', () => {
  const { field, options } = parseChoices({
    fromLocationDisambiguation: { matchStatus: 'identified' },
    toLocationDisambiguation: { matchStatus: 'list', disambiguationOptions: [
      { parameterValue: '51.5,-0.1', place: { commonName: 'City of Westminster, So Paddington' } },
      { parameterValue: '1000174', place: { commonName: 'Paddington (London), Paddington Station', modes: ['national-rail', 'bus'] } },
    ] },
  });
  assert.equal(field, 'to');
  assert.deepEqual(options[0], { q: '1000174', label: 'Paddington Station', rank: 0, area: 'Paddington (London) · station' });
});

test('dictated sentences become places, and plain places are untouched', () => {
  for (const said of [
    'Hey Memo, find me route to British Museum', 'find me a route to British Museum.', 'Navigate to British Museum',
    'hey memo how do I get to British Museum?', 'British Museum',
  ]) assert.equal(placeFromCommand(said), 'British Museum');
  assert.equal(placeFromCommand('Route 66 Diner'), 'Route 66 Diner');
  assert.equal(placeFromCommand('take me to the way to go cafe'), 'the way to go cafe');
});

test('only London is a valid start', () => {
  assert.equal(inLondon({ latitude: 51.5033, longitude: -0.1195 }), true);
  assert.equal(inLondon({ latitude: 37.5547, longitude: 126.9707 }), false);
});

test('path text drops characters TfL rejects but keeps coordinates', () => {
  assert.equal(pathText('M&S / Bank?'), 'M%20S%20Bank');
  assert.equal(pathText('51.5,-0.1'), '51.5%2C-0.1');
});

// Minimal independent decoder: the bitmap the glasses unpack must equal the one we drew.
function unpack(input, size) {
  const out = [];
  let at = 0;
  const extend = (length) => { let byte = 255; while (length >= 15 && byte === 255) { byte = input[at++]; length += byte; } return length; };
  while (at < input.length) {
    const token = input[at++];
    for (let n = extend(token >> 4); n > 0; n -= 1) out.push(input[at++]);
    if (at >= input.length) break;
    const back = input[at++] | (input[at++] << 8);
    for (let n = extend(token & 15) + 4; n > 0; n -= 1) out.push(out[out.length - back]);
  }
  assert.equal(out.length, size);
  return Uint8Array.from(out);
}

test('HUD bitmap survives LZ4', () => {
  const pixels = Uint8Array.from({ length: 76160 }, (_, i) => (i % 280 < 40 ? (i * 7) & 255 : 0));
  assert.deepEqual(unpack(lz4CompressBlock(pixels), pixels.length), pixels);
});

test('the map turns so the route ahead points up', () => {
  const path = [[51.5, -0.1], [51.5, -0.09], [51.51, -0.09]].map(project);
  const [east, south] = routeAhead(path, project([51.5, -0.098])).up;
  assert.ok(east > 0.999 && Math.abs(south) < 0.01);
  const north = routeAhead(path, project([51.505, -0.0901]));
  assert.ok(north.up[1] < -0.999);
  assert.ok(Math.abs(north.metres * (path[1][0] - path[0][0]) - 693) < 5, 'map scale in metres');
});

test('roads are read from a vector tile and other layers are ignored', () => {
  const bytes = (field, data) => [(field << 3) | 2, data.length, ...data];
  const text = (field, value) => bytes(field, [...new TextEncoder().encode(value)]);
  const zig = (n) => (n << 1) ^ (n >> 31);
  const feature = bytes(2, [...bytes(2, [0, 0]), 24, 2, ...bytes(4, [9, zig(10), zig(20), 10, zig(5), zig(-4)])]);
  const layer = (name) => bytes(3, [...text(1, name), ...feature, ...text(3, 'class'), ...bytes(4, text(1, 'primary')), 40, 64]);
  const roads = parseRoads(Uint8Array.from([...layer('water'), ...layer('transportation')]), 8186, 5448);
  assert.equal(roads.length, 1);
  assert.deepEqual(roads[0], [[(8186 + 10 / 64) / 16384, (5448 + 20 / 64) / 16384], [(8186 + 15 / 64) / 16384, (5448 + 16 / 64) / 16384]]);
});

test('with a path, distance follows the street and a turn missed between fixes still advances', () => {
  const path = [[51.5, -0.12], [51.5015, -0.12], [51.5015, -0.118], [51.5025, -0.118]];
  const turns = [
    { kind: 'walk', turn: 'RIGHT', leg: 0, meters: 167, lat: 51.5015, lon: -0.12 },
    { kind: 'walk', turn: 'LEFT', leg: 0, meters: 139, lat: 51.5015, lon: -0.118 },
    { kind: 'walk', turn: 'ARRIVE', leg: 0, meters: 111, lat: 51.5025, lon: -0.118 },
  ];
  assert.ok(Math.abs(track({ index: 1 }, turns, fix(51.5010, -0.12), path).gap - 194) < 3, 'round the corner, not across the block');
  assert.equal(track({ index: 0 }, turns, fix(51.5015, -0.1193), path).index, 1);
  assert.equal(track({ index: 0 }, turns, fix(51.5020, -0.118), path).index, 2, 'catches up past several turns');
  assert.equal(track({ index: 0 }, turns, fix(51.5005, -0.12), path).index, 0);
  assert.equal(track({ index: 0 }, turns, fix(51.5005, -0.1215), path).offRoute, true);
});

test('boarding a bus moves on to the ride, and leaving the route is reported at once', () => {
  const path = [[51.5, -0.12], [51.51, -0.12]];
  const bus = [{ kind: 'board', leg: 0, lat: 51.5, lon: -0.12 }, { kind: 'ride', leg: 0, lat: 51.51, lon: -0.12 }];
  const waiting = track({ index: 0 }, bus, fix(51.5001, -0.12), path);
  assert.equal(waiting.index, 0);
  assert.equal(track(waiting, bus, fix(51.502, -0.12), path).index, 1);
  const turns = [{ kind: 'walk', turn: 'LEFT', leg: 0, meters: 500, lat: 51.505, lon: -0.12 }, { kind: 'walk', turn: 'ARRIVE', leg: 0, lat: 51.51, lon: -0.12 }];
  const lost = track(track({ index: 0 }, turns, fix(51.505, -0.12), path), turns, fix(51.505, -0.125), path);
  assert.deepEqual([lost.index, lost.offRoute], [0, true]);
});

test('the 3D view cuts the route just after the turn', () => {
  const corner = [[0, 0], [0, 50], [40, 50]];
  assert.deepEqual(slice(corner, 0, 78), [[0, 0], [0, 50], [28, 50]]);
  assert.deepEqual(slice(corner, 10, 30), [[0, 10], [0, 30]]);
  assert.deepEqual(slice(corner, 500, 600), []);
  assert.deepEqual(smooth([[0, 0], [2, 20], [0, 50], [20, 51], [40, 50]], 4), corner, 'kinks go, the corner stays');
});

test('the view waits before a turn instead of swinging round early', () => {
  const path = [[51.5, -0.12], [51.5015, -0.12], [51.5015, -0.118]].map(project);
  const onTurn = holdBefore(path, path[1], path[1], 8);
  assert.ok(Math.abs(nearest(path, path[1]).at - nearest(path, onTurn).at - 8) < 0.1);
  assert.ok(routeAhead(path, onTurn, 8).up[1] < -0.999, 'still facing up the first street');
  assert.equal(holdBefore(path, path[0], path[1], 8), path[0]);
  assert.equal(holdBefore(path, path[0], path[0], 8), path[0]);
});

test('the line diagram follows the ride by time alone', () => {
  const view = (minutes, gap) => describe({ cards, progress: { index: 4, enteredAt: 0, gap }, now: minutes * 60000 });
  assert.deepEqual(view(0).diagram.map((row) => row.name), ['Waterloo', 'Embankment', 'Charing Cross', 'Piccadilly Circus', 'Oxford Circus']);
  assert.match(view(0).sub, /^4 stops/);
  assert.deepEqual(view(3.2).diagram.map((row) => row.name), ['Charing Cross', 'Piccadilly Circus', 'Oxford Circus']);
  assert.match(view(60).sub, /^1 stop ·/, 'never claims to have arrived');
  assert.match(view(0, 300).sub, /^1 stop ·/, 'GPS near the stop wins');
  assert.deepEqual(diagramRows([...'ABCDEFGHI'], 1).map((row) => row.name ?? row.more), ['B', 'C', 'D', 3, 'H', 'I']);
});

test('without signal, old times say so and a missed timetable is not shown', () => {
  const now = Date.parse('2027-01-01T16:10:00Z');
  const arrivals = [{ at: now + 130000, platform: 'Northbound, Platform 4', line: 'Bakerloo' }];
  const view = (extra) => describe({ cards, progress: { index: 3 }, now, arrivals, arrivalsAt: now, ...extra });
  assert.equal(view({}).big, '2 min');
  assert.deepEqual([view({ arrivalsAt: now - 300000 }).big, view({ arrivalsAt: now - 300000 }).sub], ['~2 min', 'Northbound, Platform 4 · 5 min old']);
  const gone = view({ now: now + 600000, arrivalsAt: now });
  assert.deepEqual([gone.big, gone.sub], ['Next train', 'Northbound, Platform 4 · check signs']);
});

test('a hub without a station ID still gets live times', () => {
  const ride = structuredClone(journey.legs[1]);
  const bus = { ...ride, mode: { id: 'bus', name: 'bus' }, routeOptions: [{ name: '27' }, { name: '29' }, { name: '27' }] };
  assert.equal(buildCards({ legs: [bus] })[0].line, 'Bus 27 / 29');
  ride.routeOptions[0].directions = ['Battersea Power Station Underground Station via Charing Cross'];
  assert.equal(buildCards({ legs: [ride] })[0].towards, 'Battersea Power Station via Charing Cross');
  ride.departurePoint = { individualStopId: '9100LIVSTLL0', commonName: 'Liverpool Street Station', lat: 51.518, lon: -0.081 };
  const [board] = buildCards({ legs: [ride] });
  assert.equal(board.stopId, '910GLIVSTLL');
  const [train1] = pickArrivals([train('BNK', 'Bank', { platformName: 'B' })], { mode: 'tube', lineIds: ['northern'], stopId: 'CTN', alightId: 'BNK' }, northern);
  assert.equal(train1.platform, 'Platform B');
});

test('map tiles load at most 4 at a time, and all of them arrive', async (t) => {
  let active = 0;
  let most = 0;
  let tiles = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('/planet')) return { ok: true, json: async () => ({ tiles: ['https://tiles.openfreemap.org/{z}/{x}/{y}.pbf'] }) };
    active += 1;
    tiles += 1;
    most = Math.max(most, active);
    await new Promise((resolve) => { setTimeout(resolve, 2); });
    active -= 1;
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
  });
  let loaded = 0;
  roadsNear(project([51.5, -0.12]), 1500, () => { loaded += 1; });
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  assert.ok(tiles > 4);
  assert.equal(loaded, tiles);
  assert.equal(most, 4);
});

test('far from the walk is not "off route", but walking away from it is', () => {
  const path = [[51.5, -0.12], [51.51, -0.12]];
  const turns = [{ kind: 'walk', turn: 'ARRIVE', leg: 0, meters: 1100, lat: 51.51, lon: -0.12 }];
  const seoul = track({ index: 0 }, turns, fix(37.56, 126.97), path);
  assert.deepEqual([seoul.index, seoul.offRoute, seoul.gap], [0, undefined, undefined]);
  const lost = track({ index: 0 }, turns, fix(51.505, -0.13), path);
  assert.equal(lost.offRoute, true);
  assert.equal(track(lost, turns, fix(51.505, -0.15), path).offRoute, true);
});

test('the web demo is one valid script that its own security policy allows', async () => {
  const html = await buildDemo();
  const script = /<script type="module">([\s\S]*)<\/script>/.exec(html)[1];
  assert.ok(html.includes(createHash('sha256').update(script).digest('base64')));
  assert.doesNotMatch(script, /^(import|export) /m);
  // Modules share one scope in the demo, so a name used twice is a syntax error here.
  const checked = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: script, encoding: 'utf8' });
  assert.equal(checked.status, 0, checked.stderr);
});

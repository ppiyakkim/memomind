import { createGMPlugin } from './vendor/gm-plugin-web-sdk.esm.js';
import {
  buildCards, buildPaths, cardText, clock, distance, describe, hasLiveTimes, inLondon, nextBoard, parseChoices, parseRoutes, pathText,
  pickArrivals, placeFromCommand, track,
} from './nav.js';
import { project, roadsNear } from './map.js';
import { HEIGHT, WIDTH, drawHud, lz4CompressBlock, toBase64, toGray4 } from './hud.js';

const API = 'https://api.tfl.gov.uk';
const TICK_MS = 5000;
const ARRIVALS_MS = 30000;
const LATER_ARRIVALS_MS = 120000;
const RETRY_MS = 10000;
const WATCH_RETRY_MS = 30000;
const FIX_MAX_AGE_MS = 120000;
const MAP_STEP_METRES = 4;
const RESUME_MS = 3 * 60 * 60 * 1000;
const LINE_COLOURS = {
  bakerloo: '#b36305', central: '#e32017', circle: '#ffd300', district: '#00782a', elizabeth: '#6950a1',
  'hammersmith-city': '#f3a9bb', jubilee: '#a0a5a9', metropolitan: '#9b0056', northern: '#000000',
  piccadilly: '#003688', victoria: '#0098d4', 'waterloo-city': '#95cdba', dlr: '#00a4a7', tram: '#84b817',
  liberty: '#5d6061', lioness: '#faa61a', mildmay: '#0077ad', suffragette: '#5bbd72', weaver: '#823a62',
  windrush: '#ed1b00',
};
const DARK_TEXT = new Set([
  'circle', 'hammersmith-city', 'jubilee', 'victoria', 'waterloo-city', 'dlr', 'tram', 'lioness', 'suffragette',
]);

const can = (method) => !methods || methods.has(method);
const $ = (id) => document.getElementById(id);
const hud = $('hud').getContext('2d', { willReadFrequently: true });
const gm = createGMPlugin();

let methods = null; // null: an older host that does not list what it granted, so just try
let recents = [];
const chosen = { from: null, to: null };
let request = null;
let trip = null; // { cards, paths, progress, arrive, to }
let mapPlace = null; // last position drawn, so GPS jitter does not resend the map every second
let lastFix = null;
let watchId = null;
let watchRetryAt = 0; // 0: watching, or not allowed to
const boards = new Map(); // live times per boarding stop
const routeCache = new Map();

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function setStatus(text, error = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
}

function paintLine(node, mode, lineId) {
  const colour = mode === 'bus' ? '#dc241f' : LINE_COLOURS[lineId] ?? '#555555';
  node.style.setProperty('--line', colour);
  node.style.setProperty('--line-ink', DARK_TEXT.has(lineId) ? '#10182e' : '#ffffff');
}

// --- TfL -------------------------------------------------------------------------------

async function tfl(path, signal, timeoutMs = 30000) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort);
  const timer = setTimeout(abort, timeoutMs);
  try {
    const response = await fetch(API + path, { signal: controller.signal });
    // 300 is the Journey Planner asking "which one did you mean?", not a failure.
    if (response.ok || response.status === 300) return { status: response.status, body: await response.json() };
    throw new Error({
      400: 'TfL could not read that place. Try a station name or postcode.',
      404: 'TfL found no route. This app only covers London.',
      429: 'TfL is limiting requests. Wait a minute and try again.',
    }[response.status] ?? `TfL is having trouble (HTTP ${response.status}). Try again shortly.`);
  } catch (error) {
    if (signal?.aborted) throw error;
    if (controller.signal.aborted) throw new Error('TfL took too long to answer. Try again.');
    if (error instanceof TypeError) throw new Error('No connection to TfL. Check your internet and try again.');
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

async function routesFor(line) {
  if (!routeCache.has(line)) {
    const { body } = await tfl(`/Line/${encodeURIComponent(line)}/Route/Sequence/all?excludeCrowding=true`, null, RETRY_MS);
    routeCache.set(line, parseRoutes(line, body));
  }
  return routeCache.get(line);
}

const boardKey = (card) => `${card.stopId}|${card.lineIds}|${card.alightId}`;

/**
 * Keep times for every train still to catch, not just the next one: the change may be at a
 * platform with no signal. A failed try keeps what we have and is repeated soon, because a
 * station's Wi-Fi may only last as long as the train stands there.
 */
function refreshArrivals() {
  if (!trip) return;
  trip.cards.slice(trip.progress.index).filter((card) => card.kind === 'board' && hasLiveTimes(card))
    .forEach((card, index) => { void refreshBoard(card, index ? LATER_ARRIVALS_MS : ARRIVALS_MS); });
}

async function refreshBoard(card, every) {
  const key = boardKey(card);
  const slot = boards.get(key) ?? { items: [], fetchedAt: 0, triedAt: 0, loading: false };
  boards.set(key, slot);
  if (slot.loading || Date.now() - slot.fetchedAt < every || Date.now() - slot.triedAt < RETRY_MS) return;
  slot.loading = true;
  try {
    const lines = card.lineIds.map(encodeURIComponent).join(',');
    const [{ body }, ...routes] = await Promise.all([
      tfl(`/Line/${lines}/Arrivals/${encodeURIComponent(card.stopId)}`, null, RETRY_MS),
      ...(card.mode === 'bus' ? [] : card.lineIds.map(routesFor)),
    ]);
    slot.items = pickArrivals(body, card, routes.flat());
    slot.fetchedAt = Date.now();
  } catch (error) {
    console.warn('Live arrivals unavailable', error.message);
  } finally {
    slot.loading = false;
    slot.triedAt = Date.now();
  }
  render();
}

// --- Planning --------------------------------------------------------------------------

async function currentPlace() {
  if (!can('location.getCurrentPosition')) {
    throw new Error('Location is not allowed. Type a starting point instead.');
  }
  let fix;
  try {
    fix = await gm.location.getCurrentPosition({ timeoutMs: 15000 });
  } catch (error) {
    throw new Error({
      LOCATION_SERVICE_DISABLED: 'Location is switched off on this phone. Turn it on or type a starting point.',
      SYSTEM_PERMISSION_DENIED: 'Location is not allowed for this app. Type a starting point instead.',
      PERMISSION_DENIED: 'Location is not allowed. Type a starting point instead.',
    }[error.code] ?? 'Could not find your location. Type a starting point instead.');
  }
  if (!inLondon(fix)) throw new Error('You are outside London. Type a starting point in London to plan a route.');
  return { q: `${fix.latitude.toFixed(6)},${fix.longitude.toFixed(6)}`, label: 'Current location' };
}

/** Returns whether there is something to choose from in the results list. */
async function search() {
  request?.abort();
  const mine = new AbortController();
  request = mine;
  $('go').disabled = true;
  $('results').replaceChildren();
  setStatus('Finding routes…');
  try {
    const typed = (field) => {
      const text = placeFromCommand($(field).value);
      return chosen[field] ?? (text ? { q: text, label: text } : null);
    };
    const to = typed('to');
    const from = typed('from') ?? await currentPlace();
    if (mine.signal.aborted) return false;
    const path = `/Journey/JourneyResults/${pathText(from.q)}/to/${pathText(to.q)}`;
    // The default planner leaves out walking all the way. TfL answers 404 when it is too far.
    const onFoot = tfl(`${path}?mode=walking`, mine.signal).catch(() => null);
    const { status, body } = await tfl(path, mine.signal).catch(async (error) => {
      const walk = await onFoot;
      if (walk?.body.journeys) return { status: 200, body: {} };
      throw error;
    });
    if (status === 300) return showChoices(parseChoices(body));
    const walks = ((await onFoot)?.body.journeys ?? []).slice(0, 1);
    if (mine.signal.aborted) return false;
    return showJourneys([...body.journeys ?? [], ...walks], to);
  } catch (error) {
    if (!mine.signal.aborted) setStatus(error.message, true);
    return false;
  } finally {
    if (request === mine) { request = null; $('go').disabled = false; }
  }
}

function setPlace(field, place) {
  chosen[field] = place;
  $(field).value = place?.label ?? '';
}

function listButton(onclick, ...children) {
  return el('li', {}, el('button', { type: 'button', onclick }, ...children));
}

function showChoices({ field, options }) {
  if (!options.length) {
    setStatus(`No match for the ${field === 'from' ? 'starting point' : 'destination'}. Try a postcode or station name.`, true);
    return false;
  }
  setStatus('');
  $('results').replaceChildren(
    el('h2', { textContent: field === 'from' ? 'Which starting point?' : 'Which destination?' }),
    el('ul', { className: 'list' }, ...options.map((option) => listButton(
      () => { setPlace(field, { q: option.q, label: option.label }); void search(); },
      el('strong', { textContent: option.label }), el('span', { className: 'soft', textContent: option.area }),
    ))),
  );
  return true;
}

function showJourneys(journeys, to) {
  const usable = journeys.filter((journey) => journey.legs?.length);
  if (!usable.length) { setStatus('TfL found no route between those places.', true); return false; }
  setStatus('');
  recents = [to, ...recents.filter((item) => item.q !== to.q)].slice(0, 5);
  save('recents', recents);
  $('results').replaceChildren(
    el('h2', { textContent: `Routes to ${to.label}` }),
    el('ul', { className: 'list' }, ...usable.map((journey) => {
      const legs = journey.legs.map((leg) => {
        const walk = leg.mode.id === 'walking';
        const route = leg.routeOptions?.[0];
        const chip = el('span', { className: 'leg', textContent: `${walk ? 'Walk' : route?.name || leg.mode.name} ${leg.duration} min` });
        if (!walk) paintLine(chip, leg.mode.id, route?.lineIdentifier?.id);
        return chip;
      });
      const fare = journey.fare?.totalCost;
      const notes = [
        fare ? `£${(fare / 100).toFixed(2)}` : '',
        journey.legs.some((leg) => leg.disruptions?.length) ? 'Service alert on this route' : '',
      ].filter(Boolean).join(' · ');
      return listButton(
        () => startTrip(journey, to),
        el('span', { className: 'route-top' },
          el('strong', { textContent: `${journey.duration} min` }),
          el('span', { textContent: `${clock(journey.startDateTime)} to ${clock(journey.arrivalDateTime)}` })),
        el('span', { className: 'legs' }, ...legs),
        el('span', { className: 'soft', textContent: notes }),
      );
    })),
  );
  return true;
}

function showPlan() {
  $('nav').hidden = true;
  $('plan').hidden = false;
  if ($('results').childElementCount || !recents.length) return;
  $('results').replaceChildren(
    el('h2', { textContent: 'Recent' }),
    el('ul', { className: 'list' }, ...recents.map((place) => listButton(
      () => { setPlace('to', place); void search(); }, el('strong', { textContent: place.label }),
    ))),
  );
}

// --- Navigation ------------------------------------------------------------------------

function startTrip(journey, to) {
  beginTrip({
    cards: buildCards(journey), paths: buildPaths(journey), arrive: clock(journey.arrivalDateTime), to,
    progress: { index: 0, enteredAt: Date.now() },
  });
}

function beginTrip(next) {
  trip = next;
  saveTrip();
  setStatus('');
  $('plan').hidden = true;
  $('nav').hidden = false;
  window.scrollTo(0, 0);
  glasses.reset();
  renderSteps();
  render();
  refreshArrivals();
  void startWatch();
  // Fetch the streets around every walk now: there may be no signal on the way out of a station.
  trip.cards.filter((card) => card.kind === 'walk' && card.turn === 'ARRIVE')
    .forEach(({ leg }) => trip.paths?.[leg]?.forEach((point) => roadsNear(project(point), 200, render)));
}

function goTo(index) {
  if (!trip || index < 0 || index >= trip.cards.length) return;
  setProgress({ index, enteredAt: Date.now() });
}

function setProgress(progress) {
  const moved = progress.index !== trip.progress.index;
  trip.progress = progress;
  if (moved) { setStatus(''); saveTrip(); renderSteps(); refreshArrivals(); }
  render();
}

function leaveTrip() {
  trip = null;
  boards.clear();
  save('trip', null);
  void stopWatch();
  void glasses.close();
}

function endTrip() {
  request?.abort();
  leaveTrip();
  setStatus('');
  $('results').replaceChildren();
  setPlace('to', null);
  setPlace('from', null);
  showPlan();
}

/** A watch ends for good when no position arrives in time, as in a tunnel, so start it again later. */
function watchFailed(error) {
  watchId = null;
  if (!trip) return;
  const lost = ['TIMEOUT', 'POSITION_UNAVAILABLE'].includes(error.code);
  watchRetryAt = lost ? Date.now() + WATCH_RETRY_MS : 0;
  if (!lost) setStatus('No location, so steps will not advance by themselves. Use Next step.', true);
}

async function startWatch() {
  watchRetryAt = 0;
  if (watchId || !can('location.watchPosition')) return;
  try {
    ({ watchId } = await gm.location.watchPosition({ timeoutMs: 60000 }));
    if (!trip) await stopWatch();
  } catch (error) {
    if (error.code !== 'BUSY') watchFailed(error);
  }
}

async function stopWatch() {
  const id = watchId;
  watchId = null;
  watchRetryAt = 0;
  lastFix = null;
  mapPlace = null;
  if (id) await gm.location.clearWatch(id).catch(() => {});
}

async function replan() {
  // Keep the current directions until there is something to replace them with.
  const old = trip;
  const fix = lastFix && Date.now() - lastFix.timestamp < FIX_MAX_AGE_MS ? lastFix : null;
  setPlace('from', null);
  if (fix) chosen.from = { q: `${fix.latitude.toFixed(6)},${fix.longitude.toFixed(6)}`, label: '' };
  setPlace('to', old.to);
  $('replan').disabled = true;
  const found = await search();
  $('replan').disabled = false;
  if (found && trip === old) { leaveTrip(); showPlan(); }
  // Coordinates go stale as you walk; the next search should take a fresh fix.
  if (!$('from').value) chosen.from = null;
}

function mapView() {
  const { cards, paths, progress } = trip;
  const card = cards[progress.index];
  const path = paths?.[card.leg];
  if (!path || card.kind === 'board' || progress.offRoute) return null;
  // Browsing ahead, or no GPS: show the street where this step begins instead.
  const live = Boolean(lastFix) && progress.gap < 1000 + (card.meters ?? 5000);
  const before = cards[progress.index - 1];
  let place = before?.kind === 'walk' && before.leg === card.leg ? before : { lat: path[0][0], lon: path[0][1] };
  if (live) {
    place = { lat: lastFix.latitude, lon: lastFix.longitude };
    if (mapPlace && distance(mapPlace, place) < MAP_STEP_METRES) place = mapPlace;
    mapPlace = place;
  }
  const zoom = card.kind === 'ride' ? 4 : 1;
  const here = project([place.lat, place.lon]);
  return {
    here, live, zoom, target: project([card.lat, card.lon]), path: path.map(project),
    roads: roadsNear(here, 200 * zoom, render),
  };
}

function render() {
  if (!trip) return;
  const board = nextBoard(trip.cards, trip.progress.index);
  const live = board && boards.get(boardKey(board));
  const view = describe({ ...trip, arrivals: live?.items, arrivalsAt: live?.fetchedAt, now: Date.now() });
  drawHud(hud, view, mapView());
  const spoken = `${view.head}, ${view.big}`;
  if ($('spoken').textContent !== spoken) $('spoken').textContent = spoken;
  $('prev').disabled = trip.progress.index === 0;
  $('next').disabled = trip.progress.index === trip.cards.length - 1;
  void glasses.present();
}

function renderSteps() {
  const { cards, progress } = trip;
  $('steps').replaceChildren(...cards.map((card, index) => {
    const button = el('button', { type: 'button', textContent: cardText(card), onclick: () => goTo(index) });
    if (index < progress.index) button.className = 'done';
    if (index === progress.index) button.setAttribute('aria-current', 'step');
    if (card.mode) paintLine(button, card.mode, card.lineIds[0]);
    return el('li', {}, button);
  }));
  $('alerts').replaceChildren(...cards.filter((card, index) => card.alerts?.length && index >= progress.index)
    .map((card) => el('details', {}, el('summary', { textContent: `${card.line}: service alert` }),
      ...card.alerts.map((text) => el('p', { textContent: text })))));
}

// --- Glasses ---------------------------------------------------------------------------

const glasses = {
  sent: null, open: false, busy: false, dirty: false, lz4: true,
  reset() { this.sent = null; this.open = false; },
  async present() {
    if (this.busy) { this.dirty = true; return; }
    this.busy = true;
    try {
      do {
        this.dirty = false;
        if (!trip) break;
        const pixels = toGray4(hud);
        if (this.sent?.every((byte, index) => byte === pixels[index])) break;
        if (!this.open) { await gm.display.createPage(); this.open = true; }
        await this.send(pixels);
        this.sent = pixels;
        $('device').textContent = '';
      } while (this.dirty);
    } catch (error) {
      // Nothing is marked as sent, so the next tick retries the whole card.
      this.reset();
      $('device').textContent = error.code === 'DEVICE_DISCONNECTED'
        ? 'Glasses disconnected. Directions continue here.'
        : 'Glasses are not updating. Directions continue here.';
      console.warn('Glasses update failed', error.code, error.message);
    } finally {
      this.busy = false;
      // A trip that ended while a card was being sent must not leave that card behind.
      if (!trip) await this.close();
    }
  },
  async send(pixels) {
    const geometry = { x: 20, y: 39, width: WIDTH, height: HEIGHT, stride: WIDTH / 2 };
    if (this.lz4) {
      try {
        await gm.display.updateImageLz4({
          ...geometry, decodedSize: pixels.length, dataBase64: toBase64(lz4CompressBlock(pixels)),
        });
        return;
      } catch (error) {
        if (!['METHOD_NOT_FOUND', 'CAPABILITY_UNAVAILABLE'].includes(error.code)) throw error;
        this.lz4 = false;
      }
    }
    await gm.display.updateImage({ ...geometry, dataBase64: toBase64(pixels) });
  },
  async close() {
    if (this.busy || !this.open) return;
    this.reset();
    await gm.display.closePage().catch(() => {});
  },
};

// --- Storage and startup ---------------------------------------------------------------

function save(key, value) {
  if (!can('storage.set')) return;
  const write = value === null ? gm.storage.remove(key) : gm.storage.set(key, value);
  write.catch((error) => console.warn(`Could not save ${key}`, error.message));
}

const saveTrip = () => save('trip', { ...trip, savedAt: Date.now() });

async function load(key) {
  if (!can('storage.get')) return null;
  return (await gm.storage.get(key).catch(() => ({}))).value ?? null;
}

function tick() {
  if (!trip) return;
  render();
  refreshArrivals();
  if (watchRetryAt && Date.now() > watchRetryAt) void startWatch();
}

$('search').addEventListener('submit', (event) => { event.preventDefault(); void search(); });
for (const field of ['from', 'to']) $(field).addEventListener('input', () => { chosen[field] = null; });
$('next').addEventListener('click', () => goTo(trip.progress.index + 1));
$('prev').addEventListener('click', () => goTo(trip.progress.index - 1));
$('end').addEventListener('click', endTrip);
$('replan').addEventListener('click', () => void replan());

async function start() {
  try {
    await gm.ready();
    const granted = (await gm.runtime.getCapabilities()).methods;
    methods = granted ? new Set(granted) : null;
    gm.location.onPosition((fix) => {
      if (!trip) return;
      lastFix = fix;
      setProgress(track(trip.progress, trip.cards, fix, trip.paths?.[trip.cards[trip.progress.index].leg]));
      // Position events keep arriving with the phone locked, when page timers may be throttled.
      refreshArrivals();
    });
    gm.location.onError(({ error }) => watchFailed(error));
    gm.device.onButton(({ action }) => {
      if (!trip) return;
      if (action === 'single') goTo(trip.progress.index + 1);
      else if (action === 'double') goTo(trip.progress.index - 1);
    });
    gm.device.onConnection(() => { glasses.reset(); render(); });
    if (can('device.subscribeEvents')) {
      await gm.device.subscribeEvents(['button', 'connection'])
        .catch((error) => console.warn('Glasses buttons unavailable', error.code));
    }
    recents = await load('recents') ?? [];
    const saved = await load('trip');
    setInterval(tick, TICK_MS);
    setStatus('');
    if (saved && Date.now() - saved.savedAt < RESUME_MS) beginTrip(saved);
    else showPlan();
  } catch (error) {
    setStatus(`Could not connect to the MemoMind app (${error.code ?? error.message}). Close and reopen this plugin.`, true);
  }
}

window.addEventListener('pagehide', () => { trip = null; void stopWatch(); gm.close(); });
void start();

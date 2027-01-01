// Journey logic only: no DOM, no Bridge, no network. Tested by tools/test/tfl-nav.test.mjs.
import { nearest, project } from './map.js';

const LIVE_MODES = new Set(['tube', 'dlr', 'overground', 'elizabeth-line', 'tram', 'bus']);
const TURNS = {
  LEFT: 'Turn left', RIGHT: 'Turn right', SLIGHT_LEFT: 'Bear left', SLIGHT_RIGHT: 'Bear right',
  SHARP_LEFT: 'Sharp left', SHARP_RIGHT: 'Sharp right',
};
// Metres: `near` marks a target as reached, `leave` is how far past it you must move to go on.
// Tune these on real streets; tall buildings make phone GPS wander.
const RULES = {
  walk: { near: 25, leave: 12 },
  board: { near: 150, leave: 120 },
  ride: { near: 150, leave: 40 },
};
const ARRIVE_RADIUS = 40;
const MAX_ACCURACY = 65;
const LOOKAHEAD = 3;
const GET_OFF_METERS = 500;
const OFF_ROUTE_METERS = 50;
const ELSEWHERE_METERS = 1000;
const STALE_MS = 90000;

export const clock = (localIso) => String(localIso ?? '').slice(11, 16);

export const shortName = (name) => String(name ?? '')
  .replace(/\s+(Underground|Rail|DLR|Tram)\s+(Station|Stop)(?=$| via )|-Underground$/i, '').trim();

export function distance(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * 6371000;
}

export const metres = (value) => (value >= 1000
  ? `${(value / 1000).toFixed(1)} km`
  : `${Math.max(0, Math.round(value / 10) * 10)} m`);

const street = (step) => step.streetName?.trim() || '';

function walkCards(leg) {
  const end = leg.arrivalPoint;
  const last = {
    kind: 'walk', turn: 'ARRIVE', head: 'Walk to', detail: shortName(end.commonName),
    lat: end.lat, lon: end.lon,
  };
  const steps = leg.instruction?.steps ?? [];
  const cards = [];
  let along = '';
  let length = 0;
  steps.forEach((step, index) => {
    // TfL splits one street into many "continue" steps; only real turns get a card.
    if (index > 0 && TURNS[step.turnDirection]) {
      cards.push({
        kind: 'walk', turn: step.turnDirection, head: TURNS[step.turnDirection], detail: street(step),
        along, meters: length, lat: step.latitude, lon: step.longitude,
      });
      length = 0;
      along = '';
    }
    if (index === 0 && step.skyDirectionDescription) {
      along = `Head ${step.skyDirectionDescription.replace(/(?!^)([EW])/, '-$1').toLowerCase()}`
        + (street(step) ? ` on ${street(step)}` : '');
    }
    along ||= street(step);
    length += step.distance ?? 0;
  });
  cards.push({ ...last, along, meters: length || leg.distance || 0 });
  return cards;
}

/** TfL omits the station ID at some hubs (Liverpool Street) but names a platform: 9100LIVSTLL0 -> 910GLIVSTLL. */
const stationId = (point) => point.naptanId
  ?? /^9[14]00\w+\d$/.exec(point.individualStopId ?? '')?.[0].replace(/^(9[14]0)0(\w+)\d$/, '$1G$2');

/** "Northern", "Bus 27", or "Bus 27 / 29" when either will do. */
export const lineName = (leg) => {
  const names = [...new Set((leg.routeOptions ?? []).map((route) => route.name).filter(Boolean))].join(' / ');
  return names ? `${leg.mode.id === 'bus' ? 'Bus ' : ''}${names}` : leg.mode.name;
};

function rideCards(leg) {
  const from = leg.departurePoint;
  const to = leg.arrivalPoint;
  const routes = (leg.routeOptions ?? []).filter((route) => route.name);
  const shared = {
    mode: leg.mode.id, line: lineName(leg), lineIds: [...new Set(routes.map((route) => route.lineIdentifier?.id).filter(Boolean))],
  };
  return [{
    ...shared, kind: 'board', stop: shortName(from.commonName), letter: from.stopLetter || '',
    // Buses arrive at one pole (individualStopId); trains are predicted per station.
    stopId: shared.mode === 'bus' ? from.individualStopId : stationId(from),
    alightId: stationId(to), towards: shortName(routes[0]?.directions?.[0]), departs: clock(leg.departureTime),
    alerts: [...new Set((leg.disruptions ?? []).map((item) => item.description).filter(Boolean))],
    lat: from.lat, lon: from.lon,
  }, {
    ...shared, kind: 'ride', stop: shortName(to.commonName),
    names: [from.commonName, ...(leg.path?.stopPoints ?? []).map((stop) => stop.name)]
      .map((name) => shortName(name).replace(/\s*\(.*\)$/, '')),
    minutes: leg.duration, lat: to.lat, lon: to.lon,
  }];
}

export function buildCards(journey) {
  const cards = journey.legs.flatMap((leg, index) => (
    leg.mode.id === 'walking' || leg.mode.id.startsWith('interchange') ? walkCards(leg) : rideCards(leg)
  ).map((card) => ({ ...card, leg: index })));
  const end = journey.legs.at(-1).arrivalPoint;
  cards.push({ kind: 'arrive', stop: shortName(end.commonName), lat: end.lat, lon: end.lon, leg: journey.legs.length });
  return cards;
}

/** Street-level geometry per leg: [lat, lon] pairs. Trains have none; a map is no help in a tunnel. */
export const buildPaths = (journey) => journey.legs.map((leg) => {
  if (!['walking', 'bus', 'tram'].includes(leg.mode.id)) return null;
  try {
    const points = JSON.parse(leg.path.lineString).map(([lat, lon]) => [+lat.toFixed(5), +lon.toFixed(5)]);
    return points.length > 1 ? points : null;
  } catch { return null; }
});

/**
 * Advance progress from one GPS fix. Returns a new progress object. Walking distances follow
 * the street when the path is known; boarding and alighting use straight lines.
 */
export function track(progress, cards, fix, path) {
  const card = cards[progress.index];
  const here = { lat: fix.latitude, lon: fix.longitude };
  const route = card.kind === 'walk' ? path?.map((point) => project(point)) : null;
  const me = route && nearest(route, project([here.lat, here.lon]));
  // Planning from home, or an old position after a tunnel: not on this walk yet, so not off route.
  if (me?.off > ELSEWHERE_METERS && !progress.offRoute) return { ...progress, gap: undefined };
  const onRoute = Boolean(me) && me.off < OFF_ROUTE_METERS + fix.accuracy;
  const ahead = (target) => nearest(route, project([target.lat, target.lon])).at - me.at;
  const gapTo = (target) => (onRoute ? Math.max(0, ahead(target)) : distance(here, target));
  const gap = gapTo(card);
  const next = { ...progress, gap, offRoute: false };
  // A vague fix (tunnel, cell tower) may move the distance but must never change the step.
  if (card.kind === 'arrive' || fix.accuracy > MAX_ACCURACY) return next;
  const go = (index, closest = Infinity) => ({
    ...progress, index, closest, gap: cards[index].leg === card.leg ? gapTo(cards[index]) : distance(here, cards[index]), offRoute: false, enteredAt: fix.timestamp,
  });

  if (card.kind === 'walk') {
    if (card.turn === 'ARRIVE' && gap < ARRIVE_RADIUS) return go(progress.index + 1);
    // Phone slept through a turn, or turns are metres apart: take the nearest one reached.
    let best = progress.index;
    let bestGap = gap;
    for (let index = progress.index + 1; index <= progress.index + LOOKAHEAD; index += 1) {
      if (cards[index]?.kind !== 'walk' || cards[index].leg !== card.leg) break;
      const candidate = distance(here, cards[index]);
      if (candidate < RULES.walk.near && candidate < bestGap) { best = index; bestGap = candidate; }
    }
    if (best !== progress.index) return go(best, bestGap);
    next.offRoute = me ? !onRoute : gap > card.meters + 120 + fix.accuracy;
    // Already past the turn, even if no fix landed on the corner itself.
    let index = progress.index;
    while (onRoute && cards[index].turn !== 'ARRIVE' && ahead(cards[index]) < -Math.max(5, fix.accuracy / 2)) index += 1;
    if (index !== progress.index) return go(index);
    if (next.offRoute) return next;
  }
  const rule = RULES[card.kind];
  next.closest = Math.min(progress.closest ?? Infinity, gap);
  if (next.closest < rule.near && gap > next.closest + Math.max(rule.leave, fix.accuracy / 2)) {
    return go(progress.index + 1);
  }
  return next;
}

export const nextBoard = (cards, index) => cards.slice(index).find((card) => card.kind === 'board');

export const hasLiveTimes = (card) => Boolean(
  card && LIVE_MODES.has(card.mode) && card.stopId && card.lineIds.length,
);

/** /Line/{id}/Route/Sequence/all -> ordered stop lists. */
export const parseRoutes = (line, sequence) => (sequence.orderedLineRoutes ?? [])
  .map((route) => ({ line, name: route.name ?? '', ids: route.naptanIds ?? [] }));

/**
 * Does this train go from our platform to our stop? The API's own `direction` is not
 * reliable (eastbound and westbound District trains are both reported "inbound"), so check
 * that some route visits board, then alight, then the train's destination in that order.
 */
export function serves(prediction, card, routes) {
  const via = /via (Bank|CX|Charing)/i.exec(prediction.towards ?? '')?.[1]?.toLowerCase();
  return routes.some(({ line, name, ids }) => {
    if (line !== prediction.lineId) return false;
    if (via === 'bank' && /via Charing/i.test(name)) return false;
    if (via && via !== 'bank' && /via Bank/i.test(name)) return false;
    // Loops (Circle) visit a stop twice, so try every boarding position.
    return ids.some((id, board) => {
      if (id !== card.stopId) return false;
      const alight = ids.indexOf(card.alightId, board + 1);
      return alight > 0 && ids.indexOf(prediction.destinationNaptanId, alight) >= 0;
    });
  });
}

export function pickArrivals(predictions, card, routes) {
  const seen = new Set();
  return predictions
    .filter((item) => card.lineIds.includes(item.lineId) && (card.mode === 'bus' || serves(item, card, routes)))
    .map((item) => ({
      at: Date.parse(item.expectedArrival),
      line: item.lineName,
      platform: (item.platformName ?? '').replace(' - ', ', ').replace(/^\w{1,2}$/, 'Platform $&'),
      towards: shortName(item.destinationName || item.towards),
      key: item.vehicleId || item.id,
    }))
    .filter((item) => Number.isFinite(item.at) && !seen.has(item.key) && seen.add(item.key))
    .sort((a, b) => a.at - b.at);
}

const due = (at, now) => Math.floor((at - now) / 60000);
const upcoming = (arrivals, now) => (arrivals ?? []).filter((item) => item.at > now - 15000);
const waitText = (minutes) => (minutes < 1 ? 'Due' : `${minutes} min`);

const londonMinutes = (now) => {
  const [hours, minutes] = new Date(now).toLocaleTimeString('en-GB', { timeZone: 'Europe/London' }).split(':');
  return hours * 60 + Number(minutes);
};
/** Has an "HH:MM" London time gone by? Works across midnight. */
const passed = (time, now) => {
  const [hours, minutes] = time.split(':').map(Number);
  const late = (londonMinutes(now) - hours * 60 - minutes + 1440) % 1440;
  return late > 0 && late < 720;
};

/** The platform, if every train seen for this stop used the same one. Still true without signal. */
const knownPlatform = (arrivals) => {
  const platforms = new Set((arrivals ?? []).map((item) => item.platform));
  return platforms.size === 1 ? [...platforms][0] : '';
};

/**
 * Index of the last stop passed. Needs neither signal nor GPS.
 * ponytail: assumes evenly spaced stops and a train that runs to time; a held train shows too far along.
 */
function stopsPassed(card, progress, now) {
  const last = card.names.length - 1;
  if (progress.gap < GET_OFF_METERS) return last - 1;
  const share = (now - (progress.enteredAt ?? now)) / (card.minutes * 60000 || 1);
  return Math.max(0, Math.min(last - 1, Math.floor(share * last)));
}

/** Rows of the line diagram: what was passed, what is next, and always the last two stops. */
export function diagramRows(names, at) {
  const rows = names.slice(at).map((name, index) => ({ name, passed: index === 0 }));
  if (rows.length <= 6) return rows;
  return [...rows.slice(0, 3), { more: rows.length - 5 }, ...rows.slice(-2)];
}

/** One description drives both the glasses HUD and the phone screen. `arrivalsAt`: when they were fetched. */
export function describe({ cards, progress, arrivals, arrivalsAt, arrive, now }) {
  const card = cards[progress.index];
  const board = nextBoard(cards, progress.index + (card.kind === 'board' ? 1 : 0));
  const live = upcoming(arrivals, now);
  const eta = arrive ? `Plan ${arrive}` : '';
  let foot = '';
  if (board) {
    foot = `Then ${board.line}${board.letter ? `, stop ${board.letter}` : ''}`;
    // Arrivals are only ever loaded for the nearest board card.
    const platform = /Platform \S+/.exec(knownPlatform(arrivals))?.[0];
    if (card.kind === 'ride') foot = platform ? `${board.line}, ${platform}` : foot;
    else if (card.kind === 'walk' && live.length) foot += ` · ${waitText(due(live[0].at, now))}`;
  }

  if (card.kind === 'walk') {
    const gap = progress.gap ?? card.meters;
    return {
      icon: card.turn, head: progress.offRoute ? 'Off route' : card.head, big: metres(gap),
      sub: progress.offRoute ? 'Replan on your phone' : card.detail || card.along, foot, eta,
      alert: Boolean(progress.offRoute),
    };
  }
  if (card.kind === 'board') {
    const head = `${card.line}${card.towards ? ` to ${card.towards}` : ''}`;
    const alert = card.alerts.length > 0;
    const place = card.letter ? `Stop ${card.letter}` : card.stop;
    const platform = card.letter ? place : knownPlatform(arrivals) || place;
    if (!live.length && passed(card.departs, now)) {
      // No signal for a while: the planned train has gone, so do not show its time as if it were news.
      return { icon: 'BOARD', head, big: card.mode === 'bus' ? 'Next bus' : 'Next train', sub: `${platform} · check signs`, foot, eta, alert };
    }
    if (!live.length) {
      return { icon: 'BOARD', head, big: card.departs, sub: `Scheduled · ${platform}`, foot, eta, alert };
    }
    const age = now - (arrivalsAt ?? now);
    if (age > STALE_MS) {
      return {
        icon: 'BOARD', head, big: `~${waitText(due(live[0].at, now))}`,
        sub: `${card.letter ? place : live[0].platform || place} · ${Math.round(age / 60000)} min old`, foot, eta, alert,
      };
    }
    const later = live.slice(1, 3).map((item) => Math.max(0, due(item.at, now)));
    return {
      icon: 'BOARD', head, big: waitText(due(live[0].at, now)),
      sub: [card.letter ? place : live[0].platform || place, later.length ? `then ${later.join(', ')} min` : '']
        .filter(Boolean).join(' · '),
      foot, eta, alert,
    };
  }
  if (card.kind === 'ride') {
    const left = Math.ceil(card.minutes - (now - (progress.enteredAt ?? now)) / 60000);
    const soon = left <= 2 || (progress.gap ?? Infinity) < GET_OFF_METERS;
    const known = card.names?.length > 1;
    const at = known ? stopsPassed(card, progress, now) : 0;
    const stops = known ? card.names.length - 1 - at : 0;
    return {
      icon: 'ALIGHT', head: soon ? 'Get off soon' : 'Get off at', big: card.stop,
      // Underground there is no GPS, so this is a timetable estimate and says so.
      sub: [stops ? `${stops} stop${stops === 1 ? '' : 's'}` : '', left > 0 ? `about ${left} min left` : 'check station signs'].filter(Boolean).join(' · '),
      foot, eta, alert: soon, diagram: known ? diagramRows(card.names, at) : null,
    };
  }
  return { icon: 'ARRIVE', head: 'You have arrived', big: card.stop, sub: '', foot: '', eta: '', alert: false };
}

/** Line on the phone's step list. */
export function cardText(card) {
  if (card.kind === 'walk') {
    return card.turn === 'ARRIVE' ? `Walk to ${card.detail}` : [card.head, card.detail].filter(Boolean).join(', ');
  }
  if (card.kind === 'board') {
    return `${card.line}${card.towards ? ` towards ${card.towards}` : ''} from ${card.stop}`
      + (card.letter ? ` (stop ${card.letter})` : '');
  }
  return card.kind === 'ride' ? `Get off at ${card.stop}` : `Arrive at ${card.stop}`;
}

const RAIL = new Set(['tube', 'dlr', 'overground', 'elizabeth-line', 'national-rail', 'tram']);

/** HTTP 300 body -> which field is ambiguous and readable choices, stations first. */
export function parseChoices(body) {
  for (const field of ['from', 'to']) {
    const block = body[`${field}LocationDisambiguation`];
    if (!block || block.matchStatus === 'identified') continue;
    const options = (block.disambiguationOptions ?? []).map(({ parameterValue, place }) => {
      const [area, ...rest] = (place.commonName ?? parameterValue).split(', ');
      const modes = place.modes ?? [];
      const rail = modes.some((mode) => RAIL.has(mode));
      return {
        q: parameterValue, label: rest.join(', ') || area, rank: rail ? 0 : 1,
        area: [rest.length ? area : '', rail ? 'station' : modes.includes('bus') ? 'bus stop' : ''].filter(Boolean).join(' · '),
      };
    });
    return { field, options: options.sort((a, b) => a.rank - b.rank).slice(0, 12) };
  }
  return { field: 'to', options: [] };
}

/** Accept a dictated sentence: "Hey Memo, find me a route to the British Museum" -> "the British Museum". */
export const placeFromCommand = (text) => text.trim().replace(
  /^(?:(?:hey|hi)\s+memo\b[\s,.!]*)?(?:(?:please|can you|could you)\s+)*(?:(?:find|show|get|give)(?:\s+me)?(?:\s+(?:a|the))?\s+(?:route|way|directions?)|navigate(?:\s+me)?|directions?|route|take me|how do i get|i want to go)\s+to\s+(.+?)[\s.?!]*$/i,
  '$1',
);

/** TfL plans journeys inside this box only; a fix outside it can never work as a start. */
export const inLondon = ({ latitude, longitude }) => (
  latitude > 51.2 && latitude < 51.75 && longitude > -0.65 && longitude < 0.4
);

/** ASP.NET rejects these characters in a URL path even when percent-encoded. */
export const pathText = (text) => encodeURIComponent(text.replace(/[<>*%&:\\?/#+]/g, ' ').replace(/\s+/g, ' ').trim());

// Stands in for the MemoMind App when examples/tfl-nav runs as an ordinary web page.
// Same calls as the Web SDK, served by the browser. There are no glasses, so drawing stays on the page.
const PREFIX = 'london-nav.';
const CODES = { 1: 'SYSTEM_PERMISSION_DENIED', 2: 'POSITION_UNAVAILABLE', 3: 'TIMEOUT' };

function createGMPlugin() {
  const geo = navigator.geolocation;
  const options = ({ timeoutMs }) => ({ enableHighAccuracy: true, timeout: timeoutMs });
  const toFix = ({ coords, timestamp }) => ({
    latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy, timestamp,
  });
  const toError = ({ code, message }) => Object.assign(new Error(message), { code: CODES[code] });
  const done = async () => ({});
  let onPosition = () => {};
  let onError = () => {};
  return {
    ready: done,
    close() {},
    runtime: {
      getCapabilities: async () => ({
        methods: ['storage.get', 'storage.set', ...(geo ? ['location.getCurrentPosition', 'location.watchPosition'] : [])],
      }),
    },
    location: {
      getCurrentPosition: (params) => new Promise((resolve, reject) => {
        geo.getCurrentPosition((position) => resolve(toFix(position)), (error) => reject(toError(error)), options(params));
      }),
      async watchPosition(params) {
        const id = geo.watchPosition((position) => onPosition(toFix(position)), (error) => {
          // A browser watch survives a timeout or a lost signal by itself; only a refusal is final.
          if (error.code === error.PERMISSION_DENIED) onError({ error: toError(error) });
        }, options(params));
        return { watchId: String(id) };
      },
      clearWatch: async (id) => geo.clearWatch(Number(id)),
      onPosition(listener) { onPosition = listener; },
      onError(listener) { onError = listener; },
    },
    // localStorage throws when the browser blocks site data; the page treats a rejection as "not saved".
    storage: {
      get: async (key) => ({ value: JSON.parse(localStorage.getItem(PREFIX + key)) }),
      set: async (key, value) => localStorage.setItem(PREFIX + key, JSON.stringify(value)),
      remove: async (key) => localStorage.removeItem(PREFIX + key),
    },
    device: { onButton() {}, onConnection() {} },
    display: { createPage: done, updateImageLz4: done, updateImage: done, closePage: done },
  };
}

document.getElementById('sample').addEventListener('click', () => {
  for (const [id, value] of [['from', 'SE1 7PB'], ['to', 'EC3N 4AB']]) {
    const input = document.getElementById(id);
    input.value = value;
    input.dispatchEvent(new Event('input'));
  }
  document.getElementById('search').requestSubmit();
});
// Leaving the page stops the journey; coming back with the Back button must start the page afresh.
window.addEventListener('pageshow', (event) => { if (event.persisted) window.location.reload(); });

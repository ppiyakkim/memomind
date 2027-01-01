# London Nav for MemoMind

London door-to-door navigation on the glasses: a 3D view of the next turn for walking, buses and trams,
live arrivals on your platform, and where to get off. Runs on the existing **GM Web Bridge** GMP (`com.gm.example.web-bridge`).

1. Enter a destination (station, postcode, address or place). A sentence also works, including
   one from the phone keyboard's dictation: "find me a route to the British Museum".
2. Leave "Starting from" empty to use the phone's location, then pick a route.
3. Walking steps advance by GPS. Press the glasses button once for the next step, twice for the
   previous one. Underground there is no GPS, so use the button after you board or change.

No API key is needed. Routes and arrivals come from TfL, streets from OpenFreeMap; if the map
cannot load, the route line is still drawn. Keep the credits in `index.html`, including the
ones right under the map. OpenFreeMap allows at most 4 parallel requests and 50 MB per saved area. Only trains whose
route visits your stop are shown; see `serves()` in `nav.js`.

On trains the glasses show a diagram of the stops left. There is no GPS or reliable internet
underground, so it moves by the timetable and a delayed train will be behind it: check the
station signs. Times for later trains and streets for later walks are fetched at the start;
old times are marked with `~` and their age.

| File | Purpose |
| --- | --- |
| `nav.js` | Steps, GPS progress, arrivals filter, wording. Tune the GPS distances in `RULES` |
| `map.js` | Street tiles, position along the route, 3D view. Camera constants are at the top |
| `hud.js` | Glasses drawing and LZ4 |
| `plugin.js` | Phone UI, TfL requests, Bridge. `zoom` in `mapView()` widens the view for buses |

From `PhoneSDK`:

```sh
node --test tools/test/tfl-nav.test.mjs
node tools/run-browser-studio.mjs --plugin examples/tfl-nav
node tools/build-mmpkg.mjs examples/tfl-nav dist/tfl-nav-0.4.3.mmpkg
```

`node tools/tfl-nav-demo/build.mjs` builds the same app as one web page for phones without glasses,
`dist/tfl-nav-demo/index.html`. Serve it over HTTPS: browsers give no location to other pages.

The simulators report a fixed position in Shanghai, so type a London starting point there.

"Hey Memo" cannot open or command this plugin: the public SDK has no wake-word or assistant API.
Unofficial app. TfL does not allow its branding in third-party apps, so keep its name and roundel
out of the app's name and icon, and do not add the official line colours. The Tube map design needs its own TfL licence; the line diagram here
is a plain list of stops and must not be restyled to look like it.

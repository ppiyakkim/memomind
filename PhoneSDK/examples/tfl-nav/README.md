# TfL MemoMind Edition

London door-to-door navigation on the glasses: walking turns, live arrivals on your platform,
and where to get off. Runs on the existing **GM Web Bridge** GMP (`com.gm.example.web-bridge`).

1. Enter a destination (station, postcode, address or place). A sentence also works, including
   one from the phone keyboard's dictation: "find me a route to the British Museum".
2. Leave "Starting from" empty to use the phone's location, then pick a route.
3. Walking steps advance by GPS. Press the glasses button once for the next step, twice for the
   previous one. Underground there is no GPS, so use the button after you board or change.

No API key is needed. TfL limits anonymous requests, so a large public release should register
for one. Only trains whose route visits your stop are shown; see `serves()` in `nav.js`.
The "Get off soon" warning underground is a timetable estimate, not a position.

| File | Purpose |
| --- | --- |
| `nav.js` | Steps, GPS progress, arrivals filter, wording. Tune the GPS distances in `RULES` |
| `hud.js` | Glasses drawing and LZ4 |
| `plugin.js` | Phone UI, TfL requests, Bridge |

From `PhoneSDK`:

```sh
node --test tools/test/tfl-nav.test.mjs
node tools/run-browser-studio.mjs --plugin examples/tfl-nav
node tools/build-mmpkg.mjs examples/tfl-nav dist/tfl-nav-0.1.0.mmpkg
```

The simulators report a fixed position in Shanghai, so type a London starting point there.

"Hey Memo" cannot open or command this plugin: the public SDK has no wake-word or assistant API.
Unofficial app. TfL's name and roundel are trademarks; get permission before a public release.

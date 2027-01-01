# London Nav 1.0.0: MemoSpace submission

Copy each part into the matching section of the developer workspace form. `[FILL IN]` is for the developer only.
Form and image rules: <https://open-platform.memo-mind.com/docs/ship/materials/?lang=en> (read 1 January 2027).

## 1. Candidate package

- Version: `1.0.0`
- File: the ZIP that Desktop Studio makes from **London Nav** and **GM Web Bridge**. Not the `.mmpkg` alone, and not a ZIP made by hand.

1. On a Mac or Windows computer, open Studio from `Studio/` and choose **Import workspace** with this repository's folder.
2. Select London Nav for the phone and GM Web Bridge for the glasses.
3. Wait for packaging, scan the QR code with the MemoMind App, and run the tests in section 4 on real glasses.
4. Click the **Path** row beside the QR code. Upload that same ZIP without repacking it.

## 2. App information

| Field | Text |
| --- | --- |
| App name | London Nav |
| App ID | `io.github.ppiyakkim.london-nav` |
| Category | Travel & Mobility |
| Language | English |
| Price | Free, no subscription |
| Developer name and legal entity | [FILL IN] |
| Support, privacy and security contact | [FILL IN] |

**Short description**

Door-to-door London directions on your glasses: the next turn in 3D, live arrivals at your platform, and where to get off.

**Full description**

London Nav guides you across London by foot, Tube, bus, train, tram and river bus.

On your phone, enter where you are going and pick a route. On your glasses, see one thing at a time: the next turn and how far it is, the next train and its platform, or the stops left before you get off.

- Walking: a simple 3D view of the road ahead. Steps move on as you walk.
- Waiting: live arrivals for trains and buses that go to your stop.
- Riding: a list of the stops left and where to get off.
- Underground: times and streets are saved at the start, so directions continue without a signal. Older times are marked with their age, and the train position is estimated from the timetable.
- Hands-free: press the glasses button once for the next step, twice for the previous one.

No account is needed. Requires an internet connection to plan a route. Covers London only. Unofficial app, not affiliated with or endorsed by Transport for London. Powered by TfL Open Data. Map © OpenMapTiles, data from OpenStreetMap.

**Release notes**

First version: route planning by public transport and on foot, 3D walking directions, live arrivals, stops left on trains and buses, and directions that continue without a signal.

**Images**

| Form field | File |
| --- | --- |
| Color icon | `icon-color.png` (192 × 192) |
| Linear icon | `icon-line.png` (192 × 192) |
| Glasses screenshots | `glasses-1-walk.png` to `glasses-5-arrive.png` (600 × 350) |
| Recommendation image | `recommendation.png` (700 × 526, drawn background) |

The screenshots are this version's own output in the Browser Studio simulator, recolored to the green in the guidelines. They are not photos through the glasses.

## 3. Permissions and data

| Permission | Required | Why |
| --- | --- | --- |
| `network` | Yes | Routes and arrivals from TfL, map squares from OpenFreeMap |
| `display` | Yes | Directions on the glasses |
| `location.foreground` | No | Start from the current place and move walking directions along |
| `device.events` (button, connection) | No | Change step with the glasses button, notice a disconnection |
| `storage` | No | Recent places and the current journey |

No microphone, camera, contacts, health data, AI, advertising, analytics or account. No developer server and no remote configuration.

| Data | Used for | Goes to | Kept |
| --- | --- | --- | --- |
| Precise location, when allowed | Starting point, progress on the walk | TfL, rounded to about 10 m, when it is the starting point. Progress is worked out on the phone | Not stored as location history |
| Typed start and destination | Route planning | TfL | Last 5 destinations, on the phone, until deleted in the app |
| Current journey | Resuming after the app closes | Nobody | On the phone. Deleted by "End journey", or at the next opening after 3 hours |
| Stops and lines on the route | Live arrivals | TfL | Not stored |
| Map squares around the route | Drawing streets | OpenFreeMap | In memory only |

| Third party | Receives | Where | Privacy policy |
| --- | --- | --- | --- |
| Transport for London | The data above, and the phone's IP address | UK | <https://tfl.gov.uk/corporate/privacy-and-cookies/> |
| OpenFreeMap (Hyperknot Software Kft., Hungary) | Map square numbers and IP address. Its policy says access logs hold no IP addresses and are deleted after 7 days | Germany and Finland, delivered worldwide by Cloudflare | <https://openfreemap.org/privacy/> |

The full privacy policy and terms of use are inside the app, at the bottom of the page. Use the same text for the agreement in the form.

## 4. Review test instructions

No sign-in. The phone must be able to reach `api.tfl.gov.uk` and `tiles.openfreemap.org`. Testers outside London must type a London starting point.

| Test | Do this | Expected |
| --- | --- | --- |
| Main flow | Starting from `SE1 7PB`, destination `EC3N 4AB`, Find routes, choose a route with a train | Phone and glasses show the first turn |
| Steps | Press the glasses button once, then twice quickly. Or use Next step and Previous on the phone | One step forward, then one back |
| Train | Tap the step that starts with the line name, then "Get off at…" | Live arrivals, then the stops left |
| Location denied | Deny location, leave Starting from empty, search | A message asks for a typed starting point. Typed places still work |
| Outside London | Allow location outside London, leave Starting from empty, search | "You are outside London" |
| No internet | Start a journey, then turn the phone's internet off | Directions continue. Arrival times show their age |
| Glasses disconnected | Disconnect during a journey, then reconnect | Phone says the glasses are disconnected and continues. The glasses fill in again after reconnection |
| Resume | Close the app during a journey and open it within 3 hours | The same step returns |
| Delete data | Privacy policy, Delete recent places | The list is empty, also after reopening |
| Stop | End journey | Glasses clear, location stops, start page returns |

**Known limitations**

- London only, English only.
- Underground there is no GPS, so the train position comes from the timetable. A delayed train will be behind it.
- Live arrivals depend on TfL. Some services have none, and the app then shows the planned time.
- Directions may stop updating while the phone is locked. This depends on the phone and App version.
- The app does not open by voice. The phone keyboard's dictation works in both fields.

**Tested so far:** automated tests and the Browser Studio simulator with live TfL data. **Not yet tested:** Desktop Studio, a real phone with real glasses, a real Tube journey. Update this line before submitting.

## 5. Before pressing submit

- [ ] Developer name, legal entity and contact filled in, and identity verification done if the workspace asks for it
- [ ] Section 4 passed on real glasses with the exact ZIP being uploaded
- [ ] Free TfL open data account created with accurate details: <https://api-portal.tfl.gov.uk/signup>. The licence says it applies from the date of registration. Do not put a key in the app: everyone can read it there, and it would share one limit between all users
- [ ] Current TfL terms compared with the table in section 6: <https://tfl.gov.uk/corporate/terms-and-conditions/transport-data-service>
- [ ] MemoMind confirmed that the stock GM Web Bridge is accepted as the glasses component
- [ ] MemoMind platform terms and data processing agreement read, and the agreement preview matches the app

## 6. TfL data terms, checked against the app

Checked 1 January 2027. TfL's own terms page refuses automated access, so this uses a full copy from October 2019
(<https://www.kaggle.com/datasets/hmavrodiev/london-bike-sharing-dataset>) and TfL's current developer portal
(<https://api-portal.tfl.gov.uk/products>). TfL can change the terms without notice.

| Condition | In the app |
| --- | --- |
| Commercial use, and use inside your own app, is allowed | Free app |
| Show "Powered by TfL Open Data" and the OS and Geomni notices | At the bottom of every page |
| Follow the design and branding guidelines: no logos, roundel or TfL names in the app name | None used. Neutral line colors, plain list of stops |
| Do not suggest official status or endorsement | "Unofficial app, not affiliated with or endorsed by TfL" |
| At most 300 (2019 copy) or 500 (later sources) calls a minute per feed | See the next row |
| Without a key, 50 requests a minute | Each phone calls TfL itself. 5 and 9 requests were counted in about the first 45 seconds of two journeys, search included |
| Do not extract data from the Oyster, Congestion Charging and Santander Cycles websites | Not used |
| Accurate details on registration | Done by the developer |

Not known: whether TfL counts the 50 requests per phone or per internet address. Phones sharing one address could then reach it together. The app reports the limit and keeps the current directions.

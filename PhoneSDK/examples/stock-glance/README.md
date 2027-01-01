# Stock Glance

A stock watchlist for the glasses. The phone page owns the watchlist, API key
and quotes; the existing `web_bridge` GMP draws the screen and reports input.

| Glasses input | Action |
| --- | --- |
| Turn left / head up, turn right / head down | Previous / next symbol |
| Single click | Switch between the list and the detail page |
| Double click | Refresh |

## Data

Quotes come from the [Twelve Data](https://twelvedata.com) `time_series`
endpoint. Each user enters their own API key on the phone page. One refresh
costs one credit per symbol. The watchlist is limited to 8 symbols and refreshes
every five minutes during US regular hours, which fits the free plan (8 credits
a minute, 800 a day). Korean symbols such as `005930:KRX` are end-of-day data
and need a paid plan. To use another provider, replace `fetchQuotes` and
`parseResponse` in `market.js` and the `connect-src` host in `index.html`.

## Files

- `market.js`: requests, validation, market hours, formatting
- `screen.js`: glasses layout and GRAY_4 packing
- `plugin.js`: state, storage, phone page, input, transfer to the glasses
- `lz4.js`: copied from `image-viewer`

## Run, test and package

From `PhoneSDK/`:

```sh
node tools/run-browser-studio.mjs --plugin examples/stock-glance
node --test tools/test/stock-glance.test.mjs
node tools/build-mmpkg.mjs examples/stock-glance dist/stock-glance-0.1.0.mmpkg
```

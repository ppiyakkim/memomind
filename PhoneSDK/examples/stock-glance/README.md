# Stock Glance

Ask "삼성전자 주가 얼마야?" and read the answer on the glasses, or keep a
watchlist there. The phone page owns all state; the existing `web_bridge` GMP
draws the screen and reports input. There is no app server and no running cost:
the phone calls each service directly with the user's own free API keys.

| Glasses input | Action |
| --- | --- |
| Long press | Ask by voice (up to 6 seconds; click to finish early) |
| Turn left / head up, turn right / head down | Previous / next symbol |
| Single click | Switch list and detail, or dismiss an answer |
| Double click | Refresh |

The SDK has no hook into the built-in MemoMind assistant, so a question only
works while this plugin is open.

## Services

Every key is optional; a missing key disables only its own row.

| Key | Used for | Free plan |
| --- | --- | --- |
| Gemini | Finding which stock a question is about | Free tier; Google may use the input to improve its products |
| data.go.kr, 금융위원회_주식시세정보 | Korea, e.g. `005930` or `삼성전자` | Closing price, published the next business day |
| Twelve Data | US, e.g. `AAPL` | 8 credits a minute, 800 a day |
| Alpha Vantage | `.LON` `.TRT` `.DEX` `.BSE` `.SHH` `.SHZ` | 25 requests a day, closing price |

Gemini only identifies the stock. Prices always come from the market data
services. Tokyo and Hong Kong have no free source that a phone can call, so
questions about those companies resolve to a US ADR when there is one.

Check each service's terms before publishing. Free plans are generally for
personal use, and the Korean data requires naming its source, which the detail
screen and the phone page do.

## Files

- `market.js`: providers, validation, market hours, formatting
- `ask.js`: question to stock, through Gemini when needed
- `screen.js`: glasses layout and GRAY_4 packing
- `plugin.js`: state, storage, phone page, input, recording, transfer
- `lz4.js`: copied from `image-viewer`; `vendor/` Opus files come from
  `tools/sync-audio-playback.mjs`

## Run, test and package

From `PhoneSDK/`:

```sh
node tools/run-browser-studio.mjs --plugin examples/stock-glance
node --test tools/test/stock-glance.test.mjs
node tools/build-mmpkg.mjs examples/stock-glance dist/stock-glance-0.2.0.mmpkg
```

Browser Studio has no glasses microphone. Type the question there instead.

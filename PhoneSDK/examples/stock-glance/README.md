# Stock Glance

Ask "도요타 주가 얼마야?" and read the closing price and up to four headlines on
the glasses, or keep a watchlist there. Covers the exchanges Yahoo Finance does.
The phone page owns all state; the existing `web_bridge` GMP draws the screen
and reports input.

| Glasses input | Action |
| --- | --- |
| Long press | Ask by voice (up to 6 seconds; click to finish early) |
| Turn left / head up, turn right / head down | Previous / next company |
| Single click | List, then news, then chart; finishes or dismisses a question |
| Double click | Refresh |

The SDK has no hook into the built-in MemoMind assistant, so a question only
works while this plugin is open.

## How it works

- **Prices and news** come from Yahoo Finance, the source behind `yfinance`.
  Yahoo does not allow calls from a web page, so they pass through the small
  stateless function in [`stock-glance-relay`](../stock-glance-relay/README.md).
- **Tickers and English names** need no key. **Korean text and voice** use the
  user's own free Gemini key to identify the company. Google may use free-tier
  input to improve its products.
- Gemini never supplies a price, and a symbol it suggests is used only when the
  company name from Yahoo agrees.
- A price is the close of the last completed session. Headlines are in English.

Yahoo's interface is unofficial and meant for personal use. It can change or
stop without notice; get a licensed data source before a public release.

## Run and test

From `PhoneSDK/`, in two terminals:

```sh
node examples/stock-glance-relay/api/stock.mjs
node tools/run-browser-studio.mjs --plugin examples/stock-glance
```

```sh
node --test tools/test/stock-glance.test.mjs
```

Browser Studio has no glasses microphone. Type the question there instead.

## Package

The source points at the local relay, which a phone cannot reach. Deploy the
relay, put its address in `RELAY` (`market.js`) and in `connect-src`
(`index.html`), then:

```sh
node tools/build-mmpkg.mjs examples/stock-glance dist/stock-glance-0.3.0.mmpkg
```

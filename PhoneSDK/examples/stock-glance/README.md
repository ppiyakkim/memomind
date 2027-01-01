# Stock Glance

Ask "How much is Toyota?" and read the closing price and up to four headlines on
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
- **Tickers and simple English questions** need no key. **Voice and other
  languages** use the
  user's own free Gemini key to identify the company. Google may use free-tier
  input to improve its products.
- Gemini never supplies a price, and a symbol it suggests is used only when the
  company name from Yahoo agrees.
- A price is the close of the last completed session. Headlines are in English.

English is the default language; the phone page can switch to Korean.

## Not ready for distribution

This version is a local prototype. [Yahoo's terms](https://legal.yahoo.com/us/en/yahoo/terms/otos/index.html)
prohibit automated access without prior permission and redistribution of its
content. Do not host the relay or publish a package until the data source is
replaced with one whose license covers this use, or Yahoo gives permission.

The [platform terms](https://open-platform.memo-mind.com/terms/?lang=en) also
need an answer from MemoMind before submission: section 6.3 lists "financial"
among prohibited regulated functions, and 5.12 restricts asking for API keys.
Gemini's unpaid tier may not serve users in the EEA, Switzerland or the UK.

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

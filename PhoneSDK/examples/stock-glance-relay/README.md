# Stock Glance relay

One stateless function that lets the Stock Glance page read Yahoo Finance. It
stores nothing, needs no keys and accepts only two lookups, so it is not an open
proxy:

- `GET /api/stock?symbols=AAPL,7203.T`: closing prices, up to 8 symbols
- `GET /api/stock?q=toyota`: one company with up to 4 headlines

Run it with `node api/stock.mjs`. It is for local prototyping only: Yahoo's terms
prohibit automated access without prior permission and redistribution of its
content, so do not host it. See the [app's README](../stock-glance/README.md).

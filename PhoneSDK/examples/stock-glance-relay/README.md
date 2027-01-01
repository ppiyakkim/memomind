# Stock Glance relay

One stateless function that lets the Stock Glance page read Yahoo Finance. It
stores nothing, needs no keys and accepts only two lookups, so it is not an open
proxy:

- `GET /api/stock?symbols=AAPL,7203.T`: closing prices, up to 8 symbols
- `GET /api/stock?q=toyota`: one company with up to 4 headlines

Run it locally with `node api/stock.mjs`. To host it, create a Vercel project
with this folder as its root directory; no build step or settings are needed.
Complete answers are cached for 10 minutes. The Vercel Hobby plan is free for
non-commercial use. Yahoo may limit requests from shared cloud addresses, so
check the deployed address before building the package.

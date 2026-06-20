# Stock Market (WSE / TIX API)

The World Stock Exchange is a strong mid/late-game income source and one of the cleaner systems to
automate — especially once you own **4S Market Data**, which exposes each stock's forecast.

## Access tiers (buy these first)

Trading from scripts requires API access, purchasable once and **kept across augmentation
installs**:

| Unlock | Function | Enables |
| --- | --- | --- |
| WSE account | `ns.stock.purchaseWseAccount()` | Manual trading exists |
| TIX API | `ns.stock.purchaseTixApi()` | Script trading (`buyStock`, etc.) |
| 4S Market Data | `ns.stock.purchase4SMarketData()` | Forecast/volatility visible in UI |
| 4S Data TIX API | `ns.stock.purchase4SMarketDataTixApi()` | `getForecast`/`getVolatility` in scripts |

Check with `ns.stock.hasWseAccount()`, `hasTixApiAccess()`, `has4SData()`, `has4SDataTixApi()`
(0.05 GB each). Without 4S, you must estimate forecast yourself from price history.

## Core mechanics

- **Price updates every ~6 seconds** (~4s with accumulated offline time). Whether a stock ticks up
  or down is random, biased by hidden per-stock properties.
- **Forecast** = probability the stock rises next tick (e.g. 0.65 = 65% up). A **second-order
  forecast** is the hidden target the forecast drifts toward; it's never directly readable.
- **Spread:** every stock has an **ask price** (what you pay to buy long) and a lower **bid price**
  (what you receive selling long); the "price" is their average. Shorts reverse this. The spread
  plus a **flat commission per transaction** means high-frequency trading loses to fees — trade in
  meaningful size, not tiny rapid orders.
- **Long vs short:** Long profits when price rises; short profits when price falls. Shorts have
  limited upside and unlimited downside (a deep-underwater short can take your money negative).
  Shorting unlocks later in the game.

## Trading API

| Function | RAM | Use |
| --- | --- | --- |
| `ns.stock.getSymbols()` | 2.0 | All stock symbols |
| `ns.stock.getPrice/getAskPrice/getBidPrice(sym)` | 2.0 | Prices |
| `ns.stock.getPosition(sym)` | 2.0 | `[longShares, avgLongPx, shortShares, avgShortPx]` |
| `ns.stock.getMaxShares(sym)` | 2.0 | Position cap for that stock |
| `ns.stock.getForecast(sym)` | 2.5 | P(up) — **needs 4S TIX** |
| `ns.stock.getVolatility(sym)` | 2.5 | Max per-tick move — **needs 4S TIX** |
| `ns.stock.buyStock/sellStock(sym, n)` | 2.5 | Open / close **long** |
| `ns.stock.buyShort/sellShort(sym, n)` | 2.5 | Open / close **short** |
| `ns.stock.getPurchaseCost/getSaleGain(sym, n, pos)` | 2.0 | Fee-aware quote |
| `ns.stock.placeOrder/cancelOrder/getOrders` | 2.5 | Limit/Stop orders (unlock later) |

These functions are pricey in RAM (2–2.5 GB each) — a trading bot is one script holding the
position state, not many tiny workers.

## Canonical 4S strategy

With 4S data the loop is simple and profitable:

1. Each tick (`await ns.stock.nextUpdate()` — 0 GB, fires when prices update), for every symbol read
   `getForecast(sym)` and `getPosition(sym)`.
2. **Buy long** the stocks with forecast comfortably above 0.5 (e.g. > 0.55), sized to
   `getMaxShares` and a per-stock budget fraction, but only when expected gain beats commission.
3. **Sell** any held long whose forecast drops back toward/below 0.5. (Symmetrically, short
   stocks with forecast < 0.45 once shorting is unlocked.)
4. Keep a cash reserve so other systems (augs, servers) aren't starved.

Use `nextUpdate()` rather than a fixed `sleep` so you act exactly once per price tick. Without 4S,
maintain a rolling price history per symbol and estimate forecast from the up/down ratio before
trading — lower edge, but works.

## Interaction with hacking

`ns.hack`/`ns.grow` accept `{ stock: true }`. Hacking a server whose company has a stock nudges
that stock's forecast **down**; growing nudges it **up**. A combined hacking+trading bot can lean
its HGW activity to push stocks it's positioned in, but the effect is gradual and secondary —
don't over-engineer around it early.

## Source of truth

- `src/StockMarket/` — stock definitions, price/forecast update logic, commission, spread.
- `NetScriptDefinitions.d.ts` — the `TIX`/`ns.stock` interface and exact signatures.
- In-game doc: `src/Documentation/doc/en/basic/stockmarket.md`.

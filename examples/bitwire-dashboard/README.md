# bitwire-dashboard

A live Bitburner dashboard that runs in your terminal, driven from Node over
[BitWire](../../docs/bitwire-game-api.md).

This is the sample app for the [BitWire SDK](../../docs/bitwire-sdk.md). It is small on purpose —
about 200 lines across two files — but it exercises the whole surface you actually need: the
handshake, typed one-shot calls, a feature you may not own, a live subscription, and a clean
shutdown.

```
Bitburner — live over BitWire   every 1000ms

  Money      $1.371b
  Hacking    417
  Home RAM   [#############-----------] 35.20GB / 64.00GB
  Processes  3 on home

  PID     THREADS  SCRIPT
  31            1  arcade/arcade.js
  44            1  remoteApi/remote-api.js
  12            1  solve-contracts.js

  Ctrl-C to stop
```

## The one thing to understand first

**The game dials you.** A browser cannot listen on a port, so the in-game script is the WebSocket
*client* and this app is the *server*. There is no `connect()` in the code below, and no reconnect
loop — you bind a port and wait, and when the game goes away you wait again. The backoff lives in
the game script.

That inversion is why `onGame()` exists and why it fires more than once. Everything per-session
gets set up in that callback.

## Run it

**1. Start the API in the game.** In Bitburner:

```
run remoteApi/remote-api.js
```

On first run it mints a token, writes it to `home:remote-api.token.txt`, and prints it to the
terminal exactly once. Copy it. The token itself never crosses the wire — only an HMAC of a
per-connection nonce does.

**2. Build the SDK** (this app consumes it through a `file:` dependency, so it needs `dist/`):

```bash
npm --prefix ../../sdk install && npm --prefix ../../sdk run build
```

**3. Run the dashboard:**

```bash
npm install && BB_TOKEN=<your-token> npm start
```

It binds `127.0.0.1:12526` and waits. The game connects on its own; if it was already running,
restart the script so it re-dials.

### Options

| Flag | Default | What it does |
|---|---|---|
| `--token <t>` | `$BB_TOKEN` | The shared secret. Prefer the env var — a flag lands in your shell history. |
| `--port <n>` | `12526` | Must match the `--url` port the in-game script dials. |
| `--interval <ms>` | `1000` | Requested poll interval. The game clamps it up to its own `minIntervalMs`. |

```bash
npm start -- --port 12526 --interval 500
```

Port **12526**, not 12525 — filesync owns 12525 and the two would fight over the connection.

## What each part demonstrates

| File | Concern |
|---|---|
| [`src/main.ts`](src/main.ts) | Lifecycle: listen, handshake, per-session setup, shutdown |
| [`src/dashboard.ts`](src/dashboard.ts) | The snapshot spec and the renderer |

**Typed calls.** `game.ns` is the real ns API with real overloads. `await game.ns.getPlayer()`
returns a typed `Player`, not `unknown`.

**Sentinels.** `JSON.stringify(Infinity)` is `null`, so a maxed-out cost would silently become
`null` on any hand-rolled JSON-RPC client. The game encodes it as `{"$n":"Infinity"}` and the SDK
revives it. The app prints the hacknet upgrade cost specifically to show that working. `Map`,
`Set`, and byte arrays get the same treatment.

**Content you may not own.** BitWire grants access to `ns` — it does not unlock Source-Files.
Without SF-4, `singularity.*` throws in-game and the throw arrives as a `-32000` carrying the
game's own message. The app catches it and prints "unavailable" instead of dying. This is the
difference between a tool that runs on someone else's save and one that does not.

**Subscriptions.** `game.every()` is the point of the protocol. Each value in the spec is a lambda
handed a *recording* `ns`: it runs once, locally, capturing the single call it makes and sending
nothing. That captured path is what the game replays on its own timer — so the tick is typed by the
lambda's own return type and you never hand-write a call spec.

Three details the app handles that are easy to get wrong:

- The interval you ask for is **clamped up**, not rejected. Read `dash.intervalMs` back.
- Ticks are **fault-isolated per entry**. One failing call lands in `tick.errors` under its key; the
  rest of the tick is still good. Don't discard the frame.
- A **gap is normal**. With `dedupe: true`, `gap.dedup` just means nothing changed and the game
  saved you a frame. `gap.dropped` and `gap.stalled` are the ones worth watching — they mean the
  channel is under strain.

Blocking and unbounded paths (`weaken`, `grow`, `hack`) are refused inside `every` outright, with
no override. A timer firing `ns.weaken` every second is a channel-death machine. For those, use
`game.ns.weaken.detached(...)`, which runs in a worker and is genuinely cancellable.

## Game-side RAM

`remote-api.js` allocates 8 GB flat via `ns.ramOverride(8)`, and grows from there to cover the peak
of whatever you poll. This dashboard polls three cheap paths, so it stays at the floor. Polling the
`singularity.*` surface is what makes that number climb into the tens of GB.

## Troubleshooting

**Nothing connects.** The game dials *you*, so check the game side: is `remoteApi/remote-api.js`
actually running, and is its `--url` port the same one this app bound? Restart the in-game script
after starting this app.

**`BitWirePlainAuthRefusedError`.** The game offered cleartext auth, which it only does when its
page context has no `crypto.subtle` — a self-hosted plain-HTTP deployment. Refusing by default is
what keeps the token off the wire. Serve the game over HTTPS, or pass `allowPlain: true` knowing
what it costs.

**Handshake fails on the token.** Re-read `home:remote-api.token.txt`. Installing augmentations
kills every script without reloading the page, and nothing restarts the API — point
`Settings.AutoexecScript` at it if you want it back automatically.

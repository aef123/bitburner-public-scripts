# bitburner-bitwire-client

Typed external client for **BitWire**, the user-space Bitburner Remote API. Drive the entire `ns`
API from Node, in TypeScript, with real types and real overloads.

Docs: [`docs/bitwire-sdk.md`](../docs/bitwire-sdk.md) for this package,
[`docs/bitwire-game-api.md`](../docs/bitwire-game-api.md) for the protocol and the in-game half.
A runnable sample app lives in [`examples/bitwire-dashboard`](../examples/bitwire-dashboard).

---

## Connection model

**The game dials you.** Browsers cannot listen on a port, so the in-game script is the WebSocket
*client* and this package is the *server*. Bind a port and wait; the game connects to it.

Three consequences follow. There is no `connect()`. There is no reconnect loop on this side: when
the game goes away, wait for it to come back, because the backoff lives in the game script. There
is exactly one game per listener. This is not a relay, and the listener closes a second connection
with 1013.

## Install

This package is not published to npm. Build it in place and depend on it by path:

```bash
npm --prefix sdk install
npm --prefix sdk run build
```

```json
{ "dependencies": { "bitburner-bitwire-client": "file:../../sdk" } }
```

The `file:` path is relative to the consuming package. `../../sdk` is correct for a project under
`examples/`; adjust it elsewhere.

In-game, run `remoteApi/remote-api.js`. It writes `home:remote-api.token.txt` on first run and `tprint`s the
token once. That token is the shared secret. It never crosses the wire; only an HMAC of the
server's nonce does.

## Use

```ts
import { BitWire } from "bitburner-bitwire-client";

const tw = await BitWire.listen({ port: 12526, token: process.env.BB_TOKEN! });
const game = await tw.waitForGame();

// Ordinary calls. Types come from the game's own definitions.
const money = await game.ns.getServerMoneyAvailable("n00dles");   // number
const augs = await game.ns.singularity.getOwnedAugmentations(true); // string[]

// Infinity survives the round trip. JSON.stringify(Infinity) is null, so the game encodes it
// as {"$n":"Infinity"} and this package decodes it back.
const cost = await game.ns.hacknet.getLevelUpgradeCost(0, 1000);
console.log(cost === Infinity);   // true

// Non-callable ns members route to ns.get, not ns.call. Exposed as zero-arg functions.
const pid = await game.ns.pid();

await tw.close();
```

### Subscriptions

One primitive, `ns.every`, behind a keyed sugar. Each lambda runs once against a recording
proxy that captures its path and arguments without sending anything, so the tick is typed by the
lambda's own return type.

```ts
const dash = await game.every(1000, {
  player: (ns) => ns.getPlayer(),
  home:   (ns) => ns.getServerMoneyAvailable("home"),
  procs:  (ns) => ns.ps("home"),
}, { dedupe: true });

dash.on("tick", (t) => {
  console.log(t.values.player.skills.hacking, t.values.home, t.values.procs.length);
  if (t.gap) console.warn(`missed ${t.gap.dedup} unchanged, ${t.gap.dropped} dropped, ${t.gap.stalled} stalled`);
});
```

`intervalMs` below the server's `minIntervalMs` is **clamped, not rejected**. Read
`dash.intervalMs` for the interval in effect. Ticks are per-call fault-isolated: a failed entry lands
in `t.errors`, keyed the same way, and the rest of the tick is still usable.

### Long-running work

```ts
const job = game.ns.weaken.detached("joesguns", undefined, { timeoutMs: 900_000 });
job.on("started", (pid) => console.log("running as pid", pid));

setTimeout(() => void job.cancel(), 30_000);

try {
  console.log("security dropped by", await job);
} catch (e) {
  if (e.code === -32003) console.log("cancelled cleanly");
  else if (e.code === -32002) console.log("no home RAM for a worker:", e.data.hint);
  else throw e;
}
```

Pass `detachOptions` as the **last** argument, after the method's own. `weaken(host?, opts?)`
owns the first two slots, so `{timeoutMs}` in second position would be a `BasicHGWOptions`.

**Detached is the only cancellable mode.** There is no script-facing abort in the engine. An inline
`ns.weaken` runs to completion or to its deadline, and `cancel` on one answers `unavailable` and
says so. Calling a blocking path normally (`await game.ns.weaken(...)`) auto-detaches for exactly
this reason.

### Log tailing

```ts
const tail = await game.tail(84, { intervalMs: 500 });
tail.on("lines", ({ added, gap }) => {
  if (gap) console.warn("--- log lines were lost ---");
  for (const line of added) console.log(line);
});
```

Log tailing is a poll of a ring buffer the game truncates at 50 entries by default. The game ships
the whole array every tick and the differ lives here, because a line-counting differ in the game
would duplicate lines on truncation and drop them on a burst. When the buffer wraps past everything
this package held, `gap` is `true`. Those lines are gone from the game's own buffer and nothing can
recover them.

## What this package does for you

A raw JSON-RPC client in Python or Go has to do all of this by hand:

| | |
|---|---|
| **Five sentinels** | `$n`, `$map`, `$set`, `$bytes`, `$raw`. Unwrap `$raw` **first**. A payload that legitimately contains a `$n` key is otherwise turned into a number silently |
| **The `id: null` rule** | A null-id response is a *connection-level* fault and is never matched against a pending request. Correlating it would resolve a live request from a parse error |
| **Keepalive** | Answering `session.ping`, and tearing down a socket that has gone quiet. Browser JS cannot observe WebSocket ping/pong control frames, so this is the only liveness signal either side gets |
| **Refusing `plain` auth** | Only offered when the game's page has no `crypto.subtle`. It puts the token on the wire. Opt in with `allowPlain: true` |
| **Blocking / unbounded paths** | `detach:true` set automatically for the 17 blocking paths; the 14 unbounded ones refused locally instead of making you discover `-32006` |
| **Rate limiting** | Shaping to the published `maxInboundPerSec`, because a rejected request still costs a response frame |
| **Refusing drive-by connections** | This package *listens*, and WebSocket connections ignore the same-origin policy, so page JS on any site you visit can dial your loopback port. Handshakes are refused unless `Origin` is a real Bitburner build (or absent, meaning a non-browser peer). Override with `allowedOrigins: [...]`. **The allow-list is a mitigation, not authentication; see the last entry under *What it can't do for you*.** |

## What it can't do for you

- **It doesn't unlock game content.** BitWire grants access to `ns`, not to Source-Files.
  `singularity.*` without SF4 throws, and that throw comes back as `-32000` with the game's own
  message. `ns.getResetInfo()` and `ns.getPlayer()` let you gate your own UI.
- **8 of ~543 ns methods are unreachable.** Four return objects whose value is their methods
  (`getPortHandle`, `codingcontract.getContract`, `dnet.openCache`) or are too large
  (`singularity.getSaveData`); four take a function or a ReactNode argument (`atExit`, `printRaw`,
  `tprintRaw`, `ui.renderPage`). All eight are declared, marked `@deprecated` with the reason and
  what to call instead, and throw locally rather than after a pointless round trip.
  `ui.setTailTitle` is partial: the `string` arm works, the `ReactNode` arm doesn't.
- **Inline blocking calls can't be cancelled.** The engine has no script-facing abort, so only
  detached calls answer `cancel`.
- **There's no batch.** One request per frame. Ids are client-supplied, so pipelining costs nothing.
- **Detached workers run on `home` only.** There's no `host` parameter.
- **After installing augmentations the Remote API is gone.** Nothing restarts it. Point
  `Settings.AutoexecScript` at `remoteApi/remote-api.js`.
- **The origin allow-list is a mitigation, not authentication.** The handshake authenticates *you*
  to the game, not the game to you: the game issues the nonce and you answer it, and there is no
  reverse leg. The allow-list is what stands between your loopback port and a page you visited.
  It stops `https://evil.com`. It does not stop a sandboxed iframe, which sends `Origin: null`, and
  `null` has to stay allowed because that is also what some browsers send for the `file://`
  Electron build. Closing that gap needs a protocol change (the game proving it holds the
  token against a nonce this package picks); design §7.3 records it as deferred, not done. Do not
  run the listener on a machine where you browse untrusted sites and care about the save.

## Development

```
npm run typecheck       # sources and tests
npm test                # 153 tests, all against a fake socket — no game, no network
npm run build           # dist/
```

`src/generated.ts` and `src/netscript.d.ts` are **checked in**, and in this repo they are the only
source of truth. There is no regeneration step here. Upstream they are produced by a
`gen-sdk.mjs` generator that walks a pinned copy of the *stock* Netscript definitions with the
TypeScript compiler API; that generator is not part of this repo. Two consequences follow:

- The typed surface tracks the pinned stock definitions. It is refreshed by copying a newer
  `src/generated.ts` and `src/netscript.d.ts` in, not by running anything.
- Fork-only namespaces are absent from the *types*. They still work at runtime, because the wire
  protocol is `ns.call` with a dotted path and the game resolves it. Completion is not available
  for them. Reach them through `game.call("someFork.thing", [args])`.

### A note on the duplicated files

`src/protocol.ts` and `src/revive.ts` duplicate logic from [`../src/remoteApi/lib/`](../src/remoteApi/lib).
The duplication is forced: this is a standalone npm package, and the in-game half compiles with
`tsc` alone under a module resolver with no directory or index fallback, so neither side can import
the other. `test/wire-contract.test.ts` is the guard. It reaches across the boundary and proves the
error table, the sentinel set, and the encode/decode round trip still agree. Change one side, change
the other, in the same commit.

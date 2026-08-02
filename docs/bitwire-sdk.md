# BitWire SDK — the typed Node client

`sdk/` — package name `bitburner-bitwire-client`

Drive the entire `ns` API from Node, in TypeScript, with real types and real overloads. This is the
peer side of [BitWire](bitwire-game-api.md); the in-game script is the other half.

For a complete working program, read [`examples/bitwire-dashboard`](../examples/bitwire-dashboard).

## Build it

The package is not published to npm. It is consumed locally:

```bash
npm --prefix sdk install
npm --prefix sdk run build
```

Then depend on it by path:

```json
{ "dependencies": { "bitburner-bitwire-client": "file:../../sdk" } }
```

`npm run build` does three things: `tsc`, then `copy-types.mjs`, then `fix-esm-extensions.mjs`.
All three are required — see [Build steps](#build-steps) for why the last two exist.

## Use it

```ts
import { BitWire } from "bitburner-bitwire-client";

const bw = await BitWire.listen({ port: 12526, token: process.env.BB_TOKEN! });
const game = await bw.waitForGame();

const money = await game.ns.getServerMoneyAvailable("n00dles");     // number
const augs = await game.ns.singularity.getOwnedAugmentations(true); // string[]

await bw.close();
```

There is no `connect()`. **The game dials you** — `listen()` binds a port and `waitForGame()`
resolves once a game completes the handshake. It binds `127.0.0.1` by default, which is right: this
hands out your game's entire ns API.

### Reconnects

`waitForGame()` gives you the current game. `onGame()` fires for **every** game that completes a
handshake, including reconnections after the game restarts, the script is killed and rerun, or a
save is imported:

```ts
bw.onGame((game) => {
  // re-establish per-session state here, and nowhere else
});
```

That is the entire reconnect story on this side. There is no backoff to write — it lives in the game
script.

`bw.subscribe(...)` registers a snapshot that is replayed onto every new session automatically
(`autoResubscribe`, default true).

## Subscriptions

One primitive, `ns.every`, behind keyed sugar. Each value is a lambda handed a **recording** `ns`:
it runs once, locally, capturing the single call it makes and sending nothing. That captured path is
what the game replays on its timer — so the tick is typed by the lambda's own return type and you
never hand-write a call spec.

```ts
const dash = await game.every(1000, {
  player: (ns) => ns.getPlayer(),
  home:   (ns) => ns.getServerMoneyAvailable("home"),
  procs:  (ns) => ns.ps("home"),
}, { dedupe: true });

dash.on("tick", (t) => {
  console.log(t.values.player.skills.hacking, t.values.home, t.values.procs.length);
});
```

Three details that are easy to get wrong:

- **The interval is clamped up, not rejected**, if it is below the server's `minIntervalMs`. Read
  `dash.intervalMs` back for what you actually got.
- **Ticks are fault-isolated per entry.** A failed call lands in `t.errors` under the same key; the
  rest of the tick is still usable. Do not discard the frame.
- **A gap is normal.** With `dedupe: true`, `t.gap.dedup` means nothing changed and the game saved
  you a frame. `gap.dropped` and `gap.stalled` are the ones that indicate strain.

Blocking and unbounded paths are refused at subscribe time with no escape.

## Long-running work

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

`.detached()` execs a worker script, which is what makes `ns.kill(pid)` — and therefore genuine
cancellation — available. **There is no script-facing abort for an inline blocking call**, at all,
in the engine. If you need to cancel it, detach it.

## Log tailing

```ts
const tail = await game.tail(pid);
tail.on("lines", (delta) => delta.added.forEach((l) => console.log(l)));
```

Not a protocol feature — it is `ns.every` over `getScriptLogs` plus a suffix-match differ. The game
ships whole arrays every tick on purpose. `delta.gap` reports lines the game's 50-entry ring buffer
already dropped; those are gone and cannot be recovered.

## Errors

Typed subclasses, all carrying the numeric `code` from
[the error table](bitwire-game-api.md#error-codes):

| Class | |
|---|---|
| `BitWireRemoteError` | The game returned an error frame. `-32000` means the ns function threw. |
| `BitWireWouldBlockError` | `-32006` — detach it |
| `BitWireUnreachableError` | `-32005` — carries `use[]`, the paths to call instead |
| `BitWireClosedError` | The connection went away |
| `BitWireHandshakeError` | No mutually supported protocol or auth method |
| `BitWirePlainAuthRefusedError` | The game offered cleartext auth and you did not opt in |

The one to always handle:

```ts
import { BitWireRemoteError, Code } from "bitburner-bitwire-client";

try {
  await game.ns.singularity.getOwnedAugmentations(true);
} catch (e) {
  if (e instanceof BitWireRemoteError && e.code === Code.NS_THREW) {
    // No Source-File 4 on this save. Degrade, don't die.
  } else throw e;
}
```

## What the SDK does for you

Things a hand-rolled JSON-RPC client has to get right on its own:

- The five sentinels, with `$raw` unwrapped **first** — skip it and you corrupt any ns return that
  legitimately holds a `$n` key
- The `id: null` rule — a connection-level fault, never matched against a pending request
- Keepalive in both directions, including tearing down a socket that will never close
- Refusing `plain` auth unless you explicitly opt in
- `detach: true` for blocking paths, and a local refusal for unbounded ones
- Respecting the published `maxInboundPerSec` instead of discovering it
- The log differ

## What it cannot do

- **Unlock game content.** It grants access to `ns`, not to Source-Files.
- **Cancel an inline blocking call.** Detach it instead.
- **Recover dropped log lines.** `LogDelta.gap` reports the loss; the data is gone.
- **Batch.** One request per frame — but ids are client-supplied, so pipelining costs nothing.

## Escape hatch

The typed surface is generated from a pinned copy of the **stock** Netscript definitions, so
fork-only namespaces have no bindings. They still work at runtime — the wire protocol is a dotted
path the game resolves:

```ts
const value = await game.call("someFork.thing", [arg1, arg2]);
```

## Build steps

`tsc` alone does not produce a working package here. Two post-build steps fix that.

**`copy-types.mjs`** copies `src/netscript.d.ts` into `dist/`. `tsc` does not copy input `.d.ts`
files to `outDir` — it only emits declarations it generated itself — and `dist/generated.d.ts`
imports its types from `./netscript`. Without this the package builds cleanly, tests pass, `dist/`
looks fine, and every consumer gets `Cannot find module './netscript'`.

**`fix-esm-extensions.mjs`** appends `.js` to relative import specifiers in `dist/`. The package is
`"type": "module"` but compiles with `moduleResolution: "Bundler"`, which permits extensionless
specifiers and emits them verbatim. Node's ESM resolver does not do extension search, so
`dist/index.js` threw `ERR_MODULE_NOT_FOUND` on the first real `import` — and consumers on
`moduleResolution: NodeNext` silently lost every type, seeing only a pile of implicit-`any` errors
in their *own* code.

That bug survived upstream because the test suite runs under Vitest, which resolves like a bundler,
and the one consumer example was typechecked but never executed. Nothing in that loop ever asked
Node to load `dist/`.

Rewriting the emitted output rather than fixing the tsconfig is deliberate: `sdk/src/` is kept
byte-identical to its upstream so re-syncing stays a diff rather than a merge. The more correct fix
— `moduleResolution: NodeNext` plus a `.js` suffix on every relative import across `src/` — is the
one to take if that constraint is ever dropped.

## Tests

```bash
npm --prefix sdk test        # 153 tests, all against a fake socket. No game, no network.
npm --prefix sdk run typecheck
```

`test/wire-contract.test.ts` is the one worth knowing about: it reaches across into
[`src/remoteApi/lib/`](../src/remoteApi/lib) and proves the game side and this side still agree on
the error table, the sentinel set, and the encode/decode round trip.

`src/protocol.ts` and `src/revive.ts` duplicate logic from the game half. That is forced, not lazy:
this is a standalone package and the in-game half compiles under a resolver with no directory or
index fallback, so neither side can import the other. **Change one, change the other, in the same
commit** — that test is what catches you.

## See also

- [bitwire-game-api.md](bitwire-game-api.md) — the protocol and the in-game half
- [`examples/bitwire-dashboard`](../examples/bitwire-dashboard) — the sample app
- [`sdk/README.md`](../sdk/README.md) — the package's own reference

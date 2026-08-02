# BitWire: the in-game Remote API

`src/remoteApi/`

A user-space Remote API for Bitburner. One in-game script exposes the **entire `ns` API** over
JSON-RPC 2.0 to any peer that speaks WebSocket, including Node, Python, and editor extensions. The
game itself is not modified.

For the typed Node client, see [bitwire-sdk.md](bitwire-sdk.md). For a working program, see
[`examples/bitwire-dashboard`](../examples/bitwire-dashboard).

## The game dials you

A browser cannot listen on a port, so the direction is fixed:

> **The in-game script is the WebSocket *client*. Your tool is the *server*.**

The rest of the API follows from that fact. The peer side has no `connect()`: it binds a port and
waits. The peer side has no reconnect loop either, because the backoff lives in the game script. One
listener serves exactly one game. This is not a relay, and a second connection is closed with 1013.

## Quick start

In the game:

```
run remoteApi/remote-api.js
```

On first run it mints a 32-hex-char token from `crypto.getRandomValues`, writes it to
`home:remote-api.token.txt`, and `tprint`s it **once**. That token is the shared secret.

The token cannot leak into your repo: [`filesync.json`](../filesync.json) only syncs `.js`, so a `.txt` is never pulled
back.

| Flag | Default | |
|---|---|---|
| `--url` | `ws://localhost:12526` | The one peer to dial |
| `--wss` | `false` | Upgrade the URL to `wss://` in place. **Required** for the hosted `https://` build. |
| `--ram` | `0` | `0` ratchets on demand; e.g. `1024` allocates up front |
| `--logLevel` | `2` (INFO) | |

```
run remoteApi/remote-api.js --url ws://localhost:12526
run remoteApi/remote-api.js --wss --url wss://relay.example:9443
run remoteApi/remote-api.js --ram 1024
```

Port **12526**, not 12525. `filesync.json` owns 12525, and the two would contend for the connection.

## The handshake

1. The game connects and **speaks first**: a `session.ready` notification carrying its supported
   protocol versions, a fresh nonce, and the auth methods it accepts.
2. You reply with `hello`, proving the token as `HMAC-SHA256(token, nonce)` in lowercase hex.
   **The token itself never crosses the wire.**
3. The game answers with its pid, host, script, RAM state, BitNode, available namespaces, and its
   published `limits`.

Version negotiation is a **list**, not a scalar. The highest mutually supported version wins. That
field is the one that cannot be fixed additively later, because changing it *is* a breaking change
to the frame that negotiates breaking changes.

`plain` auth (token in cleartext) is offered only when the game's page context has no
`crypto.subtle`, which is a self-hosted plain-HTTP deployment, and it is never offered alongside
HMAC.

**Refuse `plain` by default.** Accepting it puts the shared secret itself on the wire instead of an
HMAC of a per-connection nonce. The SDK refuses it and requires an explicit `allowPlain: true` to
accept.

**Honour exactly one `session.ready` per connection.** Each answer returns
`HMAC-SHA256(token, nonce)` for a nonce the other side chose, so answering repeated `session.ready`
frames turns your side into a chosen-plaintext oracle over the token.

## Methods

| Method | |
|---|---|
| `ns.call` | Call any ns function by dotted path: `{ path, args }` |
| `ns.get` | Read a non-callable ns member (`args`, `pid`, `enums`) |
| `ns.every` | Subscribe: run a list of calls on the game's timer, pushing `ns.tick` |
| `cancel` | Cancel a request id or a subscription id; they share one namespace |
| `keepalive` | `session.ping` / `session.pong`, both directions |

A response is `{ id, result: { value, encoded?, elided? } }` or `{ id, error: { code, message, data? } }`.

`id: null` on a response means a **connection-level fault**. It is not correlated against any
pending request. Do not match it against one.

## The five sentinels

JSON cannot carry everything `ns` returns. `JSON.stringify(Infinity)` is `null`, and a `Map`
becomes `{}`, both without any error. Five values are therefore encoded:

| Value | On the wire |
|---|---|
| `Infinity` / `-Infinity` / `NaN` | `{"$n":"Infinity"｜"-Infinity"｜"NaN"}` |
| `Map` | `{"$map":[[k,v],…]}` |
| `Set` | `{"$set":[…]}` |
| `ArrayBuffer` / TypedArray | `{"$bytes":"<base64>"}` |
| An object that legitimately holds a sentinel key | `{"$raw":{…}}` |

**The count is normative: exactly five.** A non-TypeScript client implements these and no others.

**Unwrap `$raw` before testing for any other sentinel key.** A reviver that tests `"$n" in v` first
corrupts any ns return value that genuinely has a `$n` key, and `ns.read` of a JSON file,
`ns.getScriptLogs` of a script that prints JSON, and coding-contract `data` are all arbitrary
user-controlled objects. Skipping `$raw` corrupts data and does not surface in testing.

Own-enumerable **functions** are dropped from the value and their paths listed in the `elided`
sidecar, so a consumer can distinguish "absent" from "was a function".

## Blocking, unbounded, and unreachable paths

Three hand-maintained tables in `remoteApi/lib/paths.ts` guard the dispatcher:

- **`unreachablePaths`** → `-32005` before the call is ever made. The return cannot be expressed in
  JSON (a handle object, a class instance) or the path takes a function argument. The error's
  `data.use` names what to call instead. Includes `getPortHandle`, the `codingcontract.*` handle
  methods, `dnet.openCache`, and `singularity.getSaveData`.
- **`blockingPaths`** and **`unboundedPaths`** → `-32006` when called inline without
  `allowBlocking: true`. These are `weaken`, `grow`, `hack` and similar long-running calls. Use
  `detach: true` instead: it runs the call in a worker script, which makes the call cancellable via
  `ns.kill(pid)`.

Inside `ns.every`, blocking and unbounded paths are refused **outright**, with no `allowBlocking`
escape. A timer firing `ns.weaken` every second exhausts the channel, so no override is provided.

**Staleness in these tables is never a correctness failure.** A missing blocking path means an
inline call stalls until its deadline. A wrongly-listed path means a spurious `-32006` that the peer
works around. Both cost latency or ergonomics, never correctness.

> The upstream repo derives `blockingPaths` from a Bitburner source checkout with a
> `gen-paths.mjs --check` CI step. That generator is not part of this repo, so the tables here are
> refreshed by copying a newer `paths.ts` in. The file's own header still refers to the generator.

## Error codes

| Code | Meaning |
|---|---|
| `-32700` `PARSE` | `JSON.parse` failed. Always `id: null`. |
| `-32600` `INVALID_REQUEST` | Bad `jsonrpc`, top-level array, unsupported protocol, oversize frame, duplicate `hello` |
| `-32601` `NO_METHOD` | Unknown wire method, unknown ns path, or path not callable |
| `-32602` `BAD_PARAMS` | Bad shape, function/ReactNode arg, `ns.get` on a callable, ambiguous `cancel` |
| `-32603` `INTERNAL` | A dispatcher bug. Should never be seen. |
| `-32000` `NS_THREW` | **The ns function itself threw.** The game's own message passes through. |
| `-32001` `UNAUTHORIZED` | Bad token, any method before `hello`, or a policy denial |
| `-32002` `RAM` | The ratchet could not grow. **The call was NOT made.** |
| `-32003` `CANCELLED` | `cancel` targeted it, or an inline deadline expired |
| `-32004` `OVERLOADED` | Queue full, rate limit, or a published `limits` ceiling hit |
| `-32005` `UNREACHABLE` | Handle return, class instance, `getSaveData`, or oversize outbound frame |
| `-32006` `WOULD_BLOCK` | Inline blocking/unbounded call without `allowBlocking` |
| `-32007` `LOST` | Detached worker vanished (prestige, kill, RAM eviction) or timed out |

**Handle `-32000` in every client.** BitWire grants access to `ns`; it does not unlock Source-Files.
Without SF-4 the whole `singularity.*` namespace throws in-game, and that throw arrives as `-32000`
carrying the game's message. A client that does not handle it fails on any save that lacks the
Source-File.

`-32004` is transient. Back off and retry, and respect the published `limits.maxInboundPerSec` from
the start rather than discovering the ceiling by hitting it.

## RAM

`remote-api.js` allocates **8 GB flat** via `ns.ramOverride(8)` and grows from there to cover the
peak of whatever the peer polls. With many domains active the total reaches **tens of GB**: 50–60 GB
when polling the `singularity.*` surface, whose reads are individually expensive. The growth is not
a leak. It is the sum of the `ns` surface in use.

Upgrade `home` RAM, or pre-allocate with `--ram 1024` so the ratchet is a no-op.

### Two load-bearing implementation details

Both fail at runtime, not at build time. Both apply to any edit of `remote-api.ts`.

**Keep `ns.ramOverride(8)` as the literal first statement of `export async function main(ns)`.**
The game's RAM analyzer honours the override only for a *function declaration* named `main` whose
first statement is exactly that call with one numeric literal. It then returns 8 GB **without
walking the module graph at all**, which is also what removes the identifier hazard (a local
function named `print`, a variable named `flags`, `connect` at 32 GB without SF-4) for the whole
tree.

Written as `const main = async () => …`, or as `export default function`, the override is not
detected. The allocation drops to the ordinary static sum, and nothing fails until the first
expensive dispatch. **The acceptance gate is manual: `mem remoteApi/remote-api.js` must report
exactly 8.00 GB.**

**Idle the main loop on a plain `setTimeout`, never `ns.sleep`.** `ns.sleep` sets `runningFn` at
promise creation and clears it only in the timer callback, so the next inbound frame's `ns` call
trips the concurrency guard. That guard does not throw catchably; it calls `killWorkerScript`. The
socket, every subscription, and every in-flight request die with it. The same rule applies in
[ui-toolkit.md](ui-toolkit.md).

## Lifecycle

**Installing augmentations kills it and nothing restarts it.** `prestigeWorkerScripts()` kills every
worker and clears every port with no page reload. Point `Settings.AutoexecScript` at
`remoteApi/remote-api.js` to restart it automatically.

A save export or import behaves differently: the game restarts every running script, so the API
re-dials on its own with a new pid.

## Files

| File | |
|---|---|
| `remote-api.ts` | Flags, token file, `atExit`, wiring, and a main loop that never touches `ns` |
| `remote-worker.ts` | The detached worker `detach: true` execs |
| `lib/dispatch.ts` | Every protocol decision. The largest file in the directory. |
| `lib/wire.ts` | Dial-out, framing, keepalive, backoff |
| `lib/protocol.ts` | Envelopes and the error table |
| `lib/serialize.ts` | The five sentinels and class-instance hardening |
| `lib/paths.ts` | The three guard tables. Pure, with no imports at all. |
| `lib/ratchet.ts` | On-demand RAM growth |
| `lib/policy.ts` | Allow/deny hooks; `allowAll` by default |

`lib/` avoids `ns` wherever it can, which keeps it unit-testable off-game.

## See also

- [bitwire-sdk.md](bitwire-sdk.md): the typed Node client
- [`examples/bitwire-dashboard`](../examples/bitwire-dashboard): a working consumer
- [coordination.md](coordination.md): `PortType.REMOTE_API_REPLY` is claimed for worker replies

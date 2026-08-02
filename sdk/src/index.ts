/**
 * bitburner-bitwire-client — the external client SDK for BitWire, the user-space Bitburner
 * Remote API.
 *
 * Design: docs/superpowers/specs/2026-07-19-remote-api-design.md, §9.
 *
 * THE SHAPE OF IT. The in-game script dials out; this package listens. `BitWire.listen()` binds a
 * port, `waitForGame()` hands you a `Game` once the handshake completes, and `game.ns` is the whole
 * ns API with real types, real overloads, and one `ns.call` behind each method.
 *
 *   import { BitWire } from "bitburner-bitwire-client";
 *
 *   const tw = await BitWire.listen({ port: 12526, token: process.env.BB_TOKEN! });
 *   const game = await tw.waitForGame();
 *
 *   const money = await game.ns.getServerMoneyAvailable("n00dles");
 *   const augs = await game.ns.singularity.getOwnedAugmentations(true);
 *
 *   // Infinity survives the round trip — the reviver turns {"$n":"Infinity"} back into Infinity.
 *   const cost = await game.ns.hacknet.getLevelUpgradeCost(0, 1000);
 *
 *   const dash = await game.every(1000, {
 *     player: (ns) => ns.getPlayer(),
 *     home: (ns) => ns.getServerMoneyAvailable("home"),
 *   }, { dedupe: true });
 *   dash.on("tick", (t) => console.log(t.values.player.skills.hacking, t.values.home));
 *
 *   // The SDK knows `weaken` is blocking, so this runs in a worker and is genuinely cancellable.
 *   const job = game.ns.weaken.detached("joesguns", undefined, { timeoutMs: 900_000 });
 *   job.on("started", (pid) => console.log("running as pid", pid));
 *
 * WHAT THE SDK DOES FOR YOU that a raw JSON-RPC client has to do by hand (§2.3 is honest that this
 * is the sharp edge of pushing ergonomics out of the game):
 *
 *   - the five sentinels — `$n`, `$map`, `$set`, `$bytes`, `$raw`, with `$raw` unwrapped FIRST
 *   - the `id: null` rule — a connection-level fault, never matched against a pending request
 *   - the keepalive, in both directions, including tearing down a socket that will never close
 *   - refusing `plain` auth unless you explicitly opt in
 *   - `detach:true` for blocking paths, and a local refusal for unbounded ones
 *   - respecting the published `maxInboundPerSec` instead of discovering it
 *   - the log differ, which is why the game ships whole `getScriptLogs` arrays every tick
 *
 * WHAT IT CANNOT DO FOR YOU (§2.2, §2.3, and worth reading before you build on this):
 *
 *   - Unlock game content. BitWire grants access to `ns`, not to Source-Files. `singularity.*`
 *     without SF4 throws, and that throw comes back as -32000 with the game's own message.
 *   - Cancel an inline blocking call. There is no script-facing abort in the engine, at all. Use
 *     `.detached()`, which is what makes `ns.kill(pid)` available.
 *   - Recover log lines the game's 50-entry ring buffer already dropped. `LogDelta.gap` reports it.
 *   - Batch. One request per frame; ids are client-supplied, so pipelining costs nothing anyway.
 */

export {
  BitWire,
  DEFAULT_ALLOWED_ORIGINS,
  isOriginAllowed,
  type HandshakeInfo,
  type ListenOptions,
} from "./listen";
export {
  Game,
  KeyedSubscription,
  type KeyedTick,
  type KeyedSubscriptionEvents,
  type LogTailSubscription,
  type SnapshotOf,
  type SnapshotSpec,
} from "./client";
export {
  BitWireSession,
  type CallOptions,
  type SessionEvents,
  type SessionOptions,
  type SessionTransport,
} from "./session";
export { Job, type JobEvents } from "./job";
export {
  Subscription,
  type Gap,
  type ResolvedEntry,
  type SubscriptionEvents,
  type SubscriptionHost,
  type Tick,
} from "./subscription";
export { LogTail, type LogDelta } from "./logTail";
export { revive, SENTINELS, type Sentinel } from "./revive";
export {
  BitWireClosedError,
  BitWireError,
  BitWireHandshakeError,
  BitWirePlainAuthRefusedError,
  BitWireRemoteError,
  BitWireUnreachableError,
  BitWireWouldBlockError,
} from "./errors";
export {
  Code,
  CloseCode,
  SUPPORTED_PROTOCOLS,
  parseInbound,
  type CancelResult,
  type CancelState,
  type HelloResult,
  type Inbound,
  type NotifyFrame,
  type ResponseFrame,
  type RpcId,
  type ServerLimits,
  type SessionEnd,
  type SessionReady,
  type TickEntry,
  type TickParams,
  type WireError,
} from "./protocol";
export { buildNs, createRecorder, type CallSpec } from "./ns";
export {
  DATA_PROPS,
  METHODS,
  NAMESPACES,
  type MethodSpec,
  type RemoteNS,
  type UnreachableSpec,
} from "./generated";

/**
 * remote-api.ts — BitWire. A user-space Remote API for Bitburner. Design §3.1, §4.4, §5.3, §5.6,
 * §6.1, §6.4.
 *
 * This script dials out to exactly ONE WebSocket peer and exposes the entire `ns` API over
 * JSON-RPC 2.0. Browsers cannot listen on a port, so dial-out is forced rather than chosen — and it
 * is also why the game is the *client* and your tool is the *server*.
 *
 * This file owns five things and deliberately nothing else: flag parsing, the token file, the
 * `ns.atExit` hook, wiring the `Wire` to the `Dispatcher`, and a main loop that NEVER TOUCHES `ns`.
 * Every protocol decision lives in `remoteApi/lib/*`, where it is unit-testable off-game.
 *
 * `ns.ramOverride(8)` IS THE LITERAL FIRST STATEMENT, AND THE SHAPE IS LOAD-BEARING AND SILENTLY
 * FRAGILE. `RamCalculations.ts:484-486` only triggers `checkRamOverride` on a `FunctionDeclaration`
 * whose `node.id?.name === "main"`; `checkRamOverride` (`:352-401`) then requires the first
 * statement to be an `ExpressionStatement` wrapping a `CallExpression` with exactly one numeric
 * `Literal` argument, a callee identifier of `ramOverride`, and `value >= RamCostConstants.Base`
 * (1.6). It passes, and `:174-181` returns `{cost: 8}` immediately WITHOUT WALKING ANYTHING.
 *
 * Two consequences, the second bigger than the first:
 *   1. The script allocates 8 GB instead of the sum of everything it references (the honest static
 *      floor is 3.5 GB — base 1.6 + `exec` 1.3 + `kill` 0.5 + `isRunning` 0.1; everything else the
 *      dispatcher touches is 0 GB).
 *   2. The identifier hazard evaporates for the WHOLE module graph. Normally the analyzer matches
 *      bare identifiers against the `RamCosts` tree recursively and ignores namespace, so a local
 *      `function print()`, a `map.clear()`, or a variable named `flags` is charged — and `connect`
 *      alone is 32 GB without SF4. The walk never happens, so none of it applies.
 *
 * WRITE IT AS `export async function main(ns: NS)`. An arrow assigned to `const main`, or
 * `export default function` (whose `node.id` is null), is NOT detected. A future tsconfig change —
 * a downlevel target, `importHelpers`, or anyone adding a bundler — could rewrite the declaration
 * into a variable and the allocation would silently drop to the ordinary static sum. NOTHING FAILS
 * AT BUILD TIME. It fails at runtime on the first expensive dispatch, uncatchably. The acceptance
 * gate is manual and it is `mem remoteApi/remote-api.js` reporting exactly 8.00 GB (design §6.1, §11.3).
 *
 * THE MAIN LOOP IDLES ON A PLAIN `setTimeout`, NEVER `ns.sleep`. `ns.sleep` routes through
 * `helpers.netscriptDelay`, which sets `ws.runningFn` at promise creation and clears it only in the
 * timer callback (`NetscriptHelpers.tsx:466-478`) — so the next inbound frame's ns call trips
 * `checkEnvFlags` (`:445-462`), which does not throw catchably but calls `killWorkerScript`. The
 * socket, every subscription, and every in-flight request die with it. `ns.asleep` would be legal
 * (it is a raw `setTimeout` promise and the guard's sole exemption), and is still not used: zero ns
 * involvement beats an exemption that has to be re-verified every game version. This matches
 * `ui/lib/dom.ts:32`, `arcade/arcade.ts:72`, and `ui/lib/nav.ts:114`.
 *
 * THE TOKEN. `home:remote-api.token.txt`, 32 hex chars from `crypto.getRandomValues`, generated on
 * first run, `tprint`ed once, and never sent over the wire — the peer proves it with
 * `HMAC-SHA256(token, nonce)` (§4.4). It cannot leak into the repo: `filesync.json` has
 * `allowedFiletypes: [".js"]`, so a `.txt` is never pulled back.
 *
 * PRESTIGE. Installing augmentations calls `prestigeWorkerScripts()` (`NetscriptWorker.ts:40-46`),
 * which kills every worker and clears every port with no page reload, and NOTHING restarts this
 * script. Point `Settings.AutoexecScript` at `remoteApi/remote-api.js` if you want it back automatically. A
 * save export/import is different — the game restarts every script that was running, so this
 * re-dials on its own with a new pid.
 *
 *   run remoteApi/remote-api.js
 *   run remoteApi/remote-api.js --url ws://localhost:12526
 *   run remoteApi/remote-api.js --wss --url wss://relay.example:9443
 *   run remoteApi/remote-api.js --ram 1024
 *   run remoteApi/remote-api.js --logLevel 4
 */
import { NS } from "../../NetScriptDefinitions";
import { ILogger, LogLevel } from "shared/logger";
import { OtlpLogger } from "shared/otlpLogger";
import { PortType } from "shared/PortType";
import { Dispatcher, withDefaults } from "remoteApi/lib/dispatch";
import { notify } from "remoteApi/lib/protocol";
import { dialPeer, type Wire } from "remoteApi/lib/wire";

type AnyFn = (...args: unknown[]) => unknown;

/** Default peer. **12526**, NOT 12525 — `filesync.json` owns 12525 and they would fight. */
const DEFAULT_URL = "ws://localhost:12526";

/** Where the shared secret lives on `home`. Never pushed to the repo (`.txt` is not synced). */
const TOKEN_FILE = "remote-api.token.txt";

/** Main-loop period. Matches `DispatchOptions.tickMs`, which is what `onTimer` assumes. */
const TICK_MS = 100;

/**
 * MODULE SCOPE, AND THAT IS THE POINT — this survives being killed. `moduleCache`
 * (`NetscriptJSEvaluator.ts:41`) is keyed by transformed code and `compile()` early-returns an
 * existing module, so ES modules evaluate ONCE PER URL and a module-level `let` outlives a
 * kill-and-rerun. Left unreconciled, a careless restart leaves a zombie socket plus a new one —
 * which a relay sees as two clients. The module is only discarded by `Script.invalidateModule()`
 * (`Script/Script.ts:52-65`), i.e. on every filesync push.
 */
let active: { wire: Wire; pid: number } | null = null;

export async function main(ns: NS): Promise<void> {
  ns.ramOverride(8);
  ns.disableLog("ALL");

  // Computed access everywhere (`api["read"]`, never `ns.read`). The analyzer walks
  // `MemberExpression.property` unconditionally and `addRef`s the bare name for builtin matching
  // (`RamCalculations.ts:436-440`). The override token above short-circuits the walk entirely, so
  // this is belt and braces — but it is the rule for every file in this subsystem.
  const api = ns as unknown as Record<string, AnyFn>;
  const pid = (ns as unknown as Record<string, unknown>)["pid"] as number;

  const flags = ns.flags([
    ["url", DEFAULT_URL], // the one peer to dial
    ["wss", false], // upgrade a ws:// url in place; the hosted https:// build REQUIRES this
    ["ram", 0], // 0 = ratchet on demand; 1024 = allocate up front, see below
    ["logLevel", LogLevel.INFO],
  ]);

  const url = resolveUrl(String(flags.url), flags.wss === true);
  const ramFlag = Number(flags.ram) || 0;

  const log: ILogger = new OtlpLogger(ns, { level: flags.logLevel as number });

  // --- --ram 1024 (§6.4) ----------------------------------------------------------------------
  // One runtime `ns.ramOverride(N)` at startup makes the dynamic check MATHEMATICALLY UNFAILABLE:
  // `ws.dynamicRamUsage = Math.min(ws.dynamicRamUsage + ramCost, RamCostConstants.Max)` clamps at
  // 1024 (`NetscriptHelpers.tsx:489`) immediately before
  // `if (ws.dynamicRamUsage > 1.00000000000001 * ws.scriptRef.ramUsage)` (`:495`), so
  // `1024 > 1024.0000000000102` is false forever, for any sequence of ns calls whatsoever. The
  // ratchet then never has to act, because its own `haveGb >= ENGINE_MAX_GB` short-circuit returns
  // ok for every path. There is no second runnable for this: the static literal only has to cover
  // the floor, and runtime growth is a normal `ramOverride` (`NetscriptFunctions.ts:1240-1262`).
  //
  // It can silently fail. `ramOverride` returns the OLD `ramUsage` when the server has no room —
  // it does not throw — so the return value is compared and the flag is refused out loud.
  if (ramFlag > 0) {
    const got = api["ramOverride"](ramFlag) as number;
    if (typeof got !== "number" || got < ramFlag) {
      ns.tprint(
        `WARN remote-api: --ram ${ramFlag} refused — home has no room (allocation is ${String(got)} GB). ` +
          "Falling back to the on-demand ratchet.",
      );
    } else {
      log.log(`allocated ${got} GB up front; the RAM ratchet is a no-op this session`, LogLevel.INFO);
    }
  }

  const token = loadOrCreateToken(ns, api);

  // Captured ONCE, at startup. `getResetInfo` is deliberately not called inside `atExit`: at that
  // point a prestige has not committed, so it could not discriminate anyway, and the peer infers a
  // prestige by comparing this value across sessions (§4.10).
  let lastAugReset = 0;
  try {
    lastAugReset = (api["getResetInfo"]() as { lastAugReset: number }).lastAugReset;
  } catch {
    /* a nicety for the peer's prestige inference, not a correctness dependency */
  }

  // --- teardown, registered BEFORE anything that can throw -------------------------------------
  // `ns.atExit` IS MANDATORY. Nothing in `stopAndCleanUpWorkerScript` (`killWorkerScript.ts:56-84`)
  // closes sockets or clears timers, so without this the script leaks a live connection forever,
  // invisibly. The id must be unique because same-id registrations REPLACE each other
  // (`otlpClient.ts:221-224`), and the callback is invoked synchronously with zero arguments and no
  // context (`killWorkerScript.ts:68-78`) — which is fine for what it does, and is also why
  // `reason` can never be `"prestige"`: `prestigeWorkerScripts()` is the exact same entry point a
  // manual kill uses and the engine hands us no way to tell them apart (§4.10).
  let wire: Wire | null = null;
  let dispatcher: Dispatcher | null = null;
  let stopped = false;

  ns.atExit(() => {
    const reason = stopped ? "shutdown" : "killed";
    try {
      wire?.send(
        notify("session.end", {
          reason,
          pid,
          lastAugReset,
          orphanedPending: dispatcher?.orphanedPending() ?? [],
        }),
      );
    } catch {
      /* the socket is already gone; the peer will notice by its own keepalive */
    }
    try {
      dispatcher?.shutdown(reason);
    } catch {
      /* terminal path — never let teardown throw out of an atExit callback */
    }
    // ASSIGNED AFTER `reason` IS READ, so the payload the peer sees is unchanged. This is the only
    // thing that stops the main loop below: the engine does NOTHING about a killed script's
    // JavaScript — `stopAndCleanUpWorkerScript` (`killWorkerScript.ts:56-84`) clears `ws.delay`,
    // runs atExit and sets `stopFlag`, but it has no way to abort a user async function parked on a
    // raw `setTimeout`. Without this, every kill-and-rerun cycle leaves ANOTHER immortal 10 Hz
    // timer chain retaining its whole Dispatcher/Wire object graph until the page is reloaded.
    stopped = true;
    active = null;
  }, `remote-api-${pid}-${randomHex(4)}`);

  // --- reconcile the module-scope singleton before dialing -------------------------------------
  if (active !== null && active.pid !== pid) {
    log.log(`superseding the socket left by pid ${active.pid}`, LogLevel.WARNING);
    try {
      active.wire.shutdown(1000, "superseded");
    } catch {
      /* already dead */
    }
    active = null;
  }

  // --- wire <-> dispatcher --------------------------------------------------------------------
  // The two are mutually dependent: `dialPeer` needs the event handlers, and `Dispatcher` needs the
  // `Wire` to send on. The knot is cut by forwarding through a closure over `dispatcher`, which is
  // safe because `onUp`/`onFrame` can only fire from a socket event — never synchronously from the
  // constructor. `connect()`'s one synchronous path (a malformed URL, or a blocked mixed-content
  // upgrade, throwing out of `new WebSocket`) reports `onDown` immediately, hence the null guards.
  wire = dialPeer(url, {
    onUp: () => dispatcher?.onUp(),
    onFrame: (raw) => dispatcher?.onFrame(raw),
    onDown: (code, reason, deliberate) => dispatcher?.onDown(code, reason, deliberate),
  });

  const opts = withDefaults({
    token,
    replyPort: PortType.REMOTE_API_REPLY,
    tickMs: TICK_MS,
  });
  dispatcher = new Dispatcher(ns, wire, log, opts);
  active = { wire, pid };

  log.log(`bitwire dialing ${url} (reply port ${opts.replyPort})`, LogLevel.INFO);

  // --- the main loop. IT NEVER TOUCHES `ns`. ---------------------------------------------------
  // `onTimer` only enqueues work onto the dispatcher's single ns door; it makes no ns call itself.
  // The delay is a plain `setTimeout` promise declared locally rather than imported from
  // `ui/lib/dom` — the import would be RAM-free, but coupling a headless network service to the UI
  // package reads wrong, and local re-declaration is already this repo's precedent.
  const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  while (!stopped) {
    dispatcher.onTimer();
    await delay(TICK_MS);
  }
}

/**
 * `--wss` upgrades a `ws://` url in place rather than being a separate address, mirroring
 * `Settings.UseWssForRemoteFileApi`. The Electron build loads over `file://` and is happy with
 * `ws://localhost`; the hosted `https://` build hits Chromium's mixed-content rule and REQUIRES
 * `wss://`.
 */
function resolveUrl(url: string, wss: boolean): string {
  const trimmed = url.trim() === "" ? DEFAULT_URL : url.trim();
  if (!wss) return trimmed;
  if (trimmed.startsWith("wss://")) return trimmed;
  if (trimmed.startsWith("ws://")) return `wss://${trimmed.slice("ws://".length)}`;
  return `wss://${trimmed}`;
}

/**
 * Read the shared secret, or mint one on first run.
 *
 * `ns.read` and `ns.write` are both 0 GB. The token is 32 hex chars from `crypto.getRandomValues` —
 * NOT `Math.random`. `getRandomValues` is a page-realm global available even in insecure contexts
 * (unlike `crypto.subtle`), so there is no reason to use anything weaker. The repo's only prior art
 * for random ids is `MutexLock.ts:21-26`, which is `Math.random`-based; nothing here borrows it.
 */
function loadOrCreateToken(ns: NS, api: Record<string, AnyFn>): string {
  let existing = "";
  try {
    existing = String(api["read"](TOKEN_FILE) ?? "").trim();
  } catch {
    existing = "";
  }
  if (existing !== "") return existing;

  const token = randomHex(16);
  api["write"](TOKEN_FILE, token, "w");
  ns.tprint(
    `remote-api: generated a new token in ${TOKEN_FILE}\n` +
      `  ${token}\n` +
      "  Give it to your peer (e.g. BB_TOKEN). It is proven by HMAC and never sent over the wire.",
  );
  return token;
}

/** `crypto.getRandomValues`, hex-encoded. See the note in `loadOrCreateToken`. */
function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  (globalThis as unknown as { crypto: { getRandomValues: (a: Uint8Array) => void } }).crypto.getRandomValues(buf);
  let out = "";
  for (let i = 0; i < buf.length; i++) out += buf[i].toString(16).padStart(2, "0");
  return out;
}

/**
 * remote-worker.ts — the BitWire detached-call worker. Design §5.4, §6.2.
 *
 * One process, one `ns` call, one JSON string on a port, then exit. It exists so a blocking call
 * (`ns.weaken` on a hardened server is minutes long) does not hold the dispatcher's single ns door
 * for its whole duration, and so that such a call is genuinely cancellable — `ns.kill(pid)` works,
 * while an inline `await` cannot be aborted at all (`ws.delayReject` has exactly one caller and it
 * is `killWorkerScript`, `killWorkerScript.ts:63-64`).
 *
 *   argv: [id, path, argsJson, replyPort]
 *
 * `ns.ramOverride(2)` IS THE LITERAL FIRST STATEMENT AND IT IS NOT OPTIONAL. Two separate reasons:
 *
 *   1. `RamCalculations.ts:484-486` only triggers `checkRamOverride` on a `FunctionDeclaration`
 *      whose `node.id?.name === "main"`, and `:352-401` requires the first statement to be an
 *      `ExpressionStatement` wrapping a single-numeric-argument call to `ramOverride`. An arrow
 *      assigned to `const main`, or `export default function`, is NOT detected — `node.id` is null
 *      for a default export. Nothing fails at build time when this breaks.
 *   2. Without it the worker is dead on arrival. It resolves its target by computed access, so the
 *      static analyzer sees nothing and the allocation is `RamCostConstants.Base = 1.6` — while
 *      `ws.dynamicRamUsage` is ALREADY INITIALISED to 1.6 (`WorkerScript.ts:41`). The first
 *      `ns.hack` adds 0.1, giving `1.7 > 1.6`, and `updateDynamicRam` calls `killWorkerScript`
 *      (`NetscriptHelpers.tsx:482-521`) uncatchably. Every job would die on its first call and
 *      surface to the peer as an opaque `-32007` orphan reap. `2 >= Base`, so 2 is a legal override
 *      (`RamCalculations.ts:396`), and the runtime ratchet below grows from there.
 *
 * ITS ONLY MODULE IMPORT IS `remoteApi/lib/serialize` (design §3.1, §5.4) — pure, zero imports
 * of its own, 0 GB. That constraint is why the RAM reservation below is four inline lines rather
 * than a call into `remoteApi/lib/ratchet`: the logic is `getFunctionRamCost` + `ramOverride` +
 * compare, and pulling in `ratchet.ts` would drag `protocol.ts` along with it for one enum.
 * `reserve()`'s contract is reproduced exactly — on refusal THE NS FUNCTION IS NOT INVOKED, and
 * `ramOverride`'s silent no-op (it returns the OLD `ramUsage` when the server has no room,
 * `NetscriptFunctions.ts:1244-1252`; it does not throw) is caught by comparing its return value.
 *
 * IT WRITES A JSON *STRING*, NEVER A RAW OBJECT, and that is not a style choice. `Port.add` runs
 * object-like values through `structuredClone` and throws
 * `"You can't send Functions, Promises, NS, or other unserializable data through ports!"` on failure
 * (`NetscriptPort.ts:32-46`). Writing raw objects would mean (a) a detached call on a handle-
 * returning path throws INSIDE the worker, the process vanishes, and the peer gets a misleading
 * `-32007 lost` instead of the `-32005` the inline path returns for identical input, and (b) the
 * worker bypasses `serialize.ts` entirely, so the `Infinity` sentinel — the most likely silent
 * corruption bug in the project — is never applied on the detached path. Strings always clone.
 *
 * COMPUTED ACCESS ONLY (`api["hack"]`, never `ns.hack`). The analyzer walks
 * `MemberExpression.property` unconditionally and `addRef`s the bare name
 * (`RamCalculations.ts:436-440`). The `ramOverride` token short-circuits the walk entirely, so this
 * is belt and braces — but it is the rule for every file in this subsystem.
 *
 * Not run by hand. `dispatch.ts` execs it:
 *
 *   run remoteApi/remote-worker.js c1:11 weaken [\"joesguns\"] 4
 */
import { NS } from "../../NetScriptDefinitions";
import { isSerializeError, serialize } from "remoteApi/lib/serialize";

type AnyFn = (...args: unknown[]) => unknown;

/**
 * JSON-RPC codes, duplicated as literals because `protocol.ts` cannot be imported here (see the
 * only-import rule above). `dispatch.runDrain` passes `e.code` through to the peer verbatim, so
 * these must stay in step with `Code` in `remoteApi/lib/protocol`.
 */
const CODE_NO_METHOD = -32601; // unknown ns path, or a path that is not callable
const CODE_NS_THREW = -32000; // the ns function itself threw
const CODE_RAM = -32002; // could not grow the allocation. THE CALL WAS NOT MADE.
const CODE_UNREACHABLE = -32005; // handle object / class instance / cycle — not expressible as data

/** `RamCostConstants.Base` (`WorkerScript.ts:41`), the floor `dynamicRamUsage` starts at. */
const ENGINE_BASE_GB = 1.6;
/** `RamCostConstants.Max` (`RamCostGenerator.ts:14`). Above this the engine's check cannot fire. */
const ENGINE_MAX_GB = 1024;
/** Slack over the computed need, so the one growth covers the engine's own rounding. */
const HEADROOM = 2;

export async function main(ns: NS): Promise<void> {
  ns.ramOverride(2);

  const api = ns as unknown as Record<string, AnyFn>;
  const argv = (ns as unknown as { args: readonly unknown[] }).args;

  const id = String(argv[0] ?? "");
  const path = String(argv[1] ?? "");
  const port = Number(argv[3] ?? 0);

  // The reply is written at most once. `replied` is what keeps the atExit frame below from
  // duplicating a result that already went out — the dispatcher tolerates the extra frame (it
  // discards ids it no longer holds) but there is no reason to spend port capacity on it, and
  // `Settings.MaxPortCapacity` is 50 with silent oldest-first eviction (`NetscriptPort.ts:59-63`).
  let replied = false;

  const reply = (body: Record<string, unknown>): void => {
    if (replied) return;
    let frame: string;
    try {
      frame = JSON.stringify({ id, ...body });
    } catch (e) {
      // Should be unreachable — everything below has already been through `serialize` — but a
      // vanished worker is the worst possible failure here, so the fallback is a valid frame.
      frame = JSON.stringify({
        id,
        ok: false,
        e: { code: CODE_UNREACHABLE, message: `result is not JSON-encodable: ${String(e)}`, data: { path } },
      });
    }
    try {
      api["writePort"](port, frame);
      replied = true;
    } catch {
      // The port is gone (a prestige clears every NetscriptPort, `NetscriptWorker.ts:40-46`). The
      // dispatcher's liveness sweep reaps this id with -32007 on its next tick, which is exactly
      // the case the sweep exists for.
    }
  };

  // Registered FIRST, before anything that can throw, so a kill is OBSERVABLE rather than inferred.
  // Without it the peer waits for the dispatcher's `isRunning` sweep; with it the news is immediate.
  api["atExit"](() => {
    if (!replied) reply({ ok: false, state: "died" });
  });

  let args: unknown[];
  try {
    const parsed: unknown = JSON.parse(String(argv[2] ?? "[]"));
    args = Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    reply({ ok: false, e: { code: CODE_NS_THREW, message: `bad argsJson: ${String(e)}`, data: { path } } });
    return;
  }

  // --- reserve, exactly per §6.3's contract ---------------------------------------------------
  // `getFunctionRamCost` is 0 GB, takes the dotted path directly, and validates existence for free
  // via `throwOnUndefined` — so an unknown path can never go stale against the game build. It
  // throws a BARE STRING for an undefined path (`RamCostGenerator.ts:760-763`) and a real Error for
  // a namespace-only path (`:773`), so `String(e)` is the only safe normalisation; `e.message`
  // would be `undefined` on the first.
  let costGb: number;
  try {
    costGb = api["getFunctionRamCost"](path) as number;
  } catch (e) {
    reply({
      ok: false,
      e: {
        code: CODE_NO_METHOD,
        message: String(e),
        data: { path, thrown: e instanceof Error ? "Error" : "string" },
      },
    });
    return;
  }
  if (typeof costGb !== "number" || !Number.isFinite(costGb)) costGb = 0;

  const live = api["self"]() as { dynamicRamUsage?: number; ramUsage: number };
  const usedGb = live.dynamicRamUsage ?? ENGINE_BASE_GB;
  const haveGb = live.ramUsage;
  const needGb = usedGb + costGb;

  // Once the ALLOCATION is at the engine clamp, `dynamicRamUsage > 1.00000000000001 * ramUsage`
  // (`NetscriptHelpers.tsx:489,:495`) can never fire again for any call, so growth is pointless and
  // a comparison against `needGb` would refuse forever.
  if (haveGb < ENGINE_MAX_GB && needGb > haveGb) {
    const gotGb = api["ramOverride"](needGb + HEADROOM) as number;
    // THE SILENT NO-OP: `ramOverride` returns the old `ramUsage` when home has no room. Compare, or
    // the very next call is an uncatchable kill.
    if (typeof gotGb !== "number" || gotGb < needGb) {
      reply({
        ok: false,
        e: {
          code: CODE_RAM,
          message: `cannot grow worker allocation to ${needGb} GB on home`,
          data: { path, needGb, haveGb: typeof gotGb === "number" ? gotGb : haveGb },
        },
      });
      return; // THE CALL IS NOT MADE.
    }
  }

  // --- the one call ---------------------------------------------------------------------------
  const target = resolvePath(ns, path);
  if (target === undefined || typeof target.fn !== "function") {
    reply({
      ok: false,
      e: { code: CODE_NO_METHOD, message: `no such callable ns path: ${path}`, data: { path } },
    });
    return;
  }

  let value: unknown;
  try {
    const r = (target.fn as AnyFn).apply(target.parent, args);
    // Thenable check, NEVER `instanceof Promise`: scripts load as blob modules via dynamic
    // `import()` (`NetscriptJSEvaluator.ts:186-197`), so cross-realm Promise identity is not
    // guaranteed, and several ns returns are `.then()` chains rather than native promises.
    value = r !== null && typeof (r as { then?: unknown })?.then === "function" ? await (r as Promise<unknown>) : r;
  } catch (e) {
    reply({
      ok: false,
      e: {
        code: CODE_NS_THREW,
        message: String(e),
        data: { path, thrown: e instanceof Error ? "Error" : "string" },
      },
    });
    return;
  }

  try {
    const s = serialize(value);
    const body: Record<string, unknown> = { ok: true, v: s.value };
    if (s.encoded.length > 0) body.encoded = s.encoded;
    if (s.elided.length > 0) body.elided = s.elided;
    reply(body);
  } catch (e) {
    // The class-instance / cycle backstop. This is what makes a detached call on an unlisted
    // handle-returning path answer with the SAME -32005 the inline path returns, instead of the
    // worker throwing, vanishing, and the peer being told -32007 lost.
    if (isSerializeError(e)) {
      reply({
        ok: false,
        e: {
          code: CODE_UNREACHABLE,
          message: e.message,
          data: { path, reason: e.serializeTag, ctor: e.ctor, at: e.path },
        },
      });
      return;
    }
    reply({ ok: false, e: { code: CODE_UNREACHABLE, message: String(e), data: { path } } });
  }
}

/** `path.split(".")` walked over `ns` by computed access. Returns the fn AND its receiver. */
function resolvePath(ns: NS, path: string): { fn: unknown; parent: unknown } | undefined {
  let parent: unknown = ns;
  let cur: unknown = ns;
  for (const key of path.split(".")) {
    if (cur === null || cur === undefined) return undefined;
    parent = cur;
    try {
      cur = (cur as Record<string, unknown>)[key];
    } catch {
      // A proxy trap can throw for an unknown key. Treat it as "no such path", not as a crash.
      return undefined;
    }
  }
  return { fn: cur, parent };
}

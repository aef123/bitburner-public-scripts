/**
 * ns.ts — build the runtime `ns` object graph from the generated manifest.
 *
 * The generated half of this package is types and data only. This is where the data becomes an
 * object you can call: one walk over `METHODS`, one function per path, each a thin wrapper over a
 * raw `ns.call` carrying its dotted path. There is no per-method code anywhere, which is the whole
 * bargain of generic dispatch — when the game adds a namespace, the manifest grows and nothing
 * here changes.
 *
 * WHAT EACH GENERATED FUNCTION CARRIES
 *   fn(...args)              -> Promise<T>. Auto-detaches for blocking paths, refuses unbounded.
 *   fn.detached(...args, o?) -> Job<T>. Runs in an `ns.exec`'d worker on home; genuinely cancellable.
 *   fn.with(options)         -> the same call with explicit per-call options. The unambiguous form.
 *   fn.path                  -> the dotted ns path, for raw `session.call` / `ns.every` specs.
 *
 * THE ONE HEURISTIC, STATED PLAINLY. `detached()` mirrors the real ns signature and then accepts an
 * optional trailing options object — which design §10.1 shows as
 * `game.ns.weaken.detached("joesguns", { timeoutMs: 900_000 })`. `ns.weaken`'s own last parameter
 * is an optional `BasicHGWOptions`, so the two are structurally indistinguishable at runtime. The
 * rule is: a trailing plain object is treated as detach options ONLY if it has at least one key and
 * EVERY key is `timeoutMs` or `allowBlocking`. `{ threads: 4 }` is an ns argument;
 * `{ timeoutMs: 900000 }` is not. Anything genuinely ambiguous should use `.with()`, which cannot
 * be misread.
 */

import { DATA_PROPS, METHODS, type MethodSpec } from "./generated";
import type { RemoteNS } from "./generated";
import type { Job } from "./job";
import type { CallOptions, BitWireSession } from "./session";

/** The only two keys that can make a trailing object detach options rather than an ns argument. */
const DETACH_OPTION_KEYS: ReadonlySet<string> = new Set(["timeoutMs", "allowBlocking"]);

type AnyFn = (...args: unknown[]) => unknown;
type Node = Record<string, unknown>;

/** One recorded call, as `ns.every` wants it. */
export interface CallSpec {
  path: string;
  args: unknown[];
}

/**
 * Build the callable `ns` graph for a session.
 *
 * The cast at the end is the one unavoidable one in this package: `RemoteNS` is generated from the
 * definitions and this builder is generic over the manifest, so nothing can prove to the compiler
 * that the two line up. `sdk/test/generated.test.ts` proves it by walking both.
 */
export function buildNs(session: BitWireSession): RemoteNS {
  const root: Node = {};

  for (const spec of METHODS) {
    place(root, spec.path, makeMethod(session, spec));
  }
  for (const path of DATA_PROPS) {
    place(root, path, makeDataProp(session, path));
  }
  return root as unknown as RemoteNS;
}

function makeMethod(session: BitWireSession, spec: MethodSpec): AnyFn {
  const fn = ((...args: unknown[]) => session.call(spec.path, args)) as AnyFn & Node;

  fn.detached = (...args: unknown[]): Job<unknown> => {
    const { call, options } = splitDetachArgs(args);
    return session.detached(spec.path, call, options);
  };
  fn.with = (options: CallOptions) => (...args: unknown[]) => session.call(spec.path, args, options);
  Object.defineProperty(fn, "path", { value: spec.path, enumerable: true });
  return fn;
}

function makeDataProp(session: BitWireSession, path: string): AnyFn {
  // Non-callable ns members route to `ns.get`, not `ns.call` — see §4.3. Exposed as a zero-arg
  // function because everything here crosses a socket and nothing can be a plain property.
  const fn = (() => session.get(path)) as AnyFn & Node;
  Object.defineProperty(fn, "path", { value: path, enumerable: true });
  return fn;
}

/** See the heuristic note in the file header. Conservative: when in doubt, it is an ns argument. */
function splitDetachArgs(args: unknown[]): { call: unknown[]; options: CallOptions } {
  if (args.length === 0) return { call: args, options: {} };
  const last = args[args.length - 1];
  if (last === null || typeof last !== "object" || Array.isArray(last)) return { call: args, options: {} };
  const keys = Object.keys(last as object);
  if (keys.length === 0 || !keys.every((k) => DETACH_OPTION_KEYS.has(k))) return { call: args, options: {} };
  return { call: args.slice(0, -1), options: last as CallOptions };
}

/** Create the intermediate namespace objects on the way to a dotted path, then set the leaf. */
function place(root: Node, dotted: string, value: unknown): void {
  const parts = dotted.split(".");
  let node = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (typeof node[key] !== "object" || node[key] === null) node[key] = {};
    node = node[key] as Node;
  }
  node[parts[parts.length - 1]] = value;
}

// ------------------------------------------------------------------------------------------------
// the recording proxy
// ------------------------------------------------------------------------------------------------

/**
 * A stand-in `ns` that records the one call a snapshot lambda makes instead of performing it.
 *
 * This is what makes design §10.1's subscription sugar work:
 *
 *     game.every(1000, { player: (ns) => ns.getPlayer(), procs: (ns) => ns.ps("home") })
 *
 * Each lambda is invoked once against the recorder, which captures `{path, args}` and returns a
 * marker. The captured specs become the `ns.every` call array. Nothing is sent while recording, and
 * the lambda's declared return type is what types the tick — so the sugar costs no type safety.
 *
 * A lambda that makes zero calls, or more than one, is a programming error and is reported as one.
 * `ns.every` results are positionally aligned with `calls` (§4.7), so one lambda must mean exactly
 * one entry or the alignment the whole tick contract rests on is gone.
 */
export function createRecorder(): { ns: RemoteNS; take(label: string): CallSpec } {
  const recorded: CallSpec[] = [];
  const root: Node = {};

  for (const spec of METHODS) {
    place(root, spec.path, (...args: unknown[]) => {
      recorded.push({ path: spec.path, args });
      return RECORDING_MARKER;
    });
  }
  for (const path of DATA_PROPS) {
    place(root, path, () => {
      recorded.push({ path, args: [] });
      return RECORDING_MARKER;
    });
  }

  return {
    ns: root as unknown as RemoteNS,
    take(label: string): CallSpec {
      if (recorded.length === 0) {
        throw new Error(
          `snapshot entry "${label}" made no ns call. Each entry must call exactly one ns method — ` +
            "`ns.every` results are positionally aligned with the call array.",
        );
      }
      if (recorded.length > 1) {
        throw new Error(
          `snapshot entry "${label}" made ${recorded.length} ns calls (${recorded
            .map((r) => r.path)
            .join(", ")}). Each entry must call exactly one; split it into separate entries.`,
        );
      }
      return recorded.pop() as CallSpec;
    },
  };
}

/** Returned by every recorded call. Never awaited — recording is entirely synchronous. */
const RECORDING_MARKER = Object.freeze({ __bitwireRecording: true });

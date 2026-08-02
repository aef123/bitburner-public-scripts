/**
 * protocol.ts — the BitWire wire codec. Envelope types, the error-code table, and the four
 * functions that turn bytes into a decision and values back into frames.
 *
 * PURE, and it imports NOTHING — not `NS`, not a logger, not a sibling module. That is deliberate
 * and it is what makes the entire wire protocol unit-testable with no game, no socket, and no mock
 * `ns` (design §3.2). Keep it that way: the first import here costs the whole property.
 *
 * The envelope is the game's own Remote File API envelope, field for field
 * (`c:/git/bitburner/src/RemoteFileAPI/MessageDefinitions.ts:4-42`), so an RFA-literate parser
 * reads our frames unmodified. Three deliberate divergences, each forced by a requirement RFA
 * never had (design §4.1):
 *
 *   1. `id` is `string | number`, not RFA's hardcoded `number` — a relay namespaces ids by
 *      prefixing ("c1:"), which needs strings.
 *   2. `error` is `{code, message, data?}`, not RFA's bare string — JSON-RPC 2.0 conformance, and
 *      a relay needs something to route on.
 *   3. Notifications exist, in both directions. RFA has none; all three push features ride on them.
 *
 * And four rules RFA gets wrong in ways that hang the peer:
 *
 *   - `decode` SWALLOWS EVERY THROW and never throws itself. RFA's `JSON.parse` is unguarded
 *     (`Remote.ts:120`), so one malformed frame escapes the socket callback and the peer waits
 *     forever.
 *   - A parse failure yields `id: null` UNCONDITIONALLY, with no attempt to recover an id from the
 *     raw text. `ns.call` args are arbitrary JSON, so a truncated frame whose *string payload*
 *     contains `"id":"c1:3"` would otherwise produce a -32700 carrying a genuinely in-flight id;
 *     the peer would resolve c1:3 from a parse error, drop its pending entry, and discard the real
 *     response. Two responses for one id, which is exactly what §4.1 exists to prevent.
 *   - `id: null` is written EXPLICITLY. `JSON.stringify` deletes undefined fields, which is how
 *     RFA ships a bare `{"jsonrpc":"2.0"}` (`Remote.ts:123`). Normative peer rule: a response
 *     carrying `id: null` is a CONNECTION-LEVEL fault — log it, optionally reconnect — and is
 *     never matched against a pending request.
 *   - Inbound `jsonrpc` is validated. RFA never checks it (`Remote.ts:120-127`).
 *
 * There is NO batch arm. A top-level array is -32600 with `id: null`. A batch containing a
 * `detach:true` call cannot be answered as one order-preserved array without withholding the whole
 * array for the duration of the longest job, and JSON-RPC 2.0 §6 offers no third option (§13). A
 * relay pipelines individual frames instead, which costs nothing because ids are client-supplied.
 *
 * There is also no `notify` REPLY path, by construction: the notify arm carries no `id` field at
 * all, so a dispatcher physically cannot correlate a response to it (JSON-RPC 2.0 §4.1).
 *
 * Not runnable. Imported by dispatch.ts and wire.ts.
 */

/** Correlation id. `string | number` — RFA hardcodes `number`; relays need string prefixes. */
export type RpcId = string | number;

/** JSON-RPC 2.0 error body. RFA's is a bare string, which is neither conformant nor routable. */
export interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

/**
 * The three things an inbound frame can be. Note there is no `batch` arm, and the `notify` arm has
 * no `id` — both absences are load-bearing.
 */
export type Decoded =
  | { kind: "request"; id: RpcId; method: string; params: Record<string, unknown> }
  | { kind: "notify"; method: string; params: Record<string, unknown> }
  | { kind: "bad"; id: RpcId | null; error: RpcError };

/**
 * The §4.9 error-code table. -32700..-32603 are JSON-RPC 2.0's reserved set; -32000..-32007 are
 * this application's, which is the range JSON-RPC 2.0 reserves for exactly that.
 */
export const Code = {
  /** `JSON.parse` failed. Always `id: null`. Connection-level. */
  PARSE: -32700,
  /** Missing/wrong `jsonrpc`, top-level array, unsupported `protocol`, oversize frame, dup `hello`. */
  INVALID_REQUEST: -32600,
  /** Unknown wire method; unknown ns path; ns path not callable. */
  NO_METHOD: -32601,
  /** Bad shape; function/ReactNode arg; `ns.get` on a callable; ambiguous `cancel` target. */
  BAD_PARAMS: -32602,
  /** A dispatcher bug. Should never be seen. */
  INTERNAL: -32603,
  /** The ns function itself threw. The game's own message is passed through. */
  NS_THREW: -32000,
  /** Bad token, any method before `hello`, or a policy denial. */
  UNAUTHORIZED: -32001,
  /** Ratchet couldn't grow, or `exec` returned 0. The call was NOT made. */
  RAM: -32002,
  /** `cancel` targeted it, or an inline deadline expired. */
  CANCELLED: -32003,
  /** Queue full, rate limit, or a published `limits` ceiling hit. */
  OVERLOADED: -32004,
  /** Handle-object return, `getSaveData`, class instance, or an oversize outbound frame. */
  UNREACHABLE: -32005,
  /** Inline blocking or unbounded call without `allowBlocking`. */
  WOULD_BLOCK: -32006,
  /** Detached worker vanished (prestige, kill, RAM eviction) or its `timeoutMs` expired. */
  LOST: -32007,
} as const;

/** The literal `"2.0"` every frame carries, inbound and outbound. */
const JSONRPC = "2.0";

type Rec = Record<string, unknown>;

/** An id is usable only if it can be correlated. Anything else is treated as no id at all. */
function isRpcId(v: unknown): v is RpcId {
  return typeof v === "string" || typeof v === "number";
}

/** Plain-object test that also excludes arrays — `params` is an object, never a positional array. */
function isRec(v: unknown): v is Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function bad(id: RpcId | null, code: number, message: string, data?: unknown): Decoded {
  const error: RpcError = { code, message };
  if (data !== undefined) error.data = data;
  return { kind: "bad", id, error };
}

/**
 * Decode one inbound frame. NEVER throws — every failure comes back as the `bad` arm, because the
 * caller is a socket callback and a throw there is a hung peer.
 *
 * The parse-failure branch emits `id: null` unconditionally. Do not add id recovery; see the file
 * header for the correctness argument, and `protocol.test.ts` for the named regression test.
 */
export function decode(frame: string): Decoded {
  try {
    let msg: unknown;
    try {
      msg = JSON.parse(frame) as unknown;
    } catch {
      // No id recovery. Ever. `id: null` is the only correct answer to bytes we could not parse.
      const bytes = typeof frame === "string" ? frame.length : 0;
      return bad(null, Code.PARSE, "parse error", { bytes });
    }

    // A top-level array is a JSON-RPC batch. Batch is not supported — one request per frame.
    if (Array.isArray(msg)) {
      return bad(null, Code.INVALID_REQUEST, "batch is not supported; send one request per frame");
    }
    if (!isRec(msg)) {
      return bad(null, Code.INVALID_REQUEST, "frame is not a JSON object");
    }

    // The id is read first so every later failure can carry it and drain the peer's pending table.
    // An id that is present but uncorrelatable (null, boolean, object, array) is no id at all.
    const hasId = "id" in msg && msg.id !== undefined;
    const id = isRpcId(msg.id) ? msg.id : null;
    if (hasId && id === null) {
      return bad(null, Code.INVALID_REQUEST, "id must be a string or a number");
    }

    if (msg.jsonrpc !== JSONRPC) {
      return bad(id, Code.INVALID_REQUEST, `jsonrpc must be "${JSONRPC}"`);
    }
    if (typeof msg.method !== "string" || msg.method.length === 0) {
      return bad(id, Code.INVALID_REQUEST, "method must be a non-empty string");
    }

    // Omitted and null params both mean "no params". Anything else non-object is a shape fault.
    let params: Rec = {};
    if (msg.params !== undefined && msg.params !== null) {
      if (!isRec(msg.params)) {
        return bad(id, Code.BAD_PARAMS, "params must be an object");
      }
      params = msg.params;
    }

    // No id => notification. It gets no reply, and the arm carries no id field to reply to.
    if (id === null) return { kind: "notify", method: msg.method, params };
    return { kind: "request", id, method: msg.method, params };
  } catch (e) {
    // Belt and braces. Nothing above should reach here; if it ever does, the socket callback still
    // returns a frame the peer can act on instead of dying.
    return bad(null, Code.INTERNAL, `decode failed: ${String(e)}`);
  }
}

/**
 * A success response. `result` is ALWAYS an object with a `value` key, never a bare value — that
 * reserved envelope is what lets `elided`, `encoded`, `tookMs`, `ramGb` land later without a
 * protocol bump, and it distinguishes "returned null" (`{"value":null}`) from "returned nothing"
 * (`{}`, since `JSON.stringify` drops the undefined key).
 *
 * `extra` can never shadow `value`.
 */
export function ok(id: RpcId, value: unknown, extra?: Record<string, unknown>): string {
  const result: Rec = { value };
  if (extra) {
    for (const key of Object.keys(extra)) {
      if (key !== "value") result[key] = extra[key];
    }
  }
  return JSON.stringify({ jsonrpc: JSONRPC, id, result });
}

/**
 * An error response. `id` is written EXPLICITLY, including `null` — an omitted id is RFA's
 * `Remote.ts:123` bug and leaves the peer with a frame it cannot classify. Only `code`, `message`
 * and (when supplied) `data` ship; anything else the caller attached is dropped.
 */
export function fail(id: RpcId | null, error: RpcError): string {
  const body: Rec = { code: error.code, message: error.message };
  if (error.data !== undefined) body.data = error.data;
  return JSON.stringify({ jsonrpc: JSONRPC, id: id === undefined ? null : id, error: body });
}

/** A notification. Carries no `id`, so per JSON-RPC 2.0 §4.1 it neither gets nor expects a reply. */
export function notify(method: string, params: unknown): string {
  return JSON.stringify({ jsonrpc: JSONRPC, method, params });
}

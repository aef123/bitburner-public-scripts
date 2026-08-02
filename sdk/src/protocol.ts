/**
 * protocol.ts — the BitWire envelope and error-code table, peer side.
 *
 * ┌───────────────────────────────────────────────────────────────────────────────────────────┐
 * │ COPIED, NOT IMPORTED. This file duplicates the parts of                                   │
 * │ `src/remoteApi/lib/protocol.ts` that the peer needs. It MUST stay in sync with it.      │
 * │                                                                                            │
 * │ The duplication is deliberate and it is a build constraint, not laziness. `sdk/` is a      │
 * │ standalone npm package (design §9.1); `src/` is compiled by `tsc` alone with no bundler,   │
 * │ no npm runtime dependencies, and a module resolver with no directory or index fallback.    │
 * │ An import across that boundary would either drag the SDK into the game build or the game   │
 * │ modules into the published package. Neither is acceptable, so the wire contract is         │
 * │ written down twice and proven equal by test.                                               │
 * │                                                                                            │
 * │ If you change an error code, a sentinel, or the envelope: change BOTH files, in one        │
 * │ commit, and check `sdk/test/wire-contract.test.ts` still passes.                           │
 * └───────────────────────────────────────────────────────────────────────────────────────────┘
 *
 * The envelope is the game's own Remote File API envelope, field for field, with three deliberate
 * divergences (design §4.1): `id` is `string | number` so a relay can namespace by prefixing;
 * `error` is `{code, message, data?}` rather than RFA's bare string; and notifications exist, in
 * both directions.
 *
 * There is no batch. A top-level array is -32600. One request per frame.
 */

/** Correlation id. `string | number` — RFA hardcodes `number`; relays need string prefixes. */
export type RpcId = string | number;

/** JSON-RPC 2.0 error body, as the dispatcher sends it. */
export interface WireError {
  code: number;
  message: string;
  data?: unknown;
}

/** A response frame. Exactly one of `result` / `error` is present. */
export interface ResponseFrame {
  jsonrpc: "2.0";
  id: RpcId | null;
  result?: { value: unknown; encoded?: string[]; elided?: string[]; [k: string]: unknown };
  error?: WireError;
}

/** A notification frame — no `id`, so per JSON-RPC 2.0 §4.1 it neither gets nor expects a reply. */
export interface NotifyFrame {
  jsonrpc: "2.0";
  method: string;
  params: Record<string, unknown>;
}

/** The §4.9 error-code table. Kept identical to `src/remoteApi/lib/protocol.ts`. */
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

/** Close codes the dispatcher uses. `4408` and friends are all in the private range. */
export const CloseCode = {
  NORMAL: 1000,
  UNAUTHORIZED: 4401,
  HANDSHAKE_DEADLINE: 4408,
  BUFFER_CEILING: 4409,
  PEER_UNRESPONSIVE: 4410,
  FRAME_TOO_LARGE: 4413,
} as const;

/** Wire protocol versions this client can speak. The server offers a LIST; we pick from it. */
export const SUPPORTED_PROTOCOLS: readonly number[] = Object.freeze([1]);

/** The `session.ready` params — the first frame on the wire, sent unprompted by the game. */
export interface SessionReady {
  protocols: number[];
  impl: string;
  auth: string[];
  nonce: string;
  deadlineMs: number;
}

/** Everything the dispatcher publishes in `limits`. Every one of them is enforced server side. */
export interface ServerLimits {
  maxQueue: number;
  maxTimerQueue: number;
  maxSubs: number;
  maxPending: number;
  minIntervalMs: number;
  tickMs: number;
  maxFrameBytes: number;
  maxInboundFrameBytes: number;
  maxInboundPerSec: number;
  maxBufferedBytes: number;
  inlineTimeoutMs: number;
  keepaliveMs: number;
}

/** The `hello` result. `lastAugReset` is not here — it arrives on `session.end` (§4.10). */
export interface HelloResult {
  protocol: number;
  pid: number;
  host: string;
  script: string;
  ram: { mode: string; allocatedGb: number; capGb: number };
  bitnode: number;
  features: Array<{ id: string; version: number }>;
  limits: ServerLimits;
  namespaces: string[];
}

/** One entry of an `ns.tick` batch. Positionally aligned with the subscription's `calls`. */
export type TickEntry =
  | { ok: true; v: unknown; encoded?: string[]; elided?: string[] }
  | { ok: false; e: WireError };

/** `ns.tick` params, straight off the wire — before the reviver runs over `results[].v`. */
export interface TickParams {
  sub: string;
  gen: number;
  seq: number;
  t: number;
  dedup: number;
  dropped: number;
  stalled: number;
  results: TickEntry[];
}

/** `session.end` params. `reason` is `"killed"` or `"shutdown"` — there is deliberately no
 *  `"prestige"`, because the game side cannot produce one (§4.10). Prestige is inferred by
 *  comparing `lastAugReset` across sessions. */
export interface SessionEnd {
  reason: "killed" | "shutdown" | string;
  pid: number;
  lastAugReset: number;
  orphanedPending: RpcId[];
}

/** The five `cancel` outcomes. Reporting which one happened is what makes cancel machine-actionable. */
export type CancelState = "killed" | "dropped" | "unsubscribed" | "unavailable" | "unknown";

export interface CancelResult {
  target: RpcId;
  state: CancelState;
  hint?: string;
  deadlineMs?: number;
}

const JSONRPC = "2.0";

/** Encode an outbound request. `params` is always an object; there are no positional params. */
export function request(id: RpcId, method: string, params: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: JSONRPC, id, method, params });
}

/** Encode an outbound notification — `session.pong` is the only one this client ever sends. */
export function notification(method: string, params: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: JSONRPC, method, params });
}

/** What one inbound frame turned out to be, after parsing. Mirrors the game's `Decoded`. */
export type Inbound =
  | { kind: "response"; id: RpcId; frame: ResponseFrame }
  | { kind: "notify"; method: string; params: Record<string, unknown> }
  /** A response carrying `id: null` — a CONNECTION-level fault. Never correlate it (§3.3). */
  | { kind: "fault"; error: WireError }
  /** We could not make sense of the bytes at all. */
  | { kind: "garbage"; raw: string; why: string };

function isRec(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Parse one inbound frame. Never throws — the caller is a socket callback, and a throw there is a
 * hung client, which is the same class of bug the game side refuses to mirror from RFA.
 *
 * `id: null` on a response does NOT come back as a `response`. It comes back as a `fault`, and the
 * type system is what enforces that the caller cannot accidentally look it up in the pending table.
 * This is the §3.3 normative peer rule made structural rather than remembered.
 */
export function parseInbound(raw: string): Inbound {
  let msg: unknown;
  try {
    msg = JSON.parse(raw) as unknown;
  } catch (e) {
    return { kind: "garbage", raw, why: `parse error: ${String(e)}` };
  }
  if (!isRec(msg)) return { kind: "garbage", raw, why: "frame is not a JSON object" };
  if (msg.jsonrpc !== JSONRPC) return { kind: "garbage", raw, why: `jsonrpc must be "${JSONRPC}"` };

  const hasId = "id" in msg;
  const isResponse = "result" in msg || "error" in msg;

  if (!hasId && !isResponse) {
    if (typeof msg.method !== "string") return { kind: "garbage", raw, why: "notification without a method" };
    return { kind: "notify", method: msg.method, params: isRec(msg.params) ? msg.params : {} };
  }

  if (msg.id === null || msg.id === undefined) {
    const err = isRec(msg.error) ? msg.error : {};
    return {
      kind: "fault",
      error: {
        code: typeof err.code === "number" ? err.code : Code.INTERNAL,
        message: typeof err.message === "string" ? err.message : "connection-level fault",
        data: err.data,
      },
    };
  }
  if (typeof msg.id !== "string" && typeof msg.id !== "number") {
    return { kind: "garbage", raw, why: "id must be a string or a number" };
  }
  if (!isResponse) return { kind: "garbage", raw, why: "frame carries an id but is neither result nor error" };

  return { kind: "response", id: msg.id, frame: msg as unknown as ResponseFrame };
}

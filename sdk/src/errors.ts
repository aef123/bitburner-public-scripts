/**
 * errors.ts — every way a BitWire call can fail, as a named class carrying the wire code.
 *
 * Design §10.1 shows callers discriminating on `e.code === -32003` and `e.code === -32002`, so the
 * numeric code is preserved on every error, including the ones this client raises locally without
 * ever touching the socket. A caller should never have to care whether a refusal came from the
 * dispatcher or from the SDK's own knowledge of the path tables — it gets the same code either way.
 */

import { Code, type RpcId, type WireError } from "./protocol";

/** Base class. Everything thrown by this package is an instance of it. */
export class BitWireError extends Error {
  /** The §4.9 wire code. Present even on locally-raised errors, so `e.code` is always meaningful. */
  readonly code: number;
  /** The error body's `data`, verbatim, when the dispatcher supplied one. */
  readonly data: unknown;
  /** The dotted ns path, when the failure was attributable to one. */
  readonly path: string | null;

  constructor(message: string, code: number, data?: unknown, path?: string | null) {
    super(message);
    this.name = "BitWireError";
    this.code = code;
    this.data = data;
    this.path = path ?? null;
  }
}

/** An error the dispatcher sent. `code` is whatever it chose; the message is passed through. */
export class BitWireRemoteError extends BitWireError {
  constructor(err: WireError, path?: string | null) {
    super(err.message, err.code, err.data, path);
    this.name = "BitWireRemoteError";
  }
}

/**
 * The path is in `unreachablePaths` (its return cannot be expressed in JSON) or takes a function
 * or ReactNode argument. Raised LOCALLY, before anything is sent: the round trip would only earn
 * you the same answer with more latency. Code is -32005 for both, matching the dispatcher.
 */
export class BitWireUnreachableError extends BitWireError {
  /** Fully-qualified ns paths to call instead. May be empty when there is no equivalent. */
  readonly use: readonly string[];

  constructor(path: string, why: string, use: readonly string[]) {
    const tail = use.length > 0 ? ` Use instead: ${use.join(", ")}.` : "";
    super(`${path} is unreachable over JSON-RPC — ${why}.${tail}`, Code.UNREACHABLE, { path, use }, path);
    this.name = "BitWireUnreachableError";
    this.use = use;
  }
}

/**
 * An unbounded path was called without `allowBlocking`. Raised LOCALLY — §9.3 makes this the SDK's
 * job specifically so a caller does not have to discover -32006 the hard way. `ns.prompt` resolves
 * only when a human clicks a modal; `ns.nextPortWrite` only if another script writes that port.
 */
export class BitWireWouldBlockError extends BitWireError {
  readonly reason: "blocking" | "unbounded";

  constructor(path: string, reason: "blocking" | "unbounded", message: string) {
    super(message, Code.WOULD_BLOCK, { path, reason }, path);
    this.name = "BitWireWouldBlockError";
    this.reason = reason;
  }
}

/**
 * The handshake did not complete: a protocol version we cannot speak, an auth method we refuse, or
 * a rejected proof. Distinct from a plain -32001 so a caller can tell "wrong token" from "the
 * policy said no to this call".
 */
export class BitWireHandshakeError extends BitWireError {
  constructor(message: string, data?: unknown) {
    super(message, Code.UNAUTHORIZED, data);
    this.name = "BitWireHandshakeError";
  }
}

/**
 * The game offered only `plain` auth — meaning `crypto.subtle` was absent in its page context —
 * and the operator has not opted in. §4.4 makes refusing the NORMATIVE peer behaviour: `plain`
 * puts the token on the wire in cleartext. Opt in with `allowPlain: true` and mean it.
 */
export class BitWirePlainAuthRefusedError extends BitWireHandshakeError {
  constructor(offered: readonly string[]) {
    super(
      "the game offers only `plain` auth, which sends the token across the wire in cleartext. " +
        "That happens when `crypto.subtle` is missing from its page context — a plain-http deployment. " +
        "Pass `allowPlain: true` only if you understand and accept that.",
      { offered },
    );
    this.name = "BitWirePlainAuthRefusedError";
  }
}

/**
 * The connection went away with calls in flight. Every pending request is rejected with one of
 * these, so no caller is ever left awaiting a promise that can no longer settle — the peer-side
 * mirror of the dispatcher's own one-response-per-id contract (§4.1).
 */
export class BitWireClosedError extends BitWireError {
  readonly closeCode: number;
  readonly reason: string;

  constructor(closeCode: number, reason: string, pendingId?: RpcId) {
    super(
      `connection closed (${closeCode}${reason ? `: ${reason}` : ""})` +
        (pendingId === undefined ? "" : ` with request ${String(pendingId)} still in flight`),
      Code.LOST,
      { closeCode, reason, id: pendingId },
    );
    this.name = "BitWireClosedError";
    this.closeCode = closeCode;
    this.reason = reason;
  }
}

/**
 * _fake.ts — the fake socket every test in this directory drives a real session over.
 *
 * Not a test file: vitest's include glob is `test/**\/*.test.ts`, so this is never collected as a
 * suite.
 *
 * THE POINT. `BitWireSession` talks to a two-method `SessionTransport` and is fed inbound frames
 * by `receive()`. So the entire client runtime — correlation, the handshake, the `id: null` rule,
 * subscriptions, detached calls, cancellation, keepalive — is exercised here with no WebSocket, no
 * `ws` dependency, no network and no game. That is what design §11 means when it says the SDK is
 * the fully testable half, and it is the reason the transport seam exists at all.
 *
 * `FakeGame` plays the dispatcher's side of the wire: it records what the client sent, and lets a
 * test answer any frame with a result, an error or a notification, in whatever order it likes —
 * including orders a well-behaved dispatcher would never produce, which is where the interesting
 * bugs are.
 */

import { BitWireSession, type SessionOptions, type SessionTransport } from "../src/session";

export interface SentFrame {
  raw: string;
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
}

export class FakeGame implements SessionTransport {
  readonly sent: SentFrame[] = [];
  readonly closes: Array<{ code: number; reason: string }> = [];
  session!: BitWireSession;

  send(frame: string): void {
    const parsed = JSON.parse(frame) as Record<string, unknown>;
    this.sent.push({
      raw: frame,
      id: parsed.id as string | number | undefined,
      method: parsed.method as string | undefined,
      params: parsed.params as Record<string, unknown> | undefined,
    });
  }

  close(code: number, reason: string): void {
    this.closes.push({ code, reason });
  }

  // ---- inbound: what the dispatcher would send us --------------------------------------------

  /** Push a raw frame at the client. */
  push(frame: unknown): void {
    this.session.receive(typeof frame === "string" ? frame : JSON.stringify(frame));
  }

  /** A success response. `result` is ALWAYS `{value}` — never a bare value (§4.1). */
  reply(id: string | number, value: unknown, extra: Record<string, unknown> = {}): void {
    this.push({ jsonrpc: "2.0", id, result: { value, ...extra } });
  }

  /** An error response. */
  replyError(id: string | number | null, code: number, message: string, data?: unknown): void {
    const error: Record<string, unknown> = { code, message };
    if (data !== undefined) error.data = data;
    this.push({ jsonrpc: "2.0", id, error });
  }

  /** A notification — no id, so it gets no reply, ever. */
  notify(method: string, params: Record<string, unknown>): void {
    this.push({ jsonrpc: "2.0", method, params });
  }

  /** The first frame on the wire. The script speaks first, unprompted (§4.4). */
  sendReady(overrides: Partial<Record<string, unknown>> = {}): void {
    this.notify("session.ready", {
      protocols: [1],
      impl: "bitwire/0.1.0",
      auth: ["hmac-sha256"],
      nonce: NONCE,
      deadlineMs: 5000,
      ...overrides,
    });
  }

  /** Answer whatever `hello` is sitting in `sent` with a plausible result body. */
  completeHandshake(overrides: Partial<Record<string, unknown>> = {}): void {
    const hello = this.find("hello");
    if (!hello?.id) throw new Error("_fake: no hello frame was sent");
    this.reply(hello.id, { ...helloResult(), ...overrides });
  }

  // ---- assertions ----------------------------------------------------------------------------

  /** The first frame sent with this wire method. */
  find(method: string): SentFrame | undefined {
    return this.sent.find((f) => f.method === method);
  }

  /** The last frame sent with this wire method. */
  findLast(method: string): SentFrame | undefined {
    return [...this.sent].reverse().find((f) => f.method === method);
  }

  all(method: string): SentFrame[] {
    return this.sent.filter((f) => f.method === method);
  }

  clear(): void {
    this.sent.length = 0;
  }
}

/** The nonce every fixture uses, so the HMAC vector below stays valid. */
export const NONCE = "9f2c1ab7d4e05583c11e6a04";
export const TOKEN = "secret-token";
/** HMAC-SHA256(key=TOKEN, msg=NONCE), hex — computed independently with node:crypto. */
export const EXPECTED_PROOF = "76dd7cf53cacaee2ddbf62bdb1ea6aefd2781922b339aea073253be47faef074";

export function helloResult(): Record<string, unknown> {
  return {
    protocol: 1,
    pid: 42,
    host: "home",
    script: "remoteApi/remote-api.js",
    ram: { mode: "ratchet", allocatedGb: 8, capGb: 1024 },
    bitnode: 5,
    features: [
      { id: "ns.call", version: 1 },
      { id: "ns.get", version: 1 },
      { id: "ns.every", version: 1 },
      { id: "cancel", version: 1 },
      { id: "detach", version: 1 },
      { id: "keepalive", version: 1 },
    ],
    limits: {
      maxQueue: 64,
      maxTimerQueue: 8,
      maxSubs: 16,
      maxPending: 8,
      minIntervalMs: 100,
      tickMs: 100,
      maxFrameBytes: 8388608,
      maxInboundFrameBytes: 1048576,
      maxInboundPerSec: 200,
      maxBufferedBytes: 4000000,
      inlineTimeoutMs: 30000,
      keepaliveMs: 15000,
    },
    namespaces: ["singularity", "stock", "hacknet", "ui"],
  };
}

/**
 * The stub proof the harness signs with by default.
 *
 * WHY A STUB. The real signer is `crypto.subtle`, whose promises settle on a real event-loop turn
 * rather than a microtask — so any test that installs fake timers would deadlock waiting for a
 * handshake that cannot complete. Substituting a plain async function keeps every other suite
 * deterministic and timer-free. The REAL implementation is not left untested: `session.test.ts`
 * opts back into it with `hmac: undefined` and asserts the exact HMAC-SHA256 vector above.
 */
export const STUB_PROOF = "stub-proof";
const stubHmac = async (): Promise<string> => STUB_PROOF;

/** A session wired to a fake game, with nothing sent yet. */
export function makeSession(options: Partial<SessionOptions> = {}): { game: FakeGame; session: BitWireSession } {
  const game = new FakeGame();
  const session = new BitWireSession(game, {
    token: TOKEN,
    // The rate limiter is real and tested separately; leaving it on here would make every other
    // test depend on wall-clock timing for no reason.
    disableRateLimit: true,
    hmac: stubHmac,
    // Passing `hmac: undefined` explicitly opts back into the real `crypto.subtle` signer.
    ...options,
  });
  game.session = session;
  return { game, session };
}

/** A session that has completed the handshake, with `sent` cleared. */
export async function connected(
  options: Partial<SessionOptions> = {},
): Promise<{ game: FakeGame; session: BitWireSession }> {
  const { game, session } = makeSession(options);
  game.sendReady();
  await flush();
  game.completeHandshake();
  await session.ready();
  await flush();
  game.clear();
  return { game, session };
}

/** Let queued microtasks run. Enough for the stub signer; see `settle()` for the real one. */
export async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

/**
 * Yield a real event-loop turn. Needed only where `crypto.subtle` is doing the signing, because
 * its promises do not settle on the microtask queue. Never call this under fake timers.
 */
export async function settle(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

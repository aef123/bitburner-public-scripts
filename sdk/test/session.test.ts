/**
 * session.test.ts — the client runtime, driven over a fake socket.
 *
 * Everything here runs with no WebSocket, no `ws`, no network and no game. `BitWireSession` talks
 * to a two-method transport and is fed frames by `receive()`, so the whole protocol surface is
 * reachable from a unit test — including sequences a well-behaved dispatcher would never produce.
 *
 * The five things this file exists to prove, in the design's own priority order:
 *   1. CORRELATION. One request, one settlement, on the right promise. Out-of-order answers,
 *      interleaved calls, and responses for ids we never sent are all covered.
 *   2. THE `id: null` RULE. A null-id response is a CONNECTION-level fault and is never matched
 *      against a pending entry — the failure mode it prevents is a -32700 resolving a genuinely
 *      in-flight request, because `ns.call` args are arbitrary JSON and a truncated frame whose
 *      string payload contains `"id":"c1:3"` is trivially reachable.
 *   3. THE HANDSHAKE, including refusing `plain` by default.
 *   4. THE LOCAL GUARDS — unreachable, unbounded, and blocking auto-detach.
 *   5. NOTHING IS LEFT HANGING. A dropped socket settles every pending call.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { connected, EXPECTED_PROOF, flush, helloResult, makeSession, settle, STUB_PROOF, TOKEN } from "./_fake";
import { Code, CloseCode } from "../src/protocol";
import {
  BitWireClosedError,
  BitWirePlainAuthRefusedError,
  BitWireRemoteError,
  BitWireUnreachableError,
  BitWireWouldBlockError,
} from "../src/errors";

afterEach(() => {
  vi.useRealTimers();
});

// ================================================================================================
// 1. correlation
// ================================================================================================

describe("correlation", () => {
  it("settles each request on its own promise, whatever order the answers arrive in", async () => {
    const { game, session } = await connected();

    const a = session.call("getServerMoneyAvailable", ["n00dles"]);
    const b = session.call("hacknet.numNodes");
    const c = session.get("pid");

    const calls = game.sent;
    expect(calls).toHaveLength(3);
    const [idA, idB, idC] = calls.map((f) => f.id!);
    expect(new Set([idA, idB, idC]).size).toBe(3);

    // Deliberately backwards.
    game.reply(idC, 42);
    game.reply(idB, 7);
    game.reply(idA, 1_250_000);

    await expect(a).resolves.toBe(1_250_000);
    await expect(b).resolves.toBe(7);
    await expect(c).resolves.toBe(42);
  });

  it("sends the dotted path and args exactly as `ns.call` params", async () => {
    const { game, session } = await connected();
    void session.call("singularity.getOwnedAugmentations", [true]);

    const frame = game.find("ns.call")!;
    expect(frame.params).toEqual({ path: "singularity.getOwnedAugmentations", args: [true] });
  });

  it("routes a data prop to ns.get, not ns.call", async () => {
    const { game, session } = await connected();
    void session.get("enums.CityName");
    expect(game.find("ns.call")).toBeUndefined();
    expect(game.find("ns.get")!.params).toEqual({ path: "enums.CityName" });
  });

  it("revives the result through the sentinel decoder", async () => {
    const { game, session } = await connected();
    const p = session.call("hacknet.getLevelUpgradeCost", [0, 1000]);
    game.reply(game.find("ns.call")!.id!, { $n: "Infinity" }, { encoded: ["$n"] });
    await expect(p).resolves.toBe(Infinity);
  });

  it("rejects with the wire code, message and data intact", async () => {
    const { game, session } = await connected();
    const p = session.call("getServer", ["nope"]);
    game.replyError(game.find("ns.call")!.id!, Code.NS_THREW, "Invalid hostname: 'nope'", {
      path: "getServer",
      thrown: "Error",
    });

    await expect(p).rejects.toBeInstanceOf(BitWireRemoteError);
    const err = await p.catch((e: BitWireRemoteError) => e);
    expect(err.code).toBe(Code.NS_THREW);
    expect(err.message).toBe("Invalid hostname: 'nope'");
    expect(err.data).toEqual({ path: "getServer", thrown: "Error" });
    expect(err.path).toBe("getServer");
  });

  it("distinguishes a null return from no return — `result` is always {value}", async () => {
    const { game, session } = await connected();
    const p = session.call("getPlayer");
    game.reply(game.find("ns.call")!.id!, null);
    await expect(p).resolves.toBeNull();
  });

  it("never settles the same request twice", async () => {
    const { game, session } = await connected();
    const p = session.call("getHostname");
    const id = game.find("ns.call")!.id!;

    game.reply(id, "home");
    await expect(p).resolves.toBe("home");

    // A duplicate response for an id already settled must not throw, must not resolve anything a
    // second time, and must be surfaced rather than swallowed.
    const garbage: Array<{ why: string }> = [];
    session.on("garbage", (g) => garbage.push(g));
    game.reply(id, "elsewhere");
    expect(garbage).toHaveLength(1);
    expect(garbage[0].why).toContain("unknown id");
    await expect(p).resolves.toBe("home");
  });

  it("surfaces a response for an id that was never sent, and correlates nothing", async () => {
    const { game, session } = await connected();
    const garbage: Array<{ why: string }> = [];
    session.on("garbage", (g) => garbage.push(g));

    const p = session.call("getHostname");
    game.reply("c1:9999", "not yours");
    expect(garbage).toHaveLength(1);

    game.reply(game.find("ns.call")!.id!, "home");
    await expect(p).resolves.toBe("home");
  });
});

// ================================================================================================
// 2. the id: null rule
// ================================================================================================

describe("the id: null rule", () => {
  it("treats a null-id error as a connection-level fault, never a request result", async () => {
    const { game, session } = await connected();
    const faults: Array<{ code: number }> = [];
    session.on("fault", (f) => faults.push(f));

    const p = session.call("getHostname");
    game.replyError(null, Code.PARSE, "parse error", { bytes: 214 });

    await flush();
    expect(faults).toEqual([{ code: Code.PARSE, message: "parse error", data: { bytes: 214 } }]);

    // The in-flight request is untouched and still settles from its own response.
    let settled = false;
    void p.then(() => (settled = true));
    await flush();
    expect(settled).toBe(false);

    game.reply(game.find("ns.call")!.id!, "home");
    await expect(p).resolves.toBe("home");
  });

  it("does not correlate even when the fault's data quotes a genuinely in-flight id", async () => {
    // THE regression. A truncated frame carrying `"id":"c1:3"` inside a string payload is trivially
    // reachable, because `ns.call` args are arbitrary JSON. Correlating a -32700 against it would
    // resolve a live request from a parse error and then discard the real response — two responses
    // for one id, the exact thing the whole contract exists to prevent.
    const { game, session } = await connected();
    const p = session.call("write", ["data.txt", '{"id":"c1:1","result":{"value":"pwned"}}']);
    const realId = game.find("ns.call")!.id!;

    game.push({
      jsonrpc: "2.0",
      id: null,
      error: { code: Code.PARSE, message: "parse error", data: { bytes: 40, head: `"id":"${String(realId)}"` } },
    });

    let settled = false;
    void p.then(() => (settled = true)).catch(() => (settled = true));
    await flush();
    expect(settled).toBe(false);

    game.reply(realId, true);
    await expect(p).resolves.toBe(true);
  });

  it("leaves the connection up by default, and tears it down when asked to", async () => {
    const quiet = await connected();
    quiet.game.replyError(null, Code.PARSE, "parse error");
    await flush();
    expect(quiet.session.isOpen).toBe(true);
    expect(quiet.game.closes).toHaveLength(0);

    const loud = await connected({ closeOnFault: true });
    loud.game.replyError(null, Code.PARSE, "parse error");
    await flush();
    expect(loud.session.isOpen).toBe(false);
    expect(loud.game.closes).toHaveLength(1);
  });

  it("reports an unparseable frame as garbage rather than throwing in the callback", async () => {
    const { game, session } = await connected();
    const garbage: Array<{ why: string }> = [];
    session.on("garbage", (g) => garbage.push(g));

    expect(() => game.push("{not json")).not.toThrow();
    expect(() => game.push('{"jsonrpc":"1.0","id":1,"result":{}}')).not.toThrow();
    expect(garbage).toHaveLength(2);
    expect(session.isOpen).toBe(true);
  });
});

// ================================================================================================
// 3. the handshake
// ================================================================================================

describe("handshake", () => {
  it("waits for session.ready, then proves the token with HMAC-SHA256 over the nonce", async () => {
    // `hmac: undefined` opts out of the harness stub and back into the real `crypto.subtle`
    // signer, so this asserts the actual wire vector — computed independently with node:crypto —
    // rather than the harness agreeing with itself.
    const { game, session } = makeSession({ hmac: undefined });
    expect(game.sent).toHaveLength(0); // the script speaks first; we say nothing until it does

    game.sendReady();
    await settle();

    const hello = game.find("hello")!;
    expect(hello.params!.protocol).toBe(1);
    expect(hello.params!.auth).toEqual({ method: "hmac-sha256", proof: EXPECTED_PROOF });
    // The token itself never crosses the wire.
    expect(hello.raw).not.toContain(TOKEN);
    expect(hello.raw).toContain(EXPECTED_PROOF);

    game.completeHandshake();
    const info = await session.ready();
    expect(info.pid).toBe(42);
    expect(info.host).toBe("home");
    expect(session.info?.limits.keepaliveMs).toBe(15000);
  });

  it("picks the highest mutually supported protocol from the offered LIST", async () => {
    const { game } = makeSession();
    game.sendReady({ protocols: [1, 99] });
    await flush();
    expect(game.find("hello")!.params!.protocol).toBe(1);
  });

  it("refuses when no offered protocol is supported", async () => {
    const { game, session } = makeSession();
    game.sendReady({ protocols: [2, 3] });
    await flush();
    await expect(session.ready()).rejects.toThrow(/no mutually supported protocol/);
    expect(game.find("hello")).toBeUndefined();
  });

  it("REFUSES plain auth by default — it would put the token on the wire", async () => {
    const { game, session } = makeSession();
    game.sendReady({ auth: ["plain"] });
    await flush();

    await expect(session.ready()).rejects.toBeInstanceOf(BitWirePlainAuthRefusedError);
    expect(game.find("hello")).toBeUndefined();
    expect(game.sent.some((f) => f.raw.includes(TOKEN))).toBe(false);
    expect(game.closes[0].code).toBe(CloseCode.UNAUTHORIZED);
  });

  it("sends plain only when the operator explicitly opted in", async () => {
    const { game } = makeSession({ allowPlain: true });
    game.sendReady({ auth: ["plain"] });
    await flush();
    expect(game.find("hello")!.params!.auth).toEqual({ method: "plain", token: TOKEN });
  });

  it("prefers hmac-sha256 whenever it is on offer", async () => {
    const { game } = makeSession({ allowPlain: true });
    game.sendReady({ auth: ["hmac-sha256", "plain"] });
    await flush();
    expect(game.find("hello")!.params!.auth).toEqual({ method: "hmac-sha256", proof: STUB_PROOF });
  });

  it("rejects ready() when the proof is refused", async () => {
    const { game, session } = makeSession();
    game.sendReady();
    await flush();
    game.replyError(game.find("hello")!.id!, Code.UNAUTHORIZED, "bad proof");
    await expect(session.ready()).rejects.toThrow(/bad proof/);
  });
});

// ================================================================================================
// 4. the local guards
// ================================================================================================

describe("local guards", () => {
  it("refuses an unreachable path locally, with the -32005 code and the use: hints", async () => {
    const { game, session } = await connected();

    await expect(session.call("getPortHandle", [3])).rejects.toBeInstanceOf(BitWireUnreachableError);
    const err = await session.call("getPortHandle", [3]).catch((e: BitWireUnreachableError) => e);
    expect(err.code).toBe(Code.UNREACHABLE);
    expect(err.use).toContain("readPort");
    // Nothing was sent: the round trip would only earn the same answer with more latency.
    expect(game.sent).toHaveLength(0);
  });

  it("refuses an unbounded path locally rather than making you discover -32006", async () => {
    const { game, session } = await connected();

    const err = await session.call("prompt", ["are you sure?"]).catch((e: BitWireWouldBlockError) => e);
    expect(err).toBeInstanceOf(BitWireWouldBlockError);
    expect(err.code).toBe(Code.WOULD_BLOCK);
    expect(err.reason).toBe("unbounded");
    expect(err.message).toContain("no bounded resolution");
    expect(err.message).toContain("allowBlocking");
    expect(game.sent).toHaveLength(0);
  });

  it("sends an unbounded path once allowBlocking is passed", async () => {
    const { game, session } = await connected();
    void session.call("prompt", ["ok?"], { allowBlocking: true });
    expect(game.find("ns.call")!.params).toEqual({ path: "prompt", args: ["ok?"], allowBlocking: true });
  });

  it("auto-detaches a blocking path, because inline would stall the whole channel", async () => {
    const { game, session } = await connected();
    void session.call("weaken", ["joesguns"]);

    const frame = game.find("ns.call")!;
    expect(frame.params!.detach).toBe(true);
    expect(frame.params!.path).toBe("weaken");
  });

  it("honours an explicit allowBlocking on a blocking path instead of auto-detaching", async () => {
    const { game, session } = await connected();
    void session.call("weaken", ["joesguns"], { allowBlocking: true });

    const frame = game.find("ns.call")!;
    expect(frame.params!.detach).toBeUndefined();
    expect(frame.params!.allowBlocking).toBe(true);
  });

  it("does not touch an ordinary path", async () => {
    const { game, session } = await connected();
    void session.call("getPlayer");
    expect(game.find("ns.call")!.params).toEqual({ path: "getPlayer", args: [] });
  });

  it("passes timeoutMs through", async () => {
    const { game, session } = await connected();
    void session.call("wget", ["http://x", "y.txt"], { timeoutMs: 5000 });
    expect(game.find("ns.call")!.params!.timeoutMs).toBe(5000);
  });
});

// ================================================================================================
// 5. detached calls and cancellation
// ================================================================================================

describe("detached calls", () => {
  it("sends detach:true, resolves the pid from ns.started, and fires the started event", async () => {
    const { game, session } = await connected();
    const job = session.detached("weaken", ["joesguns"], { timeoutMs: 900_000 });

    const frame = game.find("ns.call")!;
    expect(frame.params).toEqual({
      path: "weaken",
      args: ["joesguns"],
      detach: true,
      timeoutMs: 900_000,
    });

    const started: number[] = [];
    job.on("started", (pid) => started.push(pid));
    game.notify("ns.started", { id: frame.id, pid: 118 });

    await expect(job.pid).resolves.toBe(118);
    expect(started).toEqual([118]);

    game.reply(frame.id!, 0.05);
    await expect(job).resolves.toBe(0.05);
  });

  it("does not hang `pid` when exec refused and no ns.started ever arrives", async () => {
    const { game, session } = await connected();
    const job = session.detached("weaken", ["joesguns"]);
    const id = game.find("ns.call")!.id!;

    // -32002: `runScriptFromScript` returned 0. Nothing was written to pending, no ns.started.
    game.replyError(id, Code.RAM, "could not exec remoteApi/remote-worker.js on home", {
      path: "weaken",
      host: "home",
      needGb: 2.15,
      hint: "free home RAM, or run the call inline with allowBlocking:true",
    });

    await expect(job).rejects.toThrow(/could not exec/);
    await expect(job.pid).rejects.toBeTruthy();
  });

  it("refuses an unreachable path without sending anything, and still returns a Job", async () => {
    const { game, session } = await connected();
    const job = session.detached("singularity.getSaveData");
    await expect(job).rejects.toBeInstanceOf(BitWireUnreachableError);
    expect(game.sent).toHaveLength(0);
  });
});

describe("cancellation", () => {
  it("reports which of the five states happened", async () => {
    const { game, session } = await connected();

    const killed = session.cancel("c1:11");
    game.reply(game.find("cancel")!.id!, { target: "c1:11", state: "killed" });
    await expect(killed).resolves.toEqual({ target: "c1:11", state: "killed" });

    game.clear();
    const unknown = session.cancel("c1:99");
    game.reply(game.find("cancel")!.id!, { target: "c1:99", state: "unknown" });
    // `unknown` is a SUCCESS response, deliberately — a cancel for something already settled
    // should get a clean answer, not an error the caller has to classify.
    await expect(unknown).resolves.toEqual({ target: "c1:99", state: "unknown" });
  });

  it("carries the deadline back on `unavailable`, because an inline call cannot be cancelled", async () => {
    const { game, session } = await connected();
    const p = session.cancel("c1:7");
    game.reply(game.find("cancel")!.id!, {
      target: "c1:7",
      state: "unavailable",
      hint: "inline call in flight; use detach:true for cancellable long work",
      deadlineMs: 24_300,
    });
    const result = await p;
    expect(result.state).toBe("unavailable");
    expect(result.deadlineMs).toBe(24_300);
  });

  it("passes `kind` through to disambiguate a target that is both a request and a sub", async () => {
    const { game, session } = await connected();
    void session.cancel("c1/dash", "sub");
    expect(game.find("cancel")!.params).toEqual({ target: "c1/dash", kind: "sub" });
  });

  it("cancelling a job sends cancel for its id, and the job then rejects with -32003", async () => {
    const { game, session } = await connected();
    const job = session.detached("weaken", ["joesguns"]);
    const jobId = game.find("ns.call")!.id!;
    game.notify("ns.started", { id: jobId, pid: 118 });

    const cancelling = job.cancel();
    const cancelFrame = game.find("cancel")!;
    expect(cancelFrame.params).toEqual({ target: jobId, kind: "request" });

    // Two responses, both required: cancel gets its own, and the cancelled request still gets
    // exactly one, so neither pending table is left dangling.
    game.reply(cancelFrame.id!, { target: jobId, state: "killed" });
    game.replyError(jobId, Code.CANCELLED, "cancelled");

    await cancelling;
    const err = await job.catch((e: BitWireRemoteError) => e);
    expect(err.code).toBe(Code.CANCELLED);
  });
});

// ================================================================================================
// 6. keepalive and teardown
// ================================================================================================

describe("keepalive", () => {
  it("answers session.ping with a session.pong echoing t, and never with an id", async () => {
    const { game, session } = await connected();
    game.notify("session.ping", { t: 1721380000123 });

    const pong = game.find("session.pong")!;
    expect(pong.params).toEqual({ t: 1721380000123 });
    expect(pong.id).toBeUndefined();
    expect(session.isOpen).toBe(true);
  });

  it("tears the connection down when no ping arrives inside 2 x keepaliveMs + slack", async () => {
    vi.useFakeTimers();
    const { game, session } = await connected({ keepaliveSlackMs: 5_000 });

    const stale: Array<{ sinceMs: number }> = [];
    session.on("stale", (s) => stale.push(s));

    // keepaliveMs is 15000 in the fixture, so the window is 35s. Browser JS cannot observe
    // WebSocket ping/pong control frames, so this application-level clock is the ONLY liveness
    // signal — without it a peer that dies without a FIN leaves the socket up forever.
    vi.advanceTimersByTime(34_000);
    expect(session.isOpen).toBe(true);

    vi.advanceTimersByTime(2_000);
    expect(stale).toHaveLength(1);
    expect(session.isOpen).toBe(false);
    expect(game.closes.at(-1)!.code).toBe(CloseCode.PEER_UNRESPONSIVE);
  });

  it("restarts the clock on every ping", async () => {
    vi.useFakeTimers();
    const { game, session } = await connected();

    // Five pings, each arriving well inside the 35s window. A healthy connection never trips it.
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(30_000);
      game.notify("session.ping", { t: i });
    }
    vi.advanceTimersByTime(30_000);
    expect(session.isOpen).toBe(true);

    // Stop answering and it dies on schedule.
    vi.advanceTimersByTime(10_000);
    expect(session.isOpen).toBe(false);
  });
});

describe("teardown", () => {
  it("settles every in-flight call when the socket goes away — nothing is left hanging", async () => {
    const { game, session } = await connected();
    const a = session.call("getPlayer");
    const b = session.call("getHostname");
    const job = session.detached("weaken", ["joesguns"]);

    session.handleClose(1006, "abnormal");

    await expect(a).rejects.toBeInstanceOf(BitWireClosedError);
    await expect(b).rejects.toBeInstanceOf(BitWireClosedError);
    await expect(job).rejects.toBeInstanceOf(BitWireClosedError);
    expect(session.isOpen).toBe(false);
    void game;
  });

  it("rejects anything sent after the close, immediately, rather than hanging", async () => {
    const { session } = await connected();
    session.handleClose(1000, "bye");
    await expect(session.call("getPlayer")).rejects.toBeInstanceOf(BitWireClosedError);
  });

  it("is idempotent and emits close exactly once", async () => {
    const { session } = await connected();
    let closes = 0;
    session.on("close", () => closes++);
    session.handleClose(1000, "bye");
    session.handleClose(1000, "bye again");
    session.close();
    expect(closes).toBe(1);
  });

  it("rejects ready() if the socket dies mid-handshake", async () => {
    const { game, session } = makeSession();
    game.sendReady();
    await flush();
    session.handleClose(1006, "abnormal");
    await expect(session.ready()).rejects.toBeInstanceOf(BitWireClosedError);
  });

  it("surfaces session.end so a peer can tell `the script died` from `the network died`", async () => {
    const { game, session } = await connected();
    const ends: Array<{ reason: string; lastAugReset: number }> = [];
    session.on("end", (e) => ends.push(e));

    game.notify("session.end", {
      reason: "killed",
      pid: 42,
      lastAugReset: 1721300000000,
      orphanedPending: ["c1:11"],
    });

    expect(ends).toHaveLength(1);
    expect(ends[0].reason).toBe("killed");
    // Prestige is inferred peer-side by comparing lastAugReset across sessions — the game side
    // genuinely cannot report it, because prestige and a manual kill share an entry point.
    expect(ends[0].lastAugReset).toBe(1721300000000);
  });
});

// ================================================================================================
// 7. outbound rate limiting
// ================================================================================================

describe("outbound rate limiting", () => {
  it("shapes traffic to the published maxInboundPerSec instead of discovering it", async () => {
    const { game, session } = makeSession({ disableRateLimit: false });
    game.sendReady();
    await flush();
    // The server publishes a deliberately tiny ceiling. Every published limit is enforced server
    // side, and a rejected request still costs a response frame — so exceeding the rate does not
    // merely fail, it amplifies 1:1 into the buffer that backpressure exists to protect.
    game.completeHandshake({ limits: { ...helloResult().limits as object, maxInboundPerSec: 4 } });
    await session.ready();
    game.clear();

    for (let i = 0; i < 20; i++) void session.call("getHostname").catch(() => undefined);

    // The bucket held only a few tokens, so most of the burst is queued rather than sent.
    expect(game.sent.length).toBeGreaterThan(0);
    expect(game.sent.length).toBeLessThan(20);

    // And the queue drains on its own rather than being dropped.
    await new Promise((r) => setTimeout(r, 1200));
    expect(game.sent.length).toBeGreaterThan(4);
  });

  it("never defers a cancel or a pong behind the queue", async () => {
    const { game, session } = await connected({ disableRateLimit: false });
    // Fill the bucket's budget with ordinary calls first.
    for (let i = 0; i < 400; i++) void session.call("getHostname").catch(() => undefined);
    const before = game.sent.length;

    game.notify("session.ping", { t: 1 });
    void session.cancel("c1:1");

    // Both bypass the queue: a deferred cancel is the thing you send to get OUT of a saturated
    // channel, and a deferred pong would fake a dead connection.
    const after = game.sent.slice(before);
    expect(after.some((f) => f.method === "session.pong")).toBe(true);
    expect(after.some((f) => f.method === "cancel")).toBe(true);
  });
});

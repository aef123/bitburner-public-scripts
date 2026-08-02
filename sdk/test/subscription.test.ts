/**
 * subscription.test.ts — the push layer, peer side.
 *
 * `ns.every` is the whole of it: snapshots and log tailing are the same primitive with different
 * arguments. What is genuinely subtle is the ACCOUNTING, and that is most of what this file tests.
 *
 * The contract being checked (design §4.7):
 *   - `seq` increments on every EVALUATED tick, emitted or not, so the received stream WILL have
 *     gaps and those gaps are the mechanism rather than a fault.
 *   - A suppressed tick increments EXACTLY ONE counter, in a fixed order: `stalled`, then
 *     `dropped`, then `dedup`. Without that rule two conforming implementations disagree.
 *   - Therefore, within one generation:  seq(n) − seq(n−1) − 1 == dedup + dropped + stalled.
 *   - Replacement preserves `seq` and bumps `gen`. The identity is asserted WITHIN a generation
 *     only, so the first tick after a replace has no gap to report — `null`, not a misleading 0.
 *   - A tick for a superseded generation must be discarded, never delivered.
 */

import { describe, expect, it } from "vitest";
import { connected, flush } from "./_fake";
import type { Gap, Tick } from "../src/subscription";
import type { KeyedTick } from "../src/client";
import { Game } from "../src/client";
import { helloResult } from "./_fake";

/** Subscribe positionally and return the live subscription plus a recorder of received ticks. */
async function subscribe(dedupe = false) {
  const { game, session } = await connected();
  const pending = session.everyRaw(
    "c1/dash",
    1000,
    [{ path: "getPlayer" }, { path: "getServerMoneyAvailable", args: ["home"] }],
    { dedupe },
  );
  const frame = game.find("ns.every")!;
  game.reply(frame.id!, { sub: "c1/dash", intervalMs: 1000, n: 2, gen: 1 });
  const sub = await pending;

  const ticks: Tick[] = [];
  const gaps: Gap[] = [];
  sub.on("tick", (t) => ticks.push(t));
  sub.on("gap", (g) => gaps.push(g));
  game.clear();
  return { game, session, sub, ticks, gaps, frame };
}

/** Push one `ns.tick` notification with the counters a test wants. */
function tick(
  game: Awaited<ReturnType<typeof subscribe>>["game"],
  over: Partial<{ gen: number; seq: number; dedup: number; dropped: number; stalled: number; results: unknown[] }>,
): void {
  game.notify("ns.tick", {
    sub: "c1/dash",
    gen: 1,
    seq: 1,
    t: 1_721_380_000_000,
    dedup: 0,
    dropped: 0,
    stalled: 0,
    results: [
      { ok: true, v: { skills: { hacking: 812 } } },
      { ok: true, v: 1_200_000_000 },
    ],
    ...over,
  });
}

describe("ns.every — subscribe", () => {
  it("sends the call array and reports the EFFECTIVE interval, not the one asked for", async () => {
    const { game, session } = await connected();
    const pending = session.everyRaw("c1/fast", 10, [{ path: "getPlayer" }], { dedupe: true });

    const frame = game.find("ns.every")!;
    expect(frame.params).toEqual({
      sub: "c1/fast",
      intervalMs: 10,
      dedupe: true,
      calls: [{ path: "getPlayer", args: [] }],
    });

    // The dispatcher CLAMPS below minIntervalMs rather than rejecting, and echoes what you got.
    game.reply(frame.id!, { sub: "c1/fast", intervalMs: 100, n: 1, gen: 1 });
    const sub = await pending;
    expect(sub.intervalMs).toBe(100);
    expect(sub.gen).toBe(1);
  });

  it("propagates a subscribe-time refusal — blocking paths are rejected with no escape", async () => {
    const { game, session } = await connected();
    const pending = session.everyRaw("c1/bad", 1000, [{ path: "weaken", args: ["joesguns"] }]);
    game.replyError(game.find("ns.every")!.id!, -32006, "weaken cannot be used in a subscription", {
      sub: "c1/bad",
      path: "weaken",
      index: 0,
      reason: "blocking",
    });
    await expect(pending).rejects.toThrow(/cannot be used in a subscription/);
  });
});

describe("ns.every — delivery and the reviver", () => {
  it("delivers results positionally aligned with the call array", async () => {
    const { game, ticks } = await subscribe();
    tick(game, { seq: 1 });

    expect(ticks).toHaveLength(1);
    expect(ticks[0].results).toHaveLength(2);
    expect(ticks[0].results[0]).toEqual({ ok: true, value: { skills: { hacking: 812 } } });
    expect(ticks[0].results[1]).toEqual({ ok: true, value: 1_200_000_000 });
  });

  it("revives per-entry sentinels — a tick full of Infinity is otherwise unrevivable", async () => {
    const { game, ticks } = await subscribe();
    tick(game, {
      seq: 1,
      results: [
        { ok: true, v: { $n: "Infinity" }, encoded: ["$n"] },
        { ok: true, v: { $map: [["ll", 1]] }, encoded: ["$map"] },
      ],
    });

    const [first, second] = ticks[0].results;
    expect(first).toMatchObject({ ok: true, value: Infinity });
    expect((second as { value: Map<string, number> }).value.get("ll")).toBe(1);
  });

  it("is per-call fault-isolated — one bad path does not kill the batch", async () => {
    const { game, ticks } = await subscribe();
    tick(game, {
      seq: 1,
      results: [
        { ok: true, v: 1 },
        { ok: false, e: { code: -32000, message: "hacknet.numNodes: no hacknet" } },
      ],
    });

    expect(ticks[0].results[0]).toEqual({ ok: true, value: 1 });
    expect(ticks[0].results[1]).toEqual({
      ok: false,
      error: { code: -32000, message: "hacknet.numNodes: no hacknet", data: undefined },
    });
  });
});

describe("ns.every — the gap identity", () => {
  it("reports no gap on the first tick, rather than a misleading zero", async () => {
    const { game, ticks, gaps } = await subscribe();
    tick(game, { seq: 1 });
    expect(ticks[0].gap).toBeNull();
    expect(gaps).toHaveLength(0);
  });

  it("holds seq(n) − seq(n−1) − 1 == dedup + dropped + stalled across a scripted sequence", async () => {
    const { game, sub, ticks } = await subscribe();
    const desyncs: unknown[] = [];
    sub.on("desync", (d) => desyncs.push(d));

    // A realistic run: some evaluated and emitted, some deduped, some backpressure-dropped, some
    // stalled behind a long call. Every suppressed opportunity increments exactly one counter.
    tick(game, { seq: 1 });
    tick(game, { seq: 5, dedup: 3, dropped: 0, stalled: 0 });
    tick(game, { seq: 9, dedup: 1, dropped: 2, stalled: 0 });
    tick(game, { seq: 20, dedup: 0, dropped: 0, stalled: 10 });
    tick(game, { seq: 21 });

    expect(ticks).toHaveLength(5);
    expect(desyncs).toEqual([]);
    expect(ticks.map((t) => t.gap?.total ?? null)).toEqual([null, 3, 3, 10, 0]);
  });

  it("flags a desync when the counters do not add up to the seq jump", async () => {
    const { game, sub, ticks } = await subscribe();
    const desyncs: Array<{ expected: number; reported: number }> = [];
    sub.on("desync", (d) => desyncs.push(d));

    tick(game, { seq: 1 });
    // seq jumped 4, but the counters only account for 1. Either side is wrong; say so loudly
    // rather than quietly producing plausible-looking numbers.
    tick(game, { seq: 6, dedup: 1 });

    expect(desyncs).toEqual([{ expected: 4, reported: 1 }].map((d) => expect.objectContaining(d)));
    // The tick is still delivered — the data is not necessarily wrong, the accounting is.
    expect(ticks).toHaveLength(2);
  });

  it("emits `gap` only when something was actually suppressed", async () => {
    const { game, gaps } = await subscribe();
    tick(game, { seq: 1 });
    tick(game, { seq: 2 });
    expect(gaps).toHaveLength(0);
    tick(game, { seq: 5, stalled: 2, dedup: 1 });
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toEqual({ dedup: 1, dropped: 0, stalled: 2, total: 3 });
  });
});

describe("ns.every — replacement and generations", () => {
  it("re-issuing replaces rather than duplicating, preserves seq and bumps gen", async () => {
    const { game, session, sub, ticks } = await subscribe();
    tick(game, { seq: 4, gen: 1 });
    expect(sub.gen).toBe(1);

    const pending = session.everyRaw("c1/dash", 500, [{ path: "getPlayer" }]);
    game.reply(game.findLast("ns.every")!.id!, { sub: "c1/dash", intervalMs: 500, n: 1, gen: 2 });
    const replaced = await pending;

    // The SAME object: one subscription id, one subscription.
    expect(replaced).toBe(sub);
    expect(sub.gen).toBe(2);

    // seq is NOT reset by the dispatcher — a relay's resync replay relies on the identity
    // surviving a replacement — but the baseline is dropped, so the first tick of the new
    // generation has no gap to report.
    tick(game, { seq: 5, gen: 2, results: [{ ok: true, v: 1 }] });
    expect(ticks.at(-1)!.gen).toBe(2);
    expect(ticks.at(-1)!.gap).toBeNull();

    tick(game, { seq: 7, gen: 2, dedup: 1, results: [{ ok: true, v: 2 }] });
    expect(ticks.at(-1)!.gap).toEqual({ dedup: 1, dropped: 0, stalled: 0, total: 1 });
  });

  it("discards a tick from a superseded generation instead of delivering it", async () => {
    const { game, session, sub, ticks } = await subscribe();
    const pending = session.everyRaw("c1/dash", 500, [{ path: "getPlayer" }]);
    game.reply(game.findLast("ns.every")!.id!, { sub: "c1/dash", intervalMs: 500, n: 1, gen: 2 });
    await pending;

    // The dispatcher drops these before emitting, but one can already be in the socket's send
    // buffer when the replace is processed. Clients must tolerate it (§4.7 rule 3).
    tick(game, { seq: 6, gen: 1 });
    expect(ticks).toHaveLength(0);
    expect(sub.discardedStaleTicks).toBe(1);

    tick(game, { seq: 7, gen: 2, results: [{ ok: true, v: 1 }] });
    expect(ticks).toHaveLength(1);
  });
});

describe("ns.every — lifecycle", () => {
  it("close() cancels the sub and stops delivering", async () => {
    const { game, sub, ticks } = await subscribe();
    const closed: Array<{ reason: string }> = [];
    sub.on("closed", (c) => closed.push(c));

    const closing = sub.close();
    const cancel = game.find("cancel")!;
    expect(cancel.params).toEqual({ target: "c1/dash", kind: "sub" });
    game.reply(cancel.id!, { target: "c1/dash", state: "unsubscribed" });
    await closing;

    expect(closed).toEqual([{ reason: "closed" }]);
    expect(sub.isOpen).toBe(false);

    tick(game, { seq: 99 });
    expect(ticks).toHaveLength(0);
  });

  it("a tick for a torn-down sub is discarded quietly, not treated as an error", async () => {
    const { game, session, sub } = await subscribe();
    const garbage: unknown[] = [];
    session.on("garbage", (g) => garbage.push(g));

    const closing = sub.close();
    game.reply(game.find("cancel")!.id!, { target: "c1/dash", state: "unsubscribed" });
    await closing;

    tick(game, { seq: 100 });
    expect(garbage).toHaveLength(0);
  });

  it("marks subscriptions closed when the connection goes away — they are connection-scoped", async () => {
    const { session, sub } = await subscribe();
    const closed: Array<{ reason: string }> = [];
    sub.on("closed", (c) => closed.push(c));

    // The dispatcher does subs.clear() on every onDown, so they are gone whether we say so or not.
    session.handleClose(1006, "abnormal");
    expect(closed).toEqual([{ reason: "connection" }]);
    expect(sub.isOpen).toBe(false);
  });
});

// ================================================================================================
// the keyed sugar
// ================================================================================================

describe("keyed snapshots", () => {
  it("records one call per lambda and maps the results back onto the keys", async () => {
    const { game, session } = await connected();
    const info = helloResult() as never;
    const game2 = new Game(session, info);

    const pending = game2.every(
      1000,
      {
        player: (ns) => ns.getPlayer(),
        home: (ns) => ns.getServerMoneyAvailable("home"),
        procs: (ns) => ns.ps("home"),
      },
      { dedupe: true, sub: "c1/dash" },
    );
    await flush();

    const frame = game.find("ns.every")!;
    expect(frame.params).toEqual({
      sub: "c1/dash",
      intervalMs: 1000,
      dedupe: true,
      calls: [
        { path: "getPlayer", args: [] },
        { path: "getServerMoneyAvailable", args: ["home"] },
        { path: "ps", args: ["home"] },
      ],
    });

    game.reply(frame.id!, { sub: "c1/dash", intervalMs: 1000, n: 3, gen: 1 });
    const dash = await pending;

    const ticks: Array<KeyedTick<never>> = [];
    dash.on("tick", (t) => ticks.push(t as never));

    game.notify("ns.tick", {
      sub: "c1/dash",
      gen: 1,
      seq: 1,
      t: 1,
      dedup: 0,
      dropped: 0,
      stalled: 0,
      results: [
        { ok: true, v: { skills: { hacking: 812 } } },
        { ok: true, v: 1_200_000_000 },
        { ok: false, e: { code: -32000, message: "ps: nope" } },
      ],
    });

    const t = ticks[0] as unknown as KeyedTick<Record<string, () => unknown>>;
    expect(t.values.player).toEqual({ skills: { hacking: 812 } });
    expect(t.values.home).toBe(1_200_000_000);
    // Fault isolation survives the mapping: a failed entry lands in `errors`, not in `values`,
    // and the rest of the tick is still usable.
    expect(t.values.procs).toBeUndefined();
    expect(t.errors.procs).toEqual({ code: -32000, message: "ps: nope", data: undefined });
  });

  it("rejects a lambda that makes no call — results are positionally aligned and must line up", async () => {
    const { session } = await connected();
    const g = new Game(session, helloResult() as never);
    await expect(g.every(1000, { nothing: () => 1 })).rejects.toThrow(/made no ns call/);
  });

  it("rejects a lambda that makes more than one call", async () => {
    const { session } = await connected();
    const g = new Game(session, helloResult() as never);
    await expect(
      g.every(1000, {
        two: (ns) => {
          void ns.getPlayer();
          return ns.getHostname();
        },
      }),
    ).rejects.toThrow(/made 2 ns calls/);
  });
});

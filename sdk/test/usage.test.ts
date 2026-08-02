/**
 * usage.test.ts — design §10.1's usage example, compiled and run against a fake socket.
 *
 * The design shows what using the SDK is supposed to look like. This file is that example, made
 * executable. It exists because a typed client surface can pass `tsc` and still be unusable: the
 * types can be right while `t.values.player.skills.hacking` is `unknown`, or `.detached()` refuses
 * the arguments the docs show, or `Infinity` comes back as `null`.
 *
 * So the assertions here are deliberately half runtime and half COMPILE TIME. The `satisfies` and
 * the explicitly-annotated locals below are load-bearing: if the generated surface regresses to
 * `unknown` or `any`, this file stops compiling under `tsconfig.test.json` even though every
 * runtime expectation would still pass.
 */

import { describe, expect, it } from "vitest";
import { connected, flush, helloResult } from "./_fake";
import { Game } from "../src/client";
import { Code } from "../src/protocol";
import type { Player } from "../src/netscript";
import type { HelloResult } from "../src/protocol";

async function game() {
  const { game: fake, session } = await connected();
  return { fake, session, g: new Game(session, helloResult() as unknown as HelloResult) };
}

describe("§10.1 — simple calls", () => {
  it("types and returns an ordinary call", async () => {
    const { fake, g } = await game();

    const pending = g.ns.getServerMoneyAvailable("n00dles");
    fake.reply(fake.find("ns.call")!.id!, 1_250_000);

    // COMPILE-TIME: the generated return type must be Promise<number>, not Promise<unknown>.
    const money: number = await pending;
    expect(money).toBe(1_250_000);
  });

  it("types a namespaced call with its real return type", async () => {
    const { fake, g } = await game();

    const pending = g.ns.singularity.getOwnedAugmentations(true);
    expect(fake.find("ns.call")!.params).toEqual({
      path: "singularity.getOwnedAugmentations",
      args: [true],
    });
    fake.reply(fake.find("ns.call")!.id!, ["CashRoot Starter Kit", "NeuroFlux Governor"]);

    // COMPILE-TIME: string[], from the definitions, through the generator, to here.
    const augs: string[] = await pending;
    expect(augs).toEqual(["CashRoot Starter Kit", "NeuroFlux Governor"]);
  });

  it("types a structured return, so property access is checked", async () => {
    const { fake, g } = await game();

    const pending = g.ns.getPlayer();
    fake.reply(fake.find("ns.call")!.id!, { skills: { hacking: 812 }, money: 1.2e9, city: "Sector-12" });

    const player: Player = await pending;
    // COMPILE-TIME: `skills.hacking` is a number on the real `Player` type, not an index into any.
    const hacking: number = player.skills.hacking;
    expect(hacking).toBe(812);
  });

  it("Infinity survives the round trip, exactly as §10.1 claims", async () => {
    const { fake, g } = await game();

    const pending = g.ns.hacknet.getLevelUpgradeCost(0, 1000);
    // What the dispatcher actually sends for a maxed upgrade. Plain JSON.stringify would send null.
    fake.reply(fake.find("ns.call")!.id!, { $n: "Infinity" }, { encoded: ["$n"] });

    const cost: number = await pending;
    expect(cost === Infinity).toBe(true);
  });

  it("routes a data prop through ns.get, not ns.call", async () => {
    const { fake, g } = await game();

    const pending = g.ns.pid();
    expect(fake.find("ns.call")).toBeUndefined();
    fake.reply(fake.find("ns.get")!.id!, 42);

    const pid: number = await pending;
    expect(pid).toBe(42);
  });
});

describe("§10.1 — subscriptions", () => {
  it("builds the call array from lambdas and types the tick by key", async () => {
    const { fake, g } = await game();

    const pending = g.every(
      1000,
      {
        player: (ns) => ns.getPlayer(),
        home: (ns) => ns.getServerMoneyAvailable("home"),
        procs: (ns) => ns.ps("home"),
      },
      { dedupe: true },
    );
    await flush();

    const frame = fake.find("ns.every")!;
    expect(frame.params).toMatchObject({
      intervalMs: 1000,
      dedupe: true,
      calls: [
        { path: "getPlayer", args: [] },
        { path: "getServerMoneyAvailable", args: ["home"] },
        { path: "ps", args: ["home"] },
      ],
    });
    fake.reply(frame.id!, { sub: frame.params!.sub, intervalMs: 1000, n: 3, gen: 1 });

    const dash = await pending;
    let seen = 0;
    dash.on("tick", (t) => {
      seen++;
      // COMPILE-TIME: every one of these is typed from the lambda's own return type.
      const hacking: number = t.values.player.skills.hacking;
      const money: number = t.values.home;
      const procs: number = t.values.procs.length;
      expect([hacking, money, procs]).toEqual([812, 1.2e9, 1]);

      // §10.1: "gap is null on the first tick of a new generation".
      expect(t.gap).toBeNull();
    });

    fake.notify("ns.tick", {
      sub: dash.sub,
      gen: 1,
      seq: 1,
      t: 1,
      dedup: 0,
      dropped: 0,
      stalled: 0,
      results: [
        { ok: true, v: { skills: { hacking: 812 } } },
        { ok: true, v: 1.2e9 },
        { ok: true, v: [{ filename: "batch-manager.js", threads: 1, args: [], pid: 84 }] },
      ],
    });

    expect(seen).toBe(1);
    // The effective interval is what the server echoed, not what was asked for.
    expect(dash.intervalMs).toBe(1000);
  });
});

describe("§10.1 — long-running work with cancellation", () => {
  it("detaches, reports the pid, and cancels cleanly", async () => {
    const { fake, g } = await game();

    // §10.1 verbatim: "The SDK knows `weaken` is blocking and sets detach:true for you."
    const job = g.ns.weaken.detached("joesguns", { timeoutMs: 900_000 });
    const frame = fake.find("ns.call")!;
    expect(frame.params).toEqual({
      path: "weaken",
      args: ["joesguns"],
      detach: true,
      timeoutMs: 900_000,
    });

    const pids: number[] = [];
    job.on("started", (pid) => pids.push(pid));
    fake.notify("ns.started", { id: frame.id, pid: 118 });
    expect(pids).toEqual([118]);

    void job.cancel();
    const cancelFrame = fake.find("cancel")!;
    fake.reply(cancelFrame.id!, { target: frame.id, state: "killed" });
    fake.replyError(frame.id!, Code.CANCELLED, "cancelled");

    try {
      await job;
      throw new Error("should have rejected");
    } catch (e) {
      const err = e as { code: number };
      expect(err.code).toBe(Code.CANCELLED);
    }
  });

  it("surfaces a -32002 with its actionable hint when home has no RAM for a worker", async () => {
    const { fake, g } = await game();
    const job = g.ns.weaken.detached("joesguns");

    fake.replyError(fake.find("ns.call")!.id!, Code.RAM, "could not exec remoteApi/remote-worker.js on home", {
      path: "weaken",
      host: "home",
      needGb: 2.15,
      hint: "free home RAM, or run the call inline with allowBlocking:true",
    });

    const err = (await job.catch((e: unknown) => e)) as { code: number; data: { hint: string } };
    expect(err.code).toBe(Code.RAM);
    expect(err.data.hint).toContain("free home RAM");
  });
});

describe("§10.1 — things the SDK refuses locally", () => {
  it("refuses ns.prompt with the message the design specifies", async () => {
    const { fake, g } = await game();

    // §10.1: the SDK refuses locally rather than making you discover -32006.
    const err = (await g.ns.prompt("are you sure?").catch((e: unknown) => e)) as Error & { code: number };
    expect(err.message).toContain("prompt has no bounded resolution");
    expect(err.code).toBe(Code.WOULD_BLOCK);
    expect(fake.sent).toHaveLength(0);
  });

  it("refuses a handle-returning path and points at what to call instead", async () => {
    const { fake, g } = await game();

    const err = (await g.call("getPortHandle", [3]).catch((e: unknown) => e)) as Error & {
      code: number;
      data: { use: string[] };
    };
    expect(err.code).toBe(Code.UNREACHABLE);
    expect(err.data.use).toEqual(["readPort", "writePort", "tryWritePort", "peek", "clearPort"]);
    expect(fake.sent).toHaveLength(0);
  });
});

describe("§10.1 — teardown", () => {
  it("closes the subscription and then the session", async () => {
    const { fake, g } = await game();

    const pending = g.every(1000, { player: (ns) => ns.getPlayer() }, { sub: "s" });
    await flush();
    fake.reply(fake.find("ns.every")!.id!, { sub: "s", intervalMs: 1000, n: 1, gen: 1 });
    const dash = await pending;

    const closing = dash.close();
    fake.reply(fake.find("cancel")!.id!, { target: "s", state: "unsubscribed" });
    await closing;
    expect(dash.isOpen).toBe(false);

    g.close();
    expect(g.session.isOpen).toBe(false);
    expect(fake.closes.at(-1)!.code).toBe(1000);
  });
});

describe("the exported surface is what index.ts promises", () => {
  it("exposes the manifest and the error classes", async () => {
    const mod = await import("../src/index");
    for (const name of [
      "BitWire",
      "Game",
      "BitWireSession",
      "Job",
      "Subscription",
      "LogTail",
      "revive",
      "METHODS",
      "DATA_PROPS",
      "NAMESPACES",
      "BitWireError",
      "BitWireUnreachableError",
      "BitWireWouldBlockError",
      "BitWirePlainAuthRefusedError",
      "BitWireClosedError",
      "BitWireRemoteError",
      "Code",
    ]) {
      expect(mod, name).toHaveProperty(name);
    }
  });

  it("satisfies the shape a consumer would rely on", () => {
    const codes = Code satisfies Record<string, number>;
    expect(codes.WOULD_BLOCK).toBe(-32006);
  });
});

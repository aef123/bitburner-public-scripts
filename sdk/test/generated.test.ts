/**
 * generated.test.ts — the generated manifest, and the object graph built from it.
 *
 * `tools/gen-sdk.mjs` already asserts the things only the generator can see (heritage resolution,
 * overload emission, that every hand-listed path still exists in the definitions). What this file
 * checks is the half the generator cannot: that the emitted DATA and the runtime BUILDER agree, and
 * that the flags in the manifest are the same flags the dispatcher guards on.
 *
 * That last point is the one worth stating. `blocking`, `unbounded` and `unreachable` are read out
 * of `src/remoteApi/lib/paths.ts` at generation time — the same tables `dispatch.ts` imports —
 * so the client and the server cannot drift into refusing different sets. The counts below are the
 * design's own numbers (§3.3, §2.1) and a change to either side breaks this test on purpose.
 */

import { describe, expect, it } from "vitest";
import { DATA_PROPS, METHODS, NAMESPACES } from "../src/generated";
import { buildNs, createRecorder } from "../src/ns";
import type { BitWireSession } from "../src/session";

/** A session stub that records what a generated wrapper would have sent. */
function recorder() {
  const calls: Array<{ kind: string; path: string; args: unknown[]; options?: unknown }> = [];
  const session = {
    call(path: string, args: unknown[], options?: unknown) {
      calls.push({ kind: "call", path, args, options });
      return Promise.resolve("called");
    },
    get(path: string) {
      calls.push({ kind: "get", path, args: [] });
      return Promise.resolve("got");
    },
    detached(path: string, args: unknown[], options?: unknown) {
      calls.push({ kind: "detached", path, args, options });
      return { id: "x" } as never;
    },
  } as unknown as BitWireSession;
  return { session, calls };
}

describe("the manifest", () => {
  it("carries the whole ns surface", () => {
    expect(METHODS.length).toBeGreaterThan(500);
    expect(NAMESPACES).toContain("singularity");
    expect(NAMESPACES).toContain("corporation");
    // Nested namespaces are walked, not just top-level ones.
    expect(NAMESPACES).toContain("go.cheat");
  });

  it("has no duplicate paths and no malformed ones", () => {
    const paths = METHODS.map((m) => m.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const p of paths) {
      expect(p.startsWith(".")).toBe(false);
      expect(p.endsWith(".")).toBe(false);
      expect(p).not.toContain("..");
    }
  });

  it("marks exactly the 17 blocking paths from paths.ts", () => {
    const blocking = METHODS.filter((m) => m.blocking).map((m) => m.path).sort();
    expect(blocking).toEqual(
      [
        "dnet.authenticate",
        "dnet.heartbleed",
        "dnet.induceServerMigration",
        "dnet.labradar",
        "dnet.labreport",
        "dnet.memoryReallocation",
        // Darknet.ts:643. The design's prose says 16; the checkout has since gained this one and
        // `gen-paths.mjs --check` is the authority (design §3.3). The SDK auto-detaches it.
        "dnet.phishingAttack",
        "dnet.promoteStock",
        "dnet.setStasisLink",
        "grow",
        "hack",
        "share",
        "singularity.installBackdoor",
        "singularity.manualHack",
        "sleep",
        "stanek.chargeFragment",
        "weaken",
      ].sort(),
    );
    // NOT the singularity work/travel/crime family: Singularity.ts has exactly one netscriptDelay
    // call and it is in installBackdoor. The design self-rejected the earlier "~24 paths" claim.
    expect(blocking).not.toContain("singularity.travelToCity");
    expect(blocking).not.toContain("singularity.commitCrime");
  });

  it("marks the 14 unbounded paths, which are a different problem from blocking", () => {
    const unbounded = METHODS.filter((m) => m.unbounded).map((m) => m.path);
    expect(unbounded).toHaveLength(14);
    // Resolves only when a human clicks a modal.
    expect(unbounded).toContain("prompt");
    // Resolves only if some other script writes that port.
    expect(unbounded).toContain("nextPortWrite");
    expect(unbounded).toContain("grafting.waitForOngoingGrafting");
  });

  it("blocking and unbounded are disjoint — none of the unbounded set routes through netscriptDelay", () => {
    const blocking = new Set(METHODS.filter((m) => m.blocking).map((m) => m.path));
    for (const m of METHODS) if (m.unbounded) expect(blocking.has(m.path)).toBe(false);
  });

  it("marks the 8 unreachable methods from §2.1, split by why", () => {
    const unreachable = METHODS.filter((m) => m.unreachable);
    expect(unreachable).toHaveLength(8);

    const byReturn = unreachable.filter((m) => m.unreachable!.kind === "return").map((m) => m.path).sort();
    expect(byReturn).toEqual([
      "codingcontract.getContract",
      "dnet.openCache",
      "getPortHandle",
      "singularity.getSaveData",
    ]);

    const byArgument = unreachable.filter((m) => m.unreachable!.kind === "argument").map((m) => m.path).sort();
    expect(byArgument).toEqual(["atExit", "printRaw", "tprintRaw", "ui.renderPage"]);
  });

  it("gives every unreachable method a reason, and a hint where one exists", () => {
    for (const m of METHODS) {
      if (!m.unreachable) continue;
      expect(m.unreachable.why.length).toBeGreaterThan(10);
    }
    expect(METHODS.find((m) => m.path === "getPortHandle")!.unreachable!.use).toContain("readPort");
  });

  it("routes EXACTLY args, pid and enums to ns.get — not heart", () => {
    // These three arrive via additionalData on the ns proxy and are absent from the RamCosts tree,
    // so gating them on getFunctionRamCost would make them permanently unreachable behind a
    // misleading -32601. `heart` IS in the tree and dispatches like any other zero-cost function.
    expect([...DATA_PROPS].sort()).toEqual(["args", "enums", "pid"]);
    expect(DATA_PROPS).not.toContain("heart");
    expect(METHODS.some((m) => m.path === "heart.break")).toBe(true);
  });
});

describe("buildNs", () => {
  it("creates a callable for every manifest entry, at its dotted path", () => {
    const { session } = recorder();
    const ns = buildNs(session) as unknown as Record<string, unknown>;

    for (const m of METHODS) {
      const parts = m.path.split(".");
      let node: unknown = ns;
      for (const part of parts) {
        expect(node, `missing node on the way to ${m.path}`).toBeTruthy();
        node = (node as Record<string, unknown>)[part];
      }
      expect(typeof node, `${m.path} is not callable`).toBe("function");
    }
  });

  it("sends the right dotted path, at every nesting depth", async () => {
    const { session, calls } = recorder();
    const ns = buildNs(session);

    await ns.getServerMoneyAvailable("n00dles");
    await ns.singularity.getOwnedAugmentations(true);
    await ns.go.cheat.getCheatSuccessChance();

    expect(calls.map((c) => c.path)).toEqual([
      "getServerMoneyAvailable",
      "singularity.getOwnedAugmentations",
      "go.cheat.getCheatSuccessChance",
    ]);
    expect(calls[0].args).toEqual(["n00dles"]);
    expect(calls[1].args).toEqual([true]);
  });

  it("routes data props to ns.get", async () => {
    const { session, calls } = recorder();
    const ns = buildNs(session);
    await ns.pid();
    await ns.args();
    expect(calls.map((c) => c.kind)).toEqual(["get", "get"]);
    expect(calls.map((c) => c.path)).toEqual(["pid", "args"]);
  });

  it("exposes the dotted path on every wrapper, for raw calls and ns.every specs", () => {
    const { session } = recorder();
    const ns = buildNs(session);
    expect(ns.weaken.path).toBe("weaken");
    expect(ns.singularity.getOwnedAugmentations.path).toBe("singularity.getOwnedAugmentations");
  });
});

describe("buildNs — .detached() argument splitting", () => {
  it("treats a trailing object of ONLY detach keys as options", () => {
    const { session, calls } = recorder();
    const ns = buildNs(session);

    ns.weaken.detached("joesguns", { timeoutMs: 900_000 });
    expect(calls[0]).toMatchObject({
      kind: "detached",
      path: "weaken",
      args: ["joesguns"],
      options: { timeoutMs: 900_000 },
    });
  });

  it("treats a trailing object with ANY other key as a real ns argument", () => {
    // BasicHGWOptions is structurally indistinguishable from detach options at runtime, so the
    // rule is conservative: anything that is not purely {timeoutMs, allowBlocking} is an argument.
    const { session, calls } = recorder();
    const ns = buildNs(session);

    ns.weaken.detached("joesguns", { threads: 4 });
    expect(calls[0]).toMatchObject({ args: ["joesguns", { threads: 4 }], options: {} });
  });

  it("treats an empty object as an argument, not as empty options", () => {
    const { session, calls } = recorder();
    const ns = buildNs(session);
    ns.weaken.detached("joesguns", {});
    expect(calls[0].args).toEqual(["joesguns", {}]);
  });

  it("leaves arrays and primitives alone", () => {
    const { session, calls } = recorder();
    const ns = buildNs(session);
    ns.exec.detached("x.js", "home", 1, "a", "b");
    expect(calls[0].args).toEqual(["x.js", "home", 1, "a", "b"]);
  });

  it("`.with()` is the unambiguous form when the heuristic could not help", async () => {
    const { session, calls } = recorder();
    const ns = buildNs(session);
    await ns.weaken.with({ allowBlocking: true })("joesguns", { threads: 4 });
    expect(calls[0]).toMatchObject({
      kind: "call",
      args: ["joesguns", { threads: 4 }],
      options: { allowBlocking: true },
    });
  });
});

describe("createRecorder", () => {
  it("captures a call's path and args without performing it", () => {
    const rec = createRecorder();
    rec.ns.getServerMoneyAvailable("home");
    expect(rec.take("home")).toEqual({ path: "getServerMoneyAvailable", args: ["home"] });
  });

  it("captures data props too", () => {
    const rec = createRecorder();
    rec.ns.pid();
    expect(rec.take("pid")).toEqual({ path: "pid", args: [] });
  });

  it("refuses a lambda that recorded nothing, naming the entry", () => {
    const rec = createRecorder();
    expect(() => rec.take("player")).toThrow(/"player" made no ns call/);
  });

  it("refuses a lambda that recorded more than one, and names both paths", () => {
    const rec = createRecorder();
    rec.ns.getPlayer();
    rec.ns.getHostname();
    expect(() => rec.take("two")).toThrow(/made 2 ns calls \(getPlayer, getHostname\)/);
  });
});

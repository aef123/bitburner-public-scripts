/**
 * wire-contract.test.ts — proof that the hand-copied halves have not drifted apart.
 *
 * `sdk/src/protocol.ts` and `sdk/src/revive.ts` are DUPLICATES of logic in
 * `src/remoteApi/lib/protocol.ts` and `src/remoteApi/lib/serialize.ts`. The duplication is
 * forced: `sdk/` is a standalone npm package, `src/` is compiled by `tsc` alone with no bundler and
 * a module resolver that has no directory or index fallback, and an import across that boundary
 * would drag one build into the other (design §9.1). So the wire contract is written down twice.
 *
 * Twice means it can drift, and drift here is the worst kind: silent, and only visible in a running
 * game. This file is the guard. It is the ONLY place in the package that reaches across the
 * boundary, it is a TEST, and the publish tsconfig excludes `test/` — so nothing under `src/` can
 * ever reach `dist/`.
 *
 * The single most valuable assertion in the file is the last section: the game's real `serialize()`
 * feeding the SDK's real `revive()` through actual JSON text. That is the encode and decode halves
 * proven symmetric from one fixture, which is exactly what design §9.3 asks for.
 */

import { describe, expect, it } from "vitest";

// The two originals, imported directly. Both are PURE and import nothing at all, so they load in a
// plain Node context with no game, no `ns`, and no mocking.
import { Code as GameCode, fail, notify, ok } from "../../src/remoteApi/lib/protocol";
import { SENTINELS as GameSentinels, serialize } from "../../src/remoteApi/lib/serialize";

import { Code as SdkCode, parseInbound } from "../src/protocol";
import { revive, SENTINELS as SdkSentinels } from "../src/revive";

describe("the error-code table has not drifted", () => {
  it("is identical on both sides, key for key and value for value", () => {
    expect(SdkCode).toEqual(GameCode);
  });

  it("still covers all thirteen codes from the §4.9 table", () => {
    expect(Object.keys(SdkCode).sort()).toEqual(
      [
        "PARSE",
        "INVALID_REQUEST",
        "NO_METHOD",
        "BAD_PARAMS",
        "INTERNAL",
        "NS_THREW",
        "UNAUTHORIZED",
        "RAM",
        "CANCELLED",
        "OVERLOADED",
        "UNREACHABLE",
        "WOULD_BLOCK",
        "LOST",
      ].sort(),
    );
  });
});

describe("the sentinel set has not drifted", () => {
  it("is the same five keys, in the same canonical order, on both sides", () => {
    expect([...SdkSentinels]).toEqual([...GameSentinels]);
    expect([...SdkSentinels]).toHaveLength(5);
  });
});

describe("frames the dispatcher encodes are frames this client decodes", () => {
  it("parses a success response, with `result` always wrapping a `value`", () => {
    const inbound = parseInbound(ok("c1:7", 1_250_000));
    expect(inbound.kind).toBe("response");
    if (inbound.kind !== "response") throw new Error("unreachable");
    expect(inbound.id).toBe("c1:7");
    expect(inbound.frame.result?.value).toBe(1_250_000);
  });

  it("carries the `encoded` and `elided` sidecars through untouched", () => {
    const inbound = parseInbound(ok("c1:8", { $n: "Infinity" }, { encoded: ["$n"], elided: ["a.f"] }));
    if (inbound.kind !== "response") throw new Error("unreachable");
    expect(inbound.frame.result?.encoded).toEqual(["$n"]);
    expect(inbound.frame.result?.elided).toEqual(["a.f"]);
  });

  it("parses an error response and preserves code, message and data", () => {
    const inbound = parseInbound(
      fail("c1:47", {
        code: GameCode.UNREACHABLE,
        message: "result is a handle object, not data",
        data: { path: "getPortHandle", use: ["readPort"] },
      }),
    );
    if (inbound.kind !== "response") throw new Error("unreachable");
    expect(inbound.frame.error).toEqual({
      code: -32005,
      message: "result is a handle object, not data",
      data: { path: "getPortHandle", use: ["readPort"] },
    });
  });

  it("classifies an explicit id:null error as a FAULT, never as a response", () => {
    // The game writes `id: null` explicitly — an omitted id is RFA's `Remote.ts:123` bug and
    // leaves the peer with a frame it cannot classify. This is the two halves of that rule meeting.
    const frame = fail(null, { code: GameCode.PARSE, message: "parse error", data: { bytes: 214 } });
    expect(frame).toContain('"id":null');

    const inbound = parseInbound(frame);
    expect(inbound.kind).toBe("fault");
    if (inbound.kind !== "fault") throw new Error("unreachable");
    expect(inbound.error.code).toBe(-32700);
  });

  it("parses every notification the dispatcher emits", () => {
    const frames = [
      notify("session.ready", { protocols: [1], impl: "bitwire/0.1.0", auth: ["hmac-sha256"], nonce: "ab", deadlineMs: 5000 }),
      notify("session.ping", { t: 1 }),
      notify("ns.started", { id: "c1:11", pid: 118 }),
      notify("ns.tick", { sub: "s", gen: 1, seq: 1, t: 1, dedup: 0, dropped: 0, stalled: 0, results: [] }),
      notify("session.end", { reason: "killed", pid: 42, lastAugReset: 1, orphanedPending: [] }),
    ];
    for (const frame of frames) {
      const inbound = parseInbound(frame);
      expect(inbound.kind, frame).toBe("notify");
    }
  });

  it("rejects a top-level array — there is no batch, in either direction", () => {
    expect(parseInbound("[{}]").kind).toBe("garbage");
  });

  it("rejects a frame with the wrong jsonrpc version", () => {
    expect(parseInbound('{"jsonrpc":"1.0","id":1,"result":{"value":1}}').kind).toBe("garbage");
  });
});

describe("serialize -> JSON text -> revive is symmetric", () => {
  /** The real encoder, through real JSON text, into the real decoder. No shortcuts. */
  function roundTrip(value: unknown): unknown {
    const encoded = serialize(value);
    return revive(JSON.parse(JSON.stringify(encoded.value)));
  }

  it("round-trips ordinary values unchanged", () => {
    const v = { s: "hi", n: 42, f: 1.5, b: true, z: null, arr: [1, "two", false, null] };
    expect(roundTrip(v)).toEqual(v);
  });

  it("round-trips Infinity — the corruption JSON.stringify would cause on its own", () => {
    expect(JSON.parse(JSON.stringify(Infinity))).toBeNull(); // this is the bug being prevented
    expect(roundTrip(Infinity)).toBe(Infinity);
    expect(roundTrip(-Infinity)).toBe(-Infinity);
    expect(Number.isNaN(roundTrip(NaN) as number)).toBe(true);
    expect(roundTrip({ cost: Infinity, nested: [{ x: -Infinity }] })).toEqual({
      cost: Infinity,
      nested: [{ x: -Infinity }],
    });
  });

  it("round-trips a Map, which JSON.stringify renders as {}", () => {
    const aliases = new Map([["ll", { substitution: "ls -l", isGlobal: true }]]);
    expect(JSON.stringify(aliases)).toBe("{}"); // the bug being prevented
    const back = roundTrip(aliases) as Map<string, unknown>;
    expect(back).toBeInstanceOf(Map);
    expect(back.get("ll")).toEqual({ substitution: "ls -l", isGlobal: true });
  });

  it("round-trips a Set", () => {
    const back = roundTrip(new Set([1, 2, Infinity])) as Set<unknown>;
    expect(back).toBeInstanceOf(Set);
    expect([...back]).toEqual([1, 2, Infinity]);
  });

  it("round-trips bytes", () => {
    const bytes = new Uint8Array([0, 1, 2, 254, 255]);
    const back = roundTrip(bytes) as Uint8Array;
    expect(back).toBeInstanceOf(Uint8Array);
    expect([...back]).toEqual([0, 1, 2, 254, 255]);
  });

  it("round-trips hostile user data carrying every sentinel key, via $raw", () => {
    // ns.read of a JSON file, getScriptLogs of a script printing JSON, and contract `data` are all
    // arbitrary user input. Without the $raw escape the reviver would eat these.
    for (const key of GameSentinels) {
      const hostile = { [key]: "user data" };
      expect(roundTrip(hostile), key).toEqual(hostile);
    }
    expect(roundTrip({ $n: 5 })).toEqual({ $n: 5 });

    // The case the escape exists for: a user key named `$n` whose VALUE is a genuine Infinity.
    // The key must survive as data AND the value must survive as a number. Both, at once.
    expect(roundTrip({ $n: Infinity })).toEqual({ $n: Infinity });

    // And it nests. Each level with a hostile key gets its own `$raw` wrapper on the way out and
    // is unwrapped on the way back, so the shape is preserved exactly however deep it goes.
    expect(roundTrip({ $n: { $n: Infinity } })).toEqual({ $n: { $n: Infinity } });
    expect(roundTrip({ $raw: { $map: [1, 2] } })).toEqual({ $raw: { $map: [1, 2] } });
  });

  it("reports which sentinels it used, so a dumb client knows it needs a reviver", () => {
    expect(serialize({ a: Infinity, m: new Map() }).encoded).toEqual(["$n", "$map"]);
    expect(serialize({ a: 1 }).encoded).toEqual([]);
  });

  it("drops functions and names them in the `elided` sidecar", () => {
    // A sidecar carrying PATHS, not a boolean: a peer must be able to tell "this key was elided"
    // from "this key was absent", and those produce byte-identical values otherwise.
    const s = serialize({ keep: 1, submit: () => 1, nested: { cb: () => 2 } });
    expect(s.elided).toEqual(["submit", "nested.cb"]);
    expect(revive(JSON.parse(JSON.stringify(s.value)))).toEqual({ keep: 1, nested: {} });
  });
});

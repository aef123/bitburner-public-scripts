/**
 * revive.test.ts — the five sentinels, proven symmetric with the game side's serializer.
 *
 * These are the same vectors `test/remoteApi/serialize.test.ts` runs against `serialize()`. The
 * reviver here is a hand-copied duplicate of the one in `src/remoteApi/lib/serialize.ts` — the
 * package boundary forbids importing across it (design §9.1) — so "they agree" is a claim that has
 * to be tested rather than assumed. Every case below is written as WIRE BYTES in, VALUE out, so it
 * proves the contract and not just that a function is its own inverse.
 *
 * The two that silently corrupt if you get them wrong:
 *   - `$n`, because `JSON.stringify(Infinity)` is `null` and a maxed hacknet cost is `Infinity`.
 *   - `$raw`, because it must be unwrapped FIRST or a payload that legitimately contains a key
 *     named `$n` gets turned into a number.
 */

import { describe, expect, it } from "vitest";
import { revive, SENTINELS } from "../src/revive";

/** Parse the frame text the dispatcher would have sent, then revive it. Wire bytes in. */
function fromWire(json: string): unknown {
  return revive(JSON.parse(json));
}

describe("revive — the sentinel count is normative", () => {
  it("implements exactly five sentinels, in canonical order", () => {
    expect([...SENTINELS]).toEqual(["$n", "$map", "$set", "$bytes", "$raw"]);
  });
});

describe("revive — pass-through", () => {
  it("leaves ordinary JSON untouched", () => {
    const json = '{"s":"hi","n":42,"f":1.5,"b":true,"z":null,"arr":[1,"two",false,null]}';
    expect(fromWire(json)).toEqual({ s: "hi", n: 42, f: 1.5, b: true, z: null, arr: [1, "two", false, null] });
  });

  it("does not mistake the STRING \"Infinity\" for the sentinel", () => {
    expect(fromWire('{"a":"Infinity","b":"NaN"}')).toEqual({ a: "Infinity", b: "NaN" });
  });

  it("recurses into arrays and nested objects", () => {
    expect(fromWire('[[{"a":{"$n":"Infinity"}}]]')).toEqual([[{ a: Infinity }]]);
  });
});

describe("revive — $n", () => {
  it("restores Infinity, which JSON.stringify would have flattened to null", () => {
    expect(fromWire('{"$n":"Infinity"}')).toBe(Infinity);
  });

  it("restores -Infinity", () => {
    expect(fromWire('{"$n":"-Infinity"}')).toBe(-Infinity);
  });

  it("restores NaN", () => {
    expect(Number.isNaN(fromWire('{"$n":"NaN"}') as number)).toBe(true);
  });

  it("survives nesting, which is how a maxed hacknet cost actually arrives", () => {
    // The shape of an ns.call result for hacknet.getLevelUpgradeCost(0, 1000).
    const frame = '{"value":{"$n":"Infinity"},"encoded":["$n"]}';
    const result = JSON.parse(frame) as { value: unknown };
    expect(revive(result.value)).toBe(Infinity);
  });
});

describe("revive — $map and $set", () => {
  it("restores a Map, which JSON.stringify renders as {}", () => {
    // ns.ui.getAllAliases() returns Map<string, {substitution, isGlobal}>.
    const m = fromWire('{"$map":[["ll",{"substitution":"ls -l","isGlobal":true}]]}') as Map<string, unknown>;
    expect(m).toBeInstanceOf(Map);
    expect(m.get("ll")).toEqual({ substitution: "ls -l", isGlobal: true });
  });

  it("revives Map keys as well as values", () => {
    const m = fromWire('{"$map":[[{"$n":"NaN"},{"$n":"Infinity"}]]}') as Map<unknown, unknown>;
    const [[key, value]] = [...m.entries()];
    expect(Number.isNaN(key as number)).toBe(true);
    expect(value).toBe(Infinity);
  });

  it("restores a Set", () => {
    const s = fromWire('{"$set":[1,2,{"$n":"Infinity"}]}') as Set<unknown>;
    expect(s).toBeInstanceOf(Set);
    expect([...s]).toEqual([1, 2, Infinity]);
  });

  it("tolerates a malformed sentinel body rather than throwing in a socket callback", () => {
    expect(fromWire('{"$map":"not-an-array"}')).toBeInstanceOf(Map);
    expect((fromWire('{"$set":null}') as Set<unknown>).size).toBe(0);
  });
});

describe("revive — $bytes", () => {
  it("restores a Uint8Array from base64", () => {
    // btoa("hi") === "aGk="
    const bytes = fromWire('{"$bytes":"aGk="}') as Uint8Array;
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect([...bytes]).toEqual([104, 105]);
  });

  it("restores an empty buffer", () => {
    expect([...(fromWire('{"$bytes":""}') as Uint8Array)]).toEqual([]);
  });
});

describe("revive — $raw, the escape", () => {
  it("unwraps FIRST, so a user payload with a literal $n key is not turned into a number", () => {
    // ns.read of a JSON file could legitimately contain this. Without $raw-first it becomes 5.
    expect(fromWire('{"$raw":{"$n":5}}')).toEqual({ $n: 5 });
  });

  it("protects all five sentinel keys as user data", () => {
    const json = '{"$raw":{"$n":1,"$map":2,"$set":3,"$bytes":4,"$raw":5}}';
    expect(fromWire(json)).toEqual({ $n: 1, $map: 2, $set: 3, $bytes: 4, $raw: 5 });
  });

  it("does NOT re-test the unwrapped object at that level, but DOES revive its values", () => {
    // The key "$n" is user data. Its VALUE is a genuine encoded Infinity. Both must survive.
    expect(fromWire('{"$raw":{"$n":{"$n":"Infinity"}}}')).toEqual({ $n: Infinity });
  });

  it("handles a $raw payload nested inside ordinary structure", () => {
    expect(fromWire('{"file":{"$raw":{"$set":["a"]}},"ok":true}')).toEqual({
      file: { $set: ["a"] },
      ok: true,
    });
  });
});

describe("revive — totality", () => {
  it("never throws, whatever it is handed", () => {
    const hostile: unknown[] = [
      undefined,
      null,
      0,
      "",
      [],
      {},
      { $n: 12345 },
      { $bytes: 7 },
      { $raw: null },
      { $raw: [1, 2] },
      Object.create(null) as object,
    ];
    for (const v of hostile) expect(() => revive(v)).not.toThrow();
  });

  it("passes an unrecognised $-key object through with its members revived", () => {
    // Additive-by-construction: a sentinel added in a later protocol version degrades to "an
    // object with a funny key", never to an exception.
    expect(fromWire('{"$future":{"n":{"$n":"Infinity"}}}')).toEqual({ $future: { n: Infinity } });
  });
});

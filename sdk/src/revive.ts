/**
 * revive.ts — the sentinel reviver. The exact inverse of `src/remoteApi/lib/serialize.ts`.
 *
 * ┌───────────────────────────────────────────────────────────────────────────────────────────┐
 * │ COPIED, NOT IMPORTED — and this one matters more than any other duplicate in the package. │
 * │ The logic below is lifted from `revive()` in `src/remoteApi/lib/serialize.ts` and MUST  │
 * │ stay in sync with it. `sdk/` is a standalone npm package and `src/` compiles with tsc      │
 * │ alone under a resolver with no index fallback (design §9.1), so an import across that      │
 * │ boundary is not available in either direction.                                             │
 * │                                                                                            │
 * │ Symmetry is proven by test, not by inspection: `sdk/test/revive.test.ts` runs the same     │
 * │ vectors the game side's `test/remoteApi/serialize.test.ts` runs, and asserts the round     │
 * │ trip. If you touch a sentinel here, touch it there, in one commit.                          │
 * └───────────────────────────────────────────────────────────────────────────────────────────┘
 *
 * FIVE SENTINELS, AND THE COUNT IS NORMATIVE — `$n`, `$map`, `$set`, `$bytes`, `$raw`.
 *
 *   {"$n":"Infinity"|"-Infinity"|"NaN"}  ->  Infinity / -Infinity / NaN
 *   {"$map":[[k,v],…]}                   ->  Map
 *   {"$set":[…]}                         ->  Set
 *   {"$bytes":"<base64>"}                ->  Uint8Array
 *   {"$raw":{…}}                         ->  the payload, unwrapped   <- THE ESCAPE
 *
 * `$n` is the one that silently corrupts if you skip it: `JSON.stringify(Infinity)` is `null`, and
 * `Infinity` is a documented ns return in a dozen-plus places — maxed hacknet upgrade costs,
 * `cloud.getServerCost` on a bad ram value, `bladeburner.getActionEstimatedSuccessChance` for
 * General actions, `gang.getEquipmentCost`, `singularity.getDarkwebProgramCost`.
 *
 * `$raw` MUST BE UNWRAPPED FIRST, before any other sentinel is tested, and the unwrapped object is
 * NOT re-tested at that level. It is the escape hatch for ns return values that legitimately carry
 * a key named `$n`, `$map`, `$set`, `$bytes` or `$raw` — and `ns.read` of a JSON file,
 * `ns.getScriptLogs` of a script that prints JSON, and coding-contract `data` are all arbitrary
 * user-controlled input. Test the sentinels first and you silently turn a user's `{"$n": 5}` into
 * the number 5. Recursion still descends into the payload's VALUES, so a genuine `Infinity` nested
 * under a user's own `"$n"` key survives too.
 */

/** The five sentinel keys, in canonical order. Mirrors `SENTINELS` in serialize.ts. */
export const SENTINELS = ["$n", "$map", "$set", "$bytes", "$raw"] as const;

export type Sentinel = (typeof SENTINELS)[number];

function own(o: Record<string, unknown>, k: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, k);
}

/**
 * Turn a wire value back into the value `ns` actually returned.
 *
 * Total: it never throws and never rejects a shape. An unrecognised object is copied through with
 * its members revived, which is what makes the encoding additive — a sentinel added in a later
 * protocol version degrades to "an object with a funny key", not to an exception.
 */
export function revive(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(revive);
  if (value === null || typeof value !== "object") return value;

  const obj = value as Record<string, unknown>;

  // $raw FIRST, unconditionally, and the payload is NOT re-tested for sentinels at this level.
  if (own(obj, "$raw")) return reviveInner(obj.$raw);

  if (own(obj, "$n")) {
    const which = obj.$n;
    if (which === "Infinity") return Infinity;
    if (which === "-Infinity") return -Infinity;
    return NaN;
  }
  if (own(obj, "$map")) {
    const entries = Array.isArray(obj.$map) ? (obj.$map as unknown[]) : [];
    const m = new Map<unknown, unknown>();
    for (const e of entries) {
      const pair = e as unknown[];
      m.set(revive(pair[0]), revive(pair[1]));
    }
    return m;
  }
  if (own(obj, "$set")) {
    const members = Array.isArray(obj.$set) ? (obj.$set as unknown[]) : [];
    return new Set(members.map(revive));
  }
  if (own(obj, "$bytes")) {
    return fromBase64(typeof obj.$bytes === "string" ? obj.$bytes : "");
  }

  return reviveInner(obj);
}

/** Recurse into a value's members WITHOUT testing the value itself for a sentinel. */
function reviveInner(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(revive);
  if (value === null || typeof value !== "object") return value;
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(src)) out[k] = revive(src[k]);
  return out;
}

/**
 * Base64 → bytes, without `Buffer`, so this package stays runtime-agnostic and needs no
 * `@types/node`. `atob` is a global in Node 16+ and in every browser.
 */
function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/**
 * serialize.ts — the sanitizing transform between an `ns` return value and a JSON-RPC frame.
 *
 * BitWire design §3.3. This module is PURE: zero imports, no `ns`, no DOM, no npm. It is loaded by
 * `dispatch.ts` (inline calls and `ns.every` ticks) and by `src/remote-worker.ts`, where it is the
 * worker's *only* import — which is why it must stay import-free and 0 GB.
 *
 * WHY THIS EXISTS AT ALL. `JSON.stringify` is not a lossless encoder for what `ns` returns:
 *   - `JSON.stringify(Infinity)` is `null`. The design calls this the single most likely
 *     silent-corruption bug in the project, and `Infinity` is a documented return in a dozen-plus
 *     places in the d.ts — maxed hacknet upgrade costs, `cloud.getServerCost` on a bad ram value,
 *     `bladeburner.getActionEstimatedSuccessChance` for General actions, `gang.getEquipmentCost`,
 *     `singularity.getDarkwebProgramCost`.
 *   - `JSON.stringify(new Map())` is `{}`. `ns.ui.getAllAliases()` returns a Map.
 *   - Binary (`Uint8Array`) has no JSON form at all.
 *
 * FIVE SENTINELS, AND THE COUNT IS NORMATIVE — `$n`, `$map`, `$set`, `$bytes`, `$raw`. The design,
 * this file, and the SDK reviver all say five. A non-TypeScript client implements exactly these.
 *
 *   Infinity / -Infinity / NaN      ->  {"$n":"Infinity"|"-Infinity"|"NaN"}
 *   Map                             ->  {"$map":[[k,v],…]}
 *   Set                             ->  {"$set":[…]}
 *   ArrayBuffer / TypedArray        ->  {"$bytes":"<base64>"}
 *   own-enumerable function         ->  key dropped; its path appended to the `elided` sidecar
 *   object holding a sentinel key   ->  {"$raw":{…}}   <- THE ESCAPE
 *
 * THE `$raw` ESCAPE IS NOT OPTIONAL. A reviver that structurally tests `"$n" in v` corrupts any ns
 * return value that legitimately carries a `$n` key, and `ns.read` of a JSON file,
 * `ns.getScriptLogs` of a script that prints JSON, and coding-contract `data` are all arbitrary
 * user-controlled input. So any object whose own keys intersect the sentinel set is wrapped, and
 * `revive` unwraps `$raw` FIRST — before testing any other sentinel — and does not re-test the
 * unwrapped object at that level. It still recurses into the payload's *values*, so a genuine
 * `Infinity` stored under a user's own `"$n"` key survives too.
 *
 * `elided` CARRIES PATHS, NOT A BOOLEAN. A peer must be able to tell "this key was elided" from
 * "this key was absent"; those two produce byte-identical `value`s and are distinguishable only by
 * the sidecar.
 *
 * CLASS-INSTANCE HARDENING. `PortHandle` is a class (`c:/git/bitburner/src/NetscriptPort.ts:52`),
 * so `read`/`write`/`peek`/`nextWrite`/`full`/`empty`/`clear` live on the prototype, where a
 * `JSON.stringify` replacer never sees them. Left alone it would ship as `{}` — indistinguishable
 * from a legitimately empty object, which is exactly the ambiguity §3.3 forbids. Handle-returning
 * paths are refused up front by `unreachablePaths`, but that list is hand-maintained; this is the
 * backstop for the method nobody added to it. An object-like value whose prototype is not
 * `Object.prototype` (and is not one of the recognized containers) and whose prototype chain
 * carries function properties makes `serialize` THROW a tagged `SerializeError`, which `dispatch`
 * turns into `-32005 "result is a class instance, not data"` with the path and constructor name in
 * `data`. Loud beats silent.
 *
 * Cycles throw the same tagged error with `serializeTag: "circular"` rather than corrupting or
 * hanging. Callers discriminate on `serializeTag`, never `instanceof` — scripts load as blob
 * modules via dynamic `import()`, so cross-realm class identity is not guaranteed. Every runtime
 * type test below is `Object.prototype.toString`- or prototype-based for the same reason.
 *
 * This module is unit-tested with zero mocking: test/remoteApi/serialize.test.ts.
 */

/** The five sentinel keys, in canonical order. `encoded` is reported in this order. */
export const SENTINELS = ["$n", "$map", "$set", "$bytes", "$raw"] as const;

export type Sentinel = (typeof SENTINELS)[number];

/** Why `serialize` refused. `dispatch` maps both of these to `-32005`. */
export type SerializeTag = "class-instance" | "circular";

/**
 * The tagged refusal. Detect it with {@link isSerializeError}, never `instanceof` — see the
 * cross-realm note in the file header.
 */
export class SerializeError extends Error {
  readonly serializeTag: SerializeTag;
  /** Dotted path to the offending value, `""` for the root. */
  readonly path: string;
  /** Constructor name when we could recover one, else `null`. */
  readonly ctor: string | null;

  constructor(serializeTag: SerializeTag, message: string, path: string, ctor: string | null) {
    super(message);
    this.name = "SerializeError";
    this.serializeTag = serializeTag;
    this.path = path;
    this.ctor = ctor;
  }
}

export function isSerializeError(e: unknown): e is SerializeError {
  if (e === null || typeof e !== "object") return false;
  const tag = (e as { serializeTag?: unknown }).serializeTag;
  return tag === "class-instance" || tag === "circular";
}

/** What `serialize` hands back. `dispatch` omits the two sidecars from the frame when empty. */
export interface Serialized {
  /** The transformed value. Safe to hand straight to `JSON.stringify`. */
  value: unknown;
  /** Which sentinels appear anywhere in `value`, canonical order, each at most once. */
  encoded: Sentinel[];
  /** Dotted paths of every own-enumerable function that was dropped. */
  elided: string[];
}

interface Ctx {
  readonly stack: Set<object>;
  readonly encoded: Set<Sentinel>;
  readonly elided: string[];
}

const SENTINEL_LOOKUP: ReadonlySet<string> = new Set<string>(SENTINELS);

/**
 * Transform `value` into something `JSON.stringify` cannot corrupt.
 *
 * @throws {SerializeError} on a class instance carrying prototype methods, or on a cycle.
 */
export function serialize(value: unknown): Serialized {
  const ctx: Ctx = { stack: new Set<object>(), encoded: new Set<Sentinel>(), elided: [] };
  const out = walk(value, "", ctx);
  return {
    value: out,
    encoded: SENTINELS.filter((s) => ctx.encoded.has(s)),
    elided: ctx.elided,
  };
}

/**
 * The inverse of {@link serialize}. Kept here rather than only in the SDK so the two halves are
 * proven symmetric by one test file, and so `dispatch` can round-trip in its own tests.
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

// ---------------------------------------------------------------------------------------------
// the walk
// ---------------------------------------------------------------------------------------------

function walk(v: unknown, path: string, ctx: Ctx): unknown {
  if (typeof v === "number") {
    if (Number.isFinite(v)) return v;
    ctx.encoded.add("$n");
    return { $n: Number.isNaN(v) ? "NaN" : v > 0 ? "Infinity" : "-Infinity" };
  }
  if (typeof v === "function") {
    // Only reachable for a root-level or container-held function; own object properties are
    // dropped by `walkPlain` so the key vanishes entirely.
    ctx.elided.push(path);
    return null;
  }
  if (v === null || typeof v !== "object") return v;

  const obj = v as object;
  if (ctx.stack.has(obj)) {
    throw new SerializeError("circular", `circular reference at "${path}"`, path, ctorName(obj));
  }
  ctx.stack.add(obj);
  try {
    return walkObject(obj, path, ctx);
  } finally {
    ctx.stack.delete(obj);
  }
}

function walkObject(v: object, path: string, ctx: Ctx): unknown {
  const tag = Object.prototype.toString.call(v);

  if (tag === "[object ArrayBuffer]" || tag === "[object SharedArrayBuffer]") {
    ctx.encoded.add("$bytes");
    return { $bytes: toBase64(new Uint8Array(v as ArrayBuffer)) };
  }
  if (ArrayBuffer.isView(v)) {
    const view = v as ArrayBufferView;
    ctx.encoded.add("$bytes");
    return { $bytes: toBase64(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)) };
  }
  if (Array.isArray(v)) {
    return v.map((el, i) => walk(el, child(path, String(i)), ctx));
  }
  if (tag === "[object Map]") {
    ctx.encoded.add("$map");
    const entries: unknown[][] = [];
    let i = 0;
    for (const [k, val] of v as Map<unknown, unknown>) {
      const at = child(path, typeof k === "object" || k === undefined ? String(i) : String(k));
      entries.push([walk(k, `${at}.$key`, ctx), walk(val, at, ctx)]);
      i++;
    }
    return { $map: entries };
  }
  if (tag === "[object Set]") {
    ctx.encoded.add("$set");
    const members: unknown[] = [];
    let i = 0;
    for (const m of v as Set<unknown>) {
      members.push(walk(m, child(path, String(i)), ctx));
      i++;
    }
    return { $set: members };
  }

  if (!isPlainObject(v) && carriesPrototypeFunctions(v)) {
    const name = ctorName(v);
    throw new SerializeError(
      "class-instance",
      `result is a class instance, not data${name ? ` (${name})` : ""} at "${path}"`,
      path,
      name,
    );
  }

  return walkPlain(v as Record<string, unknown>, path, ctx);
}

function walkPlain(src: Record<string, unknown>, path: string, ctx: Ctx): unknown {
  const out: Record<string, unknown> = {};
  let hostile = false;

  for (const k of Object.keys(src)) {
    const value = src[k];
    if (typeof value === "function") {
      // Dropped, not nulled: the key must genuinely disappear, and the sidecar is what tells the
      // peer it was ever there.
      ctx.elided.push(child(path, k));
      continue;
    }
    if (SENTINEL_LOOKUP.has(k)) hostile = true;
    out[k] = walk(value, child(path, k), ctx);
  }

  if (!hostile) return out;
  ctx.encoded.add("$raw");
  return { $raw: out };
}

// ---------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------

function child(path: string, key: string): string {
  return path === "" ? key : `${path}.${key}`;
}

function own(o: Record<string, unknown>, k: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, k);
}

/**
 * True for `{}`, `Object.create(null)`, and a plain object from another realm. Realm-safe: a
 * cross-realm `Object.prototype` is itself an object whose own prototype is `null`.
 */
function isPlainObject(v: object): boolean {
  const p = Object.getPrototypeOf(v) as object | null;
  return p === null || p === Object.prototype || Object.getPrototypeOf(p) === null;
}

/** Walk the prototype chain (stopping before `Object.prototype`) looking for methods. */
function carriesPrototypeFunctions(v: object): boolean {
  let p = Object.getPrototypeOf(v) as object | null;
  while (p !== null && p !== Object.prototype && Object.getPrototypeOf(p) !== null) {
    for (const name of Object.getOwnPropertyNames(p)) {
      if (name === "constructor") continue;
      const d = Object.getOwnPropertyDescriptor(p, name);
      if (d && typeof d.value === "function") return true;
    }
    p = Object.getPrototypeOf(p) as object | null;
  }
  return false;
}

function ctorName(v: object): string | null {
  const p = Object.getPrototypeOf(v) as { constructor?: { name?: string } } | null;
  const n = p?.constructor?.name;
  return typeof n === "string" && n.length > 0 ? n : null;
}

/**
 * Chunked so a multi-megabyte `Uint8Array` cannot blow the argument limit — `getSaveData` is
 * excluded by `unreachablePaths`, but nothing stops a contract or a file read from being large.
 */
function toBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

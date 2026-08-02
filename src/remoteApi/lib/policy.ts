/**
 * policy.ts — BitWire's injected allow/deny seam. PURE: no `ns`, no imports, no I/O.
 *
 * Design §7.4. A method deny-list was considered and **deliberately deferred** — the user
 * declined it, and a curated list of dangerous ns methods is per-method knowledge in the game,
 * which is exactly the category that rots. A stale deny-list that *looks* like protection is
 * worse than none. So this module ships allow-all, and nothing else.
 *
 * What it does ship is the seam. `Dispatcher` takes a `Policy` in `DispatchOptions` (defaulting
 * to `allowAll`) and consults it in exactly one place: after path resolution, before the RAM
 * reserve, in both `ns.call` and each `ns.every` sub-call. A denial becomes `-32001` with the
 * `why` string in `data.why`.
 *
 * Because the policy is a plain pure function and it is injected, a deny-list, an allow-list, a
 * per-path rate limit, or a "prompt the player in-game" gate are all the same one-file change,
 * all unit-testable off-game, and none of them touch the dispatcher. Both `path` and `args` are
 * passed so an args-sensitive policy (deny `killall("home")` but allow it elsewhere) is
 * expressible without widening this signature later.
 *
 * If someone eventually wants the list, the obvious implementation reads globs from
 * `home:remote-api.policy.txt` at startup — keeping it in the game where the player can edit it,
 * and out of git. That reader does NOT belong here: this module stays pure and free of config
 * parsing so it remains testable with zero mocking.
 *
 * This file is not runnable. It is imported by `remoteApi/lib/dispatch`.
 */

/**
 * A policy verdict. `allow: true` carries nothing; a denial MUST carry a human-readable `why`,
 * because that string is what the peer sees in `data.why` of the `-32001` and it is the only
 * explanation it will ever get.
 */
export type PolicyDecision = { allow: true } | { allow: false; why: string };

/**
 * The seam. Called once per dispatched ns invocation with the resolved dotted path and the
 * positional args exactly as they arrived on the wire.
 *
 * Implementations MUST be pure and synchronous — this runs inside the dispatcher's queue runner,
 * which cannot await anything that isn't already accounted for, and MUST NOT mutate `args`,
 * which is why they arrive `readonly`.
 */
export type Policy = (path: string, args: readonly unknown[]) => PolicyDecision;

/** The shipped default: everything is allowed. See the module header for why this is the default. */
export const allowAll: Policy = () => ({ allow: true });

# Hacking: hack / grow / weaken, Security, Money, and the HGW Loop

Hacking is the primary money engine. You steal money from servers with `hack`, replenish it with
`grow`, and counteract the security those actions raise with `weaken`.

## The three verbs

| Verb | Effect | Security change | Time (relative) |
| --- | --- | --- | --- |
| `ns.hack(host)` | Steals a % of the server's current money; returns \$ stolen (0 on miss) | **+0.002 / thread** | 1× (base) |
| `ns.grow(host)` | Multiplies the server's money up (toward its max) | **+0.004 / thread** (2×) | 3.2× |
| `ns.weaken(host)` | Lowers security toward its minimum | **−0.05 / thread** (core-boosted) | 4× |

All three are `async` — `await` them. All three scale with thread count. Constants are from
`src/Server/data/Constants.ts` (`ServerFortifyAmount = 0.002`, `ServerWeakenAmount = 0.05`).

## Security

Each server has a **security level** (min ~1 up to 100) and a **minimum security**. Security is
the master dial: higher security means lower hack chance, less money stolen per hack, and longer
action times. So the whole game of hacking is *keep security at minimum, money at maximum, then
skim*.

- `ns.getServerSecurityLevel(host)` / `ns.getServerMinSecurityLevel(host)`.
- hack adds 0.002/thread, grow adds 0.004/thread, weaken removes 0.05/thread. Therefore one
  weaken thread offsets ~25 hack threads or ~12.5 grow threads (before core bonuses). You can
  compute exact offsets with `ns.hackAnalyzeSecurity`, `ns.growthAnalyzeSecurity`,
  `ns.weakenAnalyze`.

## Hack chance, money %, and XP (the formulas)

From `c:\git\bitburner\src\Hacking.ts` (verify against your build):

**Hack success chance**

```
difficultyMult = (100 - hackDifficulty) / 100
skillMult      = 1.75 * playerHackingSkill           (clamped ≥ 1)
chance = ((skillMult - requiredSkill) / skillMult)
       * difficultyMult * mults.hacking_chance * intelligenceBonus
```

Chance is **0** if the server is unrooted or at security ≥ 100. Higher player skill and lower
security push it toward 1.

**Percent of money stolen per hack thread**

```
difficultyMult = (100 - hackDifficulty) / 100
skillMult      = (playerSkill - (requiredSkill - 1)) / playerSkill
percent = difficultyMult * skillMult * mults.hacking_money * BN.ScriptHackMoney / 240
```

So stolen fraction rises as your skill climbs above the requirement and as security drops. Use
`ns.hackAnalyze(host)` for the per-thread fraction and `ns.hackAnalyzeChance(host)` for chance,
rather than re-deriving these.

**XP per (successful or failed) hack:** `3 + baseDifficulty * 0.3`, times multipliers. You earn
hacking XP even on a missed hack.

## Timing

Action time depends on `requiredHackingSkill * hackDifficulty` and your hacking skill:

```
hackTime  = f(server, player)          // grows with security & required skill, shrinks with your skill
growTime  = 3.2 * hackTime
weakenTime = 4   * hackTime
```

Query directly: `ns.getHackTime(host)`, `ns.getGrowTime(host)`, `ns.getWeakenTime(host)` (each
0.05 GB). Weaken is always the longest, which drives batch scheduling.

## grow mechanics

`grow` multiplies money up. Two helpers size it:

- `ns.growthAnalyze(host, multiplier)` → threads needed to multiply current money by `multiplier`.
- `ns.growthAnalyzeSecurity(threads)` → security those grows will add.

Growth is most effective when money is low (multiplicative) and is throttled by security, so
**weaken to min before relying on grow throughput.**

## The HGW loop

The canonical money engine. Conceptually, keep a target **prepped** (money at max, security at
min) then repeatedly skim:

1. **Prep:** `weaken` until security == min, `grow` until money == max (re-weakening the security
   grow adds).
2. **Harvest:** repeat `hack` to skim a fraction, then `grow` back, then `weaken` off the added
   security.

Two common implementations:

- **Loop-per-target (simple, robust):** one always-on script per target runs
  `weaken→grow→weaken→hack` in a `while` loop, checking thresholds each pass. Easy to write, some
  wasted cycles.
- **HWGW batching (advanced, high yield):** launch timed batches of separate `hack`/`weaken1`/
  `grow`/`weaken2` so they *finish* in that order, each weaken exactly cancelling the security
  added by the hack/grow it follows. Uses `additionalMsec` in `BasicHGWOptions` to align finish
  times. Maximizes \$/sec but needs careful scheduling and RAM accounting.

**RAM-efficient structure:** tiny `hack.js`/`grow.js`/`weaken.js` workers (each ~1.6–1.75 GB),
launched with thread counts by a scheduler on `home`. See
[scripting-model.md](scripting-model.md) for why splitting keeps per-thread RAM minimal.

Target selection heuristic: high `getServerMaxMoney`, low `getServerMinSecurityLevel`, and
`requiredHackingLevel` ≤ your level. Early game, `n00dles` and `foodnstuff` are standard starters.

## Rooting a target first

You can only hack a server you have **root access** to, and only if your hacking level meets its
requirement. Rooting (nuke + port openers) is covered in
[servers-and-network.md](servers-and-network.md).

## Key API summary

| Function | RAM | Use |
| --- | --- | --- |
| `ns.hack/grow/weaken(host, opts?)` | 0.10/0.15/0.15 | The three actions (async) |
| `ns.hackAnalyze(host)` | 1.0 | Fraction stolen per thread |
| `ns.hackAnalyzeChance(host)` | 1.0 | Success chance |
| `ns.hackAnalyzeThreads(host, $)` | 1.0 | Threads to steal a \$ amount |
| `ns.growthAnalyze(host, mult)` | 1.0 | Threads to grow by a multiplier |
| `ns.*AnalyzeSecurity` / `ns.weakenAnalyze` | 1.0 | Security deltas |
| `ns.getServerMoneyAvailable/MaxMoney` | 0.1 | Money state |
| `ns.getServerSecurityLevel/MinSecurityLevel` | 0.1 | Security state |
| `ns.getHack/Grow/WeakenTime(host)` | 0.05 | Action durations |
| `ns.formulas.hacking.*` | 0 | Exact predictions (needs Formulas.exe) |

The **Formulas API** (`ns.formulas.hacking.hackChance/hackPercent/growThreads/hackTime/...`) is
0 GB and lets you compute outcomes for *hypothetical* server/player states — invaluable for a
scheduler. It requires owning `Formulas.exe`.

## Source of truth

- `src/Hacking.ts` — chance/percent/XP/time formulas (quoted above).
- `src/Server/Server.ts`, `src/Server/ServerHelpers.ts` — how hack/grow/weaken mutate a server,
  core bonus on weaken, growth math.
- `src/Server/formulas/grow.ts` — grow amount math.
- In-game doc: `src/Documentation/doc/en/basic/hacking.md` and
  `src/Documentation/doc/en/programming/hackingalgorithms.md`.

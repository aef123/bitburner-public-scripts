# Crimes

Committing crimes is an active, single-action mechanic: you attempt one crime at a time, it
takes a fixed amount of time, and on success you earn money and extra stat XP. Crimes train
combat/dexterity/agility/charisma stats, generate money (good early/mid game), and **reduce
karma** — which is itself a gate for some content (notably forming a gang).

## How it works

- You commit a crime in **The Slums** (every city) or from a script via Singularity. Each attempt
  takes `time` milliseconds.
- An attempt **succeeds probabilistically**. On failure you still gain stat XP; on success you
  gain **4× the XP and the money**.
- Only one crime runs at a time (it's the player's current "work"). You can run it in the
  background ("do something else simultaneously") at a 20% gains penalty. **Sleeves** can each
  commit crimes in parallel — see [scripting-model.md](scripting-model.md) for the multi-agent
  idea; sleeve crime is its own ⬜ topic.

### Success-rate formula

From `c:\git\bitburner\src\Crime\Crime.ts` (`successRate`):

```
raw = Σ (stat_success_weight[s] * playerSkill[s])  for s in {hack,str,def,dex,agi,cha}
    + 0.025 * intelligence                          // IntelligenceCrimeWeight
chance = raw / 975                                  // CONSTANTS.MaxSkillLevel
       / difficulty
       * player.mults.crime_success
       * BitNode.CrimeSuccessRate
       * intelligenceBonus(intelligence)
chance = min(chance, 1)
```

So success climbs with the stats each crime weights, divided by its `difficulty`. Higher-tier
crimes have much higher difficulty, so they stay near 0% until your stats are high — which is why
**expected value, not raw payout, decides the best crime to grind** at any given moment.

### Money

`getCrimeStats(crime).money` is the **base** payout. Actual take-home is additionally scaled by
the player's crime-money multiplier and the BitNode's `CrimeMoney` multiplier, so real income can
differ from the base — but base money is the right figure for ranking crimes.

### Karma

Each **successful** crime lowers karma by its `karma` value (homicide/assassination also add
`kills`). Karma is required for some factions; forming a **gang** (in supporting BitNodes) needs
karma ≤ −54000, which is why "grind the best-EV crime" is often really "grind karma".

## Crime data (base values)

| Crime | Time | Base money | Difficulty | Karma | Notable stat weights |
| --- | --- | --- | --- | --- | --- |
| Shoplift | 2s | $15k | 0.05 | 0.1 | dex, agi |
| Mug | 4s | $36k | 0.2 | 0.25 | str, dex |
| Deal Drugs | 10s | $120k | 1 | 0.5 | cha, dex |
| Homicide | 3s | $45k | 1 | 3 (+1 kill) | str, def |
| Rob Store | 60s | $400k | 0.2 | 0.5 | dex, agi |
| Traffick Arms | 40s | $600k | 2 | 1 | all combat + cha |
| Larceny | 90s | $800k | 0.333 | 1.5 | dex, agi |
| Grand Theft Auto | 80s | $1.6m | 8 | 5 | dex(×4), agi, cha |
| Kidnap | 120s | $3.6m | 5 | 6 | balanced |
| Bond Forgery | 300s | $4.5m | 0.5 | 0.1 | dex, hack |
| Assassination | 300s | $12m | 8 | 10 (+1 kill) | dex, str, agi |
| Heist | 600s | $120m | 18 | 15 | all six stats |

Values from `c:\git\bitburner\src\Crime\Crimes.ts`; constructor order is
`(time, money, difficulty, karma, …)`.

## NS API

All crime info/control is under **`ns.singularity.*`**. RAM per call is `SingularityFn3` =
**5 GB** with SF-4 (level 3), but **16× (80 GB) without SF-4** — so a script referencing both
`getCrimeStats` and `getCrimeChance` costs ~10 GB with SF-4 and ~160 GB without. The practical
constraint is simply having that much RAM to launch the script; standard Bitburner additionally
gates singularity execution behind SF-4, so verify the behavior in your own build.

| Function | RAM (SF-4) | Use |
| --- | --- | --- |
| `ns.singularity.getCrimeStats(crime)` | 5 | Base stats: `.money`, `.time` (ms), `.difficulty`, `.karma`, weights, XP |
| `ns.singularity.getCrimeChance(crime)` | 5 | Player's **current** success chance, 0–1 |
| `ns.singularity.commitCrime(crime, focus?)` | 5 | Start committing; returns the crime's `time` (ms) |
| `ns.singularity.isBusy()` | 0.5 | Whether the player is mid-action |
| `ns.singularity.stopAction()` | 1 | Stop the current crime/work |
| `ns.singularity.getCurrentWork()` | 0.5 | Inspect the active action |
| `ns.enums.CrimeType` | 0 | The 12 crime name constants (use as iteration source / args) |

`crime` is a `CrimeType` value — either a string from `ns.enums.CrimeType` (e.g.
`ns.enums.CrimeType.heist`) or the literal name (`"Heist"`).

**Formulas alternative (0 GB, needs `Formulas.exe`):** `ns.formulas.work.crimeSuccessChance(person,
crime)` and `ns.formulas.work.crimeGains(person, crime)` compute chance/gains for a hypothetical
`person` without Singularity RAM — useful for planning, though you still need Singularity (or the
Slums UI / a sleeve) to actually commit.

## Pattern: expected value of each crime

The headline question is "which crime is most profitable to grind right now?" Rank by
**expected money per second**:

```
EV($/s) = (stats.money / (stats.time / 1000)) * getCrimeChance(crime)
```

`money / (time in seconds)` is the best-case throughput; multiplying by the 0–1 success chance
discounts for failures. The ranking shifts as your stats grow (chance rises on harder,
higher-difficulty crimes).

`src/list-crime-ev.ts` in this repo prints this table sorted high-to-low. Note it is
**Singularity-free**: rather than calling `getCrimeStats`/`getCrimeChance` (which need SF-4), it
bakes in the static money/time/difficulty/weights and computes the success chance from
`ns.getPlayer()` with the `successRate` formula above — so it runs pre-SF-4 for ~2 GB. An
auto-crime loop that actually *commits* the top crime still needs Singularity (or the Slums UI /
a sleeve), re-evaluating periodically or when `!ns.singularity.isBusy()`.

> To **maximize karma loss** rather than money, rank by `karma / (time/1000) * chance` instead —
> homicide usually wins early.

## Source of truth

- `src/Crime/Crime.ts` — the `successRate` formula and the `Crime` class.
- `src/Crime/Crimes.ts` — every crime's money/time/difficulty/karma/weights.
- `src/Constants.ts` — `MaxSkillLevel` (975), `IntelligenceCrimeWeight` (0.025).
- `src/Work/CrimeWork.ts` — how an in-progress crime resolves gains.
- `NetScriptDefinitions.d.ts` — `CrimeStats`, `CrimeType`, the `Singularity` crime functions.
- In-game doc: `src/Documentation/doc/en/basic/crimes.md`.

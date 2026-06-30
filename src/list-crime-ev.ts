import { NS } from "../NetScriptDefinitions";

/**
 * One-table crime planner. Ranks crimes by expected value (money per second
 * discounted by success chance) and, in the same row, shows the weighted-sum
 * "level" you need for each success target so you can plan training.
 *
 * Each value cell is:  EV/s (weighted-sum level)
 *   - Cur          = current EV and your current weighted sum
 *   - 25/50/75/100 = EV at that success rate and the weighted sum needed for it
 *
 * Success is one pooled weighted sum: weightedSum = Σ(weight * skill). Raise it
 * to a target's () number however you like — higher ×weight = more points/level.
 *
 * Uses NO Singularity API (no Source-File 4, no Formulas.exe), ~2.1 GB RAM.
 * Crime data is static (src/Crime/Crimes.ts); chance uses the game's own formula
 * (src/Crime/Crime.ts):
 *   chance = (weightedSum + 0.025*int) / 975 / difficulty * crime_success * bnMult * intBonus
 *
 * Flags:
 *   --byKarma     rank by karma lost per second instead of money (gang grind)
 *   --bnMult 1    BitNode CrimeSuccessRate multiplier (default 1)
 */

type StatKey = "hacking" | "strength" | "defense" | "dexterity" | "agility" | "charisma";

interface CrimeData {
  name: string;
  money: number;
  time: number; // milliseconds
  difficulty: number;
  karma: number;
  weights: Partial<Record<StatKey, number>>;
}

// Static crime data, verified from c:\git\bitburner\src\Crime\Crimes.ts.
const CRIMES: CrimeData[] = [
  { name: "Shoplift", money: 15_000, time: 2_000, difficulty: 1 / 20, karma: 0.1, weights: { dexterity: 1, agility: 1 } },
  { name: "Rob Store", money: 400_000, time: 60_000, difficulty: 1 / 5, karma: 0.5, weights: { hacking: 0.5, dexterity: 2, agility: 1 } },
  { name: "Mug", money: 36_000, time: 4_000, difficulty: 1 / 5, karma: 0.25, weights: { strength: 1.5, defense: 0.5, dexterity: 1.5, agility: 0.5 } },
  { name: "Larceny", money: 800_000, time: 90_000, difficulty: 1 / 3, karma: 1.5, weights: { hacking: 0.5, dexterity: 1, agility: 1 } },
  { name: "Deal Drugs", money: 120_000, time: 10_000, difficulty: 1, karma: 0.5, weights: { charisma: 3, dexterity: 2, agility: 1 } },
  { name: "Bond Forgery", money: 4_500_000, time: 300_000, difficulty: 1 / 2, karma: 0.1, weights: { hacking: 0.05, dexterity: 1.25 } },
  { name: "Traffick Arms", money: 600_000, time: 40_000, difficulty: 2, karma: 1, weights: { charisma: 1, strength: 1, defense: 1, dexterity: 1, agility: 1 } },
  { name: "Homicide", money: 45_000, time: 3_000, difficulty: 1, karma: 3, weights: { strength: 2, defense: 2, dexterity: 0.5, agility: 0.5 } },
  { name: "Grand Theft Auto", money: 1_600_000, time: 80_000, difficulty: 8, karma: 5, weights: { hacking: 1, strength: 1, dexterity: 4, agility: 2, charisma: 2 } },
  { name: "Kidnap", money: 3_600_000, time: 120_000, difficulty: 5, karma: 6, weights: { charisma: 1, strength: 1, dexterity: 1, agility: 1 } },
  { name: "Assassination", money: 12_000_000, time: 300_000, difficulty: 8, karma: 10, weights: { strength: 1, dexterity: 2, agility: 1 } },
  { name: "Heist", money: 120_000_000, time: 600_000, difficulty: 18, karma: 15, weights: { hacking: 1, strength: 1, defense: 1, dexterity: 1, agility: 1, charisma: 1 } },
];

const MAX_SKILL_LEVEL = 975;
const INTELLIGENCE_CRIME_WEIGHT = 0.025;
const STAT_ABBR: Record<StatKey, string> = {
  hacking: "hack",
  strength: "str",
  defense: "def",
  dexterity: "dex",
  agility: "agi",
  charisma: "cha",
};
// Descending so columns read Cur, 100%, 75%, 50%, 25% (Cur next to 100% for easy compare).
const TARGETS = [1.0, 0.75, 0.5, 0.25];

type PlayerSkills = ReturnType<NS["getPlayer"]>["skills"];

function intelligenceBonus(intelligence: number): number {
  return 1 + Math.pow(intelligence, 0.8) / 600;
}

/** Your current weighted stat sum for a crime: Σ(weight * skill). */
function weightedSum(crime: CrimeData, skills: PlayerSkills): number {
  let sum = 0;
  for (const [stat, weight] of Object.entries(crime.weights)) {
    sum += (weight ?? 0) * skills[stat as StatKey];
  }
  return sum;
}

/** Replicates Crime.successRate() from the game source. */
function successChance(crime: CrimeData, skills: PlayerSkills, crimeSuccessMult: number, bnMult: number): number {
  let chance = weightedSum(crime, skills) + INTELLIGENCE_CRIME_WEIGHT * skills.intelligence;
  chance /= MAX_SKILL_LEVEL;
  chance /= crime.difficulty;
  chance *= crimeSuccessMult;
  chance *= bnMult;
  chance *= intelligenceBonus(skills.intelligence);
  return Math.min(chance, 1);
}

/** Weighted sum needed to reach `target` success (what your weightedSum must hit). */
function weightedSumNeeded(crime: CrimeData, target: number, intelligence: number, mult: number, bnMult: number): number {
  const raw = (target * MAX_SKILL_LEVEL * crime.difficulty) / (mult * bnMult * intelligenceBonus(intelligence));
  return Math.max(0, raw - INTELLIGENCE_CRIME_WEIGHT * intelligence);
}

/** Weighted stats, best (highest weight) first, e.g. "cha×3 dex×2 agi×1". */
function weightsString(crime: CrimeData): string {
  return (Object.entries(crime.weights) as [StatKey, number][])
    .sort((a, b) => b[1] - a[1])
    .map(([stat, w]) => `${STAT_ABBR[stat]}×${w}`)
    .join(" ");
}

/** Print rows as a table with every column padded to its widest cell. */
function printTable(ns: NS, headers: string[], rows: string[][], rightAlign: boolean[]): void {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const fmt = (cells: string[]): string =>
    cells.map((c, i) => (rightAlign[i] ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join("  ");
  ns.tprint(fmt(headers));
  ns.tprint(widths.map((w) => "-".repeat(w)).join("  "));
  for (const r of rows) ns.tprint(fmt(r));
}

export async function main(ns: NS): Promise<void> {
  const flags = ns.flags([
    ["byKarma", false],
    ["bnMult", 1],
  ]);
  const byKarma = flags.byKarma as boolean;
  const bnMult = flags.bnMult as number;

  const player = ns.getPlayer();
  const skills = player.skills;
  const mult = player.mults.crime_success;

  // EV to one decimal place, with $ for money mode.
  const ev1 = (n: number): string => (byKarma ? n.toFixed(1) : `$${ns.format.number(n, 1)}`);

  const data = CRIMES.map((c) => {
    const chance = successChance(c, skills, mult, bnMult);
    const perSec = (byKarma ? c.karma : c.money) / (c.time / 1000);
    return { c, perSec, curEv: perSec * chance };
  }).sort((a, b) => b.curEv - a.curEv);

  const headers = ["Crime", "Weights (best first)", "Cur", ...TARGETS.map((t) => `${t * 100}%`)];
  const rightAlign = [false, false, true, ...TARGETS.map(() => true)];
  const rows = data.map(({ c, perSec, curEv }) => {
    const cur = Math.round(weightedSum(c, skills));
    const cell = (ev: number, level: number): string => `${ev1(ev)} (${level})`;
    return [
      c.name,
      weightsString(c),
      cell(curEv, cur),
      ...TARGETS.map((t) => cell(perSec * t, Math.ceil(weightedSumNeeded(c, t, skills.intelligence, mult, bnMult)))),
    ];
  });

  const unit = byKarma ? "karma/s" : "$/s";
  ns.tprint(`\n=== Crimes by EV (best first) — cell: EV ${unit} (weighted-sum level) ===`);
  ns.tprint(`(Cur = now; 25-100% = success target. Raise your weighted sum Σ(stat×weight) to a () number;`);
  ns.tprint(` spend levels on any listed stat — higher ×weight = more points per level.)`);
  printTable(ns, headers, rows, rightAlign);
}

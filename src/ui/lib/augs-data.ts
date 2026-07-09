import { NS } from "../../../NetScriptDefinitions";

/**
 * Data layer for ui/augs.ts — polls Singularity into a pure snapshot of every
 * augmentation not yet installed or queued: best source, readiness status
 * (which is also the sort order), effect categories for the filter chips, and
 * a rep-rate ETA. No DOM here; ui/augs.ts renders whatever this produces.
 *
 * Requires SF-4 (caller probes). NeuroFlux Governor always appears — it's
 * repeatable, so owning it never hides it, and price/rep reflect the next
 * level (the game's price/repReq calls already scale per level).
 */

export type FactionParam = Parameters<NS["singularity"]["getAugmentationsFromFaction"]>[0];
type Mults = ReturnType<NS["singularity"]["getAugmentationStats"]>;

const NFG = "NeuroFlux Governor";

export const EFFECT_CATEGORIES = [
  "+HACK",
  "+HACK XP",
  "+STR/DEF",
  "+DEX/AGI",
  "+COMBAT XP",
  "+CHA",
  "FACTION REP",
  "COMPANY REP",
  "HACKNET",
  "CRIME",
  "UTILITY",
] as const;
export type EffectCategory = (typeof EFFECT_CATEGORIES)[number];

/** Which Multipliers fields put an aug in each chip. UTILITY = none ≠ 1. */
const CATEGORY_KEYS: Record<Exclude<EffectCategory, "UTILITY">, (keyof Mults)[]> = {
  "+HACK": ["hacking", "hacking_chance", "hacking_speed", "hacking_money", "hacking_grow"],
  "+HACK XP": ["hacking_exp"],
  "+STR/DEF": ["strength", "defense"],
  "+DEX/AGI": ["dexterity", "agility"],
  "+COMBAT XP": ["strength_exp", "defense_exp", "dexterity_exp", "agility_exp"],
  "+CHA": ["charisma", "charisma_exp"],
  "FACTION REP": ["faction_rep"],
  "COMPANY REP": ["company_rep", "work_money"],
  HACKNET: [
    "hacknet_node_money",
    "hacknet_node_purchase_cost",
    "hacknet_node_ram_cost",
    "hacknet_node_core_cost",
    "hacknet_node_level_cost",
  ],
  CRIME: ["crime_money", "crime_success"],
};

export type Membership = "joined" | "invited" | "locked";

export interface AugSource {
  faction: FactionParam;
  rep: number;
  membership: Membership;
}

/** Status enum doubles as the readiness sort order (earlier = closer to buyable). */
export const STATUS_ORDER = ["ready", "rep-short", "cash-short", "prereq", "join-first", "locked"] as const;
export type AugStatus = (typeof STATUS_ORDER)[number];

export interface AugRow {
  name: string;
  price: number;
  repReq: number;
  /** "+40% hacking exp · +25% hacking money" — generated from getAugmentationStats. */
  effects: string;
  categories: EffectCategory[];
  bestSource: AugSource;
  otherCount: number;
  status: AugStatus;
  /** Rep still missing at bestSource (0 when met or not joined-relevant). */
  repShort: number;
  cashShort: number;
  /** Time to close repShort at the current rep rate; null when unknown/idle. */
  etaMs: number | null;
  missingPrereq: string | null;
}

export interface AugSnapshot {
  rows: AugRow[];
  factionCount: number;
  readyCount: number;
  money: number;
}

export function categorize(mults: Mults): EffectCategory[] {
  const matched = (Object.keys(CATEGORY_KEYS) as Exclude<EffectCategory, "UTILITY">[]).filter((cat) =>
    CATEGORY_KEYS[cat].some((key) => mults[key] !== 1),
  );
  return matched.length > 0 ? matched : ["UTILITY"];
}

export function summarizeStats(mults: Mults, cap = 4): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(mults) as [string, number][]) {
    if (value === 1) continue;
    const pct = Math.round((value - 1) * 1000) / 10;
    parts.push(`${pct > 0 ? "+" : ""}${pct}% ${key.replace(/_/g, " ")}`);
  }
  if (parts.length === 0) return "special effect — see game description";
  if (parts.length > cap) return `${parts.slice(0, cap).join(" · ")} · +${parts.length - cap} more`;
  return parts.join(" · ");
}

const HISTORY_TICKS = 5;

/** Rolling per-faction rep samples → smoothed rep/ms for the ETA column. */
export class RepRateTracker {
  private history = new Map<string, { t: number; rep: number }[]>();

  record(faction: string, rep: number, t: number): void {
    const samples = this.history.get(faction) ?? [];
    samples.push({ t, rep });
    while (samples.length > HISTORY_TICKS) samples.shift();
    this.history.set(faction, samples);
  }

  /** Rep per millisecond over the window; 0 when unknown or not gaining. */
  rate(faction: string): number {
    const samples = this.history.get(faction);
    if (!samples || samples.length < 2) return 0;
    const dt = samples[samples.length - 1].t - samples[0].t;
    const dRep = samples[samples.length - 1].rep - samples[0].rep;
    return dt > 0 && dRep > 0 ? dRep / dt : 0;
  }
}

export function compareRows(a: AugRow, b: AugRow): number {
  const byStatus = STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status);
  if (byStatus !== 0) return byStatus;
  switch (a.status) {
    case "ready":
      return a.price - b.price;
    case "rep-short": {
      const fracA = a.repReq > 0 ? a.bestSource.rep / a.repReq : 0;
      const fracB = b.repReq > 0 ? b.bestSource.rep / b.repReq : 0;
      return fracB - fracA;
    }
    case "cash-short":
      return a.cashShort - b.cashShort;
    default:
      return a.name.localeCompare(b.name);
  }
}

const MEMBERSHIP_ORDER: Membership[] = ["joined", "invited", "locked"];

function bestOf(sources: AugSource[]): AugSource {
  return [...sources].sort((a, b) => {
    const byMembership = MEMBERSHIP_ORDER.indexOf(a.membership) - MEMBERSHIP_ORDER.indexOf(b.membership);
    return byMembership !== 0 ? byMembership : b.rep - a.rep;
  })[0];
}

export function buildSnapshot(ns: NS, tracker: RepRateTracker): AugSnapshot {
  const now = Date.now();
  const player = ns.getPlayer();
  const joined = new Set<string>(player.factions);
  const invited = new Set<string>(ns.singularity.checkFactionInvitations());
  const ownedOrQueued = new Set(ns.singularity.getOwnedAugmentations(true));

  const sellers = new Map<string, AugSource[]>();
  const sellingFactions = new Set<string>();
  for (const faction of Object.values(ns.enums.FactionName)) {
    let augs: string[];
    try {
      augs = ns.singularity.getAugmentationsFromFaction(faction);
    } catch (err) {
      console.warn(`ui/augs: getAugmentationsFromFaction(${faction}) failed`, err);
      continue;
    }
    const membership: Membership = joined.has(faction) ? "joined" : invited.has(faction) ? "invited" : "locked";
    const rep = ns.singularity.getFactionRep(faction);
    if (membership === "joined") tracker.record(faction, rep, now);
    for (const name of augs) {
      // NFG is repeatable: never hidden by ownership, always buyable again.
      if (name !== NFG && ownedOrQueued.has(name)) continue;
      const list = sellers.get(name) ?? [];
      list.push({ faction, rep, membership });
      sellers.set(name, list);
      sellingFactions.add(faction);
    }
  }

  const rows: AugRow[] = [];
  for (const [name, sources] of sellers) {
    try {
      rows.push(buildRow(ns, name, sources, tracker, player.money, ownedOrQueued));
    } catch (err) {
      // Edge: game update renamed an aug mid-session — skip it, keep the window alive.
      console.warn(`ui/augs: skipping ${name}`, err);
    }
  }
  rows.sort(compareRows);

  return {
    rows,
    factionCount: sellingFactions.size,
    readyCount: rows.filter((r) => r.status === "ready").length,
    money: player.money,
  };
}

function buildRow(
  ns: NS,
  name: string,
  sources: AugSource[],
  tracker: RepRateTracker,
  money: number,
  ownedOrQueued: Set<string>,
): AugRow {
  const best = bestOf(sources);
  const price = ns.singularity.getAugmentationPrice(name);
  const repReq = ns.singularity.getAugmentationRepReq(name);
  const mults = ns.singularity.getAugmentationStats(name);
  const missingPrereq = ns.singularity.getAugmentationPrereq(name).find((p) => !ownedOrQueued.has(p)) ?? null;

  const repShort = best.membership === "joined" ? Math.max(0, repReq - best.rep) : repReq;
  const cashShort = Math.max(0, price - money);
  let status: AugStatus;
  if (best.membership === "locked") status = "locked";
  else if (best.membership === "invited") status = "join-first";
  else if (repShort > 0) status = "rep-short";
  else if (cashShort > 0) status = "cash-short";
  else if (missingPrereq !== null) status = "prereq";
  else status = "ready";

  const rate = status === "rep-short" ? tracker.rate(best.faction) : 0;

  return {
    name,
    price,
    repReq,
    effects: summarizeStats(mults),
    categories: categorize(mults),
    bestSource: best,
    otherCount: sources.length - 1,
    status,
    repShort,
    cashShort,
    etaMs: rate > 0 ? repShort / rate : null,
    missingPrereq,
  };
}

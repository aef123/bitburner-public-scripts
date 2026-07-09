# Augmentation Purchasing Window Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A user-space script (`run ui/augs.js`) that pops an in-game window listing every not-yet-installed/queued augmentation, one row per augment, readiness-sorted, with one-click Queue/Join — per spec `docs/superpowers/specs/2026-07-09-augs-window-design.md` and mock 10a.

**Architecture:** Two files. `src/ui/lib/augs-data.ts` is the data layer: Singularity polling into a pure `AugSnapshot` (status, sort, categories, rep-rate ETA). `src/ui/augs.ts` is the window: palette.ts-pattern resident loop (plain `uiDelay`, never `ns.sleep`), React component built with `h(...)` from `ui/lib/dom`, theme-derived skin, buy/join in click handlers.

**Tech Stack:** TypeScript (strict, tsc-only — NO JSX, no bundler), Bitburner NS API (Singularity, SF-4 required), game-global React via `ui/lib/dom.ts`.

## Global Constraints

- Build: `npx tsc` from repo root (`src/**/*.ts` → `out/**/*.js`); a change with TS errors won't deploy. There is NO `npm run build` script and NO test runner — verification is `npx tsc` + manual in-game.
- Imports: no file extensions; `NetScriptDefinitions` by relative path (`../../NetScriptDefinitions` from `src/ui/`, `../../../NetScriptDefinitions` from `src/ui/lib/`); repo modules by full path from `src/` (e.g. `ui/lib/dom`). No directory/`index` resolution in-game.
- `window`/`document` identifiers cost 25 GB static RAM — DOM/React access ONLY via `ui/lib/dom.ts` helpers (`getDoc`, `getReact`, `h`, `renderPanel`, `unmountPanel`, `uiDelay`).
- Resident UI scripts idle on `uiDelay` (plain setTimeout promise), NEVER `ns.sleep` — DOM handlers making synchronous ns calls would otherwise hit the no-concurrent-ns-calls rule and kill the script.
- Exclude NeuroFlux Governor. Exclude augs in `getOwnedAugmentations(true)` (installed AND queued).
- Cleanup via `ns.atExit` registered before any DOM work; panel carries `UI_TAG` automatically via `mountPoint` (swept by `ui/reset.js`).
- TDD is deliberately not used: the spec (user-approved) records that no automated harness exists for in-game DOM scripts; every task verifies with `npx tsc` and the final task is a manual in-game checklist.

---

### Task 1: Data layer — `src/ui/lib/augs-data.ts`

**Files:**
- Create: `src/ui/lib/augs-data.ts`

**Interfaces:**
- Consumes: `NS` from `NetScriptDefinitions` only.
- Produces (used verbatim by Task 2):
  - `type FactionParam` — faction string union
  - `const EFFECT_CATEGORIES: readonly EffectCategory[]`, `type EffectCategory`
  - `type AugStatus = "ready" | "rep-short" | "cash-short" | "prereq" | "join-first" | "locked"`
  - `type Membership = "joined" | "invited" | "locked"`
  - `interface AugSource { faction: FactionParam; rep: number; membership: Membership }`
  - `interface AugRow { name: string; price: number; repReq: number; effects: string; categories: EffectCategory[]; bestSource: AugSource; otherCount: number; status: AugStatus; repShort: number; cashShort: number; etaMs: number | null; missingPrereq: string | null }`
  - `interface AugSnapshot { rows: AugRow[]; factionCount: number; readyCount: number; money: number }`
  - `class RepRateTracker { record(faction: string, rep: number, t: number): void; rate(faction: string): number }`
  - `function buildSnapshot(ns: NS, tracker: RepRateTracker): AugSnapshot`

- [ ] **Step 1: Write the file**

```ts
import { NS } from "../../../NetScriptDefinitions";

/**
 * Data layer for ui/augs.ts — polls Singularity into a pure snapshot of every
 * augmentation not yet installed or queued: best source, readiness status
 * (which is also the sort order), effect categories for the filter chips, and
 * a rep-rate ETA. No DOM here; ui/augs.ts renders whatever this produces.
 *
 * Requires SF-4 (caller probes). NeuroFlux Governor is excluded (repeatable
 * special case).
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
      if (name === NFG || ownedOrQueued.has(name)) continue;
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
```

- [ ] **Step 2: Compile**

Run: `npx tsc`
Expected: exit 0, no output; `out/ui/lib/augs-data.js` exists.

- [ ] **Step 3: Commit**

```bash
git add src/ui/lib/augs-data.ts
git commit -m "feat: augmentation snapshot data layer for the augs window"
```

---

### Task 2: Window script — `src/ui/augs.ts`

**Files:**
- Create: `src/ui/augs.ts`

**Interfaces:**
- Consumes: everything listed in Task 1's Produces block; `getDoc`, `getReact`, `h`, `renderPanel`, `uiDelay`, `unmountPanel` from `ui/lib/dom` (existing).
- Produces: runnable script `ui/augs.js` (in-game). No exports consumed elsewhere.

- [ ] **Step 1: Write the file**

```ts
import { NS } from "../../NetScriptDefinitions";
import { getDoc, getReact, h, renderPanel, uiDelay, unmountPanel } from "ui/lib/dom";
import {
  AugRow,
  AugSnapshot,
  buildSnapshot,
  EFFECT_CATEGORIES,
  EffectCategory,
  FactionParam,
  RepRateTracker,
} from "ui/lib/augs-data";

/**
 * Augmentation purchasing window (design mock 10a) — pops immediately:
 *
 *   run ui/augs.js
 *
 * One row per augmentation you haven't installed or queued, sorted by
 * readiness (buyable → rep short w/ ETA → cash short → prerequisite → join
 * required → locked), with best source resolved to your highest-rep faction.
 * Filter by faction scope, effect chips, or "purchasable now only"; Queue
 * buys immediately (game queues it for install), Join accepts an invitation.
 *
 * Esc or ✕ closes (kills this script; ns.atExit sweeps the panel — ui/reset.js
 * also removes it). Requires Singularity (SF-4). Colors come from your current
 * game theme; this fork's theme carries the redesign tokens (bgPanel,
 * accentCyan, …) so it matches the mock closely.
 */

const PANEL_ID = "afaust-ui-augs";
const REFRESH_MS = 2000;

interface Skin {
  panel: string;
  deep: string;
  active: string;
  border: string;
  track: string;
  text: string;
  body: string;
  secondary: string;
  faint: string;
  cyan: string;
  green: string;
  gold: string;
  red: string;
  font: string;
  mono: string;
}

function currentSkin(ns: NS): Skin {
  const t = ns.ui.getTheme();
  const styles = ns.ui.getStyles();
  // ?? fallbacks keep this working on a stock build without the redesign tokens.
  return {
    panel: t.bgPanel ?? t.backgroundsecondary,
    deep: t.bgPanelDeep ?? t.backgroundprimary,
    active: t.bgActive ?? t.button,
    border: t.borderCard ?? t.welllight,
    track: t.track ?? t.well,
    text: t.textPrimary ?? t.primary,
    body: t.textBody ?? t.primary,
    secondary: t.textSecondary ?? t.secondary,
    faint: t.textFaint ?? t.secondarydark,
    cyan: t.accentCyan ?? t.info,
    green: t.accentGreen ?? t.success,
    gold: t.accentGold ?? t.money,
    red: t.accentRed ?? t.error,
    font: styles.fontFamily,
    mono: styles.monoFontFamily ?? styles.fontFamily,
  };
}

interface Fmt {
  money: (v: number) => string;
  num: (v: number) => string;
  eta: (ms: number) => string;
}

function fmtEta(ms: number): string {
  const min = ms / 60_000;
  if (min < 1) return "~<1m";
  if (min < 90) return `~${Math.round(min)}m`;
  const hr = min / 60;
  if (hr < 36) return `~${Math.round(hr)}h`;
  return `~${Math.round(hr / 24)}d`;
}

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  try {
    ns.singularity.getOwnedAugmentations();
  } catch {
    ns.tprint("ERROR: ui/augs.js needs Singularity (Source-File 4).");
    return;
  }

  let closed = false;
  const close = (): void => {
    closed = true;
  };

  const tracker = new RepRateTracker();
  let snap: AugSnapshot = buildSnapshot(ns, tracker);

  const fmt: Fmt = {
    money: (v) => `$${ns.format.number(v)}`,
    num: (v) => ns.format.number(v),
    eta: fmtEta,
  };

  // Handlers run synchronous ns calls; safe because the main loop idles on a
  // PLAIN delay (see ui/lib/dom.ts uiDelay doc), never ns.sleep.
  const render = (): void => {
    renderPanel(
      PANEL_ID,
      h(AugsWindow, {
        snap,
        skin: currentSkin(ns),
        fmt,
        onQueue: (row: AugRow): boolean => {
          const ok = ns.singularity.purchaseAugmentation(row.bestSource.faction, row.name);
          refresh();
          return ok;
        },
        onJoin: (faction: FactionParam): void => {
          ns.singularity.joinFaction(faction);
          refresh();
        },
        onClose: close,
      }),
    );
  };
  const refresh = (): void => {
    snap = buildSnapshot(ns, tracker);
    render();
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };

  const doc = getDoc();
  // Cleanup FIRST: if anything below throws, atExit still sweeps.
  ns.atExit(() => {
    doc.removeEventListener("keydown", onKeyDown, true);
    unmountPanel(PANEL_ID);
  });
  doc.addEventListener("keydown", onKeyDown, true);

  ns.print("augs window open — Esc or ✕ closes (kills this script).");
  while (!closed) {
    refresh();
    await uiDelay(REFRESH_MS);
  }
}

type Tab = "all" | "open" | "joined";
const TABS: { key: Tab; label: string }[] = [
  { key: "all", label: "All factions" },
  { key: "open", label: "Joined + Invited" },
  { key: "joined", label: "Joined only" },
];

type SortKey = "ready" | "price" | "rep" | "name";
const SORTS: { key: SortKey; label: string }[] = [
  { key: "ready", label: "closest to ready" },
  { key: "price", label: "price" },
  { key: "rep", label: "rep required" },
  { key: "name", label: "name" },
];

interface WindowProps {
  snap: AugSnapshot;
  skin: Skin;
  fmt: Fmt;
  onQueue: (row: AugRow) => boolean;
  onJoin: (faction: FactionParam) => void;
  onClose: () => void;
}

// Grid shared by the header row and every body row.
const GRID = "minmax(230px, 2.3fr) 1.6fr 2fr 0.9fr 1fr";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function AugsWindow(props: WindowProps): any {
  const react = getReact();
  const [tab, setTab] = react.useState("open") as [Tab, (v: Tab) => void];
  const [buyableOnly, setBuyableOnly] = react.useState(false) as [boolean, (v: boolean) => void];
  const [cats, setCats] = react.useState([] as EffectCategory[]) as [EffectCategory[], (v: EffectCategory[]) => void];
  const [sort, setSort] = react.useState("ready") as [SortKey, (v: SortKey) => void];
  const [failed, setFailed] = react.useState(null) as [string | null, (v: string | null) => void];
  const s = props.skin;
  const fmt = props.fmt;

  const scoped = props.snap.rows
    .filter((r) =>
      tab === "all" ? true : tab === "open" ? r.bestSource.membership !== "locked" : r.bestSource.membership === "joined",
    )
    .filter((r) => !buyableOnly || r.status === "ready");

  // Chip counts reflect the scope/toggle filters but not the chips themselves.
  const counts = new Map<EffectCategory, number>(
    EFFECT_CATEGORIES.map((c) => [c, scoped.filter((r) => r.categories.includes(c)).length]),
  );

  const visible = scoped.filter((r) => cats.length === 0 || r.categories.some((c) => cats.includes(c)));
  const sorted =
    sort === "ready"
      ? visible // snapshot rows are pre-sorted by readiness
      : [...visible].sort((a, b) =>
          sort === "price" ? a.price - b.price : sort === "rep" ? a.repReq - b.repReq : a.name.localeCompare(b.name),
        );

  const toggleCat = (c: EffectCategory): void => {
    setCats(cats.includes(c) ? cats.filter((x) => x !== c) : [...cats, c]);
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const bar = (frac: number, color: string): any =>
    h(
      "div",
      { style: { height: "5px", borderRadius: "3px", background: s.track, marginTop: "5px", overflow: "hidden" } },
      h("div", {
        style: {
          height: "100%",
          width: `${Math.min(100, Math.max(0, frac * 100))}%`,
          background: color,
          transition: "width 300ms ease",
        },
      }),
    );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tag = (label: string, color: string): any =>
    h(
      "span",
      {
        style: {
          fontFamily: s.mono,
          fontSize: "8.5px",
          letterSpacing: "0.1em",
          color,
          border: `1px solid ${color}55`,
          borderRadius: "4px",
          padding: "1px 5px",
          marginLeft: "8px",
          verticalAlign: "middle",
        },
      },
      label,
    );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const repCell = (r: AugRow): any => {
    if (r.bestSource.membership === "locked")
      return h("div", { style: { fontFamily: s.mono, fontSize: "11px", color: s.faint } }, "no invitation yet", bar(0, s.track));
    if (r.bestSource.membership === "invited")
      return h(
        "div",
        { style: { fontFamily: s.mono, fontSize: "11px", color: s.secondary } },
        `${fmt.num(r.bestSource.rep)} / ${fmt.num(r.repReq)}`,
        h("span", { style: { float: "right", color: s.faint } }, "join first"),
        bar(0, s.track),
      );
    const met = r.repShort <= 0;
    return h(
      "div",
      { style: { fontFamily: s.mono, fontSize: "11px", color: met ? s.green : s.gold } },
      `${fmt.num(r.bestSource.rep)} / ${fmt.num(r.repReq)}`,
      h(
        "span",
        { style: { float: "right" } },
        met ? "✓" : `${fmt.num(r.repShort)} short${r.etaMs !== null ? ` · ${fmt.eta(r.etaMs)}` : ""}`,
      ),
      bar(r.repReq > 0 ? r.bestSource.rep / r.repReq : 1, met ? s.green : s.gold),
    );
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const statusCell = (r: AugRow): any => {
    const note =
      failed === r.name
        ? h("div", { style: { fontSize: "10px", color: s.red, marginTop: "4px" } }, "purchase failed")
        : null;
    const text = (label: string, color: string) =>
      h("div", null, h("span", { style: { fontFamily: s.mono, fontSize: "11px", color } }, label), note);
    switch (r.status) {
      case "ready":
        return h(
          "div",
          null,
          h(
            "button",
            {
              onClick: () => setFailed(props.onQueue(r) ? null : r.name),
              style: {
                background: s.green,
                color: s.deep,
                border: "none",
                borderRadius: "6px",
                padding: "6px 16px",
                fontSize: "12px",
                fontWeight: 600,
                fontFamily: s.font,
                cursor: "pointer",
              },
            },
            "Queue",
          ),
          note,
        );
      case "join-first":
        return h(
          "div",
          null,
          h(
            "button",
            {
              onClick: () => props.onJoin(r.bestSource.faction),
              style: {
                background: "transparent",
                color: s.cyan,
                border: `1px solid ${s.cyan}`,
                borderRadius: "6px",
                padding: "5px 16px",
                fontSize: "12px",
                fontFamily: s.font,
                cursor: "pointer",
              },
            },
            "Join",
          ),
          note,
        );
      case "rep-short":
        return text("rep short", s.gold);
      case "cash-short":
        return text(`${fmt.money(r.cashShort)} short`, s.red);
      case "prereq":
        return text(`needs ${r.missingPrereq ?? "prerequisite"}`, s.secondary);
      case "locked":
        return text("locked", s.faint);
    }
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const row = (r: AugRow): any =>
    h(
      "div",
      {
        key: r.name,
        style: {
          display: "grid",
          gridTemplateColumns: GRID,
          gap: "14px",
          alignItems: "center",
          padding: "11px 20px",
          borderBottom: `1px solid ${s.border}`,
          opacity: r.status === "locked" ? 0.5 : 1,
        },
      },
      h(
        "div",
        null,
        h("div", { style: { fontFamily: s.mono, fontSize: "13px", fontWeight: 600, color: s.text } }, r.name),
        h("div", { style: { fontSize: "11px", color: s.secondary, marginTop: "3px" } }, r.effects),
      ),
      h(
        "div",
        null,
        h(
          "div",
          { style: { fontSize: "12.5px", color: s.body } },
          r.bestSource.faction,
          r.bestSource.membership === "invited" ? tag("INVITED", s.cyan) : null,
          r.bestSource.membership === "locked" ? tag("LOCKED", s.faint) : null,
        ),
        r.otherCount > 0
          ? h("div", { style: { fontSize: "11px", color: s.faint, marginTop: "3px" } }, `also ${r.otherCount} other${r.otherCount > 1 ? "s" : ""}`)
          : null,
      ),
      repCell(r),
      h("div", { style: { fontFamily: s.mono, fontSize: "12.5px", color: s.gold, textAlign: "right" } }, fmt.money(r.price)),
      h("div", { style: { textAlign: "right" } }, statusCell(r)),
    );

  return h(
    "div",
    {
      style: {
        position: "fixed",
        inset: 0,
        zIndex: 1290, // above content/drawer (1200), below game dialogs (1300)
        background: "rgba(0,0,0,0.55)",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-start",
        paddingTop: "4vh",
        fontFamily: s.font,
      },
    },
    h(
      "div",
      {
        style: {
          width: "92%",
          maxWidth: "1280px",
          maxHeight: "88vh",
          display: "flex",
          flexDirection: "column",
          background: s.panel,
          border: `1px solid ${s.border}`,
          borderRadius: "12px",
          boxShadow: "0 16px 48px rgba(0,0,0,0.6)",
          overflow: "hidden",
          color: s.body,
        },
      },
      // Header
      h(
        "div",
        { style: { display: "flex", alignItems: "baseline", gap: "14px", padding: "16px 20px", borderBottom: `1px solid ${s.border}` } },
        h("div", { style: { fontSize: "20px", fontWeight: 700, color: s.text } }, "Augmentations — not yet installed"),
        h(
          "div",
          { style: { fontFamily: s.mono, fontSize: "11px", color: s.secondary } },
          `${props.snap.rows.length} across ${props.snap.factionCount} factions`,
        ),
        h("div", { style: { fontFamily: s.mono, fontSize: "11px", color: s.green } }, `${props.snap.readyCount} ready to buy`),
        h("div", { style: { fontFamily: s.mono, fontSize: "11px", color: s.gold } }, `cash ${fmt.money(props.snap.money)}`),
        h("div", { style: { flex: 1 } }),
        h(
          "button",
          {
            onClick: props.onClose,
            title: "Close (kills ui/augs.js)",
            style: {
              background: "transparent",
              color: s.secondary,
              border: `1px solid ${s.border}`,
              borderRadius: "6px",
              padding: "3px 10px",
              fontSize: "13px",
              cursor: "pointer",
            },
          },
          "✕",
        ),
      ),
      // Filter bar
      h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: "14px", padding: "10px 20px", borderBottom: `1px solid ${s.border}` } },
        h(
          "div",
          { style: { display: "flex", gap: "4px" } },
          ...TABS.map((t) =>
            h(
              "button",
              {
                key: t.key,
                onClick: () => setTab(t.key),
                style: {
                  background: tab === t.key ? s.active : "transparent",
                  color: tab === t.key ? s.text : s.secondary,
                  border: `1px solid ${tab === t.key ? s.border : "transparent"}`,
                  borderRadius: "6px",
                  padding: "5px 12px",
                  fontSize: "12px",
                  fontFamily: s.font,
                  cursor: "pointer",
                },
              },
              t.label,
            ),
          ),
        ),
        h(
          "label",
          { style: { display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", color: s.secondary, cursor: "pointer" } },
          h(
            "span",
            {
              onClick: () => setBuyableOnly(!buyableOnly),
              style: {
                width: "26px",
                height: "14px",
                borderRadius: "7px",
                background: buyableOnly ? s.cyan : s.track,
                position: "relative",
                display: "inline-block",
                transition: "background 120ms ease-out",
              },
            },
            h("span", {
              style: {
                position: "absolute",
                top: "2px",
                left: buyableOnly ? "14px" : "2px",
                width: "10px",
                height: "10px",
                borderRadius: "50%",
                background: s.text,
                transition: "left 120ms ease-out",
              },
            }),
          ),
          "Purchasable now only",
        ),
        h("div", { style: { flex: 1 } }),
        h(
          "label",
          { style: { fontSize: "12px", color: s.secondary } },
          "Sort: ",
          h(
            "select",
            {
              value: sort,
              onChange: (e: { target: { value: string } }) => setSort(e.target.value as SortKey),
              style: {
                background: s.deep,
                color: s.body,
                border: `1px solid ${s.border}`,
                borderRadius: "6px",
                padding: "3px 6px",
                fontSize: "12px",
                fontFamily: s.font,
              },
            },
            ...SORTS.map((o) => h("option", { key: o.key, value: o.key }, o.label)),
          ),
        ),
      ),
      // Effect chips
      h(
        "div",
        {
          style: {
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "8px",
            padding: "8px 20px 12px",
            borderBottom: `1px dashed ${s.border}`,
          },
        },
        h("span", { style: { fontFamily: s.mono, fontSize: "10px", letterSpacing: "0.12em", color: s.faint } }, "EFFECT"),
        ...EFFECT_CATEGORIES.map((c) => {
          const n = counts.get(c) ?? 0;
          const on = cats.includes(c);
          return h(
            "button",
            {
              key: c,
              onClick: () => toggleCat(c),
              style: {
                fontFamily: s.mono,
                fontSize: "10px",
                letterSpacing: "0.08em",
                background: on ? s.active : "transparent",
                color: on ? s.cyan : s.secondary,
                border: `1px solid ${on ? s.cyan : s.border}`,
                borderRadius: "4px",
                padding: "4px 10px",
                cursor: "pointer",
                opacity: n === 0 && !on ? 0.45 : 1,
              },
            },
            `${c} · ${n}`,
          );
        }),
        cats.length > 0
          ? h(
              "button",
              {
                onClick: () => setCats([]),
                style: {
                  background: "transparent",
                  color: s.secondary,
                  border: "none",
                  fontSize: "11px",
                  cursor: "pointer",
                  fontFamily: s.font,
                },
              },
              "clear ×",
            )
          : null,
      ),
      // Table header
      h(
        "div",
        {
          style: {
            display: "grid",
            gridTemplateColumns: GRID,
            gap: "14px",
            padding: "8px 20px",
            fontFamily: s.mono,
            fontSize: "10px",
            letterSpacing: "0.12em",
            color: s.faint,
            borderBottom: `1px solid ${s.border}`,
            background: s.deep,
          },
        },
        h("div", null, "AUGMENTATION"),
        h("div", null, "BEST SOURCE"),
        h("div", null, "REPUTATION"),
        h("div", { style: { textAlign: "right" } }, "PRICE"),
        h("div", { style: { textAlign: "right" } }, "STATUS"),
      ),
      // Body
      h(
        "div",
        { style: { overflowY: "auto", flex: 1 } },
        ...sorted.map(row),
        sorted.length === 0
          ? h("div", { style: { padding: "18px 20px", fontSize: "12px", color: s.secondary } }, "Nothing matches these filters.")
          : null,
      ),
      // Footer
      h(
        "div",
        { style: { padding: "8px 20px", borderTop: `1px solid ${s.border}`, fontSize: "10.5px", color: s.faint } },
        "Sorted by readiness: buyable → rep short (ETA at current rep rate) → cash short → prerequisite → join required → locked. " +
          "Best source = your highest-rep faction that sells it.",
      ),
    ),
  );
}
```

- [ ] **Step 2: Compile**

Run: `npx tsc`
Expected: exit 0; `out/ui/augs.js` exists.

- [ ] **Step 3: Commit**

```bash
git add src/ui/augs.ts
git commit -m "feat: in-game augmentation purchasing window (run ui/augs.js)"
```

---

### Task 3: Manual in-game verification

**Files:** none (checklist only — record outcomes; fix-forward anything broken).

- [ ] **Step 1: Deploy** — build watcher + filesync running, game connected; confirm `ui/augs.js` present in-game (`ls ui`).
- [ ] **Step 2: Open** — `run ui/augs.js`: window pops centered; header counts and cash plausible; rows sorted ready-first.
- [ ] **Step 3: Filters** — switch the three tabs (All shows dimmed locked rows); toggle "Purchasable now only"; click two effect chips (OR filter + counts sensible); "clear ×" resets; change Sort dropdown.
- [ ] **Step 4: ETA** — while working for a faction, a rep-short row for it shows "X short · ~Nm" within ~4 ticks (10 s).
- [ ] **Step 5: Queue** — buy a cheap ready aug: row disappears, remaining prices inflate ×1.9, ready count drops, cash drops.
- [ ] **Step 6: Join** — if any invitation pending, Join converts the row to a joined status with a rep bar.
- [ ] **Step 7: Close** — Esc closes and the script exits (`ps` shows it gone); re-run, close via ✕; run `ui/reset.js` with the window open — panel removed.
- [ ] **Step 8: RAM sanity** — `mem ui/augs.js` and note the cost (expect ≈ 1.6 + ~40 GB × SF4 discount).

---

## Self-Review Notes

- Spec coverage: header/filter bar/chips/table/footer, statuses incl. prereq, ETA, buy/join, Esc/✕ flag-close, SF-4 probe, theme skin, `UI_TAG` cleanup — all mapped to Tasks 1–2; manual test plan = Task 3. Spec's `npm run build` corrected to `npx tsc` here (no npm scripts exist).
- Types consistent between tasks (AugRow/AugSnapshot/RepRateTracker/FactionParam re-checked).
- No placeholders; all code complete.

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
 * NeuroFlux Governor always appears (repeatable; price/rep are next-level).
 * Filter by faction scope, effect chips, or "purchasable now only"; group by
 * faction if preferred; Queue buys immediately (game queues it for install),
 * Join accepts an invitation.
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
  const [byFaction, setByFaction] = react.useState(false) as [boolean, (v: boolean) => void];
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
    EFFECT_CATEGORIES.map((c): [EffectCategory, number] => [c, scoped.filter((r) => r.categories.includes(c)).length]),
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
  const toggle = (on: boolean, label: string, onClick: () => void): any =>
    h(
      "label",
      {
        onClick,
        style: {
          display: "flex",
          alignItems: "center",
          gap: "8px",
          fontSize: "12px",
          color: s.secondary,
          cursor: "pointer",
        },
      },
      h(
        "span",
        {
          style: {
            width: "26px",
            height: "14px",
            borderRadius: "7px",
            background: on ? s.cyan : s.track,
            position: "relative",
            display: "inline-block",
            transition: "background 120ms ease-out",
          },
        },
        h("span", {
          style: {
            position: "absolute",
            top: "2px",
            left: on ? "14px" : "2px",
            width: "10px",
            height: "10px",
            borderRadius: "50%",
            background: s.text,
            transition: "left 120ms ease-out",
          },
        }),
      ),
      label,
    );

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
      return h(
        "div",
        { style: { fontFamily: s.mono, fontSize: "11px", color: s.faint } },
        "no invitation yet",
        bar(0, s.track),
      );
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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const text = (label: string, color: string): any =>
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
          ? h(
              "div",
              { style: { fontSize: "11px", color: s.faint, marginTop: "3px" } },
              `also ${r.otherCount} other${r.otherCount > 1 ? "s" : ""}`,
            )
          : null,
      ),
      repCell(r),
      h(
        "div",
        { style: { fontFamily: s.mono, fontSize: "12.5px", color: s.gold, textAlign: "right" } },
        fmt.money(r.price),
      ),
      h("div", { style: { textAlign: "right" } }, statusCell(r)),
    );

  // Groups keyed by best source; Map keeps insertion order, so groups come out
  // ranked by their closest-to-ready row (or the active sort).
  const grouped = new Map<FactionParam, AugRow[]>();
  if (byFaction) {
    for (const r of sorted) {
      const list = grouped.get(r.bestSource.faction) ?? [];
      list.push(r);
      grouped.set(r.bestSource.faction, list);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const groupHeader = (faction: FactionParam, rows: AugRow[]): any =>
    h(
      "div",
      {
        key: `group-${faction}`,
        style: {
          display: "flex",
          alignItems: "baseline",
          gap: "10px",
          padding: "7px 20px",
          background: s.deep,
          borderBottom: `1px solid ${s.border}`,
        },
      },
      h("span", { style: { fontFamily: s.mono, fontSize: "12px", fontWeight: 600, color: s.cyan } }, faction),
      rows[0].bestSource.membership === "invited" ? tag("INVITED", s.cyan) : null,
      rows[0].bestSource.membership === "locked" ? tag("LOCKED", s.faint) : null,
      h(
        "span",
        { style: { fontFamily: s.mono, fontSize: "10px", color: s.faint } },
        `${rows.length} aug${rows.length > 1 ? "s" : ""}`,
      ),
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
        {
          style: {
            display: "flex",
            alignItems: "baseline",
            gap: "14px",
            padding: "16px 20px",
            borderBottom: `1px solid ${s.border}`,
          },
        },
        h("div", { style: { fontSize: "20px", fontWeight: 700, color: s.text } }, "Augmentations — not yet installed"),
        h(
          "div",
          { style: { fontFamily: s.mono, fontSize: "11px", color: s.secondary } },
          `${props.snap.rows.length} across ${props.snap.factionCount} factions`,
        ),
        h(
          "div",
          { style: { fontFamily: s.mono, fontSize: "11px", color: s.green } },
          `${props.snap.readyCount} ready to buy`,
        ),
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
        {
          style: {
            display: "flex",
            alignItems: "center",
            gap: "14px",
            padding: "10px 20px",
            borderBottom: `1px solid ${s.border}`,
          },
        },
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
        toggle(buyableOnly, "Purchasable now only", () => setBuyableOnly(!buyableOnly)),
        toggle(byFaction, "Group by faction", () => setByFaction(!byFaction)),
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
        h(
          "span",
          { style: { fontFamily: s.mono, fontSize: "10px", letterSpacing: "0.12em", color: s.faint } },
          "EFFECT",
        ),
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
        ...(byFaction
          ? [...grouped.entries()].flatMap(([faction, rows]) => [groupHeader(faction, rows), ...rows.map(row)])
          : sorted.map(row)),
        sorted.length === 0
          ? h(
              "div",
              { style: { padding: "18px 20px", fontSize: "12px", color: s.secondary } },
              "Nothing matches these filters.",
            )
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

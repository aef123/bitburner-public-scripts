import { NS } from "../NetScriptDefinitions";
import { getDoc, getReact, h, renderPanel, uiDelay, unmountPanel } from "ui/lib/dom";

/**
 * Factions window — lists every faction, its join requirements, your progress
 * toward each, and a Join button when you're eligible:
 *
 *   run factions.js
 *
 * Requirements are read structurally from the game
 * (ns.singularity.getFactionInviteRequirements) and evaluated against your
 * current state, so the list stays correct across game updates. The Join
 * button uses ns.singularity.checkFactionInvitations() as the authoritative
 * eligibility signal (it accounts for enemy-faction conflicts and the like),
 * not my own re-evaluation. Refreshes every 2s, so progress ticks live and the
 * Join button appears the moment an invitation lands.
 *
 * Each faction also has a collapsible augmentation list (owned/queued vs. still
 * available, NeuroFlux excluded) with a "N augs left" hint in the header — so
 * you can see at a glance which factions still have augs worth targeting.
 *
 * Esc or ✕ closes (kills this script; ns.atExit sweeps the panel). Requires
 * Singularity (SF-4). Colors come from your current game theme.
 */

const PANEL_ID = "afaust-ui-factions";
const REFRESH_MS = 2000;
/** Repeatable and sold nearly everywhere — noise for targeting, so excluded. */
const NFG = "NeuroFlux Governor";

type FactionParam = Parameters<NS["singularity"]["joinFaction"]>[0];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Requirement = any; // PlayerRequirement union (not exported by the d.ts)

interface ReqLine {
  /** true met, false unmet, null can't evaluate here (informational). */
  met: boolean | null;
  text: string;
}

interface AugEntry {
  name: string;
  owned: boolean;
}

interface FactionRow {
  name: FactionParam;
  joined: boolean;
  canJoin: boolean;
  reqs: ReqLine[];
  metCount: number;
  total: number;
  /** Faction's augs (excl. NeuroFlux), unowned first. */
  augs: AugEntry[];
  augOwned: number;
}

interface Skin {
  panel: string;
  deep: string;
  active: string;
  border: string;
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
  // Cast to allow optional redesign tokens that stock's typed theme lacks;
  // the ?? fallbacks below supply stock values when a token is absent.
  const t = ns.ui.getTheme() as ReturnType<NS["ui"]["getTheme"]> & Record<string, string>;
  const styles = ns.ui.getStyles() as ReturnType<NS["ui"]["getStyles"]> & Record<string, string>;
  return {
    panel: t.bgPanel ?? t.backgroundsecondary,
    deep: t.bgPanelDeep ?? t.backgroundprimary,
    active: t.bgActive ?? t.button,
    border: t.borderCard ?? t.welllight,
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

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  try {
    ns.singularity.getOwnedAugmentations();
  } catch {
    ns.tprint("ERROR: factions.js needs Singularity (Source-File 4).");
    return;
  }

  let closed = false;
  const close = (): void => {
    closed = true;
  };

  let rows = buildRows(ns);
  const num = (v: number): string => ns.format.number(v);

  const render = (): void => {
    renderPanel(
      PANEL_ID,
      h(FactionsWindow, {
        rows,
        skin: currentSkin(ns),
        num,
        onJoin: (faction: FactionParam): void => {
          ns.singularity.joinFaction(faction);
          refresh();
        },
        onClose: close,
      }),
    );
  };
  const refresh = (): void => {
    rows = buildRows(ns);
    render();
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };

  const doc = getDoc();
  ns.atExit(() => {
    doc.removeEventListener("keydown", onKeyDown, true);
    unmountPanel(PANEL_ID);
  });
  doc.addEventListener("keydown", onKeyDown, true);

  ns.print("factions window open — Esc or ✕ closes (kills this script).");
  while (!closed) {
    refresh();
    await uiDelay(REFRESH_MS);
  }
}

/** Snapshot every faction with evaluated requirements. */
function buildRows(ns: NS): FactionRow[] {
  const player = ns.getPlayer();
  const joinedSet = new Set(player.factions);
  const invited = new Set(ns.singularity.checkFactionInvitations());
  // Owned OR queued (getOwnedAugmentations(true)) — a queued aug is as good as
  // owned for deciding what a faction still has to offer.
  const ownedAugs = new Set(ns.singularity.getOwnedAugmentations(true));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const factionNames = Object.values(ns.enums.FactionName) as FactionParam[];

  const rows: FactionRow[] = factionNames.map((name) => {
    let reqSpecs: Requirement[] = [];
    try {
      reqSpecs = ns.singularity.getFactionInviteRequirements(name);
    } catch {
      reqSpecs = [];
    }
    const reqs = reqSpecs.map((r) => evalReq(ns, r, player));
    const evaluated = reqs.filter((r) => r.met !== null);

    let augNames: string[] = [];
    try {
      augNames = ns.singularity.getAugmentationsFromFaction(name);
    } catch {
      augNames = [];
    }
    const augs: AugEntry[] = augNames
      .filter((a) => a !== NFG)
      .map((a) => ({ name: a, owned: ownedAugs.has(a) }))
      // Unowned first so targets surface; owned sink to the bottom, each alpha.
      .sort((a, b) => (a.owned === b.owned ? a.name.localeCompare(b.name) : a.owned ? 1 : -1));

    return {
      name,
      joined: joinedSet.has(name),
      canJoin: invited.has(name),
      reqs,
      metCount: evaluated.filter((r) => r.met).length,
      total: evaluated.length,
      augs,
      augOwned: augs.filter((a) => a.owned).length,
    };
  });

  // Joinable first, then in-progress (by how close), then joined, then the rest.
  const rank = (r: FactionRow): number => {
    if (r.canJoin) return 0;
    if (r.joined) return 3;
    return 1;
  };
  rows.sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    const pa = a.total > 0 ? a.metCount / a.total : 0;
    const pb = b.total > 0 ? b.metCount / b.total : 0;
    if (pb !== pa) return pb - pa;
    return a.name.localeCompare(b.name);
  });
  return rows;
}

/**
 * Evaluate one requirement against the player, returning a met flag and a
 * human-readable line with progress. Composite requirements (every/some/not)
 * recurse. Requirements this can't check locally (e.g. current location,
 * infiltration count) return met=null and render as informational — the Join
 * button never depends on them, it uses checkFactionInvitations().
 */
function evalReq(ns: NS, req: Requirement, player: ReturnType<NS["getPlayer"]>): ReqLine {
  const num = (v: number): string => ns.format.number(v);
  const money = (v: number): string => `$${ns.format.number(v)}`;

  switch (req.type) {
    case "money":
      return { met: player.money >= req.money, text: `${money(player.money)} / ${money(req.money)}` };
    case "skills": {
      const parts: string[] = [];
      let met = true;
      for (const [skill, need] of Object.entries(req.skills as Record<string, number>)) {
        const have = (player.skills as unknown as Record<string, number>)[skill] ?? 0;
        if (have < need) met = false;
        parts.push(`${skill} ${num(have)}/${num(need)}`);
      }
      return { met, text: parts.join(", ") };
    }
    case "karma":
      return { met: player.karma <= req.karma, text: `karma ${num(player.karma)} / ${num(req.karma)}` };
    case "numPeopleKilled":
      return {
        met: player.numPeopleKilled >= req.numPeopleKilled,
        text: `people killed ${num(player.numPeopleKilled)} / ${num(req.numPeopleKilled)}`,
      };
    case "file":
      return { met: ns.fileExists(req.file, "home"), text: `have ${req.file}` };
    case "numAugmentations": {
      const owned = ns.singularity.getOwnedAugmentations(false).length;
      if (req.numAugmentations <= 0) return { met: owned === 0, text: `no augmentations installed (have ${owned})` };
      return { met: owned >= req.numAugmentations, text: `augmentations ${owned} / ${req.numAugmentations}` };
    }
    case "employedBy":
      return {
        met: req.company in (player.jobs ?? {}),
        text: `employed by ${req.company}`,
      };
    case "companyReputation": {
      const rep = ns.singularity.getCompanyRep(req.company);
      return { met: rep >= req.reputation, text: `${req.company} rep ${num(rep)} / ${num(req.reputation)}` };
    }
    case "jobTitle":
      return {
        met: Object.values(player.jobs ?? {}).includes(req.jobTitle),
        text: `job title ${req.jobTitle}`,
      };
    case "city":
      return { met: String(player.city) === String(req.city), text: `be in ${req.city} (now ${player.city})` };
    case "location":
      return { met: null, text: `be at ${req.location}` };
    case "backdoorInstalled": {
      let done = false;
      try {
        done = !!ns.getServer(req.server).backdoorInstalled;
      } catch {
        done = false;
      }
      return { met: done, text: `backdoor ${req.server}` };
    }
    case "hacknetRAM":
      return { met: hacknetTotal(ns, "ram") >= req.hacknetRAM, text: `hacknet RAM ${num(hacknetTotal(ns, "ram"))} / ${num(req.hacknetRAM)}` };
    case "hacknetCores":
      return { met: hacknetTotal(ns, "cores") >= req.hacknetCores, text: `hacknet cores ${num(hacknetTotal(ns, "cores"))} / ${num(req.hacknetCores)}` };
    case "hacknetLevels":
      return { met: hacknetTotal(ns, "level") >= req.hacknetLevels, text: `hacknet levels ${num(hacknetTotal(ns, "level"))} / ${num(req.hacknetLevels)}` };
    case "bitNodeN":
      return { met: ns.getResetInfo().currentNode === req.bitNodeN, text: `BitNode ${req.bitNodeN}` };
    case "sourceFile": {
      const have = ns.getResetInfo().ownedSF.get(req.sourceFile) ?? 0;
      return { met: have > 0, text: `Source-File ${req.sourceFile}` };
    }
    case "bladeburnerRank": {
      let rank = -1;
      try {
        rank = ns.bladeburner.getRank();
      } catch {
        rank = -1;
      }
      return rank < 0
        ? { met: null, text: `Bladeburner rank ${req.bladeburnerRank}` }
        : { met: rank >= req.bladeburnerRank, text: `Bladeburner rank ${num(rank)} / ${num(req.bladeburnerRank)}` };
    }
    case "numInfiltrations":
      return { met: null, text: `${req.numInfiltrations} infiltrations` };
    case "not": {
      const sub = evalReq(ns, req.condition, player);
      return { met: sub.met === null ? null : !sub.met, text: `NOT (${sub.text})` };
    }
    case "someCondition": {
      const subs = (req.conditions as Requirement[]).map((c) => evalReq(ns, c, player));
      const known = subs.filter((x) => x.met !== null);
      const met = known.length === 0 ? null : known.some((x) => x.met);
      return { met, text: `one of: ${subs.map((x) => x.text).join(" | ")}` };
    }
    case "everyCondition": {
      const subs = (req.conditions as Requirement[]).map((c) => evalReq(ns, c, player));
      const known = subs.filter((x) => x.met !== null);
      const met = known.length === 0 ? null : known.every((x) => x.met);
      return { met, text: `all of: ${subs.map((x) => x.text).join(" & ")}` };
    }
    default:
      return { met: null, text: String(req.type ?? "unknown requirement") };
  }
}

function hacknetTotal(ns: NS, field: "ram" | "cores" | "level"): number {
  let total = 0;
  const n = ns.hacknet.numNodes();
  for (let i = 0; i < n; i++) {
    const stats = ns.hacknet.getNodeStats(i) as unknown as Record<string, number>;
    total += stats[field] ?? 0;
  }
  return total;
}

interface WindowProps {
  rows: FactionRow[];
  skin: Skin;
  num: (v: number) => string;
  onJoin: (faction: FactionParam) => void;
  onClose: () => void;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function FactionsWindow(props: WindowProps): any {
  const react = getReact();
  const [hideJoined, setHideJoined] = react.useState(false) as [boolean, (v: boolean) => void];
  const [collapsed, setCollapsed] = react.useState(new Set() as Set<string>) as [Set<string>, (v: Set<string>) => void];
  // Aug lists are long, so they start collapsed — expand per faction on demand.
  const [augsOpen, setAugsOpen] = react.useState(new Set() as Set<string>) as [Set<string>, (v: Set<string>) => void];
  const s = props.skin;

  const toggleCollapse = (name: string): void => {
    const next = new Set(collapsed);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setCollapsed(next);
  };
  const toggleAugs = (name: string): void => {
    const next = new Set(augsOpen);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setAugsOpen(next);
  };

  const rows = props.rows.filter((r) => !hideJoined || !r.joined);
  const joinable = props.rows.filter((r) => r.canJoin).length;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const reqLine = (rl: ReqLine): any => {
    const color = rl.met === true ? s.green : rl.met === false ? s.gold : s.faint;
    const mark = rl.met === true ? "✓" : rl.met === false ? "✗" : "•";
    return h(
      "div",
      { style: { fontFamily: s.mono, fontSize: "11px", color, padding: "1px 0" } },
      `${mark} ${rl.text}`,
    );
  };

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
        },
      },
      label,
    );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const statusCell = (r: FactionRow): any => {
    if (r.joined) return h("span", { style: { fontFamily: s.mono, fontSize: "11px", color: s.green } }, "joined ✓");
    if (r.canJoin)
      return h(
        "button",
        {
          onClick: () => props.onJoin(r.name),
          style: {
            background: s.green,
            color: s.deep,
            border: "none",
            borderRadius: "6px",
            padding: "6px 18px",
            fontSize: "12px",
            fontWeight: 600,
            fontFamily: s.font,
            cursor: "pointer",
          },
        },
        "Join",
      );
    return h(
      "span",
      { style: { fontFamily: s.mono, fontSize: "11px", color: s.secondary } },
      r.total > 0 ? `${r.metCount}/${r.total} met` : "no invitation yet",
    );
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const augList = (r: FactionRow): any => {
    const augsShown = augsOpen.has(r.name);
    const left = r.augs.length - r.augOwned;
    return h(
      "div",
      { style: { marginTop: "6px" } },
      h(
        "div",
        {
          onClick: () => toggleAugs(r.name),
          title: augsShown ? "Collapse augmentations" : "Expand augmentations",
          style: { fontFamily: s.mono, fontSize: "11px", color: s.secondary, cursor: "pointer" },
        },
        `${augsShown ? "▾" : "▸"} augmentations ${r.augOwned}/${r.augs.length} owned`,
        left > 0
          ? h("span", { style: { color: s.gold, marginLeft: "8px" } }, `${left} to get`)
          : r.augs.length > 0
            ? h("span", { style: { color: s.green, marginLeft: "8px" } }, "complete ✓")
            : null,
      ),
      augsShown
        ? h(
            "div",
            { style: { marginTop: "3px", paddingLeft: "14px" } },
            r.augs.length > 0
              ? r.augs.map((a) =>
                  h(
                    "div",
                    {
                      key: a.name,
                      style: {
                        fontFamily: s.mono,
                        fontSize: "11px",
                        color: a.owned ? s.faint : s.body,
                        padding: "1px 0",
                      },
                    },
                    `${a.owned ? "✓" : "○"} ${a.name}`,
                  ),
                )
              : h("div", { style: { fontFamily: s.mono, fontSize: "11px", color: s.faint } }, "none"),
          )
        : null,
    );
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const card = (r: FactionRow): any => {
    const isCollapsed = collapsed.has(r.name);
    const augsLeft = r.augs.length - r.augOwned;
    return h(
      "div",
      {
        key: r.name,
        style: {
          padding: "10px 20px",
          borderBottom: `1px solid ${s.border}`,
          opacity: r.joined ? 0.65 : 1,
        },
      },
      h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: "6px" } },
        h(
          "span",
          {
            onClick: () => toggleCollapse(r.name),
            title: isCollapsed ? "Expand" : "Collapse",
            style: { fontFamily: s.mono, fontSize: "10px", color: s.secondary, width: "12px", cursor: "pointer" },
          },
          isCollapsed ? "▸" : "▾",
        ),
        h("span", { style: { fontFamily: s.mono, fontSize: "13px", fontWeight: 600, color: s.cyan } }, r.name),
        r.canJoin && !r.joined ? tag("INVITED", s.green) : null,
        // At-a-glance targeting hint: how many augs this faction still offers.
        r.augs.length > 0
          ? h(
              "span",
              { style: { fontFamily: s.mono, fontSize: "10px", color: augsLeft > 0 ? s.gold : s.faint } },
              augsLeft > 0 ? `${augsLeft} augs left` : "augs done",
            )
          : null,
        h("span", { style: { flex: 1 } }),
        statusCell(r),
      ),
      isCollapsed
        ? null
        : h(
            "div",
            { style: { marginTop: "5px", paddingLeft: "18px" } },
            r.reqs.length > 0
              ? r.reqs.map((rl) => reqLine(rl))
              : h("div", { style: { fontFamily: s.mono, fontSize: "11px", color: s.faint } }, "no requirements listed"),
            augList(r),
          ),
    );
  };

  return h(
    "div",
    {
      style: {
        position: "fixed",
        inset: 0,
        zIndex: 1290,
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
          maxWidth: "900px",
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
        h("div", { style: { fontSize: "20px", fontWeight: 700, color: s.text } }, "Factions"),
        h("div", { style: { fontFamily: s.mono, fontSize: "11px", color: s.secondary } }, `${props.rows.length} total`),
        h("div", { style: { fontFamily: s.mono, fontSize: "11px", color: s.green } }, `${joinable} joinable now`),
        h("div", { style: { flex: 1 } }),
        h(
          "label",
          {
            onClick: () => setHideJoined(!hideJoined),
            style: { display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", color: s.secondary, cursor: "pointer" },
          },
          h(
            "span",
            {
              style: {
                width: "26px",
                height: "14px",
                borderRadius: "7px",
                background: hideJoined ? s.cyan : s.border,
                position: "relative",
                display: "inline-block",
              },
            },
            h("span", {
              style: {
                position: "absolute",
                top: "2px",
                left: hideJoined ? "14px" : "2px",
                width: "10px",
                height: "10px",
                borderRadius: "50%",
                background: s.text,
                transition: "left 120ms ease-out",
              },
            }),
          ),
          "Hide joined",
        ),
        h(
          "button",
          {
            onClick: props.onClose,
            title: "Close (kills factions.js)",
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
      // Body
      h("div", { style: { overflowY: "auto", flex: 1 } }, ...rows.map((r) => card(r))),
      // Footer
      h(
        "div",
        { style: { padding: "8px 20px", borderTop: `1px solid ${s.border}`, fontSize: "10.5px", color: s.faint } },
        "✓ met · ✗ not met · • can't check here. Augs: ✓ owned/queued · ○ still available (NeuroFlux excluded). " +
          "Join appears when the game issues an invitation.",
      ),
    ),
  );
}

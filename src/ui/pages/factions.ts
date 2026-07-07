import { NS } from "../../../NetScriptDefinitions";
import { h, uiDelay } from "ui/lib/dom";
import { bar, button, card, registerPage } from "ui/lib/overlay";
import { FONT_MONO, FONT_SANS, TOKENS } from "ui/lib/theme";

/**
 * Factions + Augmentations page (mockups 1A/1B) as an on-demand overlay:
 *   run ui/pages/factions.js
 *
 * Tier-1 rebuild: every number and action is an ns.singularity call — faction
 * rep/favor, augment prices/rep requirements, and the Queue button IS
 * ns.singularity.purchaseAugmentation (which queues exactly like the UI).
 * Expanding a faction lists its unowned augments with met/unmet price + rep
 * indicators, sorted by rep requirement.
 *
 * SF-4 REQUIRED, and singularity RAM scales x16/x4/x1 with SF-4 level — this
 * page is an on-demand script precisely so that cost is only paid while it's
 * open. Refreshes every 2s; ✕ exits.
 */

const PANEL_ID = "afaust-ui-page-factions";

interface AugInfo {
  name: string;
  price: number;
  repReq: number;
}

type FactionName = Parameters<NS["singularity"]["getFactionRep"]>[0];

interface FactionInfo {
  name: FactionName;
  rep: number;
  favor: number;
  augs: AugInfo[]; // unowned, sorted by repReq
  nextUnlock: AugInfo | null; // cheapest-by-rep still above current rep
  purchasable: number; // rep met (money may still gate)
}

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  try {
    ns.singularity.getOwnedAugmentations();
  } catch {
    ns.tprint("ERROR: ui/pages/factions.js needs Singularity (Source-File 4).");
    return;
  }

  const page = registerPage(ns, PANEL_ID, "Factions", "⚑");
  const expanded = new Set<string>();

  // uiDelay, not ns.sleep: the Queue buttons call purchaseAugmentation from
  // click handlers, which throws (and kills this page) during an ns.sleep.
  while (!page.isClosed()) {
    if (!page.isVisible()) {
      await uiDelay(500); // hidden — skip the singularity sweep
      continue;
    }
    const player = ns.getPlayer();
    const owned = new Set(ns.singularity.getOwnedAugmentations(true));
    const factions: FactionInfo[] = player.factions.map((name) => {
      const rep = ns.singularity.getFactionRep(name);
      const augs = ns.singularity
        .getAugmentationsFromFaction(name)
        .filter((a) => !owned.has(a))
        .map((a) => ({ name: a, price: ns.singularity.getAugmentationPrice(a), repReq: ns.singularity.getAugmentationRepReq(a) }))
        .sort((a, b) => a.repReq - b.repReq);
      return {
        name,
        rep,
        favor: ns.singularity.getFactionFavor(name),
        augs,
        nextUnlock: augs.find((a) => a.repReq > rep) ?? null,
        purchasable: augs.filter((a) => a.repReq <= rep).length,
      };
    });
    // Closest-to-next-unlock first (mock's default sort); fully-unlocked last.
    factions.sort((a, b) => rankKey(a) - rankKey(b));

    page.render(
      `${factions.length} joined · ${owned.size} augmentations owned/queued`,
      h(
        "div",
        null,
        ...factions.map((f) => factionCard(ns, f, player.money, expanded)),
        factions.length === 0
          ? card(null, h("span", { style: { color: TOKENS.textSecondary } }, "No factions joined yet."))
          : null,
      ),
    );
    await uiDelay(2000);
  }
}

function rankKey(f: FactionInfo): number {
  if (!f.nextUnlock) return f.augs.length === 0 ? 3e308 : 1e308; // nothing left / all unlocked
  return (f.nextUnlock.repReq - f.rep) / Math.max(f.nextUnlock.repReq, 1);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function factionCard(ns: NS, f: FactionInfo, money: number, expanded: Set<string>): any {
  const isOpen = expanded.has(f.name);
  const repFrac = f.nextUnlock ? Math.min(1, f.rep / f.nextUnlock.repReq) : 1;

  const header = h(
    "div",
    {
      style: { display: "flex", alignItems: "center", gap: "14px", cursor: "pointer" },
      onClick: () => (isOpen ? expanded.delete(f.name) : expanded.add(f.name)),
    },
    h("span", { style: { color: TOKENS.textTertiary, fontSize: "10px", width: "10px" } }, isOpen ? "▾" : "▸"),
    h("span", { style: { color: TOKENS.textPrimary, fontSize: "14px", fontWeight: 600, minWidth: "180px" } }, f.name),
    h(
      "div",
      { style: { flex: 1, maxWidth: "320px" } },
      bar(repFrac, TOKENS.cyan),
      h(
        "div",
        { style: { display: "flex", justifyContent: "space-between", fontSize: "10px", marginTop: "2px" } },
        h("span", { style: { color: TOKENS.cyan, fontFamily: FONT_MONO } }, `${ns.format.number(f.rep)} rep`),
        h(
          "span",
          { style: { color: TOKENS.textSecondary, fontFamily: FONT_MONO } },
          f.nextUnlock
            ? `${ns.format.number(Math.max(0, f.nextUnlock.repReq - f.rep))} to ${f.nextUnlock.name}`
            : f.augs.length > 0
              ? "all unlocked"
              : "none left",
        ),
      ),
    ),
    h(
      "span",
      { style: { color: TOKENS.textBody, fontFamily: FONT_MONO, fontSize: "12px", width: "90px", textAlign: "right" } },
      `${ns.format.number(f.favor)} favor`,
    ),
    h(
      "span",
      {
        style: {
          color: f.purchasable > 0 ? TOKENS.green : TOKENS.textFaint,
          border: `1px solid ${f.purchasable > 0 ? "#1c3a2c" : TOKENS.borderDefault}`,
          background: f.purchasable > 0 ? "#10231b" : "transparent",
          borderRadius: "20px",
          padding: "1px 10px",
          fontSize: "10.5px",
          fontFamily: FONT_SANS,
        },
      },
      f.purchasable > 0 ? `${f.purchasable} augment(s)` : "none ready",
    ),
  );

  const rows = isOpen
    ? f.augs.map((a) => {
        const repMet = f.rep >= a.repReq;
        const moneyMet = money >= a.price;
        return h(
          "div",
          {
            key: a.name,
            style: {
              display: "grid",
              gridTemplateColumns: "minmax(220px,2fr) 130px 150px auto",
              gap: "10px",
              alignItems: "center",
              padding: "5px 0 5px 24px",
              borderTop: `1px solid ${TOKENS.borderDefault}`,
              fontSize: "11.5px",
            },
          },
          h("span", { style: { color: repMet ? TOKENS.textBody : TOKENS.textTertiary } }, a.name),
          h(
            "span",
            { style: { color: moneyMet ? TOKENS.gold : TOKENS.red, fontFamily: FONT_MONO, textAlign: "right" } },
            `${moneyMet ? "✓" : "✗"} $${ns.format.number(a.price)}`,
          ),
          h(
            "span",
            { style: { color: repMet ? TOKENS.green : TOKENS.red, fontFamily: FONT_MONO, textAlign: "right" } },
            `${repMet ? "✓" : "✗"} ${ns.format.number(a.repReq)} rep`,
          ),
          h(
            "span",
            { style: { textAlign: "right" } },
            repMet && moneyMet
              ? button("Queue", () => void ns.singularity.purchaseAugmentation(f.name, a.name), "primary")
              : button("Queue", () => undefined, "ghost"),
          ),
        );
      })
    : [];

  return card({ style: { marginBottom: "8px" } }, header, ...rows);
}

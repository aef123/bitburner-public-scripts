import { NS } from "../../NetScriptDefinitions";
import { getDoc, getReact, h, injectStyle, renderPanel, uiDelay, unmountPanel } from "ui/lib/dom";
import { CUSTOM_PAGES, CustomPage, listAllPages, navigateTo, PAGE_SHOW_EVENT, PageEntry, RAIL_STRIP_ID, SECTION_LABELS } from "ui/lib/nav";
import { ensureRailButton } from "ui/lib/overlay";
import { chromeCss, FONT_MONO, FONT_SANS, RAIL_STYLE_ID, railCss, STYLE_ID, TOKENS } from "ui/lib/theme";

/**
 * ⌘K / Ctrl+K command palette (mockup 1A): fuzzy-jump to any game page.
 * Pure navigation — selecting an entry clicks the real (possibly reskinned)
 * sidebar item, so the game's own router does the work. Tier-2 by nature:
 * items are matched by their visible text; pages inside a collapsed sidebar
 * section are unmounted and won't appear until the section is expanded.
 *
 * Also the LAUNCHER for the custom ui/pages/* overlays, so you never run
 * their scripts by hand:
 *   - keeps a persistent icon in the rail strip for every registered custom
 *     page — click = launch the page script if needed, else bring it to front;
 *   - palette entries for those pages route the same way;
 *   - clicks on stock sidebar items a custom page REPLACES (Active Scripts,
 *     Factions) are intercepted and open the custom version instead —
 *     shift+click bypasses to the stock page.
 *
 * Resident but tiny (no singularity). Kill it (or run ui/reset.js) to remove;
 * listeners, panel and strip buttons are cleaned up via ns.atExit.
 *
 * Keys: Ctrl+K / ⌘K open · Esc close · ↑↓ select · Enter navigate.
 */

const PALETTE_ID = "afaust-ui-palette";

/** Launch a custom page's script, or just bring it to front if running. */
function openCustomPage(ns: NS, cp: CustomPage): void {
  if (ns.ps("home").some((p) => p.filename === cp.script)) {
    getDoc().dispatchEvent(new CustomEvent(PAGE_SHOW_EVENT, { detail: cp.panelId }));
  } else if (ns.run(cp.script) === 0) {
    ns.tprint(`WARN: not enough home RAM to launch ${cp.script}.`);
  }
}

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  // String-typed so apply.js can pass explicit values (bool ns.flags are
  // valueless switches — "--css false" would misparse).
  const flags = ns.flags([
    ["css", "true"],
    ["rail", "true"],
  ]);

  // PERSISTENCE: running scripts are saved and auto-restart when the game
  // loads, but injected CSS does not survive a reload. The palette is the
  // resident piece, so it re-injects the stylesheets on startup — after a
  // reload the whole UI comes back without re-running ui/apply.js.
  if (flags.css !== "false") injectStyle(STYLE_ID, chromeCss());
  if (flags.rail !== "false") injectStyle(RAIL_STYLE_ID, railCss());

  let visible = false;

  const render = (): void => {
    renderPanel(
      PALETTE_ID,
      visible ? h(Palette, { onDone: hide, openCustom: (cp: CustomPage) => openCustomPage(ns, cp) }) : h("div", null),
    );
  };
  const hide = (): void => {
    visible = false;
    render();
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      e.stopPropagation();
      visible = !visible;
      render();
    } else if (e.key === "Escape" && visible) {
      e.preventDefault();
      hide();
    }
  };

  // Reroute trusted clicks on replaced stock sidebar items to the custom
  // pages (shift+click passes through to the stock page; programmatic clicks
  // — e.g. our own navigateTo — are untrusted and pass through too).
  const onNavClick = (e: MouseEvent): void => {
    if (!e.isTrusted || e.shiftKey) return;
    const item = (e.target as HTMLElement | null)?.closest?.(".MuiDrawer-paper .MuiListItem-root");
    if (!item) return;
    const label = (item.textContent ?? "").replace(/\d+$/, "").trim();
    if (SECTION_LABELS.has(label)) return;
    const cp = CUSTOM_PAGES.find((p) => p.replaces === label);
    if (!cp) return;
    e.preventDefault();
    e.stopPropagation();
    // Mark this event as rerouted so registerPage's hide-on-sidebar-click
    // listener (same click, same event object) doesn't immediately hide the
    // page we're about to show — show-then-hide in one click looks like the
    // sidebar "doing nothing".
    (e as unknown as { afaustRerouted?: boolean }).afaustRerouted = true;
    openCustomPage(ns, cp);
  };

  const doc = getDoc();
  const ownedButtons: string[] = [];
  // Cleanup FIRST (review rule): if anything below throws, atExit still sweeps.
  ns.atExit(() => {
    doc.removeEventListener("keydown", onKeyDown, true);
    doc.removeEventListener("click", onNavClick, true);
    for (const id of ownedButtons) doc.getElementById(`${id}-railbtn`)?.remove();
    const strip = doc.getElementById(RAIL_STRIP_ID);
    if (strip && strip.childElementCount === 0) strip.remove();
    unmountPanel(PALETTE_ID);
  });
  doc.addEventListener("keydown", onKeyDown, true);
  doc.addEventListener("click", onNavClick, true);

  // Persistent launcher icons for every custom page.
  for (const cp of CUSTOM_PAGES) {
    if (ensureRailButton(cp.panelId, cp.label, cp.icon, () => openCustomPage(ns, cp))) {
      ownedButtons.push(cp.panelId);
    }
  }
  render();

  ns.print("palette ready — Ctrl+K / ⌘K to jump to any page; rail icons launch custom pages.");
  // Idle on a PLAIN delay, never ns.sleep — handlers call ns.run/ns.ps, and a
  // concurrent ns.sleep would make those throw and kill this script (which is
  // exactly "the palette worked once, then everything vanished").
  while (true) {
    await uiDelay(1000);
  }
}

/** The palette overlay. Refreshes the nav list every time it opens. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function Palette(props: { onDone: () => void; openCustom: (cp: CustomPage) => void }): any {
  const react = getReact();
  const [query, setQuery] = react.useState("") as [string, (v: string) => void];
  const [sel, setSel] = react.useState(0) as [number, (v: number) => void];

  // Full catalog (collapsed sections' pages included) + running custom pages.
  const pages = listAllPages();
  const q = query.toLowerCase();
  const matches = pages.filter((p) => p.label.toLowerCase().includes(q));
  const selected = Math.min(sel, Math.max(0, matches.length - 1));

  const go = (entry: PageEntry): void => {
    props.onDone();
    // Prefer the custom version when one replaces (or is) this page.
    const cp = CUSTOM_PAGES.find((p) => p.replaces === entry.label || (entry.customId && p.panelId === entry.customId));
    if (cp) {
      props.openCustom(cp);
      return;
    }
    void navigateTo(entry).then((ok) => {
      if (!ok) {
        // Locked mechanic or a game update changed the drawer.
        // eslint-disable-next-line no-console
        console.warn(`ui/palette: could not navigate to "${entry.label}" (locked or renamed).`);
      }
    });
  };

  return h(
    "div",
    {
      style: {
        position: "fixed",
        inset: 0,
        zIndex: 1295, // above our pages (1290), still below game dialogs (1300)
        background: "rgba(4,6,10,0.55)",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-start",
        paddingTop: "14vh",
      },
      onClick: props.onDone,
    },
    h(
      "div",
      {
        onClick: (e: Event) => e.stopPropagation(),
        style: {
          width: "420px",
          background: TOKENS.bgPanel,
          border: `1px solid ${TOKENS.borderFocus}`,
          borderRadius: "10px",
          overflow: "hidden",
          boxShadow: "0 12px 40px rgba(0,0,0,0.6)",
          fontFamily: FONT_SANS,
        },
      },
      h("input", {
        autoFocus: true,
        placeholder: "Jump to anything…",
        value: query,
        onChange: (e: { target: { value: string } }) => {
          setQuery(e.target.value);
          setSel(0);
        },
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setSel(Math.min(selected + 1, matches.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setSel(Math.max(selected - 1, 0));
          } else if (e.key === "Enter" && matches[selected]) {
            e.preventDefault();
            go(matches[selected]);
          }
        },
        style: {
          width: "100%",
          boxSizing: "border-box",
          background: TOKENS.bgPanelDeep,
          color: TOKENS.textPrimary,
          border: "none",
          borderBottom: `1px solid ${TOKENS.borderDefault}`,
          outline: "none",
          padding: "12px 14px",
          fontSize: "14px",
          fontFamily: FONT_SANS,
        },
      }),
      h(
        "div",
        { style: { maxHeight: "320px", overflowY: "auto", padding: "6px" } },
        ...matches.map((m, i) =>
          h(
            "div",
            {
              key: m.label,
              onClick: () => go(m),
              onMouseEnter: () => setSel(i),
              style: {
                display: "flex",
                justifyContent: "space-between",
                alignItems: "baseline",
                padding: "7px 10px",
                borderRadius: "6px",
                cursor: "pointer",
                background: i === selected ? TOKENS.bgActive : "transparent",
                color: i === selected ? TOKENS.textPrimary : m.mounted ? TOKENS.textBody : TOKENS.textTertiary,
                fontSize: "12.5px",
              },
            },
            h("span", null, m.label),
            m.section
              ? h(
                  "span",
                  {
                    style: {
                      color: m.section === "UI" ? TOKENS.cyan : TOKENS.textFaint,
                      fontFamily: FONT_MONO,
                      fontSize: "9px",
                      letterSpacing: "0.1em",
                    },
                  },
                  m.section.toUpperCase(),
                )
              : null,
          ),
        ),
        matches.length === 0
          ? h("div", { style: { padding: "10px", color: TOKENS.textTertiary, fontSize: "12px" } }, "No matching page")
          : null,
      ),
      h(
        "div",
        {
          style: {
            padding: "6px 12px",
            borderTop: `1px solid ${TOKENS.borderDefault}`,
            color: TOKENS.textFaint,
            fontFamily: FONT_MONO,
            fontSize: "10px",
          },
        },
        "↑↓ select · ↵ go · esc close",
      ),
    ),
  );
}

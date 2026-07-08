import { NS } from "../../NetScriptDefinitions";
import { getDoc, getReact, h, renderPanel, uiDelay, unmountPanel } from "ui/lib/dom";
import { listAllPages, navigateTo, PageEntry } from "ui/lib/nav";

/**
 * Ctrl+K / ⌘K page-jump palette — the ONLY UI addition. Run it and leave it:
 *
 *   run ui/palette.js
 *
 * Fuzzy-search every game page (including ones inside collapsed sidebar
 * sections and unlockable mechanics like Gang/Corporation — those navigate
 * only once available) and jump by clicking the real sidebar item, so the
 * game's own router does all the work. Nothing else is modified: no theme
 * changes, no skinning, no custom pages. Styled from YOUR current game theme
 * (ns.ui.getTheme), read fresh each time it opens.
 *
 * Kill the script to remove it — the listener and panel clean up via
 * ns.atExit. It survives game reloads (running scripts restart from the
 * save).
 *
 * Keys: Ctrl+K / ⌘K open · Esc close · ↑↓ select · Enter navigate. 
 */

const PALETTE_ID = "afaust-ui-palette";

/** Colors pulled from the player's CURRENT game theme. */
interface Skin {
  bg: string;
  inputBg: string;
  text: string;
  secondary: string;
  faint: string;
  selectedBg: string;
  border: string;
  accent: string;
  font: string;
}

function currentSkin(ns: NS): Skin {
  const t = ns.ui.getTheme();
  return {
    bg: t.backgroundsecondary,
    inputBg: t.backgroundprimary,
    text: t.primary,
    secondary: t.secondary,
    faint: t.secondarydark,
    selectedBg: t.button,
    border: t.welllight,
    accent: t.info,
    font: ns.ui.getStyles().fontFamily,
  };
}

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  let visible = false;

  const render = (): void => {
    // Skin read at each open so theme changes are picked up. getTheme is a
    // synchronous 0 GB call and the main loop idles on a PLAIN delay (never
    // ns.sleep), so calling ns from this handler can't hit the game's
    // no-concurrent-ns-calls rule.
    renderPanel(PALETTE_ID, visible ? h(Palette, { onDone: hide, skin: currentSkin(ns) }) : h("div", null));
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

  const doc = getDoc();
  // Cleanup FIRST: if anything below throws, atExit still sweeps.
  ns.atExit(() => {
    doc.removeEventListener("keydown", onKeyDown, true);
    unmountPanel(PALETTE_ID);
  });
  doc.addEventListener("keydown", onKeyDown, true);
  render();

  ns.print("palette ready — Ctrl+K / ⌘K to jump to any page.");
  while (true) {
    await uiDelay(1000); // all work happens in DOM event handlers
  }
}

/** The palette overlay. Refreshes the nav list every time it opens. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function Palette(props: { onDone: () => void; skin: Skin }): any {
  const react = getReact();
  const [query, setQuery] = react.useState("") as [string, (v: string) => void];
  const [sel, setSel] = react.useState(0) as [number, (v: number) => void];
  const s = props.skin;

  const q = query.toLowerCase();
  const matches = listAllPages().filter((p) => p.label.toLowerCase().includes(q));
  const selected = Math.min(sel, Math.max(0, matches.length - 1));

  const go = (entry: PageEntry): void => {
    props.onDone();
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
        zIndex: 1290, // above content/drawer (1200), below game dialogs (1300)
        background: "rgba(0,0,0,0.5)",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-start",
        paddingTop: "14vh",
        fontFamily: s.font,
      },
      onClick: props.onDone,
    },
    h(
      "div",
      {
        onClick: (e: Event) => e.stopPropagation(),
        style: {
          width: "420px",
          background: s.bg,
          border: `1px solid ${s.border}`,
          overflow: "hidden",
          boxShadow: "0 12px 40px rgba(0,0,0,0.6)",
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
          background: s.inputBg,
          color: s.text,
          border: "none",
          borderBottom: `1px solid ${s.border}`,
          outline: "none",
          padding: "12px 14px",
          fontSize: "14px",
          fontFamily: s.font,
        },
      }),
      h(
        "div",
        { style: { maxHeight: "320px", overflowY: "auto", padding: "6px" } },
        ...matches.map((m, i) =>
          h(
            "div",
            {
              key: `${m.label}·${m.section ?? ""}`,
              onClick: () => go(m),
              onMouseEnter: () => setSel(i),
              style: {
                display: "flex",
                justifyContent: "space-between",
                alignItems: "baseline",
                padding: "7px 10px",
                cursor: "pointer",
                background: i === selected ? s.selectedBg : "transparent",
                color: m.mounted ? s.text : s.secondary,
                fontSize: "12.5px",
              },
            },
            h("span", null, m.label),
            m.section
              ? h("span", { style: { color: s.faint, fontSize: "9.5px", letterSpacing: "0.1em" } }, m.section.toUpperCase())
              : null,
          ),
        ),
        matches.length === 0
          ? h("div", { style: { padding: "10px", color: s.secondary, fontSize: "12px" } }, "No matching page")
          : null,
      ),
      h(
        "div",
        {
          style: {
            padding: "6px 12px",
            borderTop: `1px solid ${s.border}`,
            color: s.faint,
            fontSize: "10px",
          },
        },
        "↑↓ select · ↵ go · esc close",
      ),
    ),
  );
}

import { getDoc } from "ui/lib/dom";

/**
 * Sidebar navigation driver — the ONE tier-2 module that drives the game's
 * hidden/visible nav DOM (used by ui/palette.js).
 *
 * Reality checks from the skeptic review (see the plan doc): nav items have
 * NO stable ids, classes or aria labels — the only handle is their visible
 * text. Items inside a collapsed accordion section are UNMOUNTED
 * (Collapse unmountOnExit), and the drawer re-renders every game cycle — so
 * nothing here caches DOM nodes; every call re-queries.
 *
 * Programmatic .click() works even on hidden elements: React 17 listens at
 * the root and the dispatched event bubbles from any node still in the DOM.
 */

/** Section headers that toggle accordion groups rather than navigate. */
export const SECTION_LABELS = new Set(["Hacking", "Character", "World", "Help"]);

/** DOM event used to bring a custom ui/pages/* overlay to the front. */
export const PAGE_SHOW_EVENT = "afaust-ui-page-show";
/** Container for custom pages' rail icons (see overlay.registerPage). */
export const RAIL_STRIP_ID = "afaust-ui-railstrip";

export interface CustomPage {
  label: string;
  /** In-game script that renders this page. */
  script: string;
  /** Panel/mount id (registerPage id) — PAGE_SHOW_EVENT detail. */
  panelId: string;
  /** Rail-strip icon glyph. */
  icon: string;
  /** Stock sidebar label this page replaces (clicks rerouted), if any. */
  replaces: string | null;
}

/**
 * The custom page registry: the palette's rail strip, sidebar rerouting, and
 * the pages themselves (panel ids/titles) all read from here.
 */
export const CUSTOM_PAGES: CustomPage[] = [
  { label: "Dashboard", script: "ui/pages/dashboard.js", panelId: "afaust-ui-page-dashboard", icon: "▦", replaces: null },
  {
    label: "Active Scripts",
    script: "ui/pages/active-scripts.js",
    panelId: "afaust-ui-page-active-scripts",
    icon: "≡",
    replaces: "Active Scripts",
  },
  { label: "Factions", script: "ui/pages/factions.js", panelId: "afaust-ui-page-factions", icon: "⚑", replaces: "Factions" },
];

/**
 * Every standard game page and the accordion section it lives under, so the
 * palette can offer pages whose section is currently collapsed (their DOM is
 * unmounted). Conditional pages (Gang, Corporation, …) are listed too — if
 * the player hasn't unlocked one, navigation simply reports failure. Pages a
 * fork adds beyond this list still appear via the live query when visible.
 */
export const PAGE_CATALOG: { label: string; section: string }[] = [
  { label: "Terminal", section: "Hacking" },
  { label: "Script Editor", section: "Hacking" },
  { label: "Active Scripts", section: "Hacking" },
  { label: "Create Program", section: "Hacking" },
  { label: "Stanek's Gift", section: "Hacking" },
  { label: "Stats", section: "Character" },
  { label: "Factions", section: "Character" },
  { label: "Augmentations", section: "Character" },
  { label: "Hacknet", section: "Character" },
  { label: "Sleeves", section: "Character" },
  { label: "Grafting", section: "Character" },
  { label: "City", section: "World" },
  { label: "Travel", section: "World" },
  { label: "Job", section: "World" },
  { label: "Stock Market", section: "World" },
  { label: "Bladeburner", section: "World" },
  { label: "Corporation", section: "World" },
  { label: "Gang", section: "World" },
  { label: "IPvGO Subnet", section: "World" },
  { label: "Milestones", section: "Help" },
  { label: "Documentation", section: "Help" },
  { label: "Achievements", section: "Help" },
  { label: "Options", section: "Help" },
];

export interface NavItem {
  label: string;
  /** True when this row toggles a section instead of navigating. */
  isSection: boolean;
}

export interface PageEntry {
  label: string;
  /** Section the page lives under, when known (catalog pages). */
  section: string | null;
  /** True when the page's nav item is mounted in the DOM right now. */
  mounted: boolean;
  /** Set for running custom ui/pages/* overlays — navigation dispatches PAGE_SHOW_EVENT. */
  customId?: string;
}

/** Live query of the drawer's list items (never cached). */
function queryItems(): { label: string; el: HTMLElement }[] {
  const drawer = getDoc().querySelector(".MuiDrawer-paper");
  if (!drawer) return [];
  const out: { label: string; el: HTMLElement }[] = [];
  for (const el of drawer.querySelectorAll<HTMLElement>(".MuiListItem-root")) {
    const label = (el.textContent ?? "").replace(/\d+$/, "").trim(); // strip badge digits
    if (label) out.push({ label, el });
  }
  return out;
}

/** Visible nav entries right now (collapsed sections' pages are absent). */
export function listNavItems(): NavItem[] {
  return queryItems().map((i) => ({ label: i.label, isSection: SECTION_LABELS.has(i.label) }));
}

/**
 * Every page the palette should offer: the full catalog PLUS anything extra
 * that's currently mounted (fork pages, etc.), deduped by label.
 */
export function listAllPages(): PageEntry[] {
  const mounted = new Set(queryItems().map((i) => i.label.toLowerCase()));
  const out: PageEntry[] = PAGE_CATALOG.map((p) => ({
    label: p.label,
    section: p.section,
    mounted: mounted.has(p.label.toLowerCase()),
  }));
  const known = new Set(PAGE_CATALOG.map((p) => p.label.toLowerCase()));
  for (const item of listNavItems()) {
    if (item.isSection || known.has(item.label.toLowerCase())) continue;
    out.push({ label: item.label, section: null, mounted: true });
  }
  // Custom pages that don't shadow a stock label (e.g. Dashboard) get their
  // own entries; shadowing ones route through their stock entry (the palette
  // maps those to the custom version).
  for (const cp of CUSTOM_PAGES) {
    if (cp.replaces === null) out.push({ label: cp.label, section: "UI", mounted: true, customId: cp.panelId });
  }
  return out;
}

/**
 * Click the nav item with this label (case-insensitive). Returns false when
 * it isn't in the DOM — wrong name, collapsed section, or a game update
 * changed the drawer; callers must treat false as "navigate manually".
 */
export function clickNav(label: string): boolean {
  const want = label.toLowerCase();
  const item = queryItems().find((i) => i.label.toLowerCase() === want);
  if (!item) return false;
  item.el.click();
  return true;
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Navigate to a page even if its accordion section is collapsed (collapsed
 * sections UNMOUNT their items). Strategy: click the page if mounted;
 * otherwise toggle its section header (headers are always mounted), wait for
 * the items to mount, click the page, then toggle the section back so the
 * player's sidebar state is preserved. The toggle-toggle is symmetric, so a
 * page that simply doesn't exist (locked mechanic) leaves the sidebar
 * exactly as found. Plain-promise async — safe to call from DOM handlers.
 */
export async function navigateTo(entry: PageEntry): Promise<boolean> {
  if (entry.customId) {
    getDoc().dispatchEvent(new CustomEvent(PAGE_SHOW_EVENT, { detail: entry.customId }));
    return true;
  }
  if (clickNav(entry.label)) return true;
  if (!entry.section || !clickNav(entry.section)) return false;
  await delay(150); // let the Collapse mount its children
  const ok = clickNav(entry.label);
  await delay(50);
  clickNav(entry.section); // restore the section's previous collapsed/expanded state
  return ok;
}

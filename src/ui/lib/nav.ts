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
const SECTION_LABELS = new Set(["Hacking", "Character", "World", "Help"]);

export interface NavItem {
  label: string;
  /** True when this row toggles a section instead of navigating. */
  isSection: boolean;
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

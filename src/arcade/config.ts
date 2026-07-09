/**
 * Arcade distribution config.
 *
 * Everything runs from the in-game home filesystem after install — the CDN is
 * touched ONLY by install.js, once, to fetch the collection. Set BASE_URL to
 * wherever you host the collection (the Sphyxis pattern is a raw GitHub URL,
 * but any CORS-open static host works):
 *
 *   <BASE_URL>/collection.json   — the single bundle install.js unpacks
 *                                  (glue scripts + vendor JS + base64 stories)
 *
 * scripts/pack-arcade.mjs assembles collection.json into dist/arcade/.
 * Edit BASE_URL before packaging, or override once at install:
 *   run arcade/install.js --base https://your.cdn/arcade
 */
export const BASE_URL = "https://raw.githubusercontent.com/CHANGE-ME/bitburner-arcade/main/arcade";

/** In-game paths (on home) that install.js unpacks the assets to. */
export const VENDOR_GLKAPI = "arcade/vendor/glkapi.js";
export const VENDOR_ZVM = "arcade/vendor/zvm.js";

export interface ArcadeGame {
  key: "zork1" | "zork2" | "zork3";
  title: string;
  /** In-game path of the base64-encoded story file (unpacked by install.js). */
  story: string;
}

export const GAMES: ArcadeGame[] = [
  { key: "zork1", title: "Zork I: The Great Underground Empire", story: "arcade/games/zork1.z3.b64" },
  { key: "zork2", title: "Zork II: The Wizard of Frobozz", story: "arcade/games/zork2.z3.b64" },
  { key: "zork3", title: "Zork III: The Dungeon Master", story: "arcade/games/zork3.z3.b64" },
];

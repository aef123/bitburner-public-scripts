import { STORY_B64 as ZORK1 } from "arcade/assets/zork1";
import { STORY_B64 as ZORK2 } from "arcade/assets/zork2";
import { STORY_B64 as ZORK3 } from "arcade/assets/zork3";

/**
 * The playable games and their bundled story data. Story files are base64
 * string constants (generated into src/arcade/assets by
 * scripts/gen-arcade-assets.mjs), imported here so tsc pulls them into the
 * build graph — everything ships to out/ and syncs like any other script, no
 * download step. Decoded to bytes at launch by arcade.js.
 */
export interface ArcadeGame {
  key: "zork1" | "zork2" | "zork3";
  title: string;
  /** Base64-encoded .z3 story file. */
  storyB64: string;
}

export const GAMES: ArcadeGame[] = [
  { key: "zork1", title: "Zork I: The Great Underground Empire", storyB64: ZORK1 },
  { key: "zork2", title: "Zork II: The Wizard of Frobozz", storyB64: ZORK2 },
  { key: "zork3", title: "Zork III: The Dungeon Master", storyB64: ZORK3 },
];

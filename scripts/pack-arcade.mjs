// Assemble the arcade CDN payload: one collection.json holding the compiled
// glue scripts (out/arcade), the Parchment vendor libraries, and the base64-
// encoded Zork story files — plus a copy of install.js to host alongside it.
//
// Usage (from repo root, after `tsc` has built out/arcade):
//   node scripts/pack-arcade.mjs [pathToGameSrcZork] [outDir]
//
// Defaults: game source c:/git/bitburner/src/Arcade/Zork, output dist/arcade.
// Upload the whole outDir to your CDN so these URLs resolve:
//   <BASE_URL>/collection.json     <BASE_URL>/install.js
// Set BASE_URL in src/arcade/config.ts (and rebuild) before packaging so the
// bundled install.js knows where to fetch from — or pass --base at run time.

import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from "node:fs";
import { join, relative } from "node:path";

const ZORK_SRC = process.argv[2] ?? "c:/git/bitburner/src/Arcade/Zork";
const OUT_DIR = process.argv[3] ?? "dist/arcade";
const GLUE_DIR = "out/arcade";

if (!existsSync(GLUE_DIR)) {
  console.error(`Missing ${GLUE_DIR}. Run \`npx tsc -p tsconfig.json\` first.`);
  process.exit(1);
}
if (!existsSync(ZORK_SRC)) {
  console.error(`Missing game source ${ZORK_SRC}. Pass the path as arg 1.`);
  process.exit(1);
}

/** Recursively list .js files under dir, returned as repo-relative posix paths. */
function listJs(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJs(full));
    else if (entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

const collection = [];

// 1) Compiled glue scripts → in-game arcade/*.js (drop the "out/" prefix).
for (const file of listJs(GLUE_DIR)) {
  const inGame = relative("out", file).split("\\").join("/"); // arcade/....js
  collection.push({ filename: inGame, contents: readFileSync(file, "utf8") });
}

// 2) Vendor libraries → arcade/vendor/*.js (verbatim source text).
for (const name of ["glkapi.js", "zvm.js"]) {
  collection.push({
    filename: `arcade/vendor/${name}`,
    contents: readFileSync(join(ZORK_SRC, "vendor", name), "utf8"),
  });
}

// 3) Story files → arcade/games/*.z3.b64 (base64 of the binary).
for (const name of ["zork1.z3", "zork2.z3", "zork3.z3"]) {
  const bytes = readFileSync(join(ZORK_SRC, "games", name));
  collection.push({ filename: `arcade/games/${name}.b64`, contents: bytes.toString("base64") });
}

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, "collection.json"), JSON.stringify(collection));
// install.js hosted alongside for the initial `wget`.
writeFileSync(join(OUT_DIR, "install.js"), readFileSync(join(GLUE_DIR, "install.js"), "utf8"));

const bytes = readFileSync(join(OUT_DIR, "collection.json")).length;
console.log(`Wrote ${OUT_DIR}/collection.json (${collection.length} files, ${(bytes / 1024).toFixed(0)} KB)`);
console.log(`Wrote ${OUT_DIR}/install.js`);
console.log("Upload both to your CDN, then in-game:");
console.log("  wget <BASE_URL>/install.js arcade/install.js");
console.log("  run arcade/install.js");

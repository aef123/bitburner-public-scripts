// ---------------------------------------------------------------------------------------------
// copy-types.mjs — copy src/netscript.d.ts into dist/ after the build.
//
// WHY THIS EXISTS. `tsc` does not copy input `.d.ts` files to `outDir`; it only emits declarations
// it generated itself. `src/netscript.d.ts` is an INPUT — a byte-for-byte copy of the pinned
// Netscript definitions, produced by tools/gen-sdk.mjs — and `dist/generated.d.ts` imports its
// types with `import type { Player, Server, … } from "./netscript"`.
//
// So without this step the package builds cleanly, tests pass, dist/ looks fine, and every
// consumer gets `Cannot find module './netscript'` the moment they import the package. The failure
// is invisible from inside this repo, which is exactly the kind worth a dedicated script and a
// comment this long.
//
// Alternative considered and rejected: renaming the file to `netscript.ts` so tsc emits it. It is
// pure types (25 interfaces, 12 type aliases, no enums, no values), so that would work — at the
// cost of a pointless empty `netscript.js` in the published output and a file extension that lies
// about what the file is. A fifteen-line copy is the cheaper honesty.
//
//   node scripts/copy-types.mjs        (run automatically by `npm run build`)
// ---------------------------------------------------------------------------------------------

import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SOURCE = path.join(ROOT, "src", "netscript.d.ts");
const TARGET = path.join(ROOT, "dist", "netscript.d.ts");

if (!existsSync(SOURCE)) {
  console.error(`copy-types: ${path.relative(ROOT, SOURCE)} is missing. Run: node ../tools/gen-sdk.mjs`);
  process.exit(1);
}

mkdirSync(path.dirname(TARGET), { recursive: true });
copyFileSync(SOURCE, TARGET);
console.log(`copy-types: ${path.relative(ROOT, SOURCE)} -> ${path.relative(ROOT, TARGET)}`);

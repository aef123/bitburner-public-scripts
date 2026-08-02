// ---------------------------------------------------------------------------------------------
// fix-esm-extensions.mjs — append `.js` to relative import specifiers in dist/.
//
// WHY THIS EXISTS. This package is `"type": "module"`, but it compiles with
// `"moduleResolution": "Bundler"` (tsconfig.json), which permits extensionless relative
// specifiers and emits them verbatim. Node's ESM resolver does not do extension search. The
// result is a package that builds cleanly, passes its whole test suite, produces a dist/ that
// looks correct — and throws ERR_MODULE_NOT_FOUND on the first `import` from real Node:
//
//     Cannot find module '…/sdk/dist/listen' imported from '…/sdk/dist/index.js'
//
// The `.d.ts` files have the same specifiers, so a consumer on `moduleResolution: NodeNext` also
// silently loses every type — `Game`, `BitWireRemoteError` and friends degrade to `any`, and the
// only symptom is a pile of implicit-any errors in the consumer's own code, pointing at the
// consumer's own lines. That is a genuinely nasty failure to diagnose from the outside.
//
// Why it went unnoticed upstream: the test suite runs under Vitest, which resolves like a bundler,
// and the one consumer example is typechecked but never executed. Nothing in that loop ever asks
// Node to load dist/.
//
// The alternative fix is `"moduleResolution": "NodeNext"` plus a `.js` suffix on every relative
// import across src/. That is the more correct fix and it is not the one taken here: this repo
// keeps sdk/src/ byte-identical to its upstream so re-syncing stays a diff rather than a merge.
// Rewriting the emitted output achieves the same thing without touching a single source file.
//
//   node scripts/fix-esm-extensions.mjs        (run automatically by `npm run build`)
// ---------------------------------------------------------------------------------------------

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(HERE, "..", "dist");

/**
 * Relative specifiers in `import`/`export … from "…"` and dynamic `import("…")`.
 * Bare specifiers (`ws`, `node:crypto`) are left alone — Node resolves those through the usual
 * package lookup and appending `.js` would break them.
 */
const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*)(["'])(\.\.?\/[^"']*)\2/g;

/** Already-explicit extensions. `.d.ts` files must point at `.js`, not `.d.ts`. */
const HAS_EXTENSION = /\.(js|mjs|cjs|json|node)$/;

let filesChanged = 0;
let specifiersRewritten = 0;

for (const entry of readdirSync(DIST, { withFileTypes: true })) {
  if (!entry.isFile()) continue;
  if (!/\.(js|d\.ts)$/.test(entry.name)) continue;

  const file = path.join(DIST, entry.name);
  const before = readFileSync(file, "utf8");
  let count = 0;

  const after = before.replace(SPECIFIER, (match, lead, quote, spec) => {
    if (HAS_EXTENSION.test(spec)) return match;
    count += 1;
    return `${lead}${quote}${spec}.js${quote}`;
  });

  if (count > 0) {
    writeFileSync(file, after);
    filesChanged += 1;
    specifiersRewritten += count;
  }
}

console.log(
  `fix-esm-extensions: rewrote ${specifiersRewritten} specifier(s) across ${filesChanged} file(s) in dist/`,
);

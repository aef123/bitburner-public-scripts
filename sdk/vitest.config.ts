/**
 * vitest.config.ts — the SDK's own test harness.
 *
 * Separate from the repo-root vitest config on purpose. `sdk/` is a standalone npm package with
 * its own dependencies and its own module resolution (design §9.1); the root config exists to give
 * the in-game modules under `src/` a `shared → src/shared` alias, which means nothing here.
 *
 * Every test in this directory runs against a FAKE socket. There is no game, no WebSocket, and no
 * `ws` dependency involved in any of them — that is the point of the transport seam in
 * `src/session.ts`, and it is why the client runtime is the one part of BitWire that is fully
 * testable off-game.
 *
 *   npm test --prefix sdk
 *   npx vitest --root sdk
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});

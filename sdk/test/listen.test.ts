/**
 * listen.test.ts — the SDK is a LISTENING SOCKET, and that changes the threat model.
 *
 * Design §7.2 says the "random webpage drives your save over ws://localhost" threat "doesn't apply
 * here" because the in-game script dials out. That is true of the game. It is false of this
 * package: `BitWire.listen()` binds a port, and WebSocket connections from page JS are not
 * subject to the same-origin policy, so any site the user visits can open one. Nothing checked
 * `Origin`, so the first inbound connection won: it was handed an HMAC proof over a nonce IT
 * chose, it satisfied `waitForGame()`, and it then held the single game slot against the real
 * game's reconnects with a 1013.
 *
 * These tests pin both halves of the fix: the origin allow-list (predicate and wiring) and the
 * one-shot `session.ready`. Only the two wiring tests bind a port; the rest need no socket.
 */

import { describe, expect, it } from "vitest";

import { DEFAULT_ALLOWED_ORIGINS, isOriginAllowed, BitWire } from "../src/listen";
import { EXPECTED_PROOF, makeSession, NONCE, settle, TOKEN } from "./_fake";

describe("origin allow-list", () => {
  it("refuses a drive-by page", () => {
    // The exact scenario: the user visits evil.com while no game is connected and its JS runs
    // `new WebSocket("ws://127.0.0.1:12526")`. Browsers always attach Origin; we finally read it.
    expect(isOriginAllowed("https://evil.com", DEFAULT_ALLOWED_ORIGINS)).toBe(false);
    expect(isOriginAllowed("http://localhost:3000", DEFAULT_ALLOWED_ORIGINS)).toBe(false);
    expect(isOriginAllowed("https://bitburner-official.github.io.evil.com", DEFAULT_ALLOWED_ORIGINS)).toBe(false);
  });

  it("admits the builds a real game actually dials from", () => {
    expect(isOriginAllowed("file://", DEFAULT_ALLOWED_ORIGINS)).toBe(true);
    expect(isOriginAllowed("null", DEFAULT_ALLOWED_ORIGINS)).toBe(true);
    expect(isOriginAllowed("https://bitburner-official.github.io", DEFAULT_ALLOWED_ORIGINS)).toBe(true);
  });

  it("admits a peer with no Origin header at all, and only that", () => {
    // `tools/dev-peer`, a test harness or a future relay are not browsers and send no Origin. An
    // EMPTY Origin is a different thing and is not folded into the absent case.
    expect(isOriginAllowed(undefined, DEFAULT_ALLOWED_ORIGINS)).toBe(true);
    expect(isOriginAllowed("", DEFAULT_ALLOWED_ORIGINS)).toBe(false);
  });

  it("honours an explicit allow-list instead of the default", () => {
    expect(isOriginAllowed("https://my-dash.local", ["https://my-dash.local"])).toBe(true);
    expect(isOriginAllowed("file://", ["https://my-dash.local"])).toBe(false);
  });
});

describe("the allow-list is actually wired into the server", () => {
  // The predicate above being right is worthless if `start()` forgets to pass it. This is the only
  // test in the package that binds a real port and needs `ws` — everything else drives the session
  // over the fake transport. It skips rather than fails if `ws` is absent, matching the package's
  // rule that `ws` is optional to typecheck and test.
  const load = async (): Promise<{ WebSocket: new (url: string, opts?: unknown) => WsLike } | null> => {
    try {
      return (await import("ws")) as unknown as { WebSocket: new (url: string, opts?: unknown) => WsLike };
    } catch {
      return null;
    }
  };

  interface WsLike {
    on(event: string, listener: (...args: unknown[]) => void): void;
    close(): void;
  }

  it("rejects a drive-by Origin at the HTTP upgrade, before any proof is computed", async () => {
    const ws = await load();
    if (!ws) return;

    const tw = await BitWire.listen({ port: 0, host: "127.0.0.1", token: TOKEN });
    const port = tw.port;
    expect(typeof port).toBe("number");

    const outcome = await new Promise<string>((resolve) => {
      const sock = new ws.WebSocket(`ws://127.0.0.1:${port}`, { origin: "https://evil.com" });
      sock.on("open", () => {
        sock.close();
        resolve("open");
      });
      sock.on("error", () => resolve("refused"));
    });

    await tw.close();
    // Refused at the upgrade: `verifyClient` answers before a socket exists, so `accept()` never
    // ran, no HMAC was computed over the page's chosen nonce, and the game slot was never taken.
    expect(outcome).toBe("refused");
  });

  it("admits a peer that sends no Origin at all", async () => {
    const ws = await load();
    if (!ws) return;

    const tw = await BitWire.listen({ port: 0, host: "127.0.0.1", token: TOKEN });
    const outcome = await new Promise<string>((resolve) => {
      const sock = new ws.WebSocket(`ws://127.0.0.1:${tw.port}`);
      sock.on("open", () => {
        sock.close();
        resolve("open");
      });
      sock.on("error", () => resolve("refused"));
    });

    await tw.close();
    expect(outcome).toBe("open");
  });
});

describe("session.ready is one-shot", () => {
  it("does not answer a second session.ready with a second proof", async () => {
    // Without the guard this side is a chosen-plaintext oracle: every `session.ready` gets
    // HMAC(token, whatever nonce the peer picked) shipped straight back to it.
    // `hmac: undefined` opts back into the REAL crypto.subtle signer, which is the whole point
    // here: the stub ignores the nonce, so it could not tell a first proof from a chosen one.
    const { game } = makeSession({ hmac: undefined });

    game.sendReady(); // nonce = NONCE
    await settle();

    game.sendReady({ nonce: "0".repeat(32) });
    game.sendReady({ nonce: "1".repeat(32) });
    await settle();

    const hellos = game.all("hello");
    expect(hellos).toHaveLength(1);
    // The one proof that exists is over the FIRST nonce. No proof over a peer's later chosen
    // nonce ever reached the wire, so there is nothing to grind against.
    expect((hellos[0].params?.auth as { proof: string }).proof).toBe(EXPECTED_PROOF);
    expect(NONCE).not.toBe("0".repeat(32));
  });
});

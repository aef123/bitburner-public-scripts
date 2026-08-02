/**
 * listen.ts — the WebSocket server half. The game dials US.
 *
 * This is the inversion people trip over. The in-game script is a WebSocket CLIENT dialing exactly
 * one peer, because browsers cannot listen on a port (design §1). So the SDK listens, and there is
 * no connect-and-retry loop on this side at all: when the game goes away, we wait for it to come
 * back. The backoff, the jitter and the attempt counter all live in `src/remoteApi/lib/wire.ts`,
 * on the game side, where the dialing happens.
 *
 * WHAT "RECONNECT" MEANS HERE. §9.3 lists "reconnect, backoff, and resubscribe on the peer side",
 * which reads as though the SDK dials. It cannot. The peer-side equivalent is: accept the next
 * connection, and REPLAY the subscriptions. That replay is a blind one — re-issuing `ns.every` with
 * an existing `sub` id replaces rather than duplicating, which is exactly the property §4.7 says
 * exists so a resync needs no read-modify-write against an enumeration verb we never shipped. If
 * `autoResubscribe` is on, every snapshot registered through `BitWire.subscribe` is replayed on
 * each new session.
 *
 * WHY `ws` IS LOADED WITH A DYNAMIC IMPORT. `sdk/` may take npm dependencies freely (§9.1) and `ws`
 * is a declared one — but the core client has no business needing it. Everything under `src/`
 * except this file is transport-agnostic and testable against a fake socket, and loading `ws`
 * lazily behind a structural interface is what keeps `npm run typecheck` green with the dependency
 * absent. There is no `import type { WebSocket } from "ws"` anywhere in this package.
 */

import { Game } from "./client";
import type { SnapshotSpec } from "./client";
import { BitWireSession, type SessionOptions, type SessionTransport } from "./session";

/** The shape of `ws`'s WebSocket that this file uses. Structural, so `ws` need not be installed. */
interface WsSocket {
  on(event: "message", listener: (data: unknown) => void): void;
  on(event: "close", listener: (code: number, reason: unknown) => void): void;
  on(event: "error", listener: (err: Error) => void): void;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

/** The shape of `ws`'s WebSocketServer that this file uses. */
interface WsServer {
  address(): { port: number } | string | null;
  on(event: "connection", listener: (socket: WsSocket) => void): void;
  on(event: "error", listener: (err: Error) => void): void;
  on(event: "listening", listener: () => void): void;
  close(cb?: (err?: Error) => void): void;
}

/** The subset of `ws`'s `verifyClient` info object this file reads. */
export interface HandshakeInfo {
  origin?: string;
}

/**
 * Origins a Bitburner client can legitimately dial from.
 *
 * WHY THIS EXISTS AT ALL. Design §7.2 says the "random webpage drives your save over ws://
 * localhost" threat "doesn't apply here" because the script dials out and there is no listening
 * socket in the game. That is true of the GAME. It is not true of this package, which is a
 * listening socket on loopback — and WebSocket connections are NOT subject to the same-origin
 * policy, so page JS on any site can open one. The server has to inspect `Origin` itself; nobody
 * does it for us. Before this list existed, the first inbound connection won unconditionally.
 *
 * `file://` is the Electron build (`electron/gameWindow.js` uses `window.loadFile`). The github.io
 * entries are the hosted build. A connection with NO `Origin` header at all is allowed: that is a
 * non-browser client — `tools/dev-peer`, a test harness, a future relay — and those cannot be a
 * drive-by page by construction.
 */
export const DEFAULT_ALLOWED_ORIGINS: readonly string[] = Object.freeze([
  "file://",
  "null",
  "https://bitburner-official.github.io",
  "https://danielyxie.github.io",
]);

/**
 * Would this handshake be accepted?
 *
 * Exported because it is the whole of the check and deserves to be tested without binding a port.
 *
 * READ THIS BEFORE TRUSTING IT. An origin allow-list is a MITIGATION, not authentication. It stops
 * `https://evil.com` cold, which is the realistic drive-by. It does not stop a sandboxed iframe,
 * which sends `Origin: null` — and `null` has to be on the list because that is also what some
 * browsers send for a `file://` page, and dropping the Electron build to close a narrower hole
 * would be a bad trade. The load-bearing fix is a reverse proof (the game demonstrating it holds
 * the token against a nonce WE choose), and that cannot be done from this package alone: it is a
 * protocol change requiring the in-game dispatcher to answer it. Recorded in design §7.3.
 */
export function isOriginAllowed(origin: string | undefined, allowed: readonly string[]): boolean {
  // No Origin header: not a browser. Note that `ws` reports an absent header as `undefined`, and a
  // literal `Origin: null` header as the STRING "null" — those are different peers and the empty
  // string is neither, so it is refused rather than folded into the absent case.
  if (origin === undefined) return true;
  return allowed.includes(origin);
}

export interface ListenOptions extends SessionOptions {
  /**
   * Port to listen on. Default 12526 — deliberately NOT 12525, which `filesync.json` uses. Sharing
   * the port makes the two fight over the same connection.
   */
  port?: number;
  /** Interface to bind. Default "127.0.0.1": do not expose the game's entire ns API to the LAN. */
  host?: string;
  /**
   * Replay registered snapshots onto every new session. Default true. See the header for why this
   * is what "resubscribe" means when the other side is the one dialing.
   */
  autoResubscribe?: boolean;
  /**
   * Browser origins allowed to complete a WebSocket handshake. Defaults to
   * `DEFAULT_ALLOWED_ORIGINS`. A connection with no `Origin` header is always allowed — see
   * `isOriginAllowed`, and read its caveat before treating this as authentication.
   */
  allowedOrigins?: readonly string[];
}

interface Registration {
  intervalMs: number;
  spec: SnapshotSpec;
  options: { dedupe?: boolean; sub?: string };
}

/**
 * A listening BitWire endpoint.
 *
 * One game at a time. The design is explicit that this is not a relay (§1): the script dials
 * exactly one peer, and multiplexing several consumers over one game is a separate project. A
 * second connection while one is live is closed with 1013.
 */
export class BitWire {
  private server: WsServer | null = null;
  private current: Game | null = null;
  private readonly waiters: Array<{ resolve: (g: Game) => void; reject: (e: unknown) => void }> = [];
  private readonly registrations = new Map<string, Registration>();
  private readonly sessionListeners: Array<(game: Game) => void> = [];
  private stopped = false;
  private boundPort = 0;

  private constructor(private readonly options: ListenOptions) {}

  /**
   * The port actually bound. Equal to `options.port` unless you passed 0, which asks the OS for an
   * ephemeral one — the only way to bind without guessing, and what the tests use.
   */
  get port(): number {
    return this.boundPort;
  }

  /** Start listening. Resolves once the socket is bound — not once a game connects. */
  static async listen(options: ListenOptions): Promise<BitWire> {
    const tw = new BitWire(options);
    await tw.start();
    return tw;
  }

  private async start(): Promise<void> {
    const mod = await loadWs();
    const port = this.options.port ?? 12526;
    const host = this.options.host ?? "127.0.0.1";
    const allowed = this.options.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS;
    // `verifyClient` runs BEFORE the upgrade completes, so a refused page never reaches `accept()`
    // and never gets an HMAC proof computed for a nonce it chose. Rejecting here rather than in
    // `accept()` also means it cannot occupy the single game slot even momentarily.
    const server = new mod.WebSocketServer({
      port,
      host,
      verifyClient: (info: HandshakeInfo) => isOriginAllowed(info.origin, allowed),
    }) as unknown as WsServer;
    this.server = server;

    await new Promise<void>((resolve, reject) => {
      server.on("listening", resolve);
      server.on("error", reject);
    });

    const addr = server.address();
    this.boundPort = typeof addr === "object" && addr !== null ? addr.port : port;

    server.on("connection", (socket) => this.accept(socket));
  }

  private accept(socket: WsSocket): void {
    if (this.stopped) {
      socket.close(1001, "shutting down");
      return;
    }
    if (this.current?.session.isOpen) {
      // Not a relay. One game, one peer.
      socket.close(1013, "another game is already connected");
      return;
    }

    const transport: SessionTransport = {
      send: (frame) => socket.send(frame),
      close: (code, reason) => socket.close(code, reason),
    };
    const session = new BitWireSession(transport, this.options);

    socket.on("message", (data) => session.receive(typeof data === "string" ? data : String(data)));
    socket.on("close", (code, reason) => session.handleClose(code, String(reason ?? "")));
    socket.on("error", () => session.handleClose(1006, "socket error"));

    void session
      .ready()
      .then(async (info) => {
        const game = new Game(session, info);
        this.current = game;
        if (this.options.autoResubscribe !== false) await this.replay(game);
        for (const listener of this.sessionListeners) listener(game);
        const waiting = this.waiters.splice(0);
        for (const w of waiting) w.resolve(game);
      })
      .catch((e: unknown) => {
        // A failed handshake is not fatal to the listener: the game will re-dial. But a caller
        // already awaiting `waitForGame()` deserves to hear about it rather than hang.
        const waiting = this.waiters.splice(0);
        for (const w of waiting) w.reject(e);
      });

    session.on("close", () => {
      if (this.current?.session === session) this.current = null;
    });
  }

  private async replay(game: Game): Promise<void> {
    for (const [sub, reg] of this.registrations) {
      try {
        await game.every(reg.intervalMs, reg.spec, { ...reg.options, sub });
      } catch (e) {
        console.warn(`bitwire: could not replay subscription "${sub}":`, e);
      }
    }
  }

  /**
   * Register a snapshot that is (re)applied to every session, including the current one.
   *
   * This is the honest form of "resubscribe after reconnect": a subscription is connection-scoped
   * server side — the dispatcher does `subs.clear()` on every `onDown` (§5.6) — so it must be
   * replayed, and replaying is safe because re-issuing replaces.
   */
  async subscribe(sub: string, intervalMs: number, spec: SnapshotSpec, options: { dedupe?: boolean } = {}): Promise<void> {
    this.registrations.set(sub, { intervalMs, spec, options });
    if (this.current?.session.isOpen) await this.current.every(intervalMs, spec, { ...options, sub });
  }

  /** Stop replaying a registered snapshot. Does not cancel it on the live session. */
  unsubscribe(sub: string): void {
    this.registrations.delete(sub);
  }

  /** Called for every game that completes a handshake, including reconnections. */
  onGame(listener: (game: Game) => void): this {
    this.sessionListeners.push(listener);
    if (this.current) listener(this.current);
    return this;
  }

  /** Resolves with the connected game, immediately if one is already up. */
  waitForGame(): Promise<Game> {
    if (this.current?.session.isOpen) return Promise.resolve(this.current);
    return new Promise<Game>((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  /** The game currently connected, or null. */
  get game(): Game | null {
    return this.current?.session.isOpen ? this.current : null;
  }

  /** Stop listening and drop the current session. */
  async close(): Promise<void> {
    this.stopped = true;
    this.current?.close(1001, "peer shutting down");
    this.current = null;
    const server = this.server;
    this.server = null;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/**
 * Load `ws` at call time, with an error a human can act on. It is a declared dependency; the only
 * way to reach this branch is a package installed with `--no-optional`-style pruning or a bundler
 * that dropped it.
 */
async function loadWs(): Promise<{ WebSocketServer: new (opts: { port: number; host: string; verifyClient: (info: HandshakeInfo) => boolean }) => unknown }> {
  // The specifier is a variable on purpose. A literal `import("ws")` makes TypeScript resolve the
  // module's types at compile time, and `ws` ships none — so a package that typechecks with zero
  // type dependencies would suddenly need `@types/ws` just to describe a module this file only
  // ever touches through the structural interfaces above.
  const specifier = "ws";
  try {
    return (await import(specifier)) as {
      WebSocketServer: new (opts: { port: number; host: string; verifyClient: (info: HandshakeInfo) => boolean }) => unknown;
    };
  } catch (e) {
    throw new Error(
      "bitburner-bitwire-client needs the `ws` package to listen for the game's connection. " +
        `Install it with \`npm i ws\`. (${String(e)})`,
    );
  }
}

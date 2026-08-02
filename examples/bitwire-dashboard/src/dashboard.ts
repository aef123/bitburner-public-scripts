/**
 * dashboard.ts — the snapshot spec and the terminal renderer.
 *
 * The spec lives here rather than inline in `main.ts` so its type can be derived from the object
 * itself (`type Snapshot = typeof SNAPSHOT_SPEC`) instead of hand-written. Hand-writing the
 * lambda signatures would let the declared type and the actual calls drift apart silently, which
 * is exactly the failure the recording-proxy design exists to prevent.
 */
import type { Gap, RemoteNS, SnapshotOf } from "bitburner-bitwire-client";

/**
 * What the dashboard polls. Each lambda is run ONCE against a recording `ns` that captures the
 * single call it makes and sends nothing; the captured path is what the game replays on its timer.
 *
 * Every path here is cheap, synchronous, and non-blocking in the game. That is a hard requirement,
 * not a nicety — the dispatcher refuses blocking and unbounded paths inside `ns.every` outright,
 * with no `allowBlocking` escape. A timer firing `ns.weaken` every second is a channel-death
 * machine, so subscribing to one is rejected at subscribe time rather than at 3am.
 */
export const SNAPSHOT_SPEC = {
  player: (ns: RemoteNS) => ns.getPlayer(),
  home: (ns: RemoteNS) => ns.getServer("home"),
  procs: (ns: RemoteNS) => ns.ps("home"),
};

/** The spec's type, for typing the subscription in `main.ts`. */
export type Snapshot = typeof SNAPSHOT_SPEC;

/** The values one tick carries, keyed the same way the spec was. */
export type SnapshotValues = SnapshotOf<Snapshot>;

const MONEY_UNITS = ["", "k", "m", "b", "t", "q"] as const;

/** `$1.234m` — the game's own shorthand, so the numbers read the same as they do in Bitburner. */
export function formatMoney(value: number): string {
  if (!Number.isFinite(value)) return value > 0 ? "Infinity" : "-Infinity";
  const sign = value < 0 ? "-" : "";
  let n = Math.abs(value);
  let unit = 0;
  while (n >= 1000 && unit < MONEY_UNITS.length - 1) {
    n /= 1000;
    unit += 1;
  }
  return `${sign}$${n.toFixed(3)}${MONEY_UNITS[unit]}`;
}

/** `1.02TB` from a GB figure, which is the unit every ns RAM reading uses. */
export function formatGb(gb: number): string {
  if (!Number.isFinite(gb)) return "?";
  if (gb >= 1024 * 1024) return `${(gb / (1024 * 1024)).toFixed(2)}PB`;
  if (gb >= 1024) return `${(gb / 1024).toFixed(2)}TB`;
  return `${gb.toFixed(2)}GB`;
}

/** A fixed-width bar, so the repaint does not jitter as the fill changes. */
function bar(fraction: number, width = 24): string {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
  const filled = Math.round(clamped * width);
  return `[${"#".repeat(filled)}${"-".repeat(width - filled)}]`;
}

const CLEAR_SCREEN = "\x1b[2J\x1b[H";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

/**
 * Repaint the dashboard in place.
 *
 * Redraws the whole frame rather than tracking dirty regions. At one frame a second over a handful
 * of lines that is free, and it means a resized terminal fixes itself on the next tick.
 */
export function renderDashboard(values: SnapshotValues, intervalMs: number, gap: Gap | null): void {
  const { player, home, procs } = values;
  const used = home.ramUsed / (home.maxRam || 1);

  const lines: string[] = [
    `${BOLD}Bitburner — live over BitWire${RESET}   ${DIM}every ${intervalMs}ms${RESET}`,
    "",
    `  Money      ${formatMoney(player.money)}`,
    `  Hacking    ${player.skills.hacking}`,
    `  Home RAM   ${bar(used)} ${formatGb(home.ramUsed)} / ${formatGb(home.maxRam)}`,
    `  Processes  ${procs.length} on home`,
    "",
  ];

  // Busiest first — with a dozen batch workers running, the tail is noise.
  const busiest = [...procs].sort((a, b) => b.threads - a.threads).slice(0, 8);
  if (busiest.length > 0) {
    lines.push(`  ${DIM}PID     THREADS  SCRIPT${RESET}`);
    for (const p of busiest) {
      const pid = String(p.pid).padEnd(7);
      const threads = String(p.threads).padStart(7);
      lines.push(`  ${pid} ${threads}  ${p.filename}`);
    }
    if (procs.length > busiest.length) {
      lines.push(`  ${DIM}…and ${procs.length - busiest.length} more${RESET}`);
    }
    lines.push("");
  }

  // A gap is normal, not an error: `dedup` means nothing changed and the game saved you a frame.
  // `dropped` and `stalled` are the ones worth noticing — they mean the channel is under strain.
  if (gap && gap.total > 0) {
    lines.push(
      `  ${DIM}gap: ${gap.dedup} unchanged, ${gap.dropped} dropped, ${gap.stalled} stalled${RESET}`,
    );
  }
  lines.push(`  ${DIM}Ctrl-C to stop${RESET}`);

  process.stdout.write(CLEAR_SCREEN + lines.join("\n") + "\n");
}

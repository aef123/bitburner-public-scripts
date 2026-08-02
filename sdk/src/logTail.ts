/**
 * logTail.ts — turn successive whole `ns.getScriptLogs` snapshots into an append-only stream.
 *
 * WHY THE DIFFER IS OUT HERE AND NOT IN THE GAME. `ns.getScriptLogs` returns a snapshot of a RING
 * BUFFER the game truncates — `Settings.MaxLogCapacity` is 50 by default — and there is no event
 * hook, so log tailing is `ns.every` over a poll and nothing else. An in-game differ tracking a
 * line count would duplicate lines whenever the buffer wrapped and silently drop them on a burst.
 * So the game ships the WHOLE array every tick, deliberately, and the differ lives where it can see
 * enough to be right: here (design §4.7, §9.3).
 *
 * THE ALGORITHM is a longest-common-suffix match. The previous snapshot's suffix that equals the
 * new snapshot's prefix is the overlap; everything after it is new. That handles the three cases a
 * naive line count gets wrong:
 *
 *   - buffer wrapped, some overlap survives  -> the overlap is found, only genuinely new lines emit
 *   - buffer wrapped past everything we held -> NO overlap. Lines were lost and we cannot know how
 *                                               many. `gap` is reported rather than guessed at.
 *   - the same line printed repeatedly       -> matching the LONGEST overlap is what keeps a run of
 *                                               identical lines from being mistaken for a wrap
 *
 * WHAT IT CANNOT DO. It cannot recover lost lines. Nothing can: they are gone from the game's own
 * buffer before the poll runs. `gap: true` is the honest answer, and it is why this returns a flag
 * instead of pretending.
 */

/** What one snapshot added, relative to the one before it. */
export interface LogDelta {
  /** Lines that were not in the previous snapshot, in order. */
  added: string[];
  /**
   * True when no overlap could be found and the previous snapshot was non-empty — the ring buffer
   * wrapped past everything we held, so an unknown number of lines was lost. The lines in `added`
   * are still correct; what is unknown is what came before them.
   */
  gap: boolean;
  /** How many trailing lines of the previous snapshot matched the new one's head. */
  overlap: number;
}

/**
 * Stateful tail over one script's logs. Feed it whole `getScriptLogs` arrays; it yields the new
 * lines.
 *
 * One instance per `(pid, subscription)` pair. It holds only the last snapshot, so its memory is
 * bounded by `Settings.MaxLogCapacity` and not by uptime.
 */
export class LogTail {
  private previous: readonly string[] = [];

  /** The most recent snapshot, as received. Useful for rendering the full visible buffer. */
  get snapshot(): readonly string[] {
    return this.previous;
  }

  /** Drop all state, so the next snapshot is treated as a fresh start with no gap reported. */
  reset(): void {
    this.previous = [];
  }

  /** Feed one whole `getScriptLogs` array. */
  push(lines: readonly string[]): LogDelta {
    const previous = this.previous;
    this.previous = [...lines];

    // First snapshot: everything is new and there is nothing to have lost.
    if (previous.length === 0) return { added: [...lines], gap: false, overlap: 0 };
    if (lines.length === 0) return { added: [], gap: false, overlap: 0 };

    const overlap = longestSuffixPrefixMatch(previous, lines);
    if (overlap === 0) {
      // No shared window at all. Either the buffer wrapped past everything we held, or the script
      // restarted and its log was cleared. Indistinguishable from out here — report the gap.
      return { added: [...lines], gap: true, overlap: 0 };
    }
    return { added: lines.slice(overlap), gap: false, overlap };
  }
}

/**
 * The length of the longest suffix of `previous` that is also a prefix of `next`.
 *
 * Longest, not first: a script printing the same line repeatedly produces many short matches, and
 * taking a short one would re-emit lines that are already on screen. Bounded by the shorter array,
 * which is bounded by `Settings.MaxLogCapacity` (50 by default), so the quadratic worst case is
 * 2500 string comparisons per tick and not worth optimising.
 */
function longestSuffixPrefixMatch(previous: readonly string[], next: readonly string[]): number {
  const max = Math.min(previous.length, next.length);
  for (let len = max; len > 0; len--) {
    let equal = true;
    for (let i = 0; i < len; i++) {
      if (previous[previous.length - len + i] !== next[i]) {
        equal = false;
        break;
      }
    }
    if (equal) return len;
  }
  return 0;
}

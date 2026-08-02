/**
 * logTail.test.ts — the suffix-match differ over whole `getScriptLogs` snapshots.
 *
 * Log tailing is a POLL of a ring buffer the game truncates (`Settings.MaxLogCapacity`, 50 by
 * default), with no event hook available. The game deliberately ships the WHOLE array every tick
 * rather than a diff, because an in-game differ tracking a line count would duplicate lines on
 * truncation and silently drop them on a burst. The differ belongs where it can see enough to be
 * right, and that is out here (design §4.7, §9.3).
 *
 * The cases that matter are the ones a line count gets wrong: a wrap with partial overlap, a wrap
 * past everything held, and a script printing the same line over and over.
 */

import { describe, expect, it } from "vitest";
import { LogTail } from "../src/logTail";

describe("LogTail — the ordinary path", () => {
  it("treats the first snapshot as entirely new, with no gap", () => {
    const tail = new LogTail();
    expect(tail.push(["a", "b", "c"])).toEqual({ added: ["a", "b", "c"], gap: false, overlap: 0 });
  });

  it("emits only the appended lines", () => {
    const tail = new LogTail();
    tail.push(["a", "b", "c"]);
    expect(tail.push(["a", "b", "c", "d"])).toEqual({ added: ["d"], gap: false, overlap: 3 });
  });

  it("emits nothing when the buffer has not changed", () => {
    const tail = new LogTail();
    tail.push(["a", "b"]);
    expect(tail.push(["a", "b"])).toEqual({ added: [], gap: false, overlap: 2 });
  });

  it("exposes the current snapshot for rendering the full visible buffer", () => {
    const tail = new LogTail();
    tail.push(["a", "b"]);
    expect([...tail.snapshot]).toEqual(["a", "b"]);
  });
});

describe("LogTail — ring-buffer truncation", () => {
  it("finds the surviving overlap when the buffer wraps", () => {
    const tail = new LogTail();
    tail.push(["1", "2", "3", "4"]);
    // The game dropped "1" and "2" off the front and appended "5" and "6".
    expect(tail.push(["3", "4", "5", "6"])).toEqual({ added: ["5", "6"], gap: false, overlap: 2 });
  });

  it("reports a gap when the buffer wrapped past everything we held", () => {
    const tail = new LogTail();
    tail.push(["1", "2", "3"]);
    // A burst wrote more lines than the buffer holds between two polls. Those lines are gone from
    // the game's own buffer; nothing out here can recover them, and pretending otherwise is worse.
    const delta = tail.push(["50", "51", "52"]);
    expect(delta.gap).toBe(true);
    expect(delta.overlap).toBe(0);
    expect(delta.added).toEqual(["50", "51", "52"]);
  });

  it("reports a gap when the script restarted and its log was cleared", () => {
    // Indistinguishable from a wrap out here, and treated the same. Honest either way.
    const tail = new LogTail();
    tail.push(["old-1", "old-2"]);
    expect(tail.push(["fresh"]).gap).toBe(true);
  });

  it("does not report a gap for an emptied buffer, which is not a loss", () => {
    const tail = new LogTail();
    tail.push(["a", "b"]);
    expect(tail.push([])).toEqual({ added: [], gap: false, overlap: 0 });
  });
});

describe("LogTail — repeated lines", () => {
  it("takes the LONGEST overlap, so a run of identical lines is not re-emitted", () => {
    const tail = new LogTail();
    tail.push(["x", "x", "x", "x"]);
    // A short-match differ would find an overlap of 1 here and re-emit three lines already shown.
    expect(tail.push(["x", "x", "x", "x", "y"])).toEqual({ added: ["y"], gap: false, overlap: 4 });
  });

  it("handles a wrap within a run of identical lines", () => {
    const tail = new LogTail();
    tail.push(["x", "x", "x"]);
    expect(tail.push(["x", "x", "y"])).toEqual({ added: ["y"], gap: false, overlap: 2 });
  });

  it("handles the buffer shrinking", () => {
    const tail = new LogTail();
    tail.push(["a", "b", "c", "d"]);
    expect(tail.push(["c", "d"])).toEqual({ added: [], gap: false, overlap: 2 });
  });

  it("handles the whole buffer being replaced in one tick", () => {
    const tail = new LogTail();
    tail.push(["a", "b", "c"]);
    const delta = tail.push(["p", "q", "r"]);
    expect(delta.gap).toBe(true);
    expect(delta.added).toEqual(["p", "q", "r"]);
  });
});

describe("LogTail — reset", () => {
  it("starts fresh with no gap reported", () => {
    const tail = new LogTail();
    tail.push(["a"]);
    tail.reset();
    expect(tail.push(["z"])).toEqual({ added: ["z"], gap: false, overlap: 0 });
  });
});

describe("LogTail — an actual sequence", () => {
  it("produces an append-only stream across a wrap", () => {
    const tail = new LogTail();
    const seen: string[] = [];
    const gaps: number[] = [];

    const snapshots = [
      ["INFO batch 1", "INFO batch 2"],
      ["INFO batch 1", "INFO batch 2", "INFO batch 3"],
      ["INFO batch 2", "INFO batch 3", "INFO batch 4"],
      ["INFO batch 3", "INFO batch 4", "INFO batch 5"],
      ["INFO batch 40", "INFO batch 41"], // a burst blew straight past the window
    ];

    for (const s of snapshots) {
      const delta = tail.push(s);
      seen.push(...delta.added);
      if (delta.gap) gaps.push(seen.length);
    }

    expect(seen).toEqual([
      "INFO batch 1",
      "INFO batch 2",
      "INFO batch 3",
      "INFO batch 4",
      "INFO batch 5",
      "INFO batch 40",
      "INFO batch 41",
    ]);
    // Exactly one gap, reported at the point the loss happened. Lines 6..39 are unrecoverable.
    expect(gaps).toHaveLength(1);
  });
});

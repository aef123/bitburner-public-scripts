# Coding Contracts

Coding contracts are algorithmic puzzles that spawn as **`.cct` files** on servers around the
network. Each gives input data, expects a computed answer, and rewards you on success with money,
faction reputation, or company reputation. They're a steady passive income/rep source — and fully
scriptable, since the NS API exposes the type, the data, and an attempt function.

## How they work

- A contract is a file ending in **`.cct`** sitting on some server (yours or not — you do **not**
  need root to read or solve one).
- Each has a **type** (one of ~30 named algorithms), **input data**, and a small number of
  **attempts**. Submit a wrong answer and you lose an attempt; run out and the contract
  **self-destructs**. So only submit when you're confident.
- Solving grants a reward chosen when the contract spawned (money / faction rep / company rep).
- New contracts appear over time, so an automated solver should **rescan periodically**.

## Finding them

There's no "list all contracts" call — crawl the network (see
[servers-and-network.md](servers-and-network.md)) and on each host list `.cct` files:

```ts
for (const host of crawl(ns)) {
  for (const file of ns.ls(host, ".cct")) {
    // host/file is a contract
  }
}
```

`ns.ls(host, ".cct")` (0.2 GB) filters by substring, so it returns only contract files.

## NS API (`ns.codingcontract.*`)

| Function | RAM | Use |
| --- | --- | --- |
| `getContractType(file, host)` | 5 | The contract's type name (a `CodingContractName`) |
| `getData(file, host)` | 5 | The input data, typed per contract (number, array, `[k, number[]]`, `bigint`, …) |
| `attempt(answer, file, host)` | 10 | Submit; returns a **reward string** on success, **empty string** on failure |
| `getNumTriesRemaining(file, host)` | 2 | Attempts left before it self-destructs |
| `getDescription(file, host)` | 5 | Human-readable prompt |
| `getContractTypes()` | 0 | All type names |

`attempt`'s `answer` is `any`: pass the **native typed value** — a `number`, an array
(`number[]`, `number[][]`, `string[]`), or a `string`. For the one bigint contract (Square Root)
pass the value's decimal **string**. A non-empty return means solved.

> **Tries are precious.** A buggy solver burns attempts and can destroy the contract. Verify with
> a dry run before live submission, and only `attempt` types you actually have a solver for.

## The ~30 contract types

Names exactly as `getContractType` returns them (from `src/CodingContract/Enums.ts`):

Find Largest Prime Factor · Subarray with Maximum Sum · Total Ways to Sum · Total Ways to Sum II ·
Spiralize Matrix · Array Jumping Game · Array Jumping Game II · Merge Overlapping Intervals ·
Generate IP Addresses · Algorithmic Stock Trader I–IV · Minimum Path Sum in a Triangle · Unique
Paths in a Grid I · Unique Paths in a Grid II · Shortest Path in a Grid · Sanitize Parentheses in
Expression · Find All Valid Math Expressions · HammingCodes: Integer to Encoded Binary ·
HammingCodes: Encoded Binary to Integer · Proper 2-Coloring of a Graph · Compression I: RLE
Compression · Compression II: LZ Decompression · Compression III: LZ Compression · Encryption I:
Caesar Cipher · Encryption II: Vigenère Cipher · Square Root · Total Number of Primes · Largest
Rectangle in a Matrix.

Answer formats vary: most want a `number`, several want arrays (Spiralize/Merge/IP/Sanitize/Math
Expressions/2-Coloring/Largest Rectangle), the Hamming/Encryption/Compression/Shortest-Path ones
want `string`s, and Square Root wants a decimal string of a `bigint`.

## Pattern: auto-solver

`src/solve-contracts.ts` in this repo implements a solver for **every** type (ported
1:1 from the game's `getAnswer`/`solver` logic in `src/CodingContract/contracts/*` so the output
matches the grader exactly). It crawls the network, and for each `.cct`: looks up the type, gets
the data, computes the answer, and submits it — skipping any type it doesn't recognize rather than
wasting a try.

It **runs in a loop by default**, rescanning for new contracts each interval, so you start it once
and leave it running independently: `run solve-contracts.js`. Use `--once` for a single pass, or
`--dry` to print answers without submitting (verify first). Failed/unknown contracts are remembered
and not retried during a run, so the loop never re-burns attempts.

## Source of truth

- `src/CodingContract/contracts/*.ts` — every type's `desc`, `generate`, `getAnswer`, and
  `solver` (the exact accepted-answer logic).
- `src/CodingContract/Enums.ts` — the `CodingContractName` string values.
- `src/CodingContract/ContractTypes.ts` — answer parsing/validation helpers.
- `NetScriptDefinitions.d.ts` — the `ns.codingcontract` interface.
- In-game doc: `src/Documentation/doc/en/basic/codingcontracts.md`.

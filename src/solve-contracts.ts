import { NS } from "../NetScriptDefinitions";
import { listServers } from "shared/serverWalker";
import { ILogger, LogLevel } from "shared/logger";
import { OtlpClient, OtlpLogger } from "shared/otlpTelemetry";

/**
 * Auto-solver for coding contracts. Crawls the whole network, and for every
 * `.cct` file: reads its type and data, computes the answer, and submits it.
 * Unknown types are skipped (never attempted) so no tries are wasted.
 *
 * Every solver here is ported 1:1 from the game source
 * (c:\git\bitburner\src\CodingContract\contracts\*) so the output matches the
 * grader exactly. See docs/game-architecture/coding-contracts.md.
 *
 * Runs in a loop by default, rescanning the network for new contracts and
 * solving them, so it can run independently alongside your other scripts.
 *
 * Usage:
 *   run solve-contracts.js               loop forever, solving contracts as they appear
 *   run solve-contracts.js --once        single pass, then exit
 *   run solve-contracts.js --interval 30000   loop delay in ms (default 10000)
 *   run solve-contracts.js --dry         print answers, do NOT submit (verify first!)
 *   run solve-contracts.js --host n00    only scan one host
 *   run solve-contracts.js --quiet       don't print each SOLVED line
 *
 * A contract that fails or has no solver is remembered and not retried this run
 * (so the loop never re-burns attempts); re-run the script to retry those.
 * RAM ~24 GB (ns.codingcontract.attempt/getData/getContractType dominate).
 */

// ---------------------------------------------------------------------------
// Helpers ported from the game source
// ---------------------------------------------------------------------------

function hammingEncode(data: number): string {
  const enc: number[] = [0];
  const dataBits = data
    .toString(2)
    .split("")
    .reverse()
    .map((v) => parseInt(v));
  let k = dataBits.length;
  for (let i = 1; k > 0; i++) {
    if ((i & (i - 1)) != 0) enc[i] = dataBits[--k];
    else enc[i] = 0;
  }
  let parity = 0;
  for (let i = 0; i < enc.length; i++) if (enc[i]) parity ^= i;
  const parityArr = parity
    .toString(2)
    .split("")
    .reverse()
    .map((v) => parseInt(v));
  for (let i = 0; i < parityArr.length; i++) enc[2 ** i] = parityArr[i] ? 1 : 0;
  parity = 0;
  for (let i = 0; i < enc.length; i++) if (enc[i]) parity++;
  enc[0] = parity % 2 == 0 ? 0 : 1;
  return enc.join("");
}

function hammingDecode(data: string): number {
  let err = 0;
  const bits: number[] = [];
  const arr = data.split("");
  for (let i = 0; i < arr.length; ++i) {
    const bit = parseInt(arr[i]);
    bits[i] = bit;
    if (bit) err ^= +i;
  }
  if (err) bits[err] = bits[err] ? 0 : 1;
  let ans = "";
  for (let i = 1; i < bits.length; i++) if ((i & (i - 1)) != 0) ans += bits[i];
  return parseInt(ans, 2);
}

function lzDecode(compr: string): string {
  let plain = "";
  for (let i = 0; i < compr.length; ) {
    const literalLength = compr.charCodeAt(i) - 0x30;
    if (literalLength < 0 || literalLength > 9 || i + 1 + literalLength > compr.length) return "";
    plain += compr.substring(i + 1, i + 1 + literalLength);
    i += 1 + literalLength;
    if (i >= compr.length) break;
    const backrefLength = compr.charCodeAt(i) - 0x30;
    if (backrefLength < 0 || backrefLength > 9) return "";
    else if (backrefLength === 0) ++i;
    else {
      if (i + 1 >= compr.length) return "";
      const backrefOffset = compr.charCodeAt(i + 1) - 0x30;
      if ((backrefLength > 0 && (backrefOffset < 1 || backrefOffset > 9)) || backrefOffset > plain.length) return "";
      for (let j = 0; j < backrefLength; ++j) plain += plain[plain.length - backrefOffset];
      i += 2;
    }
  }
  return plain;
}

function lzEncode(plain: string): string {
  let curState: (string | null)[][] = Array.from(Array(10), () => Array<string | null>(10).fill(null));
  let newState: (string | null)[][] = Array.from(Array(10), () => Array<string | null>(10));
  function set(state: (string | null)[][], i: number, j: number, str: string): void {
    const cur = state[i][j];
    if (cur == null || str.length < cur.length) state[i][j] = str;
    else if (str.length === cur.length && Math.random() < 0.5) state[i][j] = str;
  }
  curState[0][1] = "";
  for (let i = 1; i < plain.length; ++i) {
    for (const row of newState) row.fill(null);
    const c = plain[i];
    for (let length = 1; length <= 9; ++length) {
      const str = curState[0][length];
      if (str == null) continue;
      if (length < 9) set(newState, 0, length + 1, str);
      else set(newState, 0, 1, str + "9" + plain.substring(i - 9, i) + "0");
      for (let offset = 1; offset <= Math.min(9, i); ++offset) {
        if (plain[i - offset] === c) set(newState, offset, 1, str + String(length) + plain.substring(i - length, i));
      }
    }
    for (let offset = 1; offset <= 9; ++offset) {
      for (let length = 1; length <= 9; ++length) {
        const str = curState[offset][length];
        if (str == null) continue;
        if (plain[i - offset] === c) {
          if (length < 9) set(newState, offset, length + 1, str);
          else set(newState, offset, 1, str + "9" + String(offset) + "0");
        }
        set(newState, 0, 1, str + String(length) + String(offset));
        for (let newOffset = 1; newOffset <= Math.min(9, i); ++newOffset) {
          if (plain[i - newOffset] === c) set(newState, newOffset, 1, str + String(length) + String(offset) + "0");
        }
      }
    }
    const tmp = newState;
    newState = curState;
    curState = tmp;
  }
  let result: string | null = null;
  for (let len = 1; len <= 9; ++len) {
    let str = curState[0][len];
    if (str == null) continue;
    str += String(len) + plain.substring(plain.length - len, plain.length);
    if (result == null || str.length < result.length) result = str;
    else if (str.length == result.length && Math.random() < 0.5) result = str;
  }
  for (let offset = 1; offset <= 9; ++offset) {
    for (let len = 1; len <= 9; ++len) {
      let str = curState[offset][len];
      if (str == null) continue;
      str += String(len) + "" + String(offset);
      if (result == null || str.length < result.length) result = str;
      else if (str.length == result.length && Math.random() < 0.5) result = str;
    }
  }
  return result ?? "";
}

function isqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

function roundSqrt(n: bigint): bigint {
  const r = isqrt(n);
  return n - r * r > r ? r + 1n : r;
}

function shortestGridPath(grid: number[][]): string {
  const h = grid.length;
  const w = grid[0].length;
  const dist: number[][] = Array.from({ length: h }, () => new Array<number>(w).fill(Infinity));
  const from: ([number, number, string] | null)[][] = Array.from({ length: h }, () => new Array(w).fill(null));
  const queue: [number, number][] = [[0, 0]];
  dist[0][0] = 0;
  const moves: [number, number, string][] = [
    [-1, 0, "U"],
    [1, 0, "D"],
    [0, -1, "L"],
    [0, 1, "R"],
  ];
  while (queue.length > 0) {
    const [y, x] = queue.shift() as [number, number];
    for (const [dy, dx, dir] of moves) {
      const ny = y + dy;
      const nx = x + dx;
      if (ny < 0 || ny >= h || nx < 0 || nx >= w) continue;
      if (grid[ny][nx] !== 0) continue;
      if (dist[ny][nx] !== Infinity) continue;
      dist[ny][nx] = dist[y][x] + 1;
      from[ny][nx] = [y, x, dir];
      queue.push([ny, nx]);
    }
  }
  if (!Number.isFinite(dist[h - 1][w - 1])) return "";
  const path: string[] = [];
  let cur: [number, number] = [h - 1, w - 1];
  while (!(cur[0] === 0 && cur[1] === 0)) {
    const f = from[cur[0]][cur[1]];
    if (f === null) return "";
    path.push(f[2]);
    cur = [f[0], f[1]];
  }
  return path.reverse().join("");
}

function twoColoring(data: [number, [number, number][]]): number[] {
  const [n, edges] = data;
  const color = new Array<number>(n).fill(-1);
  const adj: number[][] = Array.from({ length: n }, () => []);
  for (const [a, b] of edges) {
    adj[a].push(b);
    adj[b].push(a);
  }
  for (let s = 0; s < n; s++) {
    if (color[s] !== -1) continue;
    color[s] = 0;
    const q = [s];
    while (q.length > 0) {
      const v = q.shift() as number;
      for (const u of adj[v]) {
        if (color[u] === -1) {
          color[u] = color[v] ^ 1;
          q.push(u);
        } else if (color[u] === color[v]) {
          return [];
        }
      }
    }
  }
  return color;
}

// ---------------------------------------------------------------------------
// Solver registry — keys are the exact CodingContractName values
// ---------------------------------------------------------------------------

const SOLVERS: Record<string, (data: any) => unknown> = {
  "Find Largest Prime Factor": (data: number) => {
    let fac = 2;
    let n = data;
    while (n > (fac - 1) * (fac - 1)) {
      while (n % fac === 0) n = Math.round(n / fac);
      ++fac;
    }
    return n === 1 ? fac - 1 : n;
  },

  "Subarray with Maximum Sum": (data: number[]) => {
    const nums = data.slice();
    for (let i = 1; i < nums.length; i++) nums[i] = Math.max(nums[i], nums[i] + nums[i - 1]);
    return Math.max(...nums);
  },

  "Total Ways to Sum": (data: number) => {
    const ways = [1];
    ways.length = data + 1;
    ways.fill(0, 1);
    for (let i = 1; i < data; ++i) for (let j = i; j <= data; ++j) ways[j] += ways[j - i];
    return ways[data];
  },

  "Total Ways to Sum II": (data: [number, number[]]) => {
    const n = data[0];
    const s = data[1];
    const ways = [1];
    ways.length = n + 1;
    ways.fill(0, 1);
    for (let i = 0; i < s.length; i++) for (let j = s[i]; j <= n; j++) ways[j] += ways[j - s[i]];
    return ways[n];
  },

  "Spiralize Matrix": (data: number[][]) => {
    const spiral: number[] = [];
    const m = data.length;
    const n = data[0].length;
    let u = 0;
    let d = m - 1;
    let l = 0;
    let r = n - 1;
    let k = 0;
    let done = false;
    while (!done) {
      for (let col = l; col <= r; col++) spiral[k++] = data[u][col];
      if (++u > d) break;
      for (let row = u; row <= d; row++) spiral[k++] = data[row][r];
      if (--r < l) break;
      for (let col = r; col >= l; col--) spiral[k++] = data[d][col];
      if (--d < u) break;
      for (let row = d; row >= u; row--) spiral[k++] = data[row][l];
      if (++l > r) break;
    }
    return spiral;
  },

  "Array Jumping Game": (data: number[]) => {
    const n = data.length;
    let i = 0;
    for (let reach = 0; i < n && i <= reach; ++i) reach = Math.max(i + data[i], reach);
    return i === n ? 1 : 0;
  },

  "Array Jumping Game II": (data: number[]) => {
    const n = data.length;
    let reach = 0;
    let jumps = 0;
    let lastJump = -1;
    while (reach < n - 1) {
      let jumpedFrom = -1;
      for (let i = reach; i > lastJump; i--) {
        if (i + data[i] > reach) {
          reach = i + data[i];
          jumpedFrom = i;
        }
      }
      if (jumpedFrom === -1) {
        jumps = 0;
        break;
      }
      lastJump = jumpedFrom;
      jumps++;
    }
    return jumps;
  },

  "Merge Overlapping Intervals": (data: [number, number][]) => {
    const intervals = data.slice().sort((a, b) => a[0] - b[0]);
    const result: [number, number][] = [];
    let start = intervals[0][0];
    let end = intervals[0][1];
    for (const interval of intervals) {
      if (interval[0] <= end) end = Math.max(end, interval[1]);
      else {
        result.push([start, end]);
        start = interval[0];
        end = interval[1];
      }
    }
    result.push([start, end]);
    return result;
  },

  "Generate IP Addresses": (data: string) => {
    const ret: string[] = [];
    for (let a = 1; a <= 3; ++a)
      for (let b = 1; b <= 3; ++b)
        for (let c = 1; c <= 3; ++c)
          for (let d = 1; d <= 3; ++d) {
            if (a + b + c + d === data.length) {
              const A = parseInt(data.substring(0, a), 10);
              const B = parseInt(data.substring(a, a + b), 10);
              const C = parseInt(data.substring(a + b, a + b + c), 10);
              const D = parseInt(data.substring(a + b + c, a + b + c + d), 10);
              if (A <= 255 && B <= 255 && C <= 255 && D <= 255) {
                const ip = `${A}.${B}.${C}.${D}`;
                if (ip.length === data.length + 3) ret.push(ip);
              }
            }
          }
    return ret;
  },

  "Algorithmic Stock Trader I": (data: number[]) => {
    let maxCur = 0;
    let maxSoFar = 0;
    for (let i = 1; i < data.length; ++i) {
      maxCur = Math.max(0, (maxCur += data[i] - data[i - 1]));
      maxSoFar = Math.max(maxCur, maxSoFar);
    }
    return maxSoFar;
  },

  "Algorithmic Stock Trader II": (data: number[]) => {
    let profit = 0;
    for (let p = 1; p < data.length; ++p) profit += Math.max(data[p] - data[p - 1], 0);
    return profit;
  },

  "Algorithmic Stock Trader III": (data: number[]) => {
    let hold1 = Number.MIN_SAFE_INTEGER;
    let hold2 = Number.MIN_SAFE_INTEGER;
    let release1 = 0;
    let release2 = 0;
    for (const price of data) {
      release2 = Math.max(release2, hold2 + price);
      hold2 = Math.max(hold2, release1 - price);
      release1 = Math.max(release1, hold1 + price);
      hold1 = Math.max(hold1, price * -1);
    }
    return release2;
  },

  "Algorithmic Stock Trader IV": (data: [number, number[]]) => {
    const k = data[0];
    const prices = data[1];
    const len = prices.length;
    if (len < 2) return 0;
    if (k > len / 2) {
      let res = 0;
      for (let i = 1; i < len; ++i) res += Math.max(prices[i] - prices[i - 1], 0);
      return res;
    }
    const hold: number[] = new Array(k + 1).fill(Number.MIN_SAFE_INTEGER);
    const rele: number[] = new Array(k + 1).fill(0);
    for (let i = 0; i < len; ++i) {
      const cur = prices[i];
      for (let j = k; j > 0; --j) {
        rele[j] = Math.max(rele[j], hold[j] + cur);
        hold[j] = Math.max(hold[j], rele[j - 1] - cur);
      }
    }
    return rele[k];
  },

  "Minimum Path Sum in a Triangle": (data: number[][]) => {
    const n = data.length;
    const dp = data[n - 1].slice();
    for (let i = n - 2; i > -1; --i)
      for (let j = 0; j < data[i].length; ++j) dp[j] = Math.min(dp[j], dp[j + 1]) + data[i][j];
    return dp[0];
  },

  "Unique Paths in a Grid I": (data: number[]) => {
    const n = data[0];
    const m = data[1];
    const row: number[] = new Array(n).fill(1);
    for (let r = 1; r < m; r++) for (let i = 1; i < n; i++) row[i] += row[i - 1];
    return row[n - 1];
  },

  "Unique Paths in a Grid II": (data: number[][]) => {
    const grid = data.map((r) => r.slice());
    for (let i = 0; i < grid.length; i++) {
      for (let j = 0; j < grid[0].length; j++) {
        if (grid[i][j] == 1) grid[i][j] = 0;
        else if (i == 0 && j == 0) grid[0][0] = 1;
        else grid[i][j] = (i > 0 ? grid[i - 1][j] : 0) + (j > 0 ? grid[i][j - 1] : 0);
      }
    }
    return grid[grid.length - 1][grid[0].length - 1];
  },

  "Shortest Path in a Grid": (data: number[][]) => shortestGridPath(data),

  "Sanitize Parentheses in Expression": (data: string) => {
    let left = 0;
    let right = 0;
    const res: string[] = [];
    for (let i = 0; i < data.length; ++i) {
      if (data[i] === "(") ++left;
      else if (data[i] === ")") left > 0 ? --left : ++right;
    }
    function dfs(pair: number, index: number, l: number, r: number, s: string, sol: string): void {
      if (s.length === index) {
        if (l === 0 && r === 0 && pair === 0 && !res.includes(sol)) res.push(sol);
        return;
      }
      if (s[index] === "(") {
        if (l > 0) dfs(pair, index + 1, l - 1, r, s, sol);
        dfs(pair + 1, index + 1, l, r, s, sol + s[index]);
      } else if (s[index] === ")") {
        if (r > 0) dfs(pair, index + 1, l, r - 1, s, sol);
        if (pair > 0) dfs(pair - 1, index + 1, l, r, s, sol + s[index]);
      } else {
        dfs(pair, index + 1, l, r, s, sol + s[index]);
      }
    }
    dfs(0, 0, left, right, data, "");
    return res;
  },

  "Find All Valid Math Expressions": (data: [string, number]) => {
    const num = data[0];
    const target = data[1];
    const res: string[] = [];
    function helper(path: string, pos: number, evaluated: number, multed: number): void {
      if (pos === num.length) {
        if (target === evaluated) res.push(path);
        return;
      }
      for (let i = pos; i < num.length; ++i) {
        if (i != pos && num[pos] == "0") break;
        const cur = parseInt(num.substring(pos, i + 1));
        if (pos === 0) helper(path + cur, i + 1, cur, cur);
        else {
          helper(path + "+" + cur, i + 1, evaluated + cur, cur);
          helper(path + "-" + cur, i + 1, evaluated - cur, -cur);
          helper(path + "*" + cur, i + 1, evaluated - multed + multed * cur, multed * cur);
        }
      }
    }
    helper("", 0, 0, 0);
    return res;
  },

  "HammingCodes: Integer to Encoded Binary": (data: number) => hammingEncode(data),
  "HammingCodes: Encoded Binary to Integer": (data: string) => hammingDecode(data),

  "Proper 2-Coloring of a Graph": (data: [number, [number, number][]]) => twoColoring(data),

  "Compression I: RLE Compression": (data: string) => {
    if (data.length === 0) return "";
    let out = "";
    let count = 1;
    for (let i = 1; i < data.length; i++) {
      if (count < 9 && data[i] === data[i - 1]) {
        count++;
        continue;
      }
      out += count + data[i - 1];
      count = 1;
    }
    out += count + data[data.length - 1];
    return out;
  },

  "Compression II: LZ Decompression": (data: string) => lzDecode(data),
  "Compression III: LZ Compression": (data: string) => lzEncode(data),

  "Encryption I: Caesar Cipher": (data: [string, number]) =>
    [...data[0]].map((a) => (a === " " ? a : String.fromCharCode(((a.charCodeAt(0) - 65 - data[1] + 26) % 26) + 65))).join(""),

  "Encryption II: Vigenère Cipher": (data: [string, string]) =>
    [...data[0]]
      .map((a, i) =>
        a === " " ? a : String.fromCharCode(((a.charCodeAt(0) - 2 * 65 + data[1].charCodeAt(i % data[1].length)) % 26) + 65),
      )
      .join(""),

  "Square Root": (data: bigint) => roundSqrt(data).toString(),

  "Total Number of Primes": (data: [number, number]) => {
    function simpleSieve(max: number): number[] {
      const primes: number[] = [];
      const arr = new Array(max);
      for (let i = 2; i * i <= max; i++) {
        if (!arr[i]) for (let p = i * i; p <= max; p += i) arr[p] = 1;
      }
      for (let i = 2; i <= max; i++) if (!arr[i]) primes.push(i);
      return primes;
    }
    let low = data[0];
    const high = data[1];
    if (low < 2) low = 2;
    let count = 0;
    const arr = new Array(high - low + 1);
    const checks = simpleSieve(Math.ceil(Math.sqrt(high)));
    for (const i of checks) {
      const lim = Math.max(i, Math.ceil(low / i)) * i;
      for (let j = lim; j <= high; j += i) arr[j - low] = 1;
    }
    for (let a = 0; a <= high - low; a++) if (!arr[a]) ++count;
    return count;
  },

  "Largest Rectangle in a Matrix": (data: number[][]) => {
    const hist = Array.from({ length: data.length }, () => new Array<number>(data[0].length).fill(0));
    for (let i = 0; i < data[0].length; i++) {
      let count = 0;
      for (let j = 0; j < data.length; j++) {
        count = data[j][i] == 0 ? count + 1 : 0;
        hist[j][i] = count;
      }
    }
    let maxArea = 0;
    let res: [[number, number], [number, number]] = [
      [0, 0],
      [0, 0],
    ];
    for (let i = 0; i < hist.length; i++) {
      const row = hist[i];
      for (let j = 0; j < row.length; j++) {
        if (row[j] == 0) continue;
        let left = j;
        let right = j;
        while (row[left - 1] >= row[j]) left--;
        while (row[right + 1] >= row[j]) right++;
        if ((right - left + 1) * row[j] > maxArea) {
          maxArea = (right - left + 1) * row[j];
          res = [
            [i - row[j] + 1, left],
            [i, right],
          ];
        }
      }
    }
    return res;
  },
};

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------


interface Counts {
  found: number;
  solved: number;
  failed: number;
  skipped: number;
}

/**
 * One scan of `hosts`: solve every new `.cct`. `handled` remembers contracts
 * already failed/skipped this run so we don't retry them (and waste attempts).
 *
 * Tracing: passes with zero new contracts emit NO spans (a scan runs every 10s —
 * empty traces would be noise). The pass span is created lazily on the first
 * contract, with a child span per contract carrying host/file/type/result.
 */
function solvePass(ns: NS, hosts: string[], dry: boolean, quiet: boolean, handled: Set<string>, otel: OtlpClient): Counts {
  const c: Counts = { found: 0, solved: 0, failed: 0, skipped: 0 };
  let passSpan = "";
  const pass = (): string => (passSpan ||= otel.traces.startSpan("solve-contracts.pass", { attributes: { dry } }));

  for (const host of hosts) {
    for (const file of ns.ls(host, ".cct")) {
      const key = `${host}/${file}`;
      if (handled.has(key)) continue;
      c.found++;

      const type = ns.codingcontract.getContractType(file, host);
      const span = otel.traces.startSpan("contract", { parent: pass(), attributes: { host, file, type } });
      const solver = SOLVERS[type];
      if (!solver) {
        c.skipped++;
        handled.add(key);
        ns.tprint(`SKIP   ${key}: no solver for "${type}"`);
        otel.traces.endSpan(span, { attributes: { result: "skipped" } });
        continue;
      }

      let answer: unknown;
      try {
        answer = solver(ns.codingcontract.getData(file, host));
      } catch (err) {
        c.failed++;
        handled.add(key);
        ns.tprint(`ERROR  ${key} (${type}): ${String(err)}`);
        otel.traces.endSpan(span, { error: true, attributes: { result: "error", reason: String(err) } });
        continue;
      }

      if (dry) {
        handled.add(key);
        ns.tprint(`DRY    ${key} (${type}) -> ${Array.isArray(answer) ? JSON.stringify(answer) : String(answer)}`);
        otel.traces.endSpan(span, { attributes: { result: "dry" } });
        continue;
      }

      const reward = ns.codingcontract.attempt(answer, file, host);
      if (reward) {
        c.solved++;
        if (!quiet) ns.tprint(`SOLVED ${key} (${type}): ${reward}`);
        otel.traces.endSpan(span, { attributes: { result: "solved", reward } });
      } else {
        c.failed++;
        handled.add(key);
        ns.tprint(`FAILED ${key} (${type}) — tries left: ${ns.codingcontract.getNumTriesRemaining(file, host)}`);
        otel.traces.endSpan(span, { error: true, attributes: { result: "failed" } });
      }
    }
  }

  if (passSpan) {
    otel.traces.endSpan(passSpan, {
      attributes: { found: c.found, solved: c.solved, failed: c.failed, skipped: c.skipped },
    });
  }
  return c;
}

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");
  const flags = ns.flags([
    ["dry", false],
    ["host", ""],
    ["quiet", false],
    ["once", false],
    ["interval", 10000],
  ]);
  const dry = flags.dry as boolean;
  const onlyHost = flags.host as string;
  const quiet = flags.quiet as boolean;
  const once = flags.once as boolean;
  const interval = flags.interval as number;

  const otlp = new OtlpLogger(ns);
  const log: ILogger = otlp;
  const otel = otlp.client;

  const handled = new Set<string>();
  const summary = (c: Counts): string =>
    `Contracts: ${c.found} found, ${c.solved} solved, ${c.failed} failed, ${c.skipped} skipped${dry ? " (dry run)" : ""}`;

  if (once) {
    const c = solvePass(ns, onlyHost ? [onlyHost] : listServers(ns), dry, quiet, handled, otel);
    //ns.tprint(summary(c));
    log.log(summary(c),LogLevel.INFO);
    await otel.flush(); // ship the pass's spans/logs before the script exits
    return;
  }

  ns.tprint(`solve-contracts looping every ${interval}ms — watching for new contracts...`);
  log.log(`solve-contracts looping every ${interval}ms — watching for new contracts...`,LogLevel.INFO);
  while (true) {
    const c = solvePass(ns, onlyHost ? [onlyHost] : listServers(ns), dry, quiet, handled, otel);
    if (c.found > 0) ns.tprint(summary(c));
    await ns.sleep(interval);
  }
}

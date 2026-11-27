// A faster drop-in for makefun-diff 1.0.0.
//
// Same patch, same rule, less work: every line is interned to a small integer
// once, the common head and tail are trimmed, and the Myers search between
// them runs on those integers with one plain scan per diagonal and one compact
// snapshot per depth for the walk back. No object is built per search step and
// no string is compared inside the hot loop. The tie-break is make.fun's own:
// where a deletion and an insertion reach the same point, the deletion's path
// wins (jsdiff takes the insertion's). Everything else follows the header of
// the reference: lines split after every \n only, a last line without \n is a
// line too, hunks show 3 kept lines around each change run, runs at most 6
// kept lines apart share a hunk, and a line with no trailing newline is
// written with one and followed by a % line.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const CONTEXT = 3;

/** How many lines a text holds: its \n count, plus one unless it ends in \n. */
function countLines(text) {
  if (text.length === 0) return 0;
  let n = 0;
  let at = -1;
  while ((at = text.indexOf('\n', at + 1)) !== -1) n++;
  return text.endsWith('\n') ? n : n + 1;
}

/**
 * Cut a text after every \n (a \r stays part of its line), intern each line to
 * an integer id shared by both texts, and append the ids in order. byId holds
 * each distinct line once, at its id, for the patch writer.
 */
function tokenize(text, table, byId, ids) {
  let start = 0;
  for (;;) {
    const nl = text.indexOf('\n', start);
    const line = nl === -1 ? text.slice(start) : text.slice(start, nl + 1);
    if (nl === -1 && start >= text.length) return;
    let id = table.get(line);
    if (id === undefined) {
      id = byId.length;
      table.set(line, id);
      byId.push(line);
    }
    ids.push(id);
    if (nl === -1) return;
    start = nl + 1;
  }
}

/**
 * The runs of the edit script of the trimmed region A[a0 .. a0+N) into
 * B[b0 .. b0+M): [{ kind, count }] in order, kind 0 kept, 1 deleted, 2
 * inserted. Myers's greedy search, first path to both ends wins.
 */
function myersRuns(A, a0, N, B, b0, M) {
  // One snapshot per depth: snaps[d][j] is the old-lines count reached on
  // diagonal k = 2j - d after d edits (or -1 when that diagonal is empty).
  const snaps = [];
  let cur = new Int32Array(1);
  let x = 0;
  let y = 0;
  while (x < N && y < M && A[a0 + x] === B[b0 + y]) {
    x++;
    y++;
  }
  cur[0] = x;
  snaps.push(cur);
  if (x >= N && y >= M) return runsFromSnaps(snaps, 0, 0, N, M);

  let depth = -1;
  let kFinal = 0;
  let jFinal = 0;
  for (let d = 1; d <= N + M; d++) {
    const prev = snaps[d - 1];
    cur = new Int32Array(d + 1);
    let done = false;
    // carry is prev[j - 1], the deletion's diagonal, from the last step: the
    // insertion's diagonal of this step is the deletion's of the next.
    let carry = -1;
    for (let j = 0; j <= d; j++) {
      const k = 2 * j - d;
      const xd = carry;
      const xi = j < d ? prev[j] : -1;
      carry = xi;
      const canDel = xd !== -1 && xd < N;
      const canIns = xi !== -1 && xi - k <= M;
      if (!canDel && !canIns) {
        cur[j] = -1;
        continue;
      }
      // The candidate further into the old text, the deletion on a tie.
      const byDel = canDel ? xd + 1 : -2;
      const byIns = canIns ? xi : -2;
      let xx = byDel >= byIns ? byDel : byIns;
      let yy = xx - k;
      while (xx < N && yy < M && A[a0 + xx] === B[b0 + yy]) {
        xx++;
        yy++;
      }
      cur[j] = xx;
      if (xx >= N && yy >= M) {
        depth = d;
        kFinal = k;
        jFinal = j;
        done = true;
        break;
      }
    }
    snaps.push(cur);
    if (done) break;
  }
  if (depth < 0) throw new Error('makefun-diff: the search ended without reaching both ends');
  return runsFromSnaps(snaps, depth, jFinal, N, M);
}

/** Walk the snapshots back from (depth, jFinal) and rebuild the runs. */
function runsFromSnaps(snaps, depth, jFinal, N, M) {
  // Pairs (move, snake) recorded from the end back to the start; move 1 is a
  // deletion, 2 an insertion, 0 none (depth 0 is a snake only).
  const pairs = [];
  let j = jFinal;
  for (let d = depth; d >= 1; d--) {
    const cur = snaps[d];
    const prev = snaps[d - 1];
    const x = cur[j];
    const k = 2 * j - d;
    const xd = j > 0 ? prev[j - 1] : -1;
    const xi = j < d ? prev[j] : -1;
    const canDel = xd !== -1 && xd < N;
    const canIns = xi !== -1 && xi - k <= M;
    const byDel = canDel ? xd + 1 : -2;
    const byIns = canIns ? xi : -2;
    if (byDel >= byIns) {
      pairs.push(DELETE, x - byDel);
      j--;
    } else {
      pairs.push(INSERT, x - byIns);
    }
  }
  pairs.push(KEEP, snaps[0][0]);

  const runs = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  };
  for (let i = pairs.length - 2; i >= 0; i -= 2) {
    const move = pairs[i];
    const snake = pairs[i + 1];
    if (move !== KEEP) push(move, 1);
    push(KEEP, snake);
  }
  return runs;
}

/** One patch line: its op, the line, a newline, and % on a line of its own when it had none. */
function written(op, line) {
  return line.charCodeAt(line.length - 1) === 10 ? op + line : `${op}${line}\n%\n`;
}

/** The patch of the two tokenized texts, from their runs in order. */
function buildPatch(A, B, byId, runs, n, m) {
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r];
    if (run.kind === KEEP) {
      o += run.count;
      p += run.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (run.kind === DELETE) {
      c.dels += run.count;
      o += run.count;
      deleted += run.count;
    } else {
      c.ins += run.count;
      p += run.count;
      inserted += run.count;
    }
  }

  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = first.o - CONTEXT > 0 ? first.o - CONTEXT : 0;
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', byId[A[at]]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', byId[A[c.o + i]]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', byId[B[c.p + i]]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', byId[A[at]]));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input { old, new }. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;
  if (oldText === newText) {
    const n = countLines(oldText);
    return `makefun-diff/1 old=${n} new=${n} hunks=0 deleted=0 inserted=0\n`;
  }

  const table = new Map();
  const byId = [];
  const A = [];
  const B = [];
  tokenize(oldText, table, byId, A);
  tokenize(newText, table, byId, B);
  const n = A.length;
  const m = B.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;
  const n2 = n - prefix - suffix;
  const m2 = m - prefix - suffix;

  let runs;
  if (n2 === 0 && m2 === 0) {
    runs = [];
  } else if (n2 === 0) {
    runs = [{ kind: INSERT, count: m2 }];
  } else if (m2 === 0) {
    runs = [{ kind: DELETE, count: n2 }];
  } else {
    // No line at all in common: the script is every deletion, then every
    // insertion, with no kept line between them to tell apart.
    const seen = new Set();
    for (let i = prefix; i < prefix + m2; i++) seen.add(B[i]);
    let shared = false;
    for (let i = prefix; i < prefix + n2; i++) {
      if (seen.has(A[i])) {
        shared = true;
        break;
      }
    }
    runs = shared
      ? myersRuns(A, prefix, n2, B, prefix, m2)
      : [{ kind: DELETE, count: n2 }, { kind: INSERT, count: m2 }];
  }

  const all = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = all[all.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else all.push({ kind, count });
  };
  push(KEEP, prefix);
  for (const r of runs) push(r.kind, r.count);
  push(KEEP, suffix);
  return buildPatch(A, B, byId, all, n, m);
}

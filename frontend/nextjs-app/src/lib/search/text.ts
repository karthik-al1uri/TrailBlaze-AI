// Small text helpers for search: normalising, typo-tolerant comparison, trigram similarity.
// Pure functions, no dependencies, so they can be unit tested with `node --test`.

/** Lowercase, accents removed, anything that is not a letter or digit becomes one space. */
export function norm(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function tokens(s: string): string[] {
  const n = norm(s);
  return n ? n.split(" ") : [];
}

/**
 * Edit distance (insert, delete, replace, swap of two neighbours) between a and b,
 * or max + 1 as soon as it is certain to be larger than max.
 */
export function editDistance(a: string, b: string, max = 2): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const m = a.length;
  const n = b.length;
  let prev2: number[] = [];
  let prev: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur: number[] = [i];
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[n] > max ? max + 1 : prev[n];
}

function trigramSet(s: string): Set<string> {
  const p = `  ${s} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= p.length; i++) out.add(p.slice(i, i + 3));
  return out;
}

/** Dice coefficient of the trigrams of two (already normalised) strings, 0 to 1. */
export function trigramSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = trigramSet(a);
  const B = trigramSet(b);
  let shared = 0;
  for (const g of A) if (B.has(g)) shared++;
  return (2 * shared) / (A.size + B.size);
}

/** Typos allowed for a word of this length: none under 4 letters, one under 8, two beyond. */
export function allowedTypos(len: number): number {
  return len < 4 ? 0 : len < 8 ? 1 : 2;
}

/**
 * How well a query word matches a name word, 0 to 1: 1 for equal, 0.92 for a prefix of 3+ letters,
 * a little less for each typo, 0 when it is too far off.
 */
export function wordSimilarity(q: string, w: string): number {
  if (q === w) return 1;
  if (q.length >= 3 && w.startsWith(q)) return 0.92;
  const max = allowedTypos(Math.max(q.length, w.length));
  if (max === 0) return 0;
  const d = editDistance(q, w, max);
  if (d > max) return 0;
  return Math.max(0, 1 - (0.6 * d) / Math.max(q.length, w.length));
}

/**
 * Score of a query against a name, 0 to 1. Every query word is matched against its best name
 * word (typos allowed); words of the name the query does not mention cost a little, so
 * "mesa trail" scores 1 for "Mesa Trail" and about 0.96 for "Mesa Trail North".
 * 1 means the same words.
 */
export function nameScore(queryTokens: string[], nameTokens: string[]): number {
  if (queryTokens.length === 0 || nameTokens.length === 0) return 0;
  const used = new Set<number>();
  let sum = 0;
  for (const q of queryTokens) {
    let best = 0;
    let at = -1;
    nameTokens.forEach((w, i) => {
      if (used.has(i)) return;
      const s = wordSimilarity(q, w);
      if (s > best) {
        best = s;
        at = i;
      }
    });
    if (at >= 0 && best >= 0.7) {
      used.add(at);
      sum += best;
    }
  }
  const extra = nameTokens.length - used.size;
  const penalty = Math.min(0.12, 0.04 * Math.max(0, extra));
  return (sum / queryTokens.length) * (1 - penalty);
}

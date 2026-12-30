/** The most edits a misspelt word is from the one it stands for: a letter left out, added, changed or swapped. */
const NEAR_EDITS = 2;

/** How many edits `a` is from `b`, two letters swapped side by side counting as one. */
function editsBetween(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const changed = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + changed);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
      }
    }
  }
  return rows[a.length][b.length];
}

/**
 * The word of `words` a misspelt one most likely stands for: the one fewest
 * edits away, within two, and the only one that near; nothing otherwise, a
 * guess between two being no help. A flag of a command line and a key of a
 * file are both read by it.
 */
export function nearestWord(word: string, words: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestEdits = NEAR_EDITS + 1;
  let tied = false;
  for (const candidate of new Set(words)) {
    const edits = editsBetween(word, candidate);
    if (edits < bestEdits) {
      best = candidate;
      bestEdits = edits;
      tied = false;
    } else if (edits === bestEdits) {
      tied = true;
    }
  }
  return tied ? undefined : best;
}

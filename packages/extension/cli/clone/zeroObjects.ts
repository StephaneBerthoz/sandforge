/**
 * A clone's dry run said a line for each object of its graph it would write
 * nothing of — `[dry-run] Account: 0 record(s) would be inserted` as it read,
 * `Simulated Account: 0 would be inserted, 0 failed` as it simulated the
 * write —: a clone of one contact listed twelve of them twice, and the line
 * of the one record it would write was lost among them. They are held back
 * and said in one line per list, where the list ends; `--json` still lists
 * every object.
 *
 * In a module of its own so that the clone only calls it.
 */

/** The lines of an object a dry run writes nothing of, by the list each belongs to. */
const NOTHING: ReadonlyArray<{ list: string; line: RegExp }> = [
  { list: '[dry-run]', line: /^ {2}\[dry-run\] [\w.]+: 0 record\(s\) would be inserted$/ },
  { list: 'Simulated', line: /^ {2}Simulated [\w.]+: 0 would be inserted, 0 failed$/ },
];

/** What holds back a dry run's lines of nothing to write, and says them in one line per list. */
export interface ZeroObjectsFold {
  /** Whether `line` is held back: an object of nothing to write, on a dry run. */
  holds(line: string): boolean;
  /** The line of each list held back since the last call, its count reset. */
  flush(): string[];
}

/**
 * Fold the lines of the objects a dry run writes nothing of. A real run's
 * lines are never held back: what it wrote is what it says.
 */
export function zeroObjectsFold(dryRun: boolean): ZeroObjectsFold {
  const held = new Map<string, number>();
  return {
    holds(line) {
      if (!dryRun) return false;
      const of = NOTHING.find(({ line: pattern }) => pattern.test(line));
      if (of === undefined) return false;
      held.set(of.list, (held.get(of.list) ?? 0) + 1);
      return true;
    },
    flush() {
      const lines = [...held].map(
        ([list, count]) =>
          `  ${list} ${count} more object${count === 1 ? '' : 's'}: no record to write (--json names each)`,
      );
      held.clear();
      return lines;
    },
  };
}

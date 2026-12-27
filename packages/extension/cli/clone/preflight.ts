/**
 * The records the target already holds of the objects a clone writes, counted
 * and said before it reads a row.
 *
 * In a module of its own so that the clone only calls it.
 */
import type { Connection } from 'jsforce';

/** The objects counted at most, one request each. */
const OBJECTS_COUNTED = 30;

/** The objects a line is given, those with the most records first. */
const OBJECTS_SAID = 10;

/** Counts and says what `conn`'s org holds of the first objects of the graph; one that cannot be counted is passed over. */
export async function sayTargetRowCounts(
  conn: Pick<Connection, 'query'>,
  objectApiNames: readonly string[],
  say: (line: string) => void,
): Promise<void> {
  say('\npreflight (target row counts)…');
  const sample = objectApiNames.slice(0, OBJECTS_COUNTED);
  const counted: Array<{ name: string; existing: number }> = [];
  for (const name of sample) {
    try {
      const { totalSize } = await conn.query(`SELECT COUNT() FROM ${name}`);
      counted.push({ name, existing: totalSize });
    } catch {
      counted.push({ name, existing: -1 });
    }
  }
  const nonZero = counted.filter((object) => object.existing > 0);
  if (nonZero.length === 0) {
    say('  target is empty for all sampled objects.');
    return;
  }
  say(`  ${nonZero.length}/${counted.length} sampled objects have existing rows. Top 10:`);
  for (const object of nonZero.sort((a, b) => b.existing - a.existing).slice(0, OBJECTS_SAID)) {
    const flag = object.existing > 1000 ? '  ⚠' : '';
    say(`    ${object.name.padEnd(40)} ${String(object.existing).padStart(8)}${flag}`);
  }
  if (objectApiNames.length > sample.length) {
    say(
      `  (sampled first ${sample.length}/${objectApiNames.length} nodes; --skip-preflight to bypass)`,
    );
  }
}

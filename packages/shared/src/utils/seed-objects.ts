import type { SeedObjectConfig, SeedObjectResult } from '../types/seed.types.js';

/*
 * A template may give an object more than once: accounts of one kind, then of
 * another. Each entry is written with its own rules and count, and whatever
 * counts by object — a gate, a fit, a page, a result — counts its entries
 * together.
 */

/** The part of a template's entry its records are counted from. */
type CountedEntry = Pick<SeedObjectConfig, 'objectApiName' | 'recordCount'>;

/** An object of a template, with the records all of its entries ask for. */
export interface SeedObjectRecords {
  objectApiName: string;
  recordCount: number;
}

/** Each object of a template once, in the order first named, with the records its entries ask for together. */
export function seedObjectRecords(objects: readonly CountedEntry[]): SeedObjectRecords[] {
  const counts = new Map<string, number>();
  for (const { objectApiName, recordCount } of objects) {
    counts.set(objectApiName, (counts.get(objectApiName) ?? 0) + recordCount);
  }
  return [...counts].map(([objectApiName, recordCount]) => ({ objectApiName, recordCount }));
}

/**
 * What a seed stopped before its end still had to write, by object: the
 * records of each object it never reached, and what is left of the last it
 * did. An object it skipped has none left: it would be skipped again.
 *
 * @param objects - The template's entries.
 * @param results - The objects the seed reached, in the order it wrote them.
 */
export function seedLeftToWrite(
  objects: readonly CountedEntry[],
  results: ReadonlyArray<
    Pick<SeedObjectResult, 'objectApiName' | 'recordsCreated' | 'recordsFailed' | 'errors'> &
      Partial<Pick<SeedObjectResult, 'writtenByThePlatform'>>
  >,
): SeedObjectRecords[] {
  const reached = new Set(results.map(({ objectApiName }) => objectApiName));
  const last = results[results.length - 1];
  return seedObjectRecords(objects).flatMap(({ objectApiName, recordCount }) => {
    if (!reached.has(objectApiName)) return [{ objectApiName, recordCount }];
    if (last?.objectApiName !== objectApiName) return [];
    const done =
      last.recordsCreated + last.recordsFailed + (last.writtenByThePlatform?.records ?? 0);
    const skipped = done === 0 && last.errors.some((why) => why.startsWith('Skipped:'));
    return skipped || done >= recordCount
      ? []
      : [{ objectApiName, recordCount: recordCount - done }];
  });
}

/** A template's entries by the object they write, in the order given. */
export function seedEntriesByObject<T extends Pick<CountedEntry, 'objectApiName'>>(
  objects: readonly T[],
): Map<string, T[]> {
  const entries = new Map<string, T[]>();
  for (const object of objects) {
    const known = entries.get(object.objectApiName);
    if (known) known.push(object);
    else entries.set(object.objectApiName, [object]);
  }
  return entries;
}

/** The names of a template's objects, each once, in the order first named. */
export function seedObjectNames(
  objects: ReadonlyArray<Pick<CountedEntry, 'objectApiName'>>,
): string[] {
  return [...new Set(objects.map((object) => object.objectApiName))];
}

/**
 * `total` shared out in proportion to `weights`, in whole numbers that add up
 * to it: at least one to each while there are enough, to the first ones when
 * there are not. A total equal to the weights' own gives them back.
 */
export function seedSharesOf(total: number, weights: readonly number[]): number[] {
  const n = weights.length;
  if (total <= n) return weights.map((_, i) => (i < total ? 1 : 0));
  const sum = weights.reduce((a, b) => a + b, 0);
  const exact = weights.map((weight) => (sum > 0 ? (total * weight) / sum : total / n));
  const shares = exact.map(Math.floor);
  const short = total - shares.reduce((a, b) => a + b, 0);
  const byRemainder = exact
    .map((share, i) => ({ i, remainder: share - Math.floor(share) }))
    .sort((a, b) => b.remainder - a.remainder || a.i - b.i);
  for (const { i } of byRemainder.slice(0, short)) shares[i]++;
  // One of the largest share to each that came to none.
  while (shares.includes(0)) {
    shares[shares.indexOf(Math.max(...shares))]--;
    shares[shares.indexOf(0)]++;
  }
  return shares;
}

/**
 * A template's entries at the count `countOf` gives each object, or as they
 * are for one it gives none. An object's entries share its count as they
 * share it now, one without a record left out; an entry of rows keeps one
 * record per row, which a run refuses at any other number, and leaves the
 * others what remains.
 */
export function seedObjectsAtCounts<T extends CountedEntry & Pick<SeedObjectConfig, 'rows'>>(
  objects: readonly T[],
  countOf: (objectApiName: string) => number | undefined,
): T[] {
  const at = objects.map((object) => object.recordCount);
  for (const objectApiName of seedObjectNames(objects)) {
    const count = countOf(objectApiName);
    if (count === undefined) continue;
    const entries = [...objects.keys()].filter((i) => objects[i].objectApiName === objectApiName);
    const rowsOf = (i: number): number | undefined => objects[i].rows?.length;
    const kept = count <= 0 ? 0 : entries.reduce((sum, i) => sum + (rowsOf(i) ?? 0), 0);
    const drawn = entries.filter((i) => rowsOf(i) === undefined);
    const shares = seedSharesOf(
      Math.max(0, count - kept),
      drawn.map((i) => objects[i].recordCount),
    );
    for (const i of entries) at[i] = count <= 0 ? 0 : (rowsOf(i) ?? 0);
    drawn.forEach((i, share) => (at[i] = shares[share]));
  }
  return objects.flatMap((object, i) => {
    if (at[i] <= 0) return [];
    return [at[i] === object.recordCount ? object : { ...object, recordCount: at[i] }];
  });
}

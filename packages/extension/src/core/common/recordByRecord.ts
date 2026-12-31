/**
 * A long work on records that lets the rest of the process answer between two
 * of them.
 *
 * Everything the extension host runs shares one thread: while the texts of two
 * hundred emails were anonymized in one go, six seconds of it, no other
 * extension answered, and the Cancel of the run waited for the last of them.
 *
 * Such a work is a generator that yields after each record. Done at once for a
 * few records ({@link atOnce}), or a stretch at a time
 * ({@link lettingOthersAnswer}), it writes the same thing: nothing is read or
 * written differently for having been held up.
 */

/** A work that can be held up after each of its records. */
export type RecordByRecord<T> = Generator<undefined, T, undefined>;

/**
 * How long the process is held at a time, in milliseconds: long enough that
 * giving it back costs nothing, short enough that nobody notices. A record is
 * never cut: one that holds it longer is held to its end.
 */
const STRETCH_MS = 25;

/**
 * Give the process back until everything that waited has been answered once.
 *
 * `setImmediate` is Node's alone: `setTimeout` stands for it where the suite
 * runs without.
 */
export const yieldToEventLoop: () => Promise<void> =
  typeof setImmediate === 'function'
    ? () => new Promise<void>((resolve) => setImmediate(resolve))
    : () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A work that does `each` to some records, one after the other. */
export function* forEachRecord<R>(
  records: Iterable<R>,
  each: (record: R, at: number) => void,
): RecordByRecord<void> {
  let at = 0;
  for (const record of records) {
    each(record, at++);
    yield undefined;
  }
}

/**
 * What `each` makes of some records, one after the other, the process given
 * back between them ({@link lettingOthersAnswer}); undefined where the run was
 * stopped before the last one.
 */
export async function inTurn<R, T>(
  records: readonly R[],
  each: (record: R, at: number) => T,
  isStopped: () => boolean,
): Promise<T[] | undefined> {
  const made: T[] = [];
  const work = forEachRecord(records, (record, at) => made.push(each(record, at)));
  try {
    await lettingOthersAnswer(work, () => {
      if (isStopped()) throw new StoppedBetweenRecords();
    });
  } catch (error) {
    if (error instanceof StoppedBetweenRecords) return undefined;
    throw error;
  }
  return made;
}

/** What ends a work whose run was stopped between two of its records: thrown by `between`. */
export class StoppedBetweenRecords extends Error {
  constructor() {
    super('Stopped between two records.');
    this.name = 'StoppedBetweenRecords';
  }
}

/** Do a work to its end in one go. */
export function atOnce<T>(work: RecordByRecord<T>): T {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}

/**
 * Do a work to its end, the process given back each time it has been held
 * {@link STRETCH_MS}.
 *
 * @param between - Asked each time the process comes back, before the next
 *   record: it waits while the run is paused, and throws once it is cancelled,
 *   which ends the work there.
 */
export async function lettingOthersAnswer<T>(
  work: RecordByRecord<T>,
  between?: () => Promise<void> | void,
): Promise<T> {
  let since = performance.now();
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
    if (performance.now() - since < STRETCH_MS) continue;
    await yieldToEventLoop();
    await between?.();
    since = performance.now();
  }
}

/**
 * For a loop that waits by itself between its records, one that reads them a
 * page at a time or writes them as it goes: what it calls before each record,
 * which gives the process back each time it has been held {@link STRETCH_MS}.
 */
export function givenBack(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < STRETCH_MS) return;
    await yieldToEventLoop();
    since = performance.now();
  };
}

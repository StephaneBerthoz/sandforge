/**
 * What the parts of a run before this one refused or held back, and this one
 * neither sends again nor counts.
 *
 * A run taken up reads each object read page by page after the last page the
 * journal kept its place past. The rows of the pages before it that the target
 * refused are in no count of the new part, whose summary read as a run that
 * wrote everything: run for real, the part that refused a line item ended
 * partial, and the one that took it up a success that never named it.
 */
import { checkpointKey, type RowsLost } from '../ForgeRunStore.js';
import type { ExecutionObjectError } from '../ForgeExecutor.js';

/** Why a row waits for a record that an earlier part did not write. */
export const REFUSED_EARLIER = 'refused or held back by an earlier part of this run';

/** The codes kept of what the target answered, per read. */
const CODES_KEPT = 5;

/** The status code a message of the target begins with: nothing else of it is kept. */
const CODE = /^([A-Z][A-Z0-9_]+):/;

/**
 * The rows a read of one object lost, those of the parts before it included,
 * as its checkpoint keeps them: how many, and the codes the target refused
 * them with, never its words, which can quote a value. Nothing when it lost
 * none.
 *
 * Told from the count of the whole run: the objects are written one after the
 * other, so what that count gains during a read is that read's.
 */
export function lostSince(
  run: { readonly failedCount: number; readonly errors: readonly ExecutionObjectError[] },
  objectApiName: string,
  before: { lost?: RowsLost } | undefined,
): () => { lost?: RowsLost } {
  const from = run.failedCount - (before?.lost?.rows ?? 0);
  return () => {
    const rows = run.failedCount - from;
    if (rows <= 0) return {};
    const met = run.errors
      .filter((error) => error.objectApiName === objectApiName && error.failedCount > 0)
      .flatMap((error) => error.samples.flatMap((sample) => sample.messages))
      .flatMap((message) => CODE.exec(message)?.[1] ?? []);
    const codes = [...new Set([...(before?.lost?.codes ?? []), ...met])].slice(0, CODES_KEPT);
    return { lost: { rows, codes } };
  };
}

/**
 * The report of each object the parts before this one lost rows of, its later
 * passes counted with it. None fails here: a part counts its own rows alone.
 *
 * @param resumeAfter - Where each read stood when the part before stopped, by
 *   {@link checkpointKey}.
 */
export function refusedEarlierReports(
  resumeAfter: ReadonlyMap<string, { lost?: RowsLost }> | undefined,
): ExecutionObjectError[] {
  const byObject = new Map<string, RowsLost>();
  for (const [key, { lost }] of resumeAfter ?? []) {
    if (!lost) continue;
    const [object = key] = key.split('/');
    const { rows, codes } = byObject.get(object) ?? { rows: 0, codes: [] };
    byObject.set(object, {
      rows: rows + lost.rows,
      codes: [...new Set([...codes, ...lost.codes])],
    });
  }
  return [...byObject].map(([objectApiName, { rows, codes }]) => {
    const [s, were, them] = rows === 1 ? ['', 'was', 'it'] : ['s', 'were', 'them'];
    return {
      objectApiName,
      stage: 'scope' as const,
      failedCount: 0,
      attemptedCount: 0,
      refusedEarlier: { rows, codes },
      samples: [
        {
          recordSummary: `(${rows} record${s} of an earlier part)`,
          messages: [
            `${rows} ${objectApiName} record${s} ${were} refused or held back by an earlier ` +
              `part of this run, which did not write ${them}, and this one did not send ${them} ` +
              `again${codes.length > 0 ? ` (${codes.join(', ')})` : ''}. The summary that part ` +
              'ended on says why.',
          ],
        },
      ],
    };
  });
}

/**
 * Whether an earlier part read a record and did not write it: of an object it
 * had begun, whose turn is over, a record the journal holds as read and maps
 * onto nothing. This part reads it no more, so nothing else says it.
 */
export function leftByAnEarlierPart(run: {
  resumeAfter: ReadonlyMap<string, unknown> | undefined;
  turnOver: (objectApiName: string) => boolean;
  wasRead: (sourceId: string) => boolean;
  inTarget: (sourceId: string) => boolean;
}): (objectApiName: string, sourceId: string) => boolean {
  return (objectApiName, sourceId) =>
    run.resumeAfter?.has(checkpointKey(objectApiName)) === true &&
    run.turnOver(objectApiName) &&
    !run.inTarget(sourceId) &&
    run.wasRead(sourceId);
}

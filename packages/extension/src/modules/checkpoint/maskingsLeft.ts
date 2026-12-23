/**
 * Of the lines DataOps keeps of an org (`dataChangeMarks.ts`), the maskings
 * that still hold: those it began and never ended, and those it ended, less
 * the ones their own restore undid.
 *
 * A masking writes a line before its first write of an object, and one as it
 * ends. Killed between the two, it had left no word of what it wrote over: an
 * undo and a replay had nothing to be refused by. Ended, its last line stands
 * for the ones before, and names only the objects whose records it wrote; one
 * that wrote none says so, as a restore that put back every record a masking
 * wrote over does, and nothing of it holds any more.
 */

import type { DataChangeLine, DataChangeMark } from './dataChangeMarks.js';

/** What a line says a run, or a set of slices, is known by. */
interface OfRun {
  run?: string;
  set?: string;
}

/**
 * `mark` as a rewind reads it: a masking killed on its way ended, for all it
 * knows, no sooner than `now`. A record deleted since it began may be one it
 * never reached, in the recycle bin with the values it had.
 */
export function endedByNow(mark: DataChangeMark, now: Date = new Date()): DataChangeMark {
  return mark.kind === 'masked' && mark.unfinished ? { ...mark, at: now.toISOString() } : mark;
}

/**
 * The changes `lines` say an org still holds, in their order: a masking begun
 * and not ended dated from when it began, and said to have no end, and none a
 * later line says nothing is left of.
 */
export function changesStanding(lines: readonly DataChangeLine[]): DataChangeMark[] {
  let standing: Array<{ mark: DataChangeMark; begun: boolean; of: OfRun }> = [];
  for (const line of lines) {
    if (line.kind === 'erased') {
      standing.push({ mark: line, begun: false, of: {} });
      continue;
    }
    if (line.kind === 'unmasked') {
      standing = standing.filter(({ of }) => of.run !== line.run && of.set !== line.run);
      continue;
    }
    const of: OfRun = {
      ...(line.run !== undefined ? { run: line.run } : {}),
      ...(line.set !== undefined ? { set: line.set } : {}),
    };
    if (line.kind === 'masked' && of.run !== undefined) {
      standing = standing.filter((one) => !one.begun || one.of.run !== of.run);
    }
    standing.push({
      mark: {
        kind: 'masked',
        at: line.at,
        fields: line.fields,
        ...(line.kind === 'masking' ? { unfinished: true as const } : {}),
      },
      begun: line.kind === 'masking',
      of,
    });
  }
  return standing.map(({ mark }) => mark);
}

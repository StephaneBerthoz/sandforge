/**
 * What a Frozen load wrote to its target, and what it may have written: a
 * call sent whose answer never came back is counted refused, and the target
 * may hold its rows. Judged by the records written alone, a load whose only
 * call broke had written nothing: the checkpoint taken first was deleted,
 * and its cancel said it stopped before it created a record.
 */

import type { FrozenCallUnanswered } from '@sandforge/shared';
import type { FrozenLoadReport } from './loadTypes.js';
import type { LoadJournal } from './types.js';

/** What of a load, ended or stopped, says what it wrote. */
type Wrote = Pick<FrozenLoadReport, 'perObject' | 'placeholders' | 'purge' | 'mayHaveBeenWritten'>;

/**
 * The records a load wrote to its target: those it inserted, the placeholders
 * it created for them, and those a reload purged or deactivated.
 */
export function recordsWritten(written: Omit<Wrote, 'mayHaveBeenWritten'>): number {
  const total = (counts: Record<string, number>): number =>
    Object.values(counts).reduce((sum, n) => sum + n, 0);
  return (
    written.perObject.reduce((sum, o) => sum + o.inserted, 0) +
    written.placeholders.length +
    total(written.purge.deleted) +
    total(written.purge.deactivated)
  );
}

/**
 * Whether a load wrote a record, or may have. A checkpoint taken before a
 * load that did neither is deleted again: any other one may be what takes
 * back what the load left.
 */
export function wroteOrMayHave(written: Wrote): boolean {
  return recordsWritten(written) > 0 || (written.mayHaveBeenWritten ?? []).length > 0;
}

/**
 * The calls of a load no answer came for, for its report and for the error of
 * one stopped (`mayHaveBeenWritten`): nothing when each was answered.
 */
export function mayHaveBeenWrittenPart(journal: Pick<LoadJournal, 'unanswered'> | undefined): {
  mayHaveBeenWritten?: FrozenCallUnanswered[];
} {
  const calls = journal?.unanswered() ?? [];
  if (calls.length === 0) return {};
  return {
    mayHaveBeenWritten: calls.map(({ objectApiName, rows }) => ({ objectApiName, rows })),
  };
}

/**
 * What a cancelled load that kept no mapping says after `The load was
 * cancelled`: that it stopped before it wrote, or the calls that may have.
 */
export function cancelledBeforeItNamed(calls: readonly FrozenCallUnanswered[] = []): string {
  if (calls.length === 0) {
    return ' before it created or deleted a record: the mapping is left as it was.';
  }
  const rows = calls.map((call) => `${call.rows} ${call.objectApiName} row(s)`).join(', ');
  return (
    `: ${calls.length === 1 ? 'a call' : `${calls.length} calls`} of ${rows} had no answer, and ` +
    'the target may hold them. No other record was created or deleted, and the mapping is left as ' +
    `it was. The next load is refused until ${calls.length === 1 ? 'that call is' : 'those calls are'} ` +
    'settled, and says how.'
  );
}

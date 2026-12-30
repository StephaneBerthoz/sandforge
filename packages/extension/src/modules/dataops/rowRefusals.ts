import { RecordErrorTally, type RefusedRows } from '@sandforge/shared';
import { formatSaveError } from '../../core/common/existingRecordMatch.js';
import type { MaskingCheckpoint } from './MaskingCheckpointStore.js';
import type { MaskingTally } from './maskingTally.js';
import type { BackupSet } from './slices/backupSet.js';

/** How many refusals are answered as the org worded them: it repeats a handful of reasons. */
const SAMPLE_LIMIT = 10;

/** How many reasons of one object are kept; a refusal for another is in its count alone. */
const REASONS_LIMIT = 20;

/**
 * The rows the org refused of a masking or a restore: the first ones, as it
 * worded them, and every one counted by object and by reason. The page had
 * the first ten of the run alone: ten contacts refused for one rule, and
 * nothing said of the leads refused for another.
 */
export class RowRefusals {
  private readonly errors: Array<{ objectApiName: string; message: string; id?: string }> = [];
  private readonly byObject = new Map<string, { records: number; reasons: RecordErrorTally }>();

  /** Take up one refused row, by the first error the org gave of it, and by its `id` where the answer names it. */
  add(objectApiName: string, errors: readonly unknown[] | undefined, id?: unknown): void {
    const message = formatSaveError(errors?.[0] ?? 'Unknown DML error');
    if (this.errors.length < SAMPLE_LIMIT) {
      this.errors.push({ objectApiName, message, ...(typeof id === 'string' ? { id } : {}) });
    }
    const of = this.byObject.get(objectApiName) ?? {
      records: 0,
      reasons: new RecordErrorTally(REASONS_LIMIT),
    };
    of.records++;
    of.reasons.add(message);
    this.byObject.set(objectApiName, of);
  }

  /** The first refusal, after a dash, for the end of a sentence; nothing when there is none. */
  example(): string {
    return this.errors[0] ? ` — e.g. ${this.errors[0].message}` : '';
  }

  /** What an answer carries of them. */
  said(): {
    errors: Array<{ objectApiName: string; message: string; id?: string }>;
    refusals?: RefusedRows[];
  } {
    const refusals = [...this.byObject].map(([objectApiName, { records, reasons }]) => ({
      objectApiName,
      records,
      groups: reasons.groups(),
    }));
    return { errors: this.errors, ...(refusals.length > 0 ? { refusals } : {}) };
  }
}

/**
 * Whether a masking left the org as it was, the runs it carries on included:
 * no row written, nor a text of one the org refused the rest of, none read
 * back as written by a call that broke, no call left without an answer, which
 * may have written some, and no row refused as changed since a call whose
 * answer was lost. A verification of it has nothing to check. A resume knows
 * it of the run before by its checkpoint: one that does not say it may have
 * written, a run in slices included, whose slices count no row of a call whose
 * answer was lost.
 */
export function wroteNothing(
  tallies: ReadonlyArray<
    Pick<MaskingTally, 'masked' | 'unanswered' | 'alreadyMasked' | 'textsAlone' | 'mayBeMasked'>
  >,
  carried: Pick<MaskingCheckpoint, 'wroteNothing'> | undefined,
  set: Pick<BackupSet, 'objects'> | undefined,
): { wroteNothing?: true } {
  const wrote =
    tallies.some(
      ({ masked, unanswered, alreadyMasked = 0, textsAlone, mayBeMasked = 0 }) =>
        masked + unanswered + alreadyMasked + (textsAlone?.records ?? 0) + mayBeMasked > 0,
    ) ||
    (carried !== undefined && carried.wroteNothing !== true) ||
    (set?.objects.some((o) => o.slices.some((slice) => slice.masked > 0)) ?? false);
  return wrote ? {} : { wroteNothing: true };
}

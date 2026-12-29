/**
 * The relations of the emails of a run, as they are about to be sent: each
 * tied to a record the target holds, or left to the platform and said so.
 */

import { EMAIL_RELATION, TIED_TO, untiedRelations } from '../../../core/common/emailRelations.js';
import type { RowsLeftToThePlatform, SoqlQuery } from '../../../core/common/platformRecords.js';
import type { CleanedRecord } from './RecordCleaner.js';

/** What the run knows of the rows it leaves to the platform. */
export interface RelationsLeft {
  readonly leftToThePlatform: Pick<RowsLeftToThePlatform, 'leaveOutAs'>;
  /** The rows the run clones, by object: those left out are out of it. */
  readonly readByObject: Map<string, number>;
}

/** A row's list of lookups without the one the relation is tied by. */
const without = (fields: readonly string[] | undefined): string[] | undefined =>
  fields?.filter((field) => field !== TIED_TO);

/** A row that goes with the lookup the cleaning had left empty: nothing of it is owed or reported. */
function asTied(row: CleanedRecord): void {
  row.nullifiedFks = row.nullifiedFks.filter(({ field }) => field !== TIED_TO);
  row.lookupsNotCarried = without(row.lookupsNotCarried);
  row.lookupsOutsideTheRun = without(row.lookupsOutsideTheRun);
  row.lookupsOutsideTheSample = without(row.lookupsOutsideTheSample);
  row.lookupsHeldBack = without(row.lookupsHeldBack);
  if (row.userLookups && row.userLookups.leftEmpty > 0) {
    row.userLookups = { kept: row.userLookups.kept + 1, leftEmpty: row.userLookups.leftEmpty - 1 };
  }
}

/** How the run reads its target, and which fields its write sends. */
export interface RelationsWrite {
  readonly query: SoqlQuery;
  readonly carries: (field: string) => boolean;
}

/**
 * Take out of `rows` the relations tied to nobody the target holds, and tie
 * the others: see `untiedRelations`. The rows of another object are left as
 * they are. A clone of a case left out every relation of its email, and the
 * contacts it cloned showed the email no more.
 */
export async function leaveUntied(
  objectApiName: string,
  rows: CleanedRecord[],
  run: RelationsLeft,
  { query, carries }: RelationsWrite,
): Promise<void> {
  if (objectApiName !== EMAIL_RELATION) return;
  const empty = rows.map(({ cleaned }) => cleaned[TIED_TO] === undefined);
  const untied = await untiedRelations(
    rows.map(({ cleaned, source }) => ({ sent: cleaned, read: source[TIED_TO] })),
    query,
    carries(TIED_TO),
  );
  let kept = 0;
  rows.forEach((row, index) => {
    const why = untied.get(index);
    if (why) {
      run.leftToThePlatform.leaveOutAs(EMAIL_RELATION, String(row.source['Id']), why);
      return;
    }
    if (empty[index]) asTied(row);
    rows[kept++] = row;
  });
  rows.length = kept;
  const read = run.readByObject.get(EMAIL_RELATION);
  if (untied.size > 0 && read !== undefined) {
    run.readByObject.set(EMAIL_RELATION, read - untied.size);
  }
}

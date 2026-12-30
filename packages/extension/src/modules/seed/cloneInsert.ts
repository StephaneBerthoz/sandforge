/**
 * The insert of one object's records in a copy from another org: written,
 * sent again in other forms where a rule of the target refused an email or a
 * phone number the copy made unreachable, or without the value a restricted
 * picklist of the target refused, or with the first its record type takes in a
 * field the target requires, and linked to the record the target holds
 * where it refused one as a duplicate.
 *
 * Many orgs have a validation rule that takes no address under `.invalid`, or
 * wants a phone number written their way. A CSV import, a Sync, Forge and
 * Autopilot sent such a record again in another form that reaches no one; the
 * copy left it refused, and everything under it with it. The target can also
 * refuse a picklist value its list was read to take: a record type never given
 * values of a field takes none of them. One refused for an address the target
 * takes for none goes in without it, kept as read or not.
 */

import type { WrittenWithoutFields } from '../../core/common/refusedFields.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import {
  unreachableFieldsOf,
  type ContactPointNeutralizer,
} from '../forge/stages/ContactPointNeutralizer.js';
import { requiredFieldsOf } from '../forge/stages/contactPointForms.js';
import type { RefusingRules } from '../forge/stages/refusingRules.js';
import type { RequiredLists } from '../forge/stages/requiredLists.js';
import type { WriterCalls } from '../sync/BulkDataWriter.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import { WriteCancelledError } from '../sync/WriteCancelledError.js';
import { cloneRowLinks } from './cloneRuledRows.js';
import { countSyncRowsWritten } from '../sync/syncContactPoints.js';
import { sendInOtherForms } from './csvContactPoints.js';

/** The records of one object to insert, and what writes them. */
export interface CloneInsert {
  objectApiName: string;
  /** The rows to send, their contact points already made unreachable. */
  rows: Record<string, unknown>[];
  /** The records as the source holds them, index-aligned with `rows`. */
  read: readonly Record<string, unknown>[];
  /** The target's fields of the object. */
  fields: readonly FieldInfo[];
  /** What made the emails and phone numbers unreachable; none when the copy keeps them. */
  neutralizer: ContactPointNeutralizer | undefined;
  /** The validation rules of the target, read when one refuses a record without naming its field. */
  rules: RefusingRules;
  /** What the target's lists take, read when one refuses a value in a field the target requires. */
  lists: RequiredLists;
  /** The writer's insert of the object. */
  insert: (rows: Record<string, unknown>[], calls: WriterCalls) => Promise<OperationOutcome[]>;
  /** Whether the copy's cancel came: nothing is sent again after it. */
  stopped: () => boolean;
  log: (message: string) => void;
}

/** What became of the rows, and what stopped the write, when something did. */
export interface CloneInserted {
  /** One per row; of a write stopped, those of the rows sent before. */
  outcomes: OperationOutcome[];
  stoppedBy?: WriteCancelledError;
  /**
   * The rows written without a value a restricted picklist refused, with the
   * first its record type takes in a field the target requires, or without an
   * address the target takes for none, kept as read: which fields, and of how
   * many. Absent when none.
   */
  writtenWithoutFields?: WrittenWithoutFields;
}

/** Insert the records of one object: see the module. */
export async function insertCopies(input: CloneInsert): Promise<CloneInserted> {
  const { objectApiName, rows, fields, neutralizer } = input;
  const links = cloneRowLinks({
    objectApiName,
    read: input.read,
    fields,
    neutralized: neutralizer !== undefined,
  });
  const send = (sent: Record<string, unknown>[], at: readonly number[]) =>
    input.insert(sent, links.calls(sent, at));
  let first: OperationOutcome[];
  try {
    first = await send(
      rows,
      rows.map((_, at) => at),
    );
  } catch (err: unknown) {
    if (!(err instanceof WriteCancelledError)) throw err;
    if (neutralizer) countSyncRowsWritten(neutralizer, objectApiName, rows, err.written);
    return { outcomes: links.settled(err.written), stoppedBy: err };
  }
  const again = await sendInOtherForms(send, rows, first, input.stopped, input.log, {
    neutralizer,
    objectApiName,
    fieldOf: neutralizer ? unreachableFieldsOf(fields, {}, true) : () => undefined,
    rules: input.rules,
    required: async () => requiredFieldsOf(fields),
    givenIn: { lists: input.lists, fields },
    request: 'seed:clone:execute',
  });
  return {
    outcomes: links.settled(again.outcomes),
    ...(again.stoppedBy ? { stoppedBy: again.stoppedBy } : {}),
    ...(again.written ? { writtenWithoutFields: again.written } : {}),
  };
}

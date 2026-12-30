/**
 * The insert of one object's records in a copy from another org: written,
 * sent again in other forms where a rule of the target refused an email or a
 * phone number the copy made unreachable, or without the value a restricted
 * picklist of the target refused, and linked to the record the target holds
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

import {
  addWrittenWithoutFields,
  type FieldToLeaveOut,
  type WrittenWithoutFields,
} from '../../core/common/refusedFields.js';
import { sendWithoutRefusedValues } from '../../core/common/restrictedValuesAgain.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import {
  unreachableFieldsOf,
  type ContactPointNeutralizer,
} from '../forge/stages/ContactPointNeutralizer.js';
import { requiredFieldsOf } from '../forge/stages/contactPointForms.js';
import type { RefusingRules } from '../forge/stages/refusingRules.js';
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
   * The rows written without a value a restricted picklist refused, or without
   * an address the target takes for none, kept as read: which fields, and of
   * how many. Absent when none.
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
  // Before the other forms: Salesforce checks its lists before the validation
  // rules, which the row then meets without the value.
  const { answers, leftOut, stoppedBy } = await withoutRefusedValues(input, first, send);
  if (stoppedBy) {
    if (neutralizer) countSyncRowsWritten(neutralizer, objectApiName, rows, answers);
    const written = writtenWithout(answers, leftOut);
    return {
      outcomes: links.settled(answers),
      stoppedBy,
      ...(written ? { writtenWithoutFields: written } : {}),
    };
  }
  const again = await sendInOtherForms(send, rows, answers, input.stopped, input.log, {
    neutralizer,
    objectApiName,
    fieldOf: neutralizer ? unreachableFieldsOf(fields, {}, true) : () => undefined,
    rules: input.rules,
    required: async () => requiredFieldsOf(fields),
    leftOutBefore: leftOut,
    request: 'seed:clone:execute',
  });
  return {
    outcomes: links.settled(again.outcomes),
    ...(again.stoppedBy ? { stoppedBy: again.stoppedBy } : {}),
    ...(again.written ? { writtenWithoutFields: again.written } : {}),
  };
}

/**
 * The rows a restricted picklist of the target refused, sent again without the
 * values it named, which leave `rows` too: what is sent after it goes without
 * them. A row refused on a field the target requires keeps its refusal.
 */
async function withoutRefusedValues(
  { objectApiName, rows, fields, stopped, log }: CloneInsert,
  first: readonly OperationOutcome[],
  send: (
    sent: Record<string, unknown>[],
    at: readonly number[],
  ) => Promise<readonly OperationOutcome[]>,
): Promise<{
  answers: OperationOutcome[];
  leftOut: ReadonlyMap<number, FieldToLeaveOut[]>;
  stoppedBy?: WriteCancelledError;
}> {
  const required = new Set(
    fields.flatMap(({ name, nillable, defaultedOnCreate }) =>
      nillable === false && defaultedOnCreate !== true ? [name] : [],
    ),
  );
  const leftOut = new Map<number, FieldToLeaveOut[]>();
  let stoppedBy: WriteCancelledError | undefined;
  const answers = await sendWithoutRefusedValues(
    rows,
    first,
    (row, named, index) => {
      if (stoppedBy || stopped() || named.some(({ field }) => required.has(field))) return false;
      for (const { field } of named) delete row[field];
      leftOut.set(index, [...(leftOut.get(index) ?? []), ...named]);
      return true;
    },
    async (sent, at) => {
      try {
        return await send(sent, at);
      } catch (err: unknown) {
        if (err instanceof WriteCancelledError) {
          stoppedBy = err;
          return err.written;
        }
        // Only rows already refused went again: they stay refused, and the
        // rows written stay written.
        log(
          `[WARN] seed:clone:execute ${objectApiName}: ${sent.length} row(s) refused on a value ` +
            `could not be sent again without it: ${extractErrorMessage(err)}`,
        );
        return [];
      }
    },
  );
  return { answers, leftOut, ...(stoppedBy ? { stoppedBy } : {}) };
}

/** What the rows written went without, per field and refusal. */
function writtenWithout(
  outcomes: readonly OperationOutcome[],
  leftOut: ReadonlyMap<number, FieldToLeaveOut[]>,
): WrittenWithoutFields | undefined {
  let written: WrittenWithoutFields | undefined;
  for (const [index, fields] of leftOut) {
    if (!outcomes[index]?.success) continue;
    written = addWrittenWithoutFields(written, {
      rows: 1,
      fields: fields.map((field) => ({ ...field, rows: 1 })),
    });
  }
  return written;
}

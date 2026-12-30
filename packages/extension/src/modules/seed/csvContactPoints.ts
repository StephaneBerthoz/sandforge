/**
 * The email addresses and phone numbers of the rows a CSV import writes, made
 * unreachable before they go, as a clone from an org, Sync, Forge and
 * Autopilot make them (`ContactPointNeutralizer`): every address under
 * `.invalid`, every phone number a fictional one.
 *
 * The import wrote the file's rows as they were. It is the usual way an export
 * of a production goes into a sandbox — a Data Loader file, mapped column by
 * column, up to 50 000 rows at a time — and the target's record-triggered
 * flows and email alerts then emailed and texted the real people the rows
 * named. Every other way SandForge writes copied data had neutralized them
 * for a while; this one alone had not.
 *
 * The fields are the target's, read from its describe as the import starts:
 * what the target makes an email or a phone field is what its automation
 * reads, and the column mapping the page sends says what it read when the
 * columns were mapped. The field an upsert matches on is left as the file
 * holds it, or the upsert would find no record the target already holds.
 *
 * A validation rule of the target that refuses the first form has the row
 * sent again in its other forms (`contactPointForms`): an address under
 * `.test`, a phone number in up to three other layouts of the same fictional
 * one, and the row without the field once every form is refused — as Sync,
 * Forge, a seed from a template and Autopilot send it, a rule that names none
 * of these fields read by its words (`refusingRules.ts`). A row refused for
 * anything else stays refused, as it was before.
 */

import type { ForgeContactPointsReport } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  addWrittenWithoutFields,
  type FieldToLeaveOut,
  type WrittenWithoutFields,
} from '../../core/common/refusedFields.js';
import type { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';
import { unreachableFieldsOf } from '../forge/stages/ContactPointNeutralizer.js';
import {
  PHONE_FORMS,
  formsOutcome,
  requiredFieldsOf,
  type FormsTried,
  type UnreachableField,
} from '../forge/stages/contactPointForms.js';
import { contactPointsRefused, refusedForAnAddress } from '../forge/stages/contactPointsRefused.js';
import {
  RefusingRules,
  goesAgainWith,
  readByItsWordsNote,
  saidAfter,
  type RefusedRow,
} from '../forge/stages/refusingRules.js';
import type { RefusalReads } from '../forge/stages/refusalReads.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import { WriteCancelledError } from '../sync/WriteCancelledError.js';
import {
  contactPointsOfResult,
  contactPointsOfRun,
  countSyncRowsWritten,
  neutralizeSyncRows,
} from '../sync/syncContactPoints.js';
import { targetWriteFieldsOf } from '../sync/targetWriteFields.js';

/**
 * The code of an import refused before it wrote anything because the fields
 * of its object could not be read: which of them hold an email address or a
 * phone number decides what goes in unreachable.
 */
export const CSV_CONTACT_POINTS_UNREAD = 'CSV_CONTACT_POINTS_UNREAD';

/** An import refused under {@link CSV_CONTACT_POINTS_UNREAD}, with its message. */
export class CsvContactPointsUnread extends Error {
  readonly code = CSV_CONTACT_POINTS_UNREAD;

  constructor(objectApiName: string, cause: unknown) {
    super(
      `Which fields of ${objectApiName} hold an email address or a phone number could not be ` +
        `read (${extractErrorMessage(cause)}), and the import writes those unreachable. ` +
        'Nothing was written. Execute the import again, or tick Keep emails and phone numbers ' +
        'as they are to write them as the file holds them.',
    );
    this.name = 'CsvContactPointsUnread';
  }
}

/** What sending the refused rows again in other forms came to. */
export interface CsvSentAgain {
  /** Every row's outcome, a row sent again as it last came back, in the order first sent. */
  outcomes: OperationOutcome[];
  /** The import's cancel, or a line its file refused, stopped a write sent again. */
  cancelled: boolean;
  /** The stop, whose notes say why, once `cancelled`. */
  stoppedBy?: WriteCancelledError;
  /**
   * The rows written once sent again without an address the target takes for
   * none, which the write had kept as read: what those made unreachable went
   * in with is said with the contact points. Absent when none.
   */
  written?: WrittenWithoutFields;
}

/** What an import does with the email addresses and phone numbers of its rows. */
export interface CsvContactPoints {
  /** The describes read to find them: 1, or 0 when the import keeps them as the file holds them. */
  readonly describes: number;
  /** Make the rows' contact points unreachable, in place, before the first write. */
  neutralize(rows: Record<string, unknown>[]): void;
  /**
   * Count the rows the target took of a write that stopped before anything
   * of it was sent again; {@link sendAgain} counts those of every other.
   *
   * @param rows - The rows as sent, neutralized.
   * @param outcomes - What the write answered, row by row, up to the stop.
   */
  countWritten(
    rows: readonly Record<string, unknown>[],
    outcomes: readonly OperationOutcome[],
  ): void;
  /**
   * Send again, in its next form, each row a validation rule refused on a
   * field the import made unreachable — one it names, or one its formula reads
   * when it names none of them — and without the field once every form was
   * refused. An import that keeps them sends again, without it, a row refused
   * for an address the target takes for none, and nothing else.
   *
   * @param send - The import's write, given the rows to send; it answers per row.
   * @param rows - The rows as first sent, neutralized.
   * @param first - What the first write answered, row by row.
   * @param stopped - Whether the import's cancel came: nothing is sent after it.
   * @param log - Where a write sent again that failed is said; its rows stay refused.
   */
  sendAgain(
    send: (rows: Record<string, unknown>[]) => Promise<OperationOutcome[]>,
    rows: readonly Record<string, unknown>[],
    first: readonly OperationOutcome[],
    stopped?: () => boolean,
    log?: (message: string) => void,
  ): Promise<CsvSentAgain>;
  /**
   * What the import's result and its audit entry say of them: what was
   * neutralized, field by field, or that they were kept as the file holds
   * them once a row went in. Nothing when no value was neutralized.
   *
   * @param wrote - Whether the import wrote a row.
   */
  report(wrote: boolean): ForgeContactPointsReport | undefined;
}

/**
 * The contact points of an import into `objectApiName`, from the target's
 * describe of it, read once unless the import keeps them as the file holds
 * them.
 *
 * @throws {CsvContactPointsUnread} When the describe fails: the import is
 *   refused before it writes, as no field could be told to hold one.
 */
export async function readCsvContactPoints(input: {
  /** Write them as the file holds them (Keep emails and phone numbers as they are). */
  keep: boolean;
  objectApiName: string;
  /** The target's describe of the object, as jsforce answers it. */
  describe: () => Promise<{ fields: Parameters<typeof targetWriteFieldsOf>[0]['fields'] }>;
  /** The external id an upsert matches on: left as the file holds it. */
  matchField?: string;
  /** What the target is asked about a row it refused (`RefusingRules`). */
  refusalReads?: RefusalReads;
}): Promise<CsvContactPoints> {
  const neutralizer = contactPointsOfRun({ keepContactPoints: input.keep });
  if (!neutralizer) {
    return {
      describes: 0,
      neutralize: () => undefined,
      countWritten: () => undefined,
      sendAgain: (send, rows, first, stopped = () => false, log = () => undefined) =>
        sendInOtherForms(send, rows, first, stopped, log, {
          neutralizer: undefined,
          objectApiName: input.objectApiName,
          fieldOf: () => undefined,
          rules: new RefusingRules(),
          request: 'seed:csv:execute',
          // Read for such a refusal alone; unread, the target says it itself.
          required: async () => requiredFieldsOf((await input.describe()).fields),
          ...(input.matchField ? { matchField: input.matchField } : {}),
        }),
      report: (wrote) => contactPointsOfResult(undefined, wrote),
    };
  }
  let described: Awaited<ReturnType<typeof input.describe>>;
  try {
    described = await input.describe();
  } catch (err: unknown) {
    throw new CsvContactPointsUnread(input.objectApiName, err);
  }
  const fields = targetWriteFieldsOf({ name: input.objectApiName, ...described }).fields ?? [];
  const match = input.matchField?.toLowerCase();
  const neutralized = match ? fields.filter((field) => field.name.toLowerCase() !== match) : fields;
  const fieldOf = unreachableFieldsOf(neutralized, {}, input.matchField === undefined);
  const rules = new RefusingRules(input.refusalReads);
  return {
    describes: 1,
    neutralize: (rows) =>
      neutralizeSyncRows(neutralizer, input.objectApiName, fields, rows, input.matchField),
    countWritten: (rows, outcomes) =>
      countSyncRowsWritten(neutralizer, input.objectApiName, rows, outcomes),
    sendAgain: (send, rows, first, stopped = () => false, log = () => undefined) =>
      sendInOtherForms(send, rows, first, stopped, log, {
        neutralizer,
        objectApiName: input.objectApiName,
        fieldOf,
        rules,
        request: 'seed:csv:execute',
        required: async () => requiredFieldsOf(described.fields),
        ...(input.matchField ? { matchField: input.matchField } : {}),
      }),
    report: (wrote) => contactPointsOfResult(neutralizer, wrote),
  };
}

/** What {@link sendInOtherForms} reads of a write's contact points. */
export interface Unreachable {
  /** What made them unreachable; none in a write that keeps them as read. */
  neutralizer: ContactPointNeutralizer | undefined;
  objectApiName: string;
  fieldOf: (field: string) => UnreachableField | undefined;
  /** The validation rules of the target, read when a refusal names no field of these. */
  rules: RefusingRules;
  /** The fields the target requires of a new row, in lower case; asked once a row is refused for an address. */
  required: () => Promise<ReadonlySet<string>>;
  /**
   * By its place, the fields a row went without before it came here, a
   * restricted picklist having refused their values: counted with the
   * addresses, so that a row short of both is one row.
   */
  leftOutBefore?: ReadonlyMap<number, readonly FieldToLeaveOut[]>;
  matchField?: string;
  /** The request a line of the log names. */
  request: 'seed:csv:execute' | 'seed:clone:execute';
}

/**
 * See {@link CsvContactPoints.sendAgain}: an import's rows, and those of a
 * copy of records from another org. A row goes again on its first refusal,
 * and again while its last send gave one of its fields another form; once
 * more without the fields every form of which was refused. What each row the
 * target took went in with is counted on the neutralizer, field by field, for
 * the result. A write that keeps them as read sends again the rows refused for
 * an address the target takes for none, without it.
 *
 * @param send - The write, given the rows to send and the place of each among `rows`.
 */
export async function sendInOtherForms(
  send: (rows: Record<string, unknown>[], at: readonly number[]) => Promise<OperationOutcome[]>,
  rows: readonly Record<string, unknown>[],
  first: readonly OperationOutcome[],
  stopped: () => boolean,
  log: (message: string) => void,
  points: Unreachable,
): Promise<CsvSentAgain> {
  const merged = [...first];
  if (merged.length !== rows.length) {
    if (points.neutralizer) {
      countSyncRowsWritten(points.neutralizer, points.objectApiName, rows, merged);
    }
    return { outcomes: merged, cancelled: false };
  }
  /** Each row as it was last sent. */
  const current = [...rows];
  const formsTried = rows.map((): FormsTried => new Map());
  /** Per row, the fields it went without, every form of them refused. */
  const fieldsLeft = rows.map((): FieldToLeaveOut[] => []);
  /** Whether a row may go again: on its first refusal, then while its last send gave a form. */
  const mayGoAgain = rows.map(() => true);
  /** Per row left refused, what its refusal's words say of what was tried. */
  const byItsWords = rows.map((): string | undefined => undefined);
  let cancelled = false;
  let stoppedBy: WriteCancelledError | undefined;
  let required: ReadonlySet<string> | undefined;
  /** A refused row as what it goes again with is decided on. */
  const asRefused = (outcome: OperationOutcome, index: number): RefusedRow => ({
    objectApiName: points.objectApiName,
    details: outcome.errorDetails,
    payload: current[index],
    fieldOf: points.fieldOf,
    keep: (field) => field.toLowerCase() === points.matchField?.toLowerCase(),
    ...(points.matchField === undefined ? {} : { matchedBy: points.matchField }),
    contactPointsOnly: true,
  });

  // The address's other form, each other form of a phone, and the row
  // without the fields none of whose forms was taken.
  for (let pass = 0; pass < 2 + PHONE_FORMS && !cancelled && !stopped(); pass++) {
    const at: number[] = [];
    const again: Record<string, unknown>[] = [];
    const without: FieldToLeaveOut[][] = [];
    await points.rules.load(
      merged.flatMap((outcome, index) =>
        outcome.success || !mayGoAgain[index] ? [] : [asRefused(outcome, index)],
      ),
    );
    if (!required && merged.some((outcome) => refusedForAnAddress(outcome.errorDetails))) {
      required = await points.required().catch(() => new Set<string>());
    }
    merged.forEach((outcome, index) => {
      if (outcome.success || !mayGoAgain[index]) return;
      const record = current[index];
      const refused = asRefused(outcome, index);
      const tries = { tried: formsTried[index], rules: points.rules };
      const step = goesAgainWith(refused, {
        // A field the import did not make unreachable, or a refusal that is
        // neither a validation rule's nor of an address the target does not
        // take in any form, is the row's refusal.
        named: (details) =>
          contactPointsRefused(details, record, {
            fieldOf: points.fieldOf,
            ...(points.matchField === undefined ? {} : { keep: points.matchField }),
            ...(required ? { required } : {}),
          }),
        ...tries,
      });
      byItsWords[index] = step ? undefined : readByItsWordsNote(refused, tries);
      if (!step) return;
      const leave = new Set(step.leftOut.map(({ field }) => field));
      // The target may name one address it does not take at a time.
      mayGoAgain[index] =
        Object.keys(step.forms).length > 0 ||
        step.leftOut.some(({ refusedBy }) => refusedBy === 'invalid-email');
      at.push(index);
      again.push({
        ...Object.fromEntries(Object.entries(record).filter(([field]) => !leave.has(field))),
        ...step.forms,
      });
      without.push(step.leftOut);
    });
    if (at.length === 0) break;

    let answered: OperationOutcome[];
    try {
      answered = await send(again, at);
    } catch (err: unknown) {
      if (!(err instanceof WriteCancelledError)) {
        // Only rows already refused went again: they stay refused, and the
        // rows written stay written.
        log(
          `[WARN] ${points.request} ${points.objectApiName}: ${at.length} row(s) refused on an ` +
            `email or a phone could not be sent again ${points.neutralizer ? 'in another form' : 'without it'}: ` +
            extractErrorMessage(err),
        );
        break;
      }
      answered = err.written;
      cancelled = true;
      stoppedBy = err;
    }
    answered.forEach((outcome, position) => {
      const index = at[position];
      fieldsLeft[index].push(...without[position]);
      current[index] = again[position];
      merged[index] = outcome;
    });
  }

  let written: WrittenWithoutFields | undefined;
  merged.forEach((outcome, index) => {
    if (!outcome.success) {
      const note = byItsWords[index];
      if (note !== undefined) {
        merged[index] = { ...outcome, errors: saidAfter(outcome.errors, note) };
      }
      return;
    }
    points.neutralizer?.wrote(points.objectApiName, rows[index], {
      sent: current[index],
      refused: formsOutcome(formsTried[index], fieldsLeft[index], points.fieldOf),
    });
    // Said with the contact points when the write made it unreachable.
    const asRead = [
      ...(points.leftOutBefore?.get(index) ?? []),
      ...fieldsLeft[index].filter(({ field }) => points.fieldOf(field) === undefined),
    ];
    if (asRead.length > 0) {
      written = addWrittenWithoutFields(written, {
        rows: 1,
        fields: asRead.map((field) => ({ ...field, rows: 1 })),
      });
    }
  });
  return {
    outcomes: merged,
    cancelled,
    ...(stoppedBy ? { stoppedBy } : {}),
    ...(written ? { written } : {}),
  };
}

/**
 * Fits the rows of an upsert to the records the target holds already.
 *
 * An upsert creates a record for a key the target holds none under, and is an
 * update of the one it holds. An update refuses a field only an insert sets —
 * the master of a detail record, the order of an order item, an audit date —
 * with INVALID_FIELD_FOR_INSERT_UPDATE, the whole row with it: run a second
 * time with `--upsert`, a clone had every child of a master-detail refused.
 * And the platform never sets a contract past Draft back to Draft: sent as
 * the draft a new contract goes in as, an activated one was refused with
 * FAILED_ACTIVATION.
 *
 * So the target is asked which of the keys it holds, before the write, and
 * only when that changes a row: the fields only an insert sets are taken out
 * of the rows it holds, and a contract it holds past Draft keeps its status,
 * or goes straight to the one the source moved it to. The rows the upsert
 * creates keep every field, and their start as a draft.
 */

import type { ExecutionErrorSample, FieldInfo, ForgeProgressEvent } from '../ForgeExecutor.js';
import { holdsNumbers, upsertKeyValue } from '../uniquePersonalFields.js';
import { keyBatches, soqlLiteral } from '../../sync/SyncSimulation.js';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import {
  DELETED_PAST_DRAFT,
  draftStartOf,
  type StatusCategories,
} from '../../../core/common/platformRecords.js';
import { assertSoqlIdentifier, soqlNumber } from '../../../core/common/soqlValidator.js';
import { logger } from '../../../logger.js';

/**
 * The keys one statement asks for, as a run's gate counts them: 200, or as
 * many as 4,000 characters hold (`keyBatches`) — 181 of a record id's length,
 * the key clones are matched by most.
 */
const KEYS_A_STATEMENT = 180;

/** The requests that ask a target which of `rows` it holds, before their write. */
export function heldReadsOf(rows: number): number {
  return Math.ceil(rows / KEYS_A_STATEMENT);
}

/**
 * Whether the rows of an object an upsert keys are asked for before their
 * write: it has a field a write sets that only an insert may, or a status the
 * platform does not set back. What a run's gate counts the reads of.
 */
export function asksWhatIsHeld(
  objectApiName: string,
  fields: readonly { createable?: boolean; updateable?: boolean }[],
): boolean {
  return (
    DELETED_PAST_DRAFT.has(objectApiName) ||
    fields.some((field) => field.createable === true && field.updateable === false)
  );
}

/** The rows of one upsert, and what their target says of itself. */
export interface UpsertedOverInput {
  objectApiName: string;
  /** The external id the rows are upserted by; none, they are inserted. */
  key: string | undefined;
  /** The rows as they are to be sent: those the target holds are changed in place. */
  rows: Record<string, unknown>[];
  /** The object's fields as the target describes them; none when it would not. */
  fields: readonly Pick<FieldInfo, 'name' | 'type' | 'updateable' | 'caseSensitive'>[] | undefined;
  /** The target's statuses of the object and their categories, for one whose status has a lifecycle. */
  statuses: () => Promise<StatusCategories | undefined>;
  /** Query the target. */
  query: (soql: string) => Promise<Record<string, unknown>[]>;
}

/** What fitting the rows of one upsert came to. */
export interface FittedToHeld {
  /**
   * The rows, by index, whose status goes as it now stands: they are not to
   * start as drafts, and owe no status.
   */
  statusAsSent: ReadonlySet<number>;
  /** Why the target would not say which of the rows it holds, in its words, when it would not. */
  unread?: string;
}

/** Say, before the rows of `objectApiName` go, that the target would not say which it holds. */
export function sayHeldUnread(
  onProgress: (event: ForgeProgressEvent) => void,
  objectApiName: string,
  unread: string | undefined,
): void {
  if (unread === undefined) return;
  onProgress({
    objectName: objectApiName,
    status: 'running',
    progress: 50,
    message:
      `Which ${objectApiName} records the target already holds could not be read (${unread}): ` +
      'its rows go as read, and the target may refuse those it holds',
  });
}

/** What the target refuses an update with for what only an insert sets, or a status set back. */
const REFUSED_FOR_WANT_OF_THE_READ = /INVALID_FIELD_FOR_INSERT_UPDATE|FAILED_ACTIVATION/;

/**
 * Add to each of `samples` the target refused for a value the read would have
 * had taken out why that value was sent, and what to do about it.
 */
export function explainRefusedUnread(
  samples: readonly ExecutionErrorSample[],
  objectApiName: string,
  unread: string | undefined,
): void {
  if (unread === undefined) return;
  for (const { messages } of samples) {
    if (!messages.some((message) => REFUSED_FOR_WANT_OF_THE_READ.test(message))) continue;
    messages.push(
      `The run could not read which ${objectApiName} records the target already holds ` +
        `(${unread}), so it sent this one with a value only a new record takes. Run the clone ` +
        'again once the target answers that read.',
    );
  }
}

/**
 * Take out of `rows` what the records the target holds would refuse: see the
 * module's header. A read the target refuses is answered as `unread`, and the
 * rows go as they are.
 */
export async function fitToTheRecordsHeld(input: UpsertedOverInput): Promise<FittedToHeld> {
  const { objectApiName, key, rows, fields } = input;
  const statusAsSent = new Set<number>();
  if (key === undefined || !fields) return { statusAsSent };
  const insertOnly = fields.filter((f) => f.updateable === false && f.name !== key);
  const statuses = DELETED_PAST_DRAFT.has(objectApiName) ? await input.statuses() : undefined;
  const pastDraft = (status: unknown): boolean =>
    statuses !== undefined && draftStartOf(status, statuses) !== undefined;
  const concerned = rows.filter(
    (row) => insertOnly.some((f) => row[f.name] !== undefined) || pastDraft(row['Status']),
  );
  if (concerned.length === 0) return { statusAsSent };

  const field = fields.find((f) => f.name === key);
  // A statement compares a number bare.
  const isNumber = holdsNumbers(field?.type);
  /** A value of the key as the target compares it: letter case counts only where it says so. */
  const compared = (value: unknown): string | undefined => {
    const text = upsertKeyValue(value);
    if (text === undefined) return undefined;
    if (isNumber) return String(Number(text));
    return field?.caseSensitive === true ? text : text.toLowerCase();
  };
  const held = new Map<string, Record<string, unknown>>();
  const values = concerned.flatMap((row) => upsertKeyValue(row[key]) ?? []);
  const literal = (value: string): string =>
    (isNumber ? soqlNumber(value) : undefined) ?? soqlLiteral(value);
  try {
    for (const batch of keyBatches(values)) {
      const found = await input.query(
        `SELECT Id, ${assertSoqlIdentifier(key)}${statuses ? ', Status' : ''} ` +
          `FROM ${assertSoqlIdentifier(objectApiName)} ` +
          `WHERE ${key} IN (${batch.map(literal).join(', ')})`,
      );
      for (const record of found) {
        const value = compared(record[key]);
        if (value !== undefined) held.set(value, record);
      }
    }
  } catch (err) {
    const unread = extractErrorMessage(err);
    logger.warn(
      `[forge] upsert: which records of ${objectApiName} the target holds could not be read — ` +
        `its rows go as read: ${unread}`,
    );
    return { statusAsSent, unread };
  }

  rows.forEach((row, index) => {
    const value = compared(row[key]);
    const record = value === undefined ? undefined : held.get(value);
    if (!record) return;
    for (const { name } of insertOnly) delete row[name];
    if (!pastDraft(row['Status']) || !pastDraft(record['Status'])) return;
    statusAsSent.add(index);
    if (row['Status'] === record['Status']) delete row['Status'];
  });
  return { statusAsSent };
}

/**
 * Records past Draft set back to Draft before they are deleted, and given
 * back the status they had when they stay: an activated order keeps its
 * products and itself from being deleted — "unable to modify activated
 * order" — and set back to Draft through the API it is deleted (P8, live).
 */

import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { monotonicNow } from '../common/monotonic.js';
import { OrgClock, type TellsTime } from '../common/orgClock.js';
import {
  DELETED_PAST_DRAFT,
  STATUS_LIFECYCLES,
  statusCategories,
  type StatusCategories,
} from '../common/platformRecords.js';
import {
  CHANGED_EACH_TIME,
  orgDateOf,
  readFrom,
  updateUnlessChanged,
  type RecordRead,
  type WriteCondition,
} from '../common/updateUnlessChanged.js';
import { readRecordsById, RECORDS_PER_CALL } from '../../modules/dataops/RecordRemoval.js';
import { describeError, queryOf, writeResultSchema, type DeletionOrg } from './deleteRecords.js';
import type { LookBefore } from './unlessChanged.js';

/** A record {@link backToDraft} set to Draft, and the status it had. */
export interface Drafted {
  objectApiName: string;
  id: string;
  /** The Draft status it was set to. */
  draft: string;
  /** The status it had, and gets back if it stays in the org. */
  status: string;
  /** Why the org did not set it to Draft, in its words; absent when it did. */
  refused?: string;
}

/** The records of some objects, a page of ids at a time, as a delete is handed them. */
export interface IdPages {
  pages(objectApiName: string): AsyncIterable<readonly string[]>;
}

/**
 * Those of `objects` whose records past Draft a removal sets back to Draft
 * before it deletes them ({@link backToDraft}), and gives back their status
 * when it keeps them: what fires on their update fires then too.
 */
export function setBackToDraftOf(objects: readonly string[]): string[] {
  return objects.filter(
    (objectApiName) =>
      STATUS_LIFECYCLES[objectApiName] !== undefined && !DELETED_PAST_DRAFT.has(objectApiName),
  );
}

/**
 * Return to a Draft status, before anything is deleted, the records of an
 * object with a status lifecycle — an order — that are past Draft and set to
 * go. A contract is left as it stands: the org deletes an activated one, and
 * would not set it back to Draft (`DELETED_PAST_DRAFT`).
 *
 * An activated order keeps its products and itself from being deleted —
 * "unable to modify activated order" — and a clone now writes orders back as
 * the source held them, activated ones included. The Frozen purge learnt it
 * first. Only a record meant to be deleted is touched: one kept — changed
 * since a run, or held for a record that stays (`held`) — is left as it is.
 * The delete that follows a refusal here says the order is activated, never
 * why it still is: the reason is kept with the record, and
 * {@link putBackStatuses} says it once the record stays.
 *
 * Which records stay is only known once the deletes are through — an item the
 * org refuses holds its order — so each record set to Draft is handed back
 * with the status it had, for {@link putBackStatuses}. Stopped, it sets
 * nothing more.
 *
 * One someone changed since the pass read it stays, and is left as it is too:
 * set to Draft, it was dated as the pass's own, and went with their change.
 *
 * @param org - The org; its `staying` says which of them someone changed.
 * @param goes - Whether the record is still in the org and not kept as changed.
 * @param held - Of some records of an object about to be set to Draft, the
 *   keys of those records that stay hang from: they stay too, as they are.
 * @param drafting - Told of the records about to be set to Draft, before the
 *   org is asked: where a journal keeps the status each had. Stopped by then,
 *   the org is not asked.
 */
export async function backToDraft(
  org: Pick<DeletionOrg, 'query' | 'update'> & Partial<Pick<LookBefore, 'staying'>>,
  order: ReadonlyArray<{ readonly objectApiName: string }>,
  records: IdPages,
  goes: (objectApiName: string, id: string) => boolean,
  stopped: () => boolean,
  held: (objectApiName: string, candidates: readonly string[]) => Promise<ReadonlySet<string>>,
  drafting?: (records: readonly Drafted[]) => Promise<void>,
): Promise<{ drafted: Drafted[]; cancelled: boolean }> {
  const query = queryOf(org);
  const drafted: Drafted[] = [];
  for (const { objectApiName } of order) {
    const lifecycle = STATUS_LIFECYCLES[objectApiName];
    if (!lifecycle || DELETED_PAST_DRAFT.has(objectApiName)) continue;
    /** The object's statuses, read once its first page holds a record to set back. */
    let categories: StatusCategories | undefined;
    for await (const page of records.pages(objectApiName)) {
      const candidates = page.filter((id) => goes(objectApiName, id));
      if (candidates.length === 0) continue;
      if (stopped()) return { drafted, cancelled: true };
      categories ??= await statusCategories(query, lifecycle);
      const known = categories;
      const draft = known?.draft;
      if (!known || !draft) break;
      const kept = await held(objectApiName, candidates);
      let rows: Array<Record<string, unknown>>;
      try {
        rows = await readRecordsById(org, objectApiName, ['Status'], candidates);
      } catch {
        continue;
      }
      const pastDraft = rows
        .filter((row) => typeof row.Id === 'string' && !kept.has(row.Id.slice(0, 15)))
        .filter((row) => {
          const category = known.categoryOf.get(String(row.Status));
          return category !== undefined && category !== 'Draft';
        })
        .map((row) => ({ objectApiName, id: String(row.Id), draft, status: String(row.Status) }));
      for (let at = 0; at < pastDraft.length; at += RECORDS_PER_CALL) {
        if (stopped()) return { drafted, cancelled: true };
        const batch = await unchangedOf(org, pastDraft.slice(at, at + RECORDS_PER_CALL));
        if (batch.length === 0) continue;
        if (drafting) {
          await drafting(batch);
          if (stopped()) return { drafted, cancelled: true };
        }
        // Kept before the call: an update the org applied without answering is
        // put back all the same.
        const sent: Drafted[] = batch;
        drafted.push(...sent);
        const updated = await updateAnswers(
          org,
          objectApiName,
          sent.map(({ id }) => ({ Id: id, Status: draft })),
        );
        sent.forEach((record, index) => {
          const why = refusalOf(updated[index]);
          if (why !== undefined) record.refused = why;
        });
      }
    }
  }
  return { drafted, cancelled: false };
}

/**
 * Of `records`, all of one object, those nobody changed since the pass read
 * them: none when the org no more answers, which their deletes then say.
 */
async function unchangedOf(
  org: Partial<Pick<LookBefore, 'staying'>>,
  records: Drafted[],
): Promise<Drafted[]> {
  if (!org.staying) return records;
  try {
    const ids = records.map(({ id }) => id);
    const changed = await org.staying(records[0].objectApiName, ids);
    return records.filter(({ id }) => !changed.has(id));
  } catch {
    return [];
  }
}

/** What the org answered an update of `rows`, row by row: one that threw refused them all. */
async function updateAnswers(
  org: Pick<DeletionOrg, 'update'>,
  objectApiName: string,
  rows: Array<Record<string, unknown>>,
): Promise<unknown[]> {
  try {
    return await update(org, objectApiName, rows);
  } catch (err: unknown) {
    return rows.map(() => ({ success: false, errors: [extractErrorMessage(err)] }));
  }
}

/** Update `rows`, held to `condition` when one is given, and answer row by row. */
async function update(
  org: Pick<DeletionOrg, 'update'>,
  objectApiName: string,
  rows: Array<Record<string, unknown>>,
  condition?: WriteCondition,
): Promise<unknown[]> {
  const answer: unknown = await org.update(objectApiName, rows, condition);
  return Array.isArray(answer) ? answer : [answer];
}

/** Why the org refused a row, in its words; undefined of one it took. */
function refusalOf(answer: unknown): string | undefined {
  const row = writeResultSchema.safeParse(answer);
  if (row.success && row.data.success) return undefined;
  const errors = row.success ? (row.data.errors ?? []) : [];
  return errors.length > 0 ? describeError(errors[0]) : 'The org gave no reason.';
}

/** How {@link putBackStatuses} says what it did. */
export interface PutBackHooks {
  /**
   * Say something of an object's records on its result.
   *
   * @param failed - Whether a record of it was left in Draft.
   * @param record - The record it is said of, when it is said of one.
   */
  note: (objectApiName: string, reason: string, failed: boolean, record?: Drafted) => void;
  /** Told of a record that has the status it had before anything was sent of it. */
  standing?: (record: Drafted) => void;
}

/**
 * `reason`, said of `record` by its id, or, said of an object's records as a
 * whole, followed by the id and the status before of each of `drafted` of
 * that object: a record a run left in Draft is never left unnamed.
 */
export function namedDraftNote(
  objectApiName: string,
  reason: string,
  record: Drafted | undefined,
  drafted: readonly Drafted[],
): string {
  if (record) return `${objectApiName} ${record.id}: ${reason}`;
  const each = drafted
    .filter((one) => one.objectApiName === objectApiName)
    .map((one) => `${one.id} (${one.status})`);
  if (each.length === 0) return `${objectApiName}: ${reason}`;
  // A reason that ends on what the org answered may have no full stop of its own.
  const ended = /[.!?]$/u.test(reason) ? reason : `${reason}.`;
  return `${objectApiName}: ${ended} Set to Draft, with the status each had: ${each.join(', ')}.`;
}

/**
 * Give each record {@link backToDraft} set to Draft that a delete leaves in
 * the org — kept, refused, or not reached — the status it had, and say so on
 * its object, whether the org took it back or not.
 *
 * Set to Draft before any delete, an order was then held by an item the org
 * refused, or refused itself, or the removal was cancelled before its turn:
 * it stayed in the org deactivated, and nothing said so. A record set to
 * Draft to which someone gave another status since is left as they left it,
 * between the read of its status and the write too (`updateUnlessChanged`).
 * One the org never set to Draft, a validation rule in the way, stays
 * activated: why is said too, as its delete's refusal does not say it.
 *
 * @param clock - The clock of the org, when it was read already.
 */
export async function putBackStatuses(
  org: Pick<DeletionOrg, 'query' | 'update'> & TellsTime,
  drafted: readonly Drafted[],
  hooks: PutBackHooks,
  clock = new OrgClock(org),
): Promise<void> {
  const objects = [...new Set(drafted.map((record) => record.objectApiName))];
  for (const objectApiName of objects) {
    const records = drafted.filter((record) => record.objectApiName === objectApiName);
    const byKey = new Map(records.map((record) => [record.id.slice(0, 15), record]));
    const read = (of: readonly Drafted[]): Promise<Array<Record<string, unknown>>> =>
      readRecordsById(
        org,
        objectApiName,
        ['Status', 'LastModifiedDate'],
        of.map(({ id }) => id),
      );
    const began = monotonicNow();
    let rows: Array<Record<string, unknown>>;
    try {
      rows = await read(records);
    } catch (err: unknown) {
      hooks.note(
        objectApiName,
        `Status set to ${records[0].draft} for the delete, and not read back to be restored: ${extractErrorMessage(err)}`,
        true,
      );
      continue;
    }
    const recordOf = (row: Record<string, unknown>): Drafted | undefined =>
      typeof row.Id === 'string' ? byKey.get(row.Id.slice(0, 15)) : undefined;
    for (const row of rows) {
      const record = recordOf(row);
      if (record !== undefined && row.Status === record.status) hooks.standing?.(record);
      if (record?.refused === undefined || row.Status !== record.status) continue;
      hooks.note(
        objectApiName,
        `Not set back to ${record.draft} for the delete, and still ${record.status}: the org ` +
          `refused it — ${record.refused}`,
        false,
        record,
      );
    }
    /** What `found` says of each record: past Draft again, the status it has is someone's. */
    const standing = (
      found: ReadonlyArray<Record<string, unknown>>,
    ): Map<Drafted, RecordRead<'given another'>> =>
      new Map(
        found.flatMap((row) => {
          const record = recordOf(row);
          if (!record) return [];
          const at = orgDateOf(row);
          return [
            [record, { at, ...(row.Status === record.draft ? {} : { theirs: 'given another' }) }],
          ];
        }),
      );
    const first = standing(rows);
    const inDraft = [...first].flatMap(([record, { theirs }]) => (theirs ? [] : [record]));
    for (let at = 0; at < inDraft.length; at += RECORDS_PER_CALL) {
      const batch = inDraft.slice(at, at + RECORDS_PER_CALL);
      const outcomes = await updateUnlessChanged<Drafted, unknown, 'given another'>({
        rows: batch,
        clock,
        givesBack: true,
        read: { began, of: first },
        readAgain: (again) => readFrom(async () => standing(await read(again))),
        send: (sent, condition) =>
          update(
            org,
            objectApiName,
            sent.map(({ id, status }) => ({ Id: id, Status: status })),
            condition,
          ),
      });
      for (const record of batch) {
        const { draft, status } = record;
        const outcome = outcomes.get(record);
        if (outcome === undefined || 'theirs' in outcome) continue;
        const reason =
          'answer' in outcome
            ? refusalOf(outcome.answer)
            : 'changing' in outcome
              ? CHANGED_EACH_TIME
              : extractErrorMessage('failed' in outcome ? outcome.failed : outcome.unread);
        hooks.note(
          objectApiName,
          reason === undefined
            ? `Status set to ${draft} for the delete, then back to ${status}.`
            : `Status set to ${draft} for the delete, and left there: the org refused ${status} back — ${reason}`,
          reason !== undefined,
          record,
        );
      }
    }
  }
}

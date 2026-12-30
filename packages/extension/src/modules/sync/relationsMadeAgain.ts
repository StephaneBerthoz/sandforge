/**
 * Making again, as a run is removed, the relations of contacts to other
 * accounts that went with the accounts and the contacts it deleted
 * (`relationsTaken.ts`), of which the recycle bin gives none back once both
 * ends of it were deleted.
 *
 * A person made most of them by hand: the removal brought the contact and the
 * account back, and the relation, its role and its dates stayed lost. Each is
 * a new record of the same contact and account, with what the run kept of it,
 * under a new id, once every undelete is through and both its ends are back.
 * A contact has one relation to an account at most: one it has already, given
 * back by the org or made since, is not made twice, and what a person wrote on
 * it stays. One whose contact or account is not back waits for the next removal
 * while any other record of the run is still to bring back, and is gone for
 * good once none is.
 */

import { limitCauseOf, recordWriteHeaders, type ForgeRemovalSteps } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  allowedFor,
  limitNoteText,
  limitSplitting,
  sendSplittingOnLimits,
  type CallKey,
} from '../../core/common/governorLimit.js';
import { ACCOUNT, ACCOUNT_CONTACT_RELATION, CONTACT } from '../../core/common/platformRecords.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { saveAnswersOf, type SaveAnswer } from '../checkpoint/saveAnswers.js';
import { idLists, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import { CLOCK_LEEWAY_MS, type RemovalOrg } from '../forge/ForgeRunRemoval.js';
import type { SyncRunKept, SyncRunRemovalState, SyncUndeleteObject } from './SyncRunCreations.js';
import type { SyncUndeleteOutcome } from './SyncRunUndelete.js';
import { orgAheadOf, stampsWritten, writerOnce, type BackupReader } from './SyncRunRestore.js';
import { callOfRecord, type CallStillRunning } from './unansweredCalls.js';

/** Creates records of an object: jsforce's `sobject.create`. */
export type CreateCall = (
  objectApiName: string,
  records: Array<Record<string, unknown>>,
) => Promise<unknown>;

/** {@link CreateCall} over a jsforce connection, its records written as every other of SandForge's. */
export function createCallOver(conn: {
  sobject(objectApiName: string): {
    create(
      records: Array<Record<string, unknown>>,
      options: { headers: Record<string, string> },
    ): Promise<unknown>;
  };
}): CreateCall {
  return (objectApiName, records) =>
    conn.sobject(objectApiName).create(records, { headers: recordWriteHeaders() });
}

/**
 * The steps of a removal over what its run deleted: undeleted, and those of
 * them the recycle bin gives back no more made again.
 */
export function bringBackSteps(
  plan: readonly SyncUndeleteObject[],
): Pick<ForgeRemovalSteps, 'bringBack' | 'recreate'> {
  const names = (objects: readonly SyncUndeleteObject[]): string[] => [
    ...new Set(objects.map(({ objectApiName }) => objectApiName)),
  ];
  const recreate = names(plan.filter(({ madeAgain = 0 }) => madeAgain > 0));
  return { bringBack: names(plan), ...(recreate.length > 0 ? { recreate } : {}) };
}

/**
 * A run as its backup still holds it: without the relations its removal
 * could make again once the backup that kept what they held was deleted. The
 * retention takes a run's backup at its age, whatever the run's file says.
 *
 * @param metaOf - A backup's metadata by its id; undefined once it is gone.
 */
export function withRelationsStillKept<T extends Pick<SyncRunKept, 'relationsKept'>>(
  run: T,
  metaOf: (backupId: string) => unknown,
): T {
  if (!run.relationsKept || metaOf(run.relationsKept.backup) !== undefined) return run;
  const rest = { ...run };
  delete rest.relationsKept;
  return rest;
}

/** What making a run's relations again is given. */
export interface RelationsAgainInput {
  org: Pick<RemovalOrg, 'query' | 'serverTime'> & Partial<Pick<RemovalOrg, 'userId' | 'noted'>>;
  /** What the removal's undeletes did, and left deleted. */
  undeleted: SyncUndeleteOutcome;
  /** Which relations the run kept, and in which backup. */
  kept: SyncRunKept['relationsKept'];
  /** Reads that backup; absent, none is made again, and they stay to make. */
  backups?: BackupReader;
  /** Absent, none is made again, and they stay to make. */
  create?: CreateCall;
  /** The deletes of the run the org may still be running: what they name is left alone. */
  stillRunning?: readonly CallStillRunning[];
  /** The records whose new date it says back, as `SyncUndeleteInput.stampsFor`. */
  stampsFor?: (id: string) => boolean;
  /** Stops it before its next call to the org. */
  signal?: AbortSignal;
}

/** Why records were refused, a few of each. */
const REASONS_KEPT = 5;

/** What is said of a relation whose contact or account is still deleted, for now. */
const END_NOT_BACK =
  'Its contact or its account is not back yet: the next removal of the run makes it again.';
/** What is said of one whose contact or account is gone for good. */
const END_GONE = 'Its contact or its account is no longer in the org: it cannot be made again.';
/** What is said of one the backup holds no more. */
const NOT_KEPT =
  'The backup that kept what it held has been deleted since the run: it cannot be made again.';

const keyOf = (id: string): string => id.slice(0, 15);

/** A relation to make again: its contact, its account, and every value the run kept of it. */
interface Relation {
  contact: string;
  account: string;
  values: Record<string, unknown>;
}

/** One to make, under the id the run kept it by. */
interface Making {
  id: string;
  relation: Relation;
}

/** What the sizes of its calls are kept under. */
const MADE_AGAIN: CallKey = { objectApiName: ACCOUNT_CONTACT_RELATION, op: 'insert' };
/** What a call that makes some is noted as while it is out. */
const MADE = { objectApiName: ACCOUNT_CONTACT_RELATION, doing: 'insert' } as const;

const pairOf = ({ contact, account }: Pick<Relation, 'contact' | 'account'>): string =>
  `${keyOf(contact)} ${keyOf(account)}`;

/** What the run kept of the relations `keys`: read whole before its last deletes, the last counts. */
async function relationsKept(
  backups: BackupReader,
  backup: string,
  keys: ReadonlySet<string>,
): Promise<Map<string, Relation>> {
  const relations = new Map<string, Relation>();
  const batches = await backups.batches(backup, ACCOUNT_CONTACT_RELATION, RECORDS_PER_CALL);
  for await (const batch of batches ?? []) {
    for (const { Id: id, ...record } of batch as Array<Record<string, unknown>>) {
      const { ContactId: contact, AccountId: account } = record;
      if (typeof id !== 'string' || !keys.has(keyOf(id))) continue;
      // What the run wrote over of one is kept without its contact and account.
      if (typeof contact !== 'string' || typeof account !== 'string') continue;
      const values = Object.fromEntries(
        Object.entries(record).filter(([, value]) => value !== null && value !== undefined),
      );
      relations.set(keyOf(id), { contact, account, values });
    }
  }
  return relations;
}

/** The records of an object whose `column` is one of `ids`, as the org holds them now. */
async function readNow(
  org: Pick<RemovalOrg, 'query'>,
  objectApiName: string,
  columns: readonly string[],
  column: string,
  ids: readonly string[],
): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  const select = columns.map((name) => assertSoqlIdentifier(name)).join(', ');
  for (const list of idLists([...new Set(ids)], RECORDS_PER_CALL)) {
    const { records } = await org.query(
      `SELECT ${select} FROM ${assertSoqlIdentifier(objectApiName)} WHERE ${column} IN (${list})`,
    );
    for (const row of records) rows.push(row as Record<string, unknown>);
  }
  return rows;
}

/** What became of one relation the undeletes left deleted. */
type Became = 'madeAgain' | 'alreadyBack' | 'refused' | 'goneForGood' | 'notReached';

/**
 * Make again the relations the undeletes of a removal left deleted, and
 * answer what those did with them told apart: made again, back already, still
 * to make — refused, not reached, their contact or account not back yet —, or
 * gone for good. See the module's comment.
 */
export async function relationsMadeAgain(input: RelationsAgainInput): Promise<SyncUndeleteOutcome> {
  const { undeleted, kept, org, create, backups, signal, stampsFor } = input;
  const of = undeleted.objects.findIndex(
    ({ objectApiName }) => objectApiName === ACCOUNT_CONTACT_RELATION,
  );
  if (!kept || of < 0) return undeleted;
  const named = new Set(kept.ids.map(keyOf));
  const underway = callOfRecord(input.stillRunning);
  const toMake = (id: string): boolean => named.has(keyOf(id)) && !underway.has(keyOf(id));
  const goneBefore = (undeleted.gone ?? []).filter(toMake);
  const missing = [...undeleted.left.filter(toMake), ...goneBefore];
  if (missing.length === 0) return undeleted;

  const became = new Map<string, Became>();
  const reasons = new Set<string>();
  const madeAgain: Record<string, string> = {};
  let stamps: Record<string, string> = {};
  let wrote = false;
  const settle = (ids: readonly string[], what: Became, why?: string): void => {
    for (const id of ids) became.set(keyOf(id), what);
    if (why !== undefined && ids.length > 0) reasons.add(why);
  };
  const stopped = (): boolean => undeleted.cancelled || signal?.aborted === true;

  if (stopped()) settle(missing, 'notReached');
  else if (!create || !backups) {
    settle(missing, 'refused', 'It could not be made again here: the next removal of the run can.');
  } else {
    try {
      const relations = await relationsKept(backups, kept.backup, new Set(missing.map(keyOf)));
      const all = [...relations.values()];
      const present = async (objectApiName: string, ids: readonly string[]): Promise<Set<string>> =>
        new Set(
          (await readNow(org, objectApiName, ['Id'], 'Id', ids)).map(({ Id: id }) =>
            keyOf(String(id)),
          ),
        );
      const contacts = await present(
        CONTACT,
        all.map(({ contact }) => contact),
      );
      const accounts = await present(
        ACCOUNT,
        all.map(({ account }) => account),
      );
      /** The relations the contacts have now, by contact and account. */
      const has = new Set(
        (
          await readNow(
            org,
            ACCOUNT_CONTACT_RELATION,
            ['Id', 'ContactId', 'AccountId'],
            'ContactId',
            all.map(({ contact }) => contact),
          )
        ).map(({ ContactId: contact, AccountId: account }) =>
          pairOf({ contact: String(contact), account: String(account) }),
        ),
      );
      const toComeBack = new Set(undeleted.left.map(keyOf));
      /**
       * Whether the next removal has other records to bring back. A contact
       * that went with its account is named nowhere when the run deleted no
       * contact: only its account is left to come back, and brings it along.
       */
      const othersToCome = [...toComeBack].some((key) => !named.has(key));
      const making: Making[] = [];
      for (const id of missing) {
        const relation = relations.get(keyOf(id));
        if (!relation) {
          // One another undelete may bring back yet stays for the next removal to look at.
          settle([id], toComeBack.has(keyOf(id)) ? 'refused' : 'goneForGood', NOT_KEPT);
          continue;
        }
        const { contact, account } = relation;
        if (!contacts.has(keyOf(contact)) || !accounts.has(keyOf(account))) {
          settle(
            [id],
            othersToCome ? 'refused' : 'goneForGood',
            othersToCome ? END_NOT_BACK : END_GONE,
          );
        } else if (has.has(pairOf(relation))) settle([id], 'alreadyBack');
        else {
          has.add(pairOf(relation));
          making.push({ id, relation });
        }
      }
      const from = Date.now() + (await orgAheadOf(org)) - CLOCK_LEEWAY_MS;
      const { sizes, allowance } = limitSplitting();
      await sendSplittingOnLimits<Making, SaveAnswer & { lost?: true }>(stopped() ? [] : making, {
        key: MADE_AGAIN,
        sizes,
        allowance,
        beforeEachSend: () => (stopped() ? 'stop' : undefined),
        send: async (part) => {
          wrote = true;
          try {
            const rows = part.map(({ relation }) => ({ ...relation.values }));
            const make = (): Promise<unknown> => create(ACCOUNT_CONTACT_RELATION, rows);
            const { noted } = org;
            const answer = await (noted ? noted({ ...MADE, rows: rows.length }, make) : make());
            return { answers: saveAnswersOf(answer) };
          } catch (err: unknown) {
            // It may have gone through all the same: the next removal finds the pair then.
            const error = extractErrorMessage(err);
            return { answers: part.map(() => ({ success: false, error, lost: true })) };
          }
        },
        limited: (answer) =>
          answer?.error !== undefined && !answer.lost ? limitCauseOf([answer.error]) : undefined,
        settle: (part, answers, again, notes) =>
          part.forEach(({ id }, place) => {
            const answer = answers.at(place);
            if (again.has(place)) return;
            if (answer?.success === true && answer.id !== undefined) {
              madeAgain[id] = answer.id;
              settle([id], 'madeAgain');
              return;
            }
            settle([id], 'refused', answer?.error ?? 'The org gave no reason.');
            const note = notes.get(place);
            if (note !== undefined) {
              reasons.add(limitNoteText(note, allowedFor(allowance, MADE_AGAIN), 'removal'));
            }
          }),
      });
      const ofAll = making.map(({ id }) => id);
      settle(
        ofAll.filter((id) => !became.has(keyOf(id))),
        'notReached',
      );
      const stamped = Object.entries(madeAgain).flatMap(([was, id]) =>
        stampsFor?.(was) ? [id] : [],
      );
      stamps = await stampsWritten(org, ACCOUNT_CONTACT_RELATION, stamped, from, writerOnce(org));
    } catch (err: unknown) {
      settle(
        missing.filter((id) => !became.has(keyOf(id))),
        'refused',
        `What the run kept of it could not be read: ${extractErrorMessage(err)}`,
      );
    }
  }
  return settled({ undeleted, of, missing, goneBefore, became, reasons, madeAgain, stamps, wrote });
}

/** What the undeletes did, once what became of the relations they left is told in it. */
function settled({
  undeleted,
  of,
  missing,
  goneBefore,
  became,
  reasons,
  madeAgain,
  stamps,
  wrote,
}: {
  undeleted: SyncUndeleteOutcome;
  of: number;
  missing: readonly string[];
  goneBefore: readonly string[];
  became: ReadonlyMap<string, Became>;
  reasons: ReadonlySet<string>;
  madeAgain: Record<string, string>;
  stamps: Record<string, string>;
  wrote: boolean;
}): SyncUndeleteOutcome {
  const before = undeleted.objects[of];
  const count = (what: Became): number =>
    missing.filter((id) => became.get(keyOf(id)) === what).length;
  // Counted so far as gone, or as the undelete left them: refused, or not reached once stopped.
  const left = missing.length - goneBefore.length;
  const notReached = Math.min(left, before.notReached ?? 0);
  const refused = before.refused - (left - notReached);
  const goneForGood = before.goneForGood - goneBefore.length;
  const others = refused + goneForGood > 0 ? before.reasons : [];
  const still = (before.notReached ?? 0) - notReached + count('notReached');
  const made = count('madeAgain');
  const counted = { ...before };
  delete counted.notReached;
  const objects = [...undeleted.objects];
  objects[of] = {
    ...counted,
    alreadyBack: before.alreadyBack + count('alreadyBack'),
    refused: refused + count('refused'),
    goneForGood: goneForGood + count('goneForGood'),
    ...(made > 0 ? { madeAgain: made } : {}),
    ...(still > 0 ? { notReached: still } : {}),
    reasons: [...new Set([...reasons, ...others])].slice(0, REASONS_KEPT),
  };
  const among = new Set(missing.map(keyOf));
  const besides = (ids: readonly string[]): string[] => ids.filter((id) => !among.has(keyOf(id)));
  const toMake = missing.filter((id) =>
    ['refused', 'notReached'].includes(became.get(keyOf(id)) ?? 'refused'),
  );
  const gone = [
    ...besides(undeleted.gone ?? []),
    ...missing.filter((id) => became.get(keyOf(id)) === 'goneForGood'),
  ];
  return {
    ...undeleted,
    objects,
    left: [...besides(undeleted.left), ...toMake],
    gone,
    wrote: undeleted.wrote || wrote,
    cancelled: undeleted.cancelled || count('notReached') > 0,
    stamps: { ...undeleted.stamps, ...stamps },
    ...(Object.keys(madeAgain).length > 0 ? { madeAgain } : {}),
  };
}

/** An earlier run of the target a removal tells of what it gave back: its id, and the keys of what it names. */
export interface EarlierRun {
  runId: string;
  keys: Set<string>;
}

/**
 * Tell the earlier runs of the target that wrote one of the relations made
 * again its new id, by which their own removal finds it: it would have looked
 * for the one the later run deleted, and left the new one in the org.
 *
 * @returns The id each new one had, by key: what the later run's file knows it by.
 */
export async function tellMadeAgain(
  store: {
    updateRemoval(
      runId: string,
      change: (state: SyncRunRemovalState) => SyncRunRemovalState,
    ): Promise<void>;
  },
  earlier: readonly EarlierRun[],
  madeAgain: Readonly<Record<string, string>> = {},
): Promise<{ was: ReadonlyMap<string, string>; notes: string[] }> {
  const made = Object.entries(madeAgain);
  const notes: string[] = [];
  for (const { runId, keys } of earlier) {
    const theirs = made.filter(([was]) => keys.has(keyOf(was)));
    if (theirs.length === 0) continue;
    for (const [, id] of theirs) keys.add(keyOf(id));
    try {
      await store.updateRemoval(runId, (state) => ({
        ...state,
        madeAgain: { ...state.madeAgain, ...Object.fromEntries(theirs) },
      }));
    } catch (err: unknown) {
      notes.push(
        `The new Ids of ${theirs.length} relation(s) the run ${runId} wrote could not be kept on ` +
          `it (${extractErrorMessage(err)}): its removal leaves them in the org.`,
      );
    }
  }
  return { was: new Map(made.map(([was, id]) => [keyOf(id), keyOf(was)])), notes };
}

/** `backups` as a run whose records were made again reads them: each under the id it has now. */
export function backupsAsMadeAgain(
  backups: BackupReader | undefined,
  madeAgain: Readonly<Record<string, string>> | undefined,
): BackupReader | undefined {
  if (!backups || !madeAgain) return backups;
  const now = new Map(Object.entries(madeAgain).map(([was, id]) => [keyOf(was), id]));
  return {
    batches: async (...asked) => {
      const batches = await backups.batches(...asked);
      if (batches === null) return null;
      return {
        async *[Symbol.asyncIterator]() {
          for await (const batch of batches) {
            yield batch.map((record) => {
              const id = typeof record.Id === 'string' ? now.get(keyOf(record.Id)) : undefined;
              return id === undefined ? record : { ...record, Id: id };
            });
          }
        },
      };
    },
  };
}

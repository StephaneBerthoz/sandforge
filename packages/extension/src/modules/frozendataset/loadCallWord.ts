/**
 * Settling a call of a Frozen load no answer came for at the person's word,
 * from the panel: one no sweep settles, its window dated by nothing, or
 * holding records nothing tells from someone's, or a Bulk API job the org can
 * no longer be asked about (`loadJobWord.ts`). The command line alone took
 * that word (`sandforge frozen remove … --accept-unread-call`), with a
 * configuration file to export first, while the card said the word was what
 * settled the call and every load of the same data stayed refused for it.
 *
 * Nothing is deleted. The word is taken under the guards the command line
 * takes it under: never while the org may still be running the call, nor for
 * records a sweep of the load would delete, nor as a user who may not see all
 * the call left. A call whose window holds nothing at all is settled by that
 * look, as the sweep's list settles it.
 */

import type { ForgeSweepListing, FrozenLoadCallResult } from '@sandforge/shared';
import { unseenIn } from '../../core/metadata/readAs.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { mayStillRunWords } from '../../core/common/callStillRunning.js';
import { removalOrg, type RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { createdRead } from '../seed/seedRunSweep.js';
import { callStillOut } from '../sync/callStillOut.js';
import {
  callResultOf,
  openCallsOfLoad,
  settleLoadCall,
  type LoadCallSettled,
} from './loadCallSettle.js';
import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import { settleLoadJobAtWord, type LoadJobWordGiven } from './loadJobWord.js';
import { loadCreatedRecords } from './loadRecords.js';
import { isCall } from './loadOpenCalls.js';
import type {
  RecordedLoad,
  SasReferenceIdMappingStore,
  StoppedCall,
} from './SasReferenceIdMappingStore.js';

/** What {@link settleLoadCallAtWord} is given. */
export interface LoadCallWord {
  store: Pick<SasReferenceIdMappingStore, 'settleCall'>;
  /** The call, as the load names it open. */
  stopped: StoppedCall;
  /** The records the load created, by object, as the sas names them. */
  created: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>;
  removal: Pick<RemovalOrg, 'serverTime' | 'queryDeleted' | 'query'>;
  /** Reads what a sweep of the load would delete, as its list does; nothing is written. */
  look: () => Promise<ForgeSweepListing | undefined>;
  /** The Bulk API threshold the writer goes by: see `mayBeAJob`. */
  bulkThreshold?: number;
  now?: () => Date;
}

/**
 * Settle the call at the person's word, or say why it stays named: `why` as a
 * removal's sweep gives it, for the page to word. Settled, the line says
 * whether the look settled it, nothing of the call being left, or the word.
 */
export async function settleLoadCallAtWord(input: LoadCallWord): Promise<LoadCallSettled> {
  const { stopped, created, removal } = input;
  const { rows, objectApiName } = stopped.call;
  const call =
    `the call of ${rows} ${objectApiName} row(s) ` +
    (stopped.call.broke ? 'that broke once it was out' : 'the load stopped during');
  const stays = (why: LoadCallSettled['why'], words: string): LoadCallSettled => ({
    settled: false,
    line: `${call} stays named: ${words}`,
    ...(why ? { why } : {}),
  });
  if (stopped.call.job !== undefined) {
    return stays(
      { code: 'job' },
      'it is a Bulk API job, read back by its id as its load is removed',
    );
  }
  try {
    // First of all: until the call has ended, nothing else read says anything of it.
    const out = await callStillOut({
      calls: [stopped.call],
      serverTime: () => removal.serverTime(),
      clock: stopped.datedBy?.clock,
      now: input.now,
    });
    if (out) {
      const { retryAt, leftMs } = out;
      return {
        ...stays({ code: 'stillRunning', retryAt }, mayStillRunWords(retryAt, leftMs)),
        retryAt,
      };
    }
    // Records of the load left in the org or its recycle bin: what a sweep
    // finds is to be read before the word settles anything.
    const names = created.some(({ ids }) => ids.length > 0);
    const dated =
      names &&
      (await createdRead(removal, created, undefined, undefined, 'ends')).written !== undefined;
    const looked = await throughItsWindow(input, dated);
    if (looked && 'stays' in looked) return looked.stays;
    const unseen = names || looked ? await unseenIn(removal, 'the org') : undefined;
    if (unseen !== undefined) {
      return stays(
        { code: 'unseen' },
        `${unseen}, and a record of the call it cannot see may still be there`,
      );
    }
    const by = looked?.empty ? 'sweep-list' : 'accepted';
    const settledAt = (input.now?.() ?? new Date()).toISOString();
    if (!(await input.store.settleCall(stopped.call, stopped.loadedAt, by, settledAt))) {
      return stays({ code: 'fileRefused' }, 'the sas could not take its mark');
    }
    return {
      settled: true,
      line: looked?.empty
        ? `${call} is settled: nothing of it is in its window`
        : `${call} is settled as you accepted: what it may have written stays in the org, in no ` +
          'file, and nothing names it again',
    };
  } catch (err: unknown) {
    const said = extractErrorMessage(err);
    return stays({ code: 'failed', said }, said);
  }
}

/** What a look through a window dated by nothing left in the org finds that the word cannot settle over. */
const STANDS_AGAINST_THE_WORD: ReadonlySet<string> = new Set(['left', 'stillRunning', 'unseen']);

/**
 * What the call's window holds of it, looked through as the sweep's list looks,
 * nothing written: undefined when nothing dates that window, or a load that
 * names no record any more could not be looked at — nothing then stands
 * against the word, as before its dates were kept. Records a sweep deletes
 * stand against it, and so does, while records of the load are left to date
 * the window, a look that did not go through.
 */
async function throughItsWindow(
  input: LoadCallWord,
  dated: boolean,
): Promise<{ stays: LoadCallSettled } | { empty: boolean } | undefined> {
  const { stopped } = input;
  if (!dated && !stopped.datedBy) return undefined;
  const found = await settleLoadCall({
    // Judged alone: nothing is written before the word is taken.
    store: { settleCall: async () => true },
    stopped,
    created: input.created,
    removal: input.removal,
    listing: await input.look(),
    by: 'sweep-list',
    ...(input.bulkThreshold !== undefined ? { bulkThreshold: input.bulkThreshold } : {}),
    ...(input.now ? { now: input.now } : {}),
  });
  if (found.settled) return { empty: true };
  const against = found.why !== undefined && STANDS_AGAINST_THE_WORD.has(found.why.code);
  return found.unchecked === undefined && (dated || against) ? { stays: found } : { empty: false };
}

/**
 * What the word a person gives on a call of a load does, as the page is
 * answered: the call settled, or why it stays named; or why there is nothing
 * to settle. A Bulk API job is read back by its id first
 * ({@link settleLoadJobAtWord}).
 *
 * @param reads - The org the load wrote to, connected once the call is found
 *   open, how its Bulk API jobs are read, and what a sweep of the load would
 *   delete there.
 */
export async function answerCallWord<Conn extends Parameters<typeof removalOrg>[0]>(
  store: Pick<
    SasReferenceIdMappingStore,
    'loadsToTakeBack' | 'isStale' | 'settleCall' | 'answerJob'
  >,
  asked: { loadedAt: string; objectApiName: string; at: string },
  reads: {
    connect: (orgId: string) => Promise<Conn>;
    jobsOf: (conn: Conn) => IngestJobReading;
    look: (conn: Conn, load: RecordedLoad) => Promise<ForgeSweepListing | undefined>;
    bulkThreshold: number;
  },
): Promise<{ loadedAt: string; call: FrozenLoadCallResult } | { code: string; message: string }> {
  const found = await callAskedOf(store, asked);
  if ('code' in found) return found;
  const { load, stopped } = found;
  const { bulkThreshold } = reads;
  const conn = await reads.connect(load.orgId);
  const removal = removalOrg(conn, 'frozen:remove:accept-call');
  const settled: LoadJobWordGiven =
    stopped.call.job !== undefined
      ? await settleLoadJobAtWord({
          store,
          stopped,
          conn: reads.jobsOf(conn),
          serverTime: () => removal.serverTime(),
        })
      : await settleLoadCallAtWord({
          store,
          stopped,
          created: loadCreatedRecords(load),
          removal,
          look: () => reads.look(conn, load),
          bulkThreshold,
        });
  return {
    loadedAt: load.endedAt,
    call: {
      ...callResultOf(stopped, settled, bulkThreshold),
      ...(settled.joined !== undefined ? { joined: settled.joined } : {}),
    },
  };
}

/**
 * The load a word names, and its call, as the store holds them open; or why
 * there is nothing to settle: the call open no more, or an org a refresh
 * replaced, which holds nothing of it.
 */
async function callAskedOf(
  store: Pick<SasReferenceIdMappingStore, 'loadsToTakeBack' | 'isStale'>,
  asked: { loadedAt: string; objectApiName: string; at: string },
): Promise<{ load: RecordedLoad; stopped: StoppedCall } | { code: string; message: string }> {
  const load = (await store.loadsToTakeBack()).find((one) => one.endedAt === asked.loadedAt);
  const stopped =
    load && openCallsOfLoad(load).find(({ call }) => isCall(call, asked.objectApiName, asked.at));
  if (!load || !stopped) {
    return {
      code: 'CALL_SETTLED',
      message: 'This load holds that call open no more: there is nothing left to settle.',
    };
  }
  if (await store.isStale()) {
    return {
      code: 'TARGET_REFRESHED',
      message:
        'The target org was refreshed after the load: nothing the call wrote is left in it, and ' +
        'no load is refused for it.',
    };
  }
  return { load, stopped };
}

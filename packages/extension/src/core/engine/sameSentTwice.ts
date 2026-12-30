/**
 * Sends a call again when the network broke it, where sending it twice comes
 * to the same as sending it once.
 *
 * An update sets the values it carries, whoever sent them before; a delete
 * takes away what is there, once. A call of either that broke on its way goes
 * again whatever became of it: never received, it is the first the org hears
 * of; received and its answer lost, it says again what was said. A run took
 * the second case for the end of the call, as it must of an insert, which
 * sent twice is written twice: one connection cut for a second left a lookup
 * empty, a status in Draft or a record undeleted, and nothing went back to it.
 *
 * What an insert may do is unchanged: it goes again only when what it threw
 * proves the org never had it (`whatTheWriteLeft`). Nor does a call go again to
 * a proxy that refused it for who calls, or for where it goes.
 *
 * An update that goes again after a wait may write over what someone changed
 * meanwhile. The connection looks before it sends one again
 * (`core/connection/sentAgain.ts`): it reads here which send it is of
 * ({@link sendUnderWay}), and does so whoever sends it, one it sends again of
 * itself included.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { mayLetItThroughLater, proxyRefusalOf } from '../common/orgNotReached.js';
import { SENT_AGAIN_WORDS, whatTheWriteLeft } from '../common/thrownWrite.js';
import { RetryStrategy } from './RetryStrategy.js';

/** Times a call the network broke is sent again, at most. */
export const RESENDS_OF_A_BROKEN_CALL = 3;

/** The wait before the first of those sends: doubled before each next one, up to half of it left to chance. */
export const BROKEN_CALL_RESEND_DELAY_MS = 2_000;

/** What became of the sends of a call before this one. */
export interface SentBefore {
  /** How many there were. */
  readonly resends: number;
  /** Whether the org may have carried one out: its answer was lost. */
  readonly answerLost: boolean;
  /** When the first one went, on this machine's clock, in epoch milliseconds. */
  readonly firstSentAt: number;
  /** When the last one whose answer was lost broke, by that clock; nothing when its sender alone knows of one. */
  readonly lostAt?: number;
  /** Whether the call went before at all, in these sends or in those of its sender's: see {@link sentSince}. */
  readonly went: boolean;
  /** As {@link EarlierSends.wentOnAt}. */
  readonly wentOnAt?: number;
}

/** The send under way, for the calls made from it. */
const underWay = new AsyncLocalStorage<SentBefore>();

/**
 * The send of {@link sendUntilAnswered} the caller is within: a call made from
 * it goes again with it, and of itself no more. Nothing outside of one.
 */
export function sendUnderWay(): SentBefore | undefined {
  return underWay.getStore();
}

/** What a sender that sends a call again, after all its sends here, knows of them. */
export interface EarlierSends {
  /** When the first one went, on this machine's clock, in epoch milliseconds. */
  readonly firstSentAt: number;
  /** Whether the org may have carried one out: its answer was lost. */
  readonly answerLost?: boolean;
  /**
   * When its sender went on to other calls, by the same clock: a change its own
   * user made from then on may be one of those, or what they set off.
   */
  readonly wentOnAt?: number;
}

const earlierSends = new AsyncLocalStorage<EarlierSends>();

/**
 * Do `work`, which sends again calls that went before as `earlier` says: what
 * someone did meanwhile to their records is looked at before they go, as when
 * a call goes again here.
 */
export function sentSince<T>(earlier: EarlierSends, work: () => T): T {
  return earlierSends.run(earlier, work);
}

/** Whether the calls made here went before, as their sender says: see {@link sentSince}. */
export function wentBefore(): boolean {
  return earlierSends.getStore() !== undefined;
}

/** Whether the work under way takes a record whoever changed it: see {@link takingChanged}. */
const taken = new AsyncLocalStorage<boolean>();

/**
 * Do `work`, whose deletes take a record even when someone changed it since:
 * what the request asked for, by including what changed. One that goes again
 * leaves none in the org for that.
 */
export function takingChanged<T>(work: () => T): T {
  return taken.run(true, work);
}

/** Whether the delete under way takes a record someone changed since it was first sent. */
export function takesChanged(): boolean {
  return taken.getStore() === true;
}

/**
 * Told that a call goes again, and whether the answer of a send before was
 * lost; awaited before it goes. One that rejects keeps the call from going.
 */
export type TellingAgain = (answerLost: boolean) => void | PromiseLike<unknown>;

/** Told each time a call made within goes again: see {@link tellingSendsAgain}. */
const sentAgainTo = new AsyncLocalStorage<TellingAgain>();

/**
 * Do `work`, telling `again` as each call the network broke within it goes
 * again: how long the org may run it counts from its last send. Within
 * another, both are told, the outer one first: a run's own file, then what
 * notes the call for the others.
 */
export function tellingSendsAgain<T>(again: TellingAgain, work: () => T): T {
  const outer = sentAgainTo.getStore();
  const both: TellingAgain = async (answerLost) => {
    await outer?.(answerLost);
    await again(answerLost);
  };
  return sentAgainTo.run(outer ? both : again, work);
}

/**
 * Said by a call made within {@link tellingSendsAgain} that comes to several
 * sends of its own, before each after the first: what notes the call dates it
 * by that one too, and waits for it from then on. The send before was
 * answered. That of an update created no record; that of an upsert may have,
 * so a sweep of a run stopped now looks from the first of them on. Throws, in
 * words that leave nothing of the send that follows in doubt, when it must not
 * go.
 */
export async function tellOneMoreSend(): Promise<void> {
  try {
    await sentAgainTo.getStore()?.(false);
  } catch (err: unknown) {
    throw new Error(extractErrorMessage(err));
  }
}

/** Whether the calls made here go again by their sender: see {@link sentAgainByItsSender}. */
const bySender = new AsyncLocalStorage<true>();

/**
 * Do `send`, a call its sender sends again itself when it never left, after a
 * wait it says: the connection does not wait before that, saying nothing.
 */
export function sentAgainByItsSender<T>(send: () => T): T {
  return bySender.run(true, send);
}

/** Whether the caller is within {@link sentAgainByItsSender}. */
export function goesAgainByItsSender(): boolean {
  return bySender.getStore() === true;
}

/** Which records the update under way fills in: see {@link fillingIn}. */
const filled = new AsyncLocalStorage<(id: string) => boolean>();

/**
 * Do `work`, whose updates give records the run created a value it still owes
 * them: the lookup a second pass sets. Such a field, empty in a record changed
 * since the update was first sent, waits for its value; of any other update,
 * it is one somebody emptied. `created` tells the records the run created by
 * the ids `work` sends, where it writes to others as well.
 */
export function fillingIn<T>(work: () => T, created: (id: string) => boolean = () => true): T {
  return filled.run(created, work);
}

/** Whether the update under way gives the record `id`, which the run created, what it owes it. */
export function fillsIn(id: string): boolean {
  return filled.getStore()?.(id) ?? false;
}

/** How a call goes again. */
export interface SendingAgain {
  /**
   * Whether the call comes to the same sent twice. One that does not — an
   * insert — goes again only when the org never had it.
   */
  readonly sameTwice: boolean;
  /** Times it goes again at most: {@link RESENDS_OF_A_BROKEN_CALL} unless told fewer. */
  readonly most?: number;
  /** Whether the run was stopped: nothing more is sent, nor waited for. */
  readonly stopped?: () => boolean;
  /** Told what broke the call before each wait, how long it is, and how many sends again came before. */
  readonly waiting?: (cause: unknown, delayMs: number, resends: number) => void;
  /** Told what broke the call as it goes again. */
  readonly goesAgain?: (cause: unknown) => void;
  /** Waits out the delay. */
  readonly wait?: (ms: number) => Promise<void>;
}

const BACKOFF = new RetryStrategy({ initialDelay: BROKEN_CALL_RESEND_DELAY_MS });

/** Wait `ms` milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A call sent again after its answer was lost, and that failed again: the org
 * may have carried the first one out, whatever the last one came to. It reads
 * as a call whose answer was lost (`whatTheWriteLeft`), and says both.
 */
class AnswerLostError extends Error {
  readonly code = 'ECONNRESET';

  constructor(lost: unknown, last: unknown) {
    super(`${extractErrorMessage(lost)}${SENT_AGAIN_WORDS}${extractErrorMessage(last)}`, {
      cause: last,
    });
    this.name = 'AnswerLostError';
  }
}

/** Whether `err` is of a call a proxy refuses for a reason that stays: sent again, it is refused again. */
function refusedForGood(err: unknown): boolean {
  const refused = proxyRefusalOf(err);
  return refused !== undefined && !mayLetItThroughLater(refused);
}

/** What a call that broke `last` throws, `lost` being what a send before it threw when its answer was lost. */
function thrownAfter(lost: { error: unknown } | undefined, last: unknown): unknown {
  if (!lost || lost.error === last) return last;
  if (extractErrorMessage(lost.error) === extractErrorMessage(last)) return lost.error;
  return new AnswerLostError(lost.error, last);
}

/**
 * Send a call through `send`, again while the network breaks it, up to
 * {@link RESENDS_OF_A_BROKEN_CALL} times, after a wait that doubles each time.
 * Throws what the last send threw; once an answer was lost, what it throws
 * says so, whatever the sends after it came to.
 */
export async function sendUntilAnswered<T>(
  send: (before: SentBefore) => Promise<T>,
  how: SendingAgain,
): Promise<T> {
  const wait = how.wait ?? sleep;
  const most = how.most ?? RESENDS_OF_A_BROKEN_CALL;
  const earlier = earlierSends.getStore();
  const firstSentAt = earlier?.firstSentAt ?? Date.now();
  let lost: { error: unknown } | undefined;
  let lostAt: number | undefined;
  for (let resends = 0; ; resends++) {
    const before: SentBefore = {
      resends,
      answerLost: lost !== undefined || earlier?.answerLost === true,
      firstSentAt,
      ...(lostAt !== undefined ? { lostAt } : {}),
      went: resends > 0 || earlier !== undefined,
      ...(earlier?.wentOnAt !== undefined ? { wentOnAt: earlier.wentOnAt } : {}),
    };
    try {
      return await underWay.run(before, () => send(before));
    } catch (err: unknown) {
      const left = whatTheWriteLeft(err);
      if (left === 'may-have-written') {
        lost ??= { error: err };
        lostAt = Date.now();
      }
      const goes =
        (left === 'not-received' && !refusedForGood(err)) ||
        (how.sameTwice && left === 'may-have-written');
      if (!goes || resends >= most || how.stopped?.() === true) {
        throw thrownAfter(lost, err);
      }
      const delay = BACKOFF.calculateDelay(resends);
      how.waiting?.(err, delay, resends);
      await wait(delay);
      if (how.stopped?.() === true) throw thrownAfter(lost, err);
      try {
        await sentAgainTo.getStore()?.(lost !== undefined);
      } catch {
        // Not named again, it does not go: how it ended is what its last send came to.
        throw thrownAfter(lost, err);
      }
      how.goesAgain?.(err);
    }
  }
}

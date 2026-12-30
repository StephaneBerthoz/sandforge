/**
 * Waits for a target no call reaches, or whose answers are lost on the way.
 *
 * A network that goes for some seconds took nothing from the rows a run
 * inserts: their writer sends a call that never arrived again, three times,
 * after up to two seconds, then four, then eight (`BatchWriter`). What the run
 * writes after them did not wait so: the lookups of its second pass and the
 * statuses it gives back went again all together, and a pass of four calls
 * found the target gone in one go; the files, the articles it publishes and
 * the parents it copies went once. The run stopped, or left them out, where a
 * quarter of a minute's wait would have written them.
 * Those calls wait here as a row's do, and both say so.
 *
 * An update goes again whatever the network did of it: sent twice, it sets the
 * same values (`sameSentTwice.ts`). Taken for sent, one whose answer was lost
 * left the lookups it carried empty for good. So does the link of a file to a
 * record, and an article published: the org holds either once, and the
 * connection looks at it before it goes again (`sentAgain.ts`). The other
 * writes go again only when they never arrived.
 *
 * A Bulk API job that could not be opened is not waited for: its rows go by
 * REST, whose calls are.
 */
import type { CallsSentAgain } from '../../core/common/callsSentAgain.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import {
  BROKEN_CALL_RESEND_DELAY_MS,
  RESENDS_OF_A_BROKEN_CALL,
  sendUntilAnswered,
} from '../../core/engine/sameSentTwice.js';
import { logger } from '../../logger.js';
import type { CallsOut } from '../sync/callsOut.js';
import { writesNotedIn } from '../sync/writesOfDeps.js';
import type { ForgeProgressEvent, UpdateResult } from './ForgeExecutor.js';
import { updatesKeptIn, type UpdatesJournal } from './updatesSent.js';

/**
 * Times a call is sent again when what it threw proves it never reached the
 * target — no connection, no address for its host, the edge's word that the
 * org is unavailable: the target holds none of its rows, so none can be
 * written twice. See `whatTheWriteLeft`.
 */
export const RESENDS_OF_AN_UNREACHED_CALL = RESENDS_OF_A_BROKEN_CALL;

/** The wait before the first of those sends: doubled before each next one, up to half of it left to chance. */
export const RESEND_DELAY_MS = BROKEN_CALL_RESEND_DELAY_MS;

/** The writes that wait here: every one but the jobs. */
const EVERY_WRITE: ReadonlySet<PropertyKey> = new Set([
  'insertRecords',
  'insertAlone',
  'upsertRecords',
  'updateRecords',
  'publishArticle',
  'insertFile',
]);

/** Those of a run's rows, whose writer waits for its inserts itself, between two pages of its journal. */
export const UPDATES_ALONE: ReadonlySet<PropertyKey> = new Set(['updateRecords']);

/** The other calls whose answer says that their org is back; what describes an object may be held already. */
const READS: ReadonlySet<PropertyKey> = new Set(['queryRecords', 'countRecords']);

/** The records a run inserts that its journal keeps no call of: links of its files, tasks its emails need. */
const IN_NO_JOURNAL: ReadonlySet<string> = new Set(['ContentDocumentLink', 'Task']);

/** Whether the run's journal keeps the call, and notes it itself: those that create its records. */
const inTheJournal = (write: PropertyKey, objectApiName: string): boolean =>
  write === 'insertFile' || (write === 'insertRecords' && !IN_NO_JOURNAL.has(objectApiName));

/** What a run says of a call no object of the graph is named by. */
const WRITTEN: Readonly<Record<string, string>> = {
  insertFile: 'Files',
  publishArticle: 'Articles',
};

/** Whether what a call threw leaves unknown whether the target carried it out. */
function answerLost(cause: unknown): boolean {
  return whatTheWriteLeft(cause) === 'may-have-written';
}

/** The write that sets the values it carries, whoever sent them before. */
const UPDATE = 'updateRecords';

/** Whether the write `property`, of `args`, comes to the same sent twice: see the module's header. */
function sameTwice(property: PropertyKey, args: readonly unknown[]): boolean {
  if (property === 'insertRecords') return args[1] === 'ContentDocumentLink';
  return property === UPDATE || property === 'publishArticle';
}

/**
 * What a run says as it waits before a call the network broke goes again —
 * one that never reached its target, or an update, a file link or an article
 * published whose answer was lost: the command line prints it, the panel logs
 * it.
 *
 * @param what - What the call writes: an object's name, or its kind.
 * @param resends - How many times it was sent again before this one.
 * @param update - Whether it is an update.
 */
export function waitingForTheTarget(
  what: string,
  cause: unknown,
  delayMs: number,
  resends: number,
  update = true,
): ForgeProgressEvent {
  const happened = answerLost(cause)
    ? `the answer to ${update ? 'an update' : 'a call'} was lost`
    : 'a call never reached the target';
  const message =
    `[waiting] ${what}: ${happened} (${extractErrorMessage(cause)}). ` +
    `Sent again in ${Math.ceil(delayMs / 1000)} s (${resends + 1} of ${RESENDS_OF_AN_UNREACHED_CALL}).`;
  logger.warn(`[forge] ${message}`);
  return { objectName: '__target__', status: 'running', progress: 0, message };
}

/** A call of the run, whose first argument names its org. */
type Call = (...args: unknown[]) => unknown;

/** The waits of a run's writes: see the module's header. */
export class UnreachedCalls {
  private tell: (event: ForgeProgressEvent) => void = () => undefined;
  private again: CallsSentAgain | undefined;
  private callsOut: CallsOut | undefined;
  private journal: UpdatesJournal | undefined;
  /** The org whose last call that waited went as many times as it may, the network breaking each, until it answers one. */
  private silent: unknown;

  /**
   * @param gone - Whether the target was given up on: a call sent after that
   *   goes at most once, to find whether it is back, and waits for nothing.
   * @param stopped - Whether the run was cancelled: nothing more is sent.
   */
  constructor(
    private readonly gone: () => boolean,
    private readonly stopped: () => boolean,
    private readonly wait?: (ms: number) => Promise<void>,
  ) {}

  /**
   * A run begins: `tell` is where it says that it waits, `again` where it
   * counts what it sends again, `callsOut` where its calls are noted while
   * they are out, `journal` where its updates are kept until they are answered.
   */
  begin(
    tell: (event: ForgeProgressEvent) => void,
    again?: CallsSentAgain,
    callsOut?: CallsOut,
    journal?: UpdatesJournal,
  ): void {
    this.tell = tell;
    this.again = again;
    this.callsOut = callsOut;
    this.journal = journal;
    this.silent = undefined;
  }

  /**
   * `deps`, each of their `writes` sent again while the network breaks it,
   * three times at most. Once one went so to no answer, those after it go once
   * each until its org answers any call, a read as well: a pass of a thousand
   * calls would wait a quarter of a minute for every one. Those the run's
   * journal keeps no call of are noted until they are answered, a job too, and
   * its updates are kept in that journal first.
   */
  waitingOut<D extends object>(deps: D, writes: ReadonlySet<PropertyKey> = EVERY_WRITE): D {
    const noted = writesNotedIn(this.sentAgain(deps, writes), () => this.callsOut, inTheJournal);
    return updatesKeptIn(noted, () => this.journal);
  }

  /** `deps`, its `writes` sent again as {@link waitingOut} says. */
  private sentAgain<D extends object>(deps: D, writes: ReadonlySet<PropertyKey>): D {
    return new Proxy(deps, {
      get: (target, property, receiver) => {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof value !== 'function') return value;
        if (!writes.has(property)) {
          return this.silent !== undefined && (READS.has(property) || EVERY_WRITE.has(property))
            ? this.heard(value as Call, target)
            : value;
        }
        return async (...args: unknown[]): Promise<unknown> => {
          const object = typeof args[1] === 'string' ? args[1] : undefined;
          const what = WRITTEN[String(property)] ?? object ?? 'Records';
          const waits = !this.gone() && this.silent === undefined;
          let lost = false;
          let resends = 0;
          try {
            const answer = await sendUntilAnswered(
              async (before) => {
                ({ answerLost: lost, resends } = before);
                return (await Reflect.apply(value, target, args)) as unknown;
              },
              {
                sameTwice: sameTwice(property, args),
                most: waits ? RESENDS_OF_AN_UNREACHED_CALL : 0,
                stopped: this.stopped,
                waiting: (cause, delay, before) => {
                  this.tell(waitingForTheTarget(what, cause, delay, before, property === UPDATE));
                },
                goesAgain: (cause) =>
                  this.again?.count(answerLost(cause) ? 'answerLost' : 'unreached'),
                ...(this.wait ? { wait: this.wait } : {}),
              },
            );
            this.silent = undefined;
            return lost && property === UPDATE ? afterALostAnswer(answer) : answer;
          } catch (err: unknown) {
            const broken = answerLost(err) || whatTheWriteLeft(err) === 'not-received';
            if (!broken) this.silent = undefined;
            else if (resends === RESENDS_OF_AN_UNREACHED_CALL) [this.silent] = args;
            throw err;
          }
        };
      },
    });
  }

  /** `call`, sent once; answered by the silent org, it says that org is back. */
  private heard(call: Call, target: object): Call {
    return (...args) => {
      const given = Reflect.apply(call, target, args);
      if (given instanceof Promise) {
        given.then(
          () => {
            if (args[0] === this.silent) this.silent = undefined;
          },
          () => undefined,
        );
      }
      return given;
    };
  }
}

/**
 * The answers to an update sent again after an answer was lost, those it
 * refused saying so: the call before it may have taken them, and a rule that
 * lets no one change what is activated refuses the same status twice.
 */
function afterALostAnswer(answer: unknown): unknown {
  if (!Array.isArray(answer)) return answer;
  return (answer as UpdateResult[]).map((result) =>
    result.success ? result : { ...result, afterALostAnswer: true as const },
  );
}

/**
 * Waits for a target no call reaches.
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
 * A Bulk API job that could not be opened is not waited for: its rows go by
 * REST, whose calls are.
 */
import type { CallsSentAgain } from '../../core/common/callsSentAgain.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { RetryStrategy } from '../../core/engine/RetryStrategy.js';
import { logger } from '../../logger.js';
import type { ForgeProgressEvent } from './ForgeExecutor.js';

/**
 * Times a call is sent again when what it threw proves it never reached the
 * target — no connection, no address for its host, the edge's word that the
 * org is unavailable: the target holds none of its rows, so none can be
 * written twice. See `whatTheWriteLeft`.
 */
export const RESENDS_OF_AN_UNREACHED_CALL = 3;

/** The wait before the first of those sends: doubled before each next one, up to half of it left to chance. */
export const RESEND_DELAY_MS = 2_000;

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

/** What a run says of a call no object of the graph is named by. */
const WRITTEN: Readonly<Record<string, string>> = {
  insertFile: 'Files',
  publishArticle: 'Articles',
};

/** Wait `ms` milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * What a run says as it waits before a call that never reached its target
 * goes again: the command line prints it, the panel logs it.
 *
 * @param what - What the call writes: an object's name, or its kind.
 * @param resends - How many times it was sent again before this one.
 */
export function waitingForTheTarget(
  what: string,
  cause: unknown,
  delayMs: number,
  resends: number,
): ForgeProgressEvent {
  const message =
    `[waiting] ${what}: a call never reached the target (${extractErrorMessage(cause)}). ` +
    `Sent again in ${Math.ceil(delayMs / 1000)} s (${resends + 1} of ${RESENDS_OF_AN_UNREACHED_CALL}).`;
  logger.warn(`[forge] ${message}`);
  return { objectName: '__target__', status: 'running', progress: 0, message };
}

/** The waits of a run's writes: see the module's header. */
export class UnreachedCalls {
  private readonly backoff = new RetryStrategy({ initialDelay: RESEND_DELAY_MS });
  private tell: (event: ForgeProgressEvent) => void = () => undefined;
  private again: CallsSentAgain | undefined;

  /**
   * @param gone - Whether the target was given up on: a call sent after that
   *   goes at most once, to find whether it is back, and waits for nothing.
   * @param stopped - Whether the run was cancelled: nothing more is sent.
   */
  constructor(
    private readonly gone: () => boolean,
    private readonly stopped: () => boolean,
    private readonly wait: (ms: number) => Promise<void> = sleep,
  ) {}

  /** A run begins: `tell` is where it says that it waits, `again` where it counts what it sends again. */
  begin(tell: (event: ForgeProgressEvent) => void, again?: CallsSentAgain): void {
    this.tell = tell;
    this.again = again;
  }

  /** `deps`, each of their `writes` sent again while no call reaches the target, three times at most. */
  waitingOut<D extends object>(deps: D, writes: ReadonlySet<PropertyKey> = EVERY_WRITE): D {
    return new Proxy(deps, {
      get: (target, property, receiver) => {
        const value: unknown = Reflect.get(target, property, receiver);
        if (!writes.has(property) || typeof value !== 'function') return value;
        return async (...args: unknown[]): Promise<unknown> => {
          const waits = !this.gone();
          for (let resends = 0; ; resends++) {
            try {
              return (await Reflect.apply(value, target, args)) as unknown;
            } catch (err: unknown) {
              if (
                !waits ||
                resends === RESENDS_OF_AN_UNREACHED_CALL ||
                whatTheWriteLeft(err) !== 'not-received' ||
                this.stopped()
              ) {
                throw err;
              }
              const delay = this.backoff.calculateDelay(resends);
              const object = typeof args[1] === 'string' ? args[1] : undefined;
              const what = WRITTEN[String(property)] ?? object ?? 'Records';
              this.tell(waitingForTheTarget(what, err, delay, resends));
              await this.wait(delay);
              if (this.stopped()) throw err;
              this.again?.count('unreached');
            }
          }
        };
      },
    });
  }
}

/**
 * Whether the target still takes what a run writes.
 *
 * A session that expired, or a network that went, part way through a clone
 * failed every record after it one call at a time: the run ended as if the
 * target had refused them, its journal said each page of them was behind it,
 * and nothing took them up. Watched here, the writes say when the target is
 * gone: the run stops there, as a cancel stops it, with what it wrote kept,
 * and a resume goes on from the first row that never went.
 *
 * An org that has given the API requests of its 24 hours is gone the same way:
 * it refused the first call of every object left, and the run ended with each
 * of them short of its rows. One that runs too many requests at once
 * (`ConcurrentRequests`) is not: the next call may well pass.
 *
 * A call whose answer was lost once it was out (`may-have-written`) says
 * nothing of the next one: the run goes on, as before.
 */
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { isAuthError } from '../../core/common/isAuthError.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { RESENDS_OF_AN_UNREACHED_CALL } from './stages/BatchWriter.js';

/** The deps of a run that write to its target. */
export const TARGET_WRITES: ReadonlySet<PropertyKey> = new Set([
  'insertRecords',
  'insertAlone',
  'upsertRecords',
  'updateRecords',
  'publishArticle',
  'insertFile',
  'bulkWriteRecords',
]);

/** Calls in a row that never reached the target before it is taken for gone: a call and its resends. */
const CALLS_BEFORE_GONE = RESENDS_OF_AN_UNREACHED_CALL + 1;

/**
 * What took the target from the run: its session ended, no call reaches it,
 * or it has no API request left to give.
 */
export type TargetLoss = 'session' | 'unreached' | 'requests';

/** What there is to do about each before the run is taken up. */
const FIRST: Readonly<Record<TargetLoss, string>> = {
  session: 'Its session is over: connect to the target org again, then resume the run.',
  unreached: 'No call reaches it: resume the run once the target org answers again.',
  requests:
    'It gives no more API requests until its last 24 hours hold fewer: resume the run once it does.',
};

/** What a call threw, under the code the org gave it, by which the page and the docs name what to do. */
function whyOf(cause: unknown): string {
  const message = extractErrorMessage(cause);
  const code = (cause as { errorCode?: unknown } | null)?.errorCode;
  return typeof code === 'string' && !message.includes(code) ? `${code}: ${message}` : message;
}

/** A run stopped part way because its target could no longer be written to. */
export class ForgeTargetLostError extends Error {
  /** What happened, without what to do about it: a command line says that in its own words. */
  readonly happened: string;

  constructor(
    cause: unknown,
    readonly loss: TargetLoss,
  ) {
    const happened =
      `The target could no longer be written to (${whyOf(cause)}), and the run ` +
      'stopped there: what it wrote is kept, and nothing after it was sent.';
    super(`${happened} ${FIRST[loss]}`, { cause });
    this.name = 'ForgeTargetLostError';
    this.happened = happened;
  }
}

export class TargetWatch {
  /** What the last write threw, when the target never had it. */
  private why: unknown;
  /** The writes in a row the target never had. */
  private unreached = 0;
  /** What the target said that no call gets past. */
  private over: 'session' | 'requests' | undefined;

  /** Nothing known of the target yet: a run begins. */
  begin(): void {
    this.why = undefined;
    this.unreached = 0;
    this.over = undefined;
  }

  /**
   * `deps`, each write of theirs watched. Once the target is gone, a write
   * still asked fails with what the last one threw, and is not sent: of the
   * statuses and the lookups left, each call went out once more, to an org
   * that answered none. The first after calls that never arrived does go, and
   * finds a target that is back.
   */
  watching<D extends object>(deps: D): D {
    return new Proxy(deps, {
      get: (target, property, receiver) => {
        const value: unknown = Reflect.get(target, property, receiver);
        if (!TARGET_WRITES.has(property) || typeof value !== 'function') return value;
        return async (...args: unknown[]): Promise<unknown> => {
          if (this.over || this.unreached > CALLS_BEFORE_GONE) throw this.why;
          try {
            const answer: unknown = await Reflect.apply(value, target, args);
            this.begin();
            return answer;
          } catch (err: unknown) {
            this.note(err);
            throw err;
          }
        };
      },
    });
  }

  /** Whether the run can write nothing more: the target said so, or no call reaches it. */
  get gone(): boolean {
    return this.over !== undefined || this.unreached >= CALLS_BEFORE_GONE;
  }

  /** Stop the run when its target is gone. */
  stopIfGone(): void {
    if (this.gone) this.stop();
  }

  /**
   * Stop the run at the end of a pass whose last write never reached the
   * target: what the pass owed stays owed, for a resume to give, where the
   * run would have ended with it left out.
   */
  stopIfUnreached(): void {
    if (this.over || this.unreached > 0) this.stop();
  }

  private stop(): never {
    throw new ForgeTargetLostError(this.why, this.over ?? 'unreached');
  }

  private note(err: unknown): void {
    const left = whatTheWriteLeft(err);
    if (isAuthError(err)) {
      this.over = 'session';
      this.why = err;
    } else if (left === 'request-limit' && !/concurrent/i.test(extractErrorMessage(err))) {
      this.over = 'requests';
      this.why = err;
    } else if (left === 'not-received') {
      this.unreached += 1;
      this.why = err;
    } else if (left !== 'may-have-written') {
      // Refused whole, the call was answered: the target is there.
      this.begin();
    }
  }
}

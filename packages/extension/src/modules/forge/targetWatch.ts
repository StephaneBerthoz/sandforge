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
 * A call whose answer was lost once it was out (`may-have-written`) says
 * nothing of the next one: the run goes on, as before.
 */
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { isAuthError } from '../../core/common/isAuthError.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { RESENDS_OF_AN_UNREACHED_CALL } from './stages/BatchWriter.js';

/** The deps of a run that write to its target. */
const WRITES: ReadonlySet<PropertyKey> = new Set([
  'insertRecords',
  'upsertRecords',
  'updateRecords',
  'insertFile',
  'bulkWriteRecords',
]);

/** Calls in a row that never reached the target before it is taken for gone: a call and its resends. */
const CALLS_BEFORE_GONE = RESENDS_OF_AN_UNREACHED_CALL + 1;

/** What a call threw, under the code the org gave it, by which the page and the docs name what to do. */
function whyOf(cause: unknown): string {
  const message = extractErrorMessage(cause);
  const code = (cause as { errorCode?: unknown } | null)?.errorCode;
  return typeof code === 'string' && !message.includes(code) ? `${code}: ${message}` : message;
}

/** A run stopped part way because its target could no longer be written to. */
export class ForgeTargetLostError extends Error {
  constructor(cause: unknown) {
    super(
      `The target could no longer be written to (${whyOf(cause)}), and the run ` +
        'stopped there: what it wrote is kept, and nothing after it was sent.',
      { cause },
    );
    this.name = 'ForgeTargetLostError';
  }
}

export class TargetWatch {
  /** What the last write threw, when the target never had it. */
  private why: unknown;
  /** The writes in a row the target never had. */
  private unreached = 0;
  private sessionOver = false;

  /** Nothing known of the target yet: a run begins. */
  begin(): void {
    this.why = undefined;
    this.unreached = 0;
    this.sessionOver = false;
  }

  /** `deps`, each write of theirs watched. */
  watching<D extends object>(deps: D): D {
    return new Proxy(deps, {
      get: (target, property, receiver) => {
        const value: unknown = Reflect.get(target, property, receiver);
        if (!WRITES.has(property) || typeof value !== 'function') return value;
        return async (...args: unknown[]): Promise<unknown> => {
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

  /** Whether the run can write nothing more: its session is over, or no call reaches the target. */
  get gone(): boolean {
    return this.sessionOver || this.unreached >= CALLS_BEFORE_GONE;
  }

  /** Stop the run when its target is gone. */
  stopIfGone(): void {
    if (this.gone) throw new ForgeTargetLostError(this.why);
  }

  /**
   * Stop the run at the end of a pass whose last write never reached the
   * target: what the pass owed stays owed, for a resume to give, where the
   * run would have ended with it left out.
   */
  stopIfUnreached(): void {
    if (this.sessionOver || this.unreached > 0) throw new ForgeTargetLostError(this.why);
  }

  private note(err: unknown): void {
    if (isAuthError(err)) {
      this.sessionOver = true;
      this.why = err;
      return;
    }
    const left = whatTheWriteLeft(err);
    if (left === 'not-received') {
      this.unreached += 1;
      this.why = err;
    } else if (left !== 'may-have-written') {
      // Refused whole, the call was answered: the target is there.
      this.begin();
    }
  }
}

/**
 * A read an org could not answer for a reason that may pass, asked again: the
 * connection dropped, the org was unavailable for a while, or it let the
 * cursor of a long read expire. Asked at once for a cursor, after a growing
 * wait otherwise, a few times at most; a read of many pages goes on from the
 * last row it was given.
 */

import { extractErrorMessage } from './extractErrorMessage.js';
import { isNetworkError } from './isNetworkError.js';
import { refusedOnTheWayOf } from './orgNotReached.js';

/** How many times a read is asked again before it fails. */
export const READ_RETRIES = 3;

/** The wait before the first of those, doubled before each next one. */
export const READ_RETRY_DELAY_MS = 1_000;

/** Whether a read failed because the org let its cursor expire: `INVALID_QUERY_LOCATOR`. */
export function isExpiredCursor(err: unknown): boolean {
  const code = (err as { errorCode?: unknown } | null)?.errorCode;
  return (
    code === 'INVALID_QUERY_LOCATOR' || extractErrorMessage(err).includes('INVALID_QUERY_LOCATOR')
  );
}

/** What an org that is unavailable for a while answers with; jsforce names an answer with no body by its status. */
const UNAVAILABLE = ['SERVER_UNAVAILABLE', 'ERROR_HTTP_502', 'ERROR_HTTP_503', 'ERROR_HTTP_504'];

/**
 * Whether a read failed for a reason that may be gone a moment later: the
 * connection dropped or timed out (`isNetworkError`), or the org said it was
 * unavailable for a while (`SERVER_UNAVAILABLE`, an HTTP 502, 503 or 504).
 */
export function isPassingFailure(err: unknown): boolean {
  if (isNetworkError(err)) return true;
  const { errorCode, statusCode } = (err ?? {}) as { errorCode?: unknown; statusCode?: unknown };
  if (typeof errorCode === 'string' && UNAVAILABLE.includes(errorCode)) return true;
  if (statusCode === 502 || statusCode === 503 || statusCode === 504) return true;
  return extractErrorMessage(err).includes('SERVER_UNAVAILABLE');
}

/** The codes of an org that could not answer when it was asked, whatever it was asked for. */
const OF_THE_MOMENT = [
  'REQUEST_LIMIT_EXCEEDED',
  'QUERY_TIMEOUT',
  'INVALID_SESSION_ID',
  'UNKNOWN_EXCEPTION',
];

/**
 * Whether a read that failed for good in a run may be answered in the next
 * one: a failure that may pass, a cursor the org let expire each time, its
 * daily quota spent, a query it gave up on, a session that ended, a proxy or
 * a certificate on the way that refused the call. Not what it
 * refuses the user: an object, a field or a record not theirs to read.
 */
export function mayPassByTheNextRun(err: unknown): boolean {
  if (isPassingFailure(err) || isExpiredCursor(err)) return true;
  if (refusedOnTheWayOf(err) !== undefined) return true;
  const { errorCode, code } = (err ?? {}) as { errorCode?: unknown; code?: unknown };
  const said = extractErrorMessage(err);
  return OF_THE_MOMENT.some((each) => each === errorCode || each === code || said.includes(each));
}

/** Wait `ms` milliseconds, or less when `signal` aborts meanwhile. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * What `read` answers, asked again up to {@link READ_RETRIES} times on a
 * failure that may pass. Any other failure, or the last one, is thrown.
 *
 * @param stopped - Whether the run was cancelled: nothing is asked again then.
 */
export async function askedAgain<T>(read: () => Promise<T>, stopped: () => boolean): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (err) {
      const expired = isExpiredCursor(err);
      if ((!expired && !isPassingFailure(err)) || attempt >= READ_RETRIES || stopped()) throw err;
      if (!expired) await sleep(READ_RETRY_DELAY_MS * 2 ** attempt);
    }
  }
}

/**
 * The pages of a read in the order of its rows' ids, a page the org could not
 * give asked again ({@link askedAgain}) from the last row given: no page is
 * given twice.
 *
 * @param open - The read, of the rows whose id is past `afterId`, all of them when it is undefined.
 */
export async function* pagesAskedAgain<R extends Readonly<Record<string, unknown>>>(
  open: (afterId?: string) => AsyncIterable<R[]>,
  stopped: () => boolean,
): AsyncGenerator<R[]> {
  let afterId: string | undefined;
  let pages: AsyncIterator<R[]> | undefined;
  const nextPage = async (): Promise<IteratorResult<R[]>> => {
    pages ??= open(afterId)[Symbol.asyncIterator]();
    try {
      return await pages.next();
    } catch (err) {
      pages = undefined;
      throw err;
    }
  };
  try {
    for (;;) {
      const next = await askedAgain(nextPage, stopped);
      if (next.done) return;
      const last = next.value[next.value.length - 1]?.['Id'];
      if (typeof last === 'string') afterId = last;
      yield next.value;
    }
  } finally {
    await pages?.return?.();
  }
}

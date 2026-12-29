/**
 * What one command of the command line read of an org, kept for what it reads
 * next: the same describe and the same read of what the org runs are asked
 * once.
 *
 * A command answers each of its steps as the page would, one request of the
 * panel after another, each on a connection of its own. A masking read the
 * describes of its objects for its coverage, again for its run, and what the
 * org runs before its question and again before its first write: of the 79
 * requests one sent, 23 asked what it had just been told.
 *
 * Kept a few minutes: a question may wait for its answer, and what the org
 * runs is then read again before anything is written. Nothing is kept outside
 * a command: the page's window lives for days.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { Connection } from 'jsforce';

/** How long an answer is kept: past it, the org is asked again. */
export const READ_KEPT_FOR_MS = 5 * 60 * 1000;

interface Kept {
  at: number;
  answer: Promise<unknown>;
}

const kept = new AsyncLocalStorage<Map<string, Kept>>();

/** Run `command`, what it reads through {@link readOnce} asked once. */
export function readingOnce<T>(command: () => T): T {
  return kept.run(new Map(), command);
}

/**
 * What `read` answers under `key`, or what it answered a moment ago in the
 * same command; outside one, what it answers now. A read that failed is not
 * kept, nor one whose answer is not `whole`.
 */
export function readOnce<T>(
  key: string,
  read: () => Promise<T>,
  whole: (answer: T) => boolean = () => true,
): Promise<T> {
  const reads = kept.getStore();
  if (reads === undefined) return read();
  const before = reads.get(key);
  if (before !== undefined && Date.now() - before.at < READ_KEPT_FOR_MS) {
    return before.answer as Promise<T>;
  }
  const answer = read();
  reads.set(key, { at: Date.now(), answer });
  const forget = (): void => {
    if (reads.get(key)?.answer === answer) reads.delete(key);
  };
  answer.then((read) => {
    if (!whole(read)) forget();
  }, forget);
  return answer;
}

/** `conn`, the describes of its org asked once in a command ({@link readOnce}). */
export function describingOnce(conn: Connection): Connection {
  if (kept.getStore() === undefined) return conn;
  const ask = conn.describe;
  const once = (name: string): ReturnType<Connection['describe']> =>
    readOnce(`${conn.instanceUrl} describe ${name.toLowerCase()}`, () => ask.call(conn, name));
  conn.describe = Object.assign(once, ask) as Connection['describe'];
  return conn;
}

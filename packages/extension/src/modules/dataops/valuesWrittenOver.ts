/**
 * What a run that writes made-up values over the records an org already holds
 * leaves of the real ones beside them: the lines of field history and the
 * posts of the feed.
 *
 * A masking is not the only run that does it. A sync that anonymizes and
 * updates its target, or a clone that updates the records it finds there,
 * writes a made-up name over whatever the record held; where that was a real
 * one, the history of the field and the feed of the record say it beside the
 * new one, and nobody was told.
 *
 * So the updates of such a run ask Salesforce for no post, as a masking's do
 * (`updateWithoutPost.ts`). A line of history cannot be asked not to be, nor a
 * post of a Bulk API job: once the run has written, what the history and the
 * feed of the records it wrote over still hold of the fields it replaced is
 * counted, and said with what deletes it.
 *
 * Counts, object and field names only: no value goes anywhere.
 */

import type { Connection } from 'jsforce';
import type { WrittenOverHistoryLeft } from '@sandforge/shared';

import { mayHoldWhatWasSent } from '../../core/common/changedSinceSent.js';
import type { UpdatesWithoutPost } from '../../core/connection/updateWithoutPost.js';
import { describedOnce } from './erasureHistory.js';
import { updatesOutOfFeed } from './maskingFeed.js';
import {
  countFeedLeft,
  countHistoryLeft,
  HISTORY_COUNT_RECORDS,
  historyOrgOf,
} from './maskingHistory.js';
import { codeOf } from './maskingVerification.js';
import { RECORDS_PER_CALL } from './RecordRemoval.js';

/** The answer of a write, a row: what became of its record. */
export interface RowWritten {
  id?: string | null;
  success: boolean;
  /** Of an upsert: whether the org created the record rather than updated it. */
  created?: boolean;
  /** Why it was refused: one it may have written all the same says so there. */
  errors?: unknown;
}

/** Why the org refused a read, as a code: its words may quote a value. */
const codeIn = (said: string): string => codeOf(new Error(said));

/** Per object, field names: those a run replaced the values of. */
export type FieldsReplaced = Readonly<Record<string, readonly string[]>>;

/** The fields of each object in any of `parts`, each once. */
export function allReplaced(...parts: ReadonlyArray<FieldsReplaced | undefined>): FieldsReplaced {
  const all: Record<string, string[]> = {};
  for (const [objectApiName, fields] of parts.flatMap((part) => Object.entries(part ?? {}))) {
    all[objectApiName] = [...new Set([...(all[objectApiName] ?? []), ...fields])];
  }
  return all;
}

/** The records of one object a run wrote over. */
interface WrittenOver {
  /** The first of them, by the fifteen characters of their Id that name them. */
  ids: Map<string, string>;
  /** Whether it wrote over more. */
  more: boolean;
}

/**
 * The updates of one run that anonymizes, and what they leave of the values
 * they write over: see the module's comment.
 */
export class ValuesWrittenOver {
  /** The updates and the upserts of the run, which ask for no post in the feed. */
  readonly outOfFeed: UpdatesWithoutPost;
  private readonly describe: (objectApiName: string) => Promise<unknown>;
  private readonly over = new Map<string, WrittenOver>();
  /** The records the run created: what they hold was never anything else. */
  private readonly created = new Set<string>();

  /**
   * @param conn - The connection the run writes through.
   * @param log - Told of the updates that go through REST after all.
   * @param headers - What the run asks of the org's rules with a call through
   *   REST; absent, what every module does.
   */
  constructor(
    private readonly conn: Connection,
    log: (line: string) => void,
    headers?: () => Record<string, string>,
  ) {
    this.describe = describedOnce(conn);
    this.outOfFeed = updatesOutOfFeed(conn, this.describe, log, headers);
  }

  /**
   * Take note of what a write answered: the records it wrote over, or may have
   * before someone changed them, those it created aside.
   */
  note(objectApiName: string, operation: string, rows: readonly RowWritten[]): void {
    if (operation !== 'insert' && operation !== 'update' && operation !== 'upsert') return;
    for (const { id, success, created, errors } of rows) {
      if (!success && !mayHoldWhatWasSent(errors)) continue;
      if (typeof id !== 'string' || id === '') continue;
      const key = id.slice(0, 15);
      if (operation === 'insert' || created === true) {
        this.created.add(key);
        continue;
      }
      if (this.created.has(key)) continue;
      const over = this.over.get(objectApiName) ?? { ids: new Map<string, string>(), more: false };
      this.over.set(objectApiName, over);
      if (over.ids.has(key)) continue;
      if (over.ids.size < HISTORY_COUNT_RECORDS) over.ids.set(key, id);
      else over.more = true;
    }
  }

  /**
   * What the history and the feed of the records the run wrote over still
   * hold of the fields it replaced: those that hold something, or that the org
   * would not say. Never throws: a read refused is said, and undoes nothing of
   * the run.
   *
   * @param fields - Per object, the fields the run replaced the values of.
   */
  async left(fields: FieldsReplaced): Promise<WrittenOverHistoryLeft[]> {
    const org = historyOrgOf(this.conn, undefined, this.describe);
    const found: WrittenOverHistoryLeft[] = [];
    for (const [objectApiName, replaced] of Object.entries(fields)) {
      const over = this.over.get(objectApiName);
      if (!over || replaced.length === 0) continue;
      const ids = [...over.ids.values()];
      const least = over.more ? { atLeast: true as const } : {};
      const history = await countHistoryLeft(org, objectApiName, replaced, ids);
      if ('unread' in history) found.push({ objectApiName, unread: codeIn(history.unread) });
      else if (!('none' in history) && history.left > 0) {
        found.push({ objectApiName, ...history, ...least });
      }
      const feed = await countFeedLeft(org, objectApiName, replaced, ids);
      if ('unread' in feed) found.push({ objectApiName, feed: true, unread: codeIn(feed.unread) });
      else if (!('none' in feed) && feed.left > 0) {
        const { historyObject, left, commented } = feed;
        found.push({
          ...{ objectApiName, historyObject, feed: true, left },
          ...(commented > 0 ? { commented } : {}),
          ...least,
        });
      }
    }
    return found;
  }
}

/**
 * The requests {@link ValuesWrittenOver} asks of the org at most beside the
 * writes: a describe of each object written over, then the history and the
 * feed of its first records, two hundred a read; before each call of an
 * upsert, which of its records the org holds (`emptiedAtCreation.ts`); and of
 * those REST alone could write, whether that made a post, looked for as they
 * are ten times as many.
 */
export function readsOfWhatIsLeft(
  objects: ReadonlyArray<{ rows: number; operation?: string }>,
): number {
  const calls = (rows: number): number => Math.ceil(rows / RECORDS_PER_CALL);
  return objects
    .filter(({ rows, operation }) => rows > 0 && (operation === 'update' || operation === 'upsert'))
    .reduce((sum, { rows, operation }) => {
      const lookedFor = operation === 'upsert' ? calls(rows) : 0;
      // Once for the first one, then at ten, a hundred: as many as it has digits.
      const posts = String(rows).length;
      return sum + 1 + 2 * calls(Math.min(rows, HISTORY_COUNT_RECORDS)) + lookedFor + posts;
    }, 0);
}

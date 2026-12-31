/**
 * Which record of a dataset each post Salesforce wrote to a feed tells of:
 * which email, which comment, which activity, which article.
 *
 * Said as the dataset is made, of the rows as the source holds them: the
 * dataset keeps neither their ids nor, unless a rule does, their dates, and
 * without those nothing tells the posts of a case's emails from one another.
 * The load links each by it to the post Salesforce writes for the copy.
 */

import { FEED_ITEM } from '../../core/common/platformRecords.js';
import {
  OBJECTS_TOLD_OF,
  PostsRead,
  keyOfRecord,
  tellsOfARecordUnder,
} from '../../core/common/whatPostsTellOf.js';
import type { FrozenDataset, FrozenRecord } from './types.js';

type Row = Readonly<Record<string, unknown>>;

/** What a dataset keeps of a post beside its fields: nothing of a record that is none. */
type ToldOf = Pick<FrozenRecord, 'tellsOf'>;

/** The rows of a source as a dataset is made of them, and what each post among them tells of. */
export class PostsOfTheDataset {
  private readonly read = new PostsRead();
  private readonly posts = new Set<string>();
  /** The reference the dataset gives each record a post may tell of, by the record's key. */
  private readonly references = new Map<string, string>();
  private tied: Map<string, string> | undefined;

  /**
   * Take a row as the source holds it, by its id there and the reference the
   * dataset gives it: all of them, ahead of {@link of}.
   */
  add(objectApiName: string, id: string, referenceId: string, row: Row): void {
    this.read.read(objectApiName, id, row);
    if (OBJECTS_TOLD_OF.includes(objectApiName)) this.references.set(keyOfRecord(id), referenceId);
    if (objectApiName !== FEED_ITEM) return;
    if (typeof row['Type'] === 'string' && tellsOfARecordUnder(row['Type'])) {
      this.posts.add(keyOfRecord(id));
    }
  }

  /** What the dataset keeps of the record made of this one of the source. */
  of(sourceId: string): ToldOf {
    const key = keyOfRecord(sourceId);
    if (!this.posts.has(key)) return {};
    this.tied ??= new Map(
      [...this.read.tied()].map(([post, record]) => [keyOfRecord(post), record]),
    );
    const record = this.tied.get(key);
    return { tellsOf: this.references.get(keyOfRecord(record ?? '')) ?? null };
  }
}

/**
 * The record each post of a dataset tells of, both by their reference. Of one
 * extracted before the dataset kept it, that of the only email, comment,
 * activity or article under a record that holds one post of its kind: its
 * references say no order, and its dates were cleared, or made up.
 */
export function postsToldIn({ objects }: Pick<FrozenDataset, 'objects'>): Map<string, string> {
  const older = new PostsRead();
  for (const { objectApiName, records } of objects) {
    for (const { referenceId, fields } of records) {
      older.read(objectApiName, referenceId, { ...fields, CreatedDate: undefined });
    }
  }
  const told = older.tied();
  const posts = objects.find(({ objectApiName }) => objectApiName === FEED_ITEM)?.records ?? [];
  for (const { referenceId, tellsOf } of posts) {
    if (tellsOf === undefined) continue;
    if (tellsOf === null) told.delete(referenceId);
    else told.set(referenceId, tellsOf);
  }
  return told;
}

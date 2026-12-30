/**
 * The records of a run whose update made a post in their feed all the same.
 *
 * An update that asks for no post goes through the SOAP API
 * (`updateWithoutPost.ts`). One that could not go that way went through REST,
 * where Salesforce makes a post of each save that changes a followed field:
 * the run made that post, and says so as it ends, apart from those it found
 * there. What is kept of each record is how many times it was saved so, the
 * fields sent and why: no value.
 */

import type { PostMadeFor } from '@sandforge/shared';

/** What went through REST of one record. */
export interface SavedWithPost {
  /** How many saves: each makes one post, or none when it changed no followed field. */
  saves: number;
  /** The fields sent. */
  fields: Set<string>;
  /** Why it went so. */
  why: Set<PostMadeFor>;
}

/** The records kept of an object, the first ones: a run counts the posts of no more as it ends. */
export const RECORDS_WITH_POSTS_KEPT = 2_000;

/** The records of a run saved through REST, by object: see the module's comment. */
export class PostsMade {
  private readonly saved = new Map<string, Map<string, SavedWithPost>>();

  /** Take note of a record of an object the org follows, saved through REST with `fields`. */
  note(objectApiName: string, id: string, fields: Iterable<string>, why: PostMadeFor): void {
    const records = this.saved.get(objectApiName) ?? new Map<string, SavedWithPost>();
    this.saved.set(objectApiName, records);
    let record = records.get(id);
    if (record === undefined) {
      if (records.size >= RECORDS_WITH_POSTS_KEPT) return;
      record = { saves: 0, fields: new Set(), why: new Set() };
      records.set(id, record);
    }
    record.saves++;
    record.why.add(why);
    for (const field of fields) if (field !== 'Id') record.fields.add(field);
  }

  /** The records of an object saved so, by their Id; none where every update went with no post. */
  of(objectApiName: string): ReadonlyMap<string, SavedWithPost> {
    return this.saved.get(objectApiName) ?? new Map<string, SavedWithPost>();
  }
}

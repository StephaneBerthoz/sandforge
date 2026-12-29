/**
 * The posts of a feed Salesforce writes on its own about a record whose object
 * the org follows, and that nobody has answered: the trace of what was done to
 * the record, which the org deletes with it, and no one's work.
 *
 * - The post of its creation (`CreateRecordEvent`, {@link RECORD_CREATED_POST}).
 * - A tracked change (`TrackedChange`), the org's own record of a change to a
 *   field the feed follows, which it refuses from anyone else.
 *
 * Run for real, a rewind kept the 627 cases a run had made for the 627 posts of
 * their creation, and a removal kept two accounts for the tracked changes that
 * another run's write and its removal had left on them.
 *
 * A post commented or liked is someone's: it stays with what it hangs from
 * until its loss is accepted. So does the post of a change of a case's status
 * (`ChangeStatusPost`): the action that makes one lets its user write beside it.
 */

import { RECORD_CREATED_POST } from './platformRecords.js';

/** The object of the posts, and its lookup to the record a post is on. */
export const POST_OBJECT = RECORD_CREATED_POST.objectApiName;

/** The types of the posts Salesforce writes on its own that hold no one's words. */
const WRITTEN_BY_THE_ORG: ReadonlySet<unknown> = new Set([
  RECORD_CREATED_POST.value,
  'TrackedChange',
]);

/** The columns that count what people answered a post with: its comments, its likes. */
export const POST_COUNTS = ['CommentCount', 'LikeCount'] as const;

/** The columns that tell a post nobody answered: its type, its comments, its likes. */
export const POST_COLUMNS = [RECORD_CREATED_POST.field, ...POST_COUNTS] as const;

/**
 * Whether `row`, a feed item read with {@link POST_COLUMNS}, is one Salesforce
 * wrote on its own and nobody commented or liked. One read without its counts
 * is not told so.
 */
export function unansweredPlatformPost(row: Readonly<Record<string, unknown>>): boolean {
  return (
    WRITTEN_BY_THE_ORG.has(row[RECORD_CREATED_POST.field]) &&
    row.CommentCount === 0 &&
    row.LikeCount === 0
  );
}

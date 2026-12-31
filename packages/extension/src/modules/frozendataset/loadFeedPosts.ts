/**
 * The posts of a load's feeds, linked to those the platform adds itself for a
 * record created and for an email (`core/common/feedPostsOfTheRun.ts`).
 *
 * Sent beside them, each stood twice in the feed of the case it is on: once as
 * the dataset holds it, once as the platform wrote it at the hour of the load.
 */

import { FeedPostsOfTheRun } from '../../core/common/feedPostsOfTheRun.js';
import {
  FEED_ITEM,
  RECORD_CREATED_POST,
  writtenWithWords,
  type SoqlQuery,
} from '../../core/common/platformRecords.js';
import { postsToldIn } from './datasetPosts.js';
import type { LoadRecord } from './loadDirectRelations.js';
import type { FrozenDataset } from './types.js';

/** What {@link linkFeedPostsOfTheLoad} is asked. */
export interface FeedPostsOfTheLoad {
  /** What is loaded, whose posts say which record each tells of. */
  readonly dataset: Pick<FrozenDataset, 'objects'>;
  readonly posts: readonly LoadRecord[];
  /** The record of the target of each of the dataset, by its reference: given the post of each one linked. */
  readonly mapping: Map<string, string>;
  /** Given each one linked. */
  readonly reused: Set<string>;
  /** Given each one linked, with the record it is on: it goes when that one goes. */
  readonly withTheirRecord: Map<string, string>;
  readonly query: SoqlQuery;
}

/**
 * Link each post of the dataset the platform wrote with a record of this load,
 * or with an email of it, to the one it wrote: it is not sent. One it did not
 * write is inserted as any other.
 *
 * @returns What the object's line says of them; nothing when none was linked,
 *   nor sent beside one the platform may have written.
 */
export async function linkFeedPostsOfTheLoad(
  load: FeedPostsOfTheLoad,
): Promise<string | undefined> {
  const { posts, mapping, reused, withTheirRecord } = load;
  const { parent } = RECORD_CREATED_POST;
  // The records of the dataset the target holds, those an earlier load wrote among them.
  const copies = new Set(Array.from(mapping.values(), (id) => id.slice(0, 15)));
  const feed = new FeedPostsOfTheRun((id) => copies.has(id.slice(0, 15)));
  const toSend = posts.filter(({ referenceId }) => !reused.has(referenceId));
  const held = await feed.held(
    load.query,
    FEED_ITEM,
    toSend.map(({ fields }) => ({ ...fields, [parent]: mapping.get(String(fields[parent])) })),
    {
      rows: toSend.map(({ referenceId, fields }) => ({ ...fields, Id: referenceId })),
      tellOf: async () => postsToldIn(load.dataset),
      copyOf: (referenceId) => mapping.get(referenceId),
    },
  );
  for (const [index, id] of held) {
    const { referenceId, fields } = toSend[index];
    mapping.set(referenceId, id);
    reused.add(referenceId);
    withTheirRecord.set(referenceId, String(fields[parent]));
  }
  const said = [
    ...(held.size > 0
      ? [`${held.size} written by the platform with ${writtenWithWords(FEED_ITEM)}`]
      : []),
    ...feed.said(),
  ];
  return said.length > 0 ? said.join(', ') : undefined;
}

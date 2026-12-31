/**
 * The posts of a feed a Sync is about to write, linked to those the platform
 * adds itself for a record created and for an email
 * (`core/common/feedPostsOfTheRun.ts`), and what is said of them.
 *
 * Sent beside those, each entry stood twice in the feed of the case it is on.
 * The feed goes after the records it tells of (`syncWriteOrder`), whose posts
 * are there by then.
 */

import type { SyncObjectConfig } from '@sandforge/shared';
import {
  FeedPostsOfTheRun,
  feedPostsMaybe,
  tellOfIn,
} from '../../core/common/feedPostsOfTheRun.js';
import {
  FEED_ITEM,
  RECORD_CREATED_POST,
  writtenWithWords,
  type SoqlQuery,
} from '../../core/common/platformRecords.js';
import { withoutTaken } from './directRelations.js';
import type { SyncRunLinks } from './syncRowPreparation.js';

/** The rows a write is handed, as `SyncOrchestrator` prepares them. */
interface PreparedRows {
  records: Record<string, unknown>[];
  sourceIds: Array<string | undefined>;
  sources: Record<string, unknown>[];
  unsettled: Record<string, unknown>[];
}

/** What became of the posts not sent. */
export interface FeedPostsSaid {
  linked: number;
  /** What a run or a simulation says of them. */
  notes: string[];
}

/** Whether the write of `config` creates posts of a feed. */
export function writesFeedPosts(
  config: Pick<SyncObjectConfig, 'objectApiName' | 'operation'>,
): boolean {
  return (
    config.objectApiName === FEED_ITEM &&
    (config.operation === 'insert' || config.operation === 'upsert')
  );
}

/** What is said of the posts linked to the platform's. */
const linkedNote = (posts: number): string =>
  `${posts} post${posts === 1 ? '' : 's'} of a feed written by the platform with ` +
  `${writtenWithWords(FEED_ITEM)}: linked to its own and not sent`;

/** What a simulation says of the posts the platform may write: it writes nothing, so neither does it. */
const maybeNote = (posts: number): string =>
  `Up to ${posts} post${posts === 1 ? '' : 's'} of a feed the platform may write with ` +
  `${writtenWithWords(FEED_ITEM)}, where the target follows it: the run then links each to its ` +
  'own and does not send it';

/**
 * The posts to send of `prepared`, once those the platform added to the feed
 * with a record or an email of the run are linked to it, by `links` and in
 * `linked`.
 *
 * @param input.simulated - Set when nothing is written: the platform has then
 *   posted nothing, and how many it may is all that is said.
 */
export async function linkFeedPosts<P extends PreparedRows>(input: {
  config: Pick<SyncObjectConfig, 'operation'>;
  prepared: P;
  links: Pick<SyncRunLinks, 'targetOf' | 'noteWritten' | 'isACopy'>;
  query?: (soql: string) => Promise<readonly unknown[]>;
  /** The source, asked what its posts tell of. */
  querySource?: (soql: string) => Promise<readonly unknown[]>;
  simulated?: boolean;
}): Promise<{ prepared: P; linked: Map<string, string>; said?: FeedPostsSaid }> {
  const { config, prepared, links, query, querySource, simulated } = input;
  const { parent } = RECORD_CREATED_POST;
  const linked = new Map<string, string>();
  const rows = prepared.records.map((record, at): Record<string, unknown> => {
    const under = record[parent];
    return {
      ...record,
      Id: prepared.sourceIds[at],
      [parent]: (typeof under === 'string' ? links.targetOf(under) : undefined) ?? under,
    };
  });
  if (simulated) {
    const posts = feedPostsMaybe(rows);
    return {
      prepared,
      linked,
      ...(posts > 0 ? { said: { linked: 0, notes: [maybeNote(posts)] } } : {}),
    };
  }
  if (!query || rows.length === 0) return { prepared, linked };
  const feed = new FeedPostsOfTheRun((id) => links.isACopy(id));
  const held = await feed.held(rowsOf(query), FEED_ITEM, rows, {
    rows: prepared.sources.map((source, at) => ({ ...source, Id: prepared.sourceIds[at] })),
    copyOf: (sourceId) => links.targetOf(sourceId),
    ...tellOfIn(querySource && rowsOf(querySource)),
  });
  const byItsId = config.operation === 'upsert';
  const taken = new Set<number>();
  for (const [at, id] of held) {
    const sourceId = prepared.sourceIds[at];
    // An upsert finds the post of its own id itself.
    if (sourceId === undefined || (byItsId && sourceId.slice(0, 15) === id.slice(0, 15))) continue;
    taken.add(at);
    links.noteWritten(sourceId, id);
    linked.set(sourceId, id);
  }
  const notes = [
    ...(linked.size > 0 ? [linkedNote(linked.size)] : []),
    ...feed.said().map(asASentence),
  ];
  return {
    prepared: withoutTaken(prepared, taken),
    linked,
    ...(notes.length > 0 ? { said: { linked: linked.size, notes } } : {}),
  };
}

/** The words of a line, as a sentence of its own. */
const asASentence = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

/** An org asked by `query`, its answer as rows. */
const rowsOf =
  (query: (soql: string) => Promise<readonly unknown[]>): SoqlQuery =>
  async (soql) =>
    (await query(soql)) as Array<Record<string, unknown>>;

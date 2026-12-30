/**
 * What `sandforge dataops anonymize`, and a mask resource of an environment,
 * say of field history and of the feed: before a run, what they keep of the
 * values it writes over; after it, what it deleted and what it left.
 */

import type {
  MaskingHistoryObject,
  MaskingHistoryRun,
  MaskingHistoryRunObject,
} from '@sandforge/shared';
import { historyHoldsValues } from '@sandforge/shared';
import {
  ARCHIVE_NOT_READ,
  FEED_SETUP_WAY,
  HISTORY_NOT_DELETABLE,
  HISTORY_SETUP_WAY,
  historyNotDeletableMessage,
  POSTS_MADE_ALL_THE_SAME,
} from '../src/modules/dataops/maskingHistory.js';

/** The flag that deletes, with the history, the posts people commented on. */
export const PURGE_COMMENTED_POSTS = '--purge-commented-posts';

/** What a line asks of the history and the feed of what it masks. */
export interface HistoryAskedFor {
  purgeHistory?: boolean;
  purgeCommentedPosts?: boolean;
}

/** What is said of the feed of one object, before a run writes it. */
function feedLines(o: MaskingHistoryObject, asked: HistoryAskedFor): string[] {
  const head = `  ${o.objectApiName}: the feed of its records (${o.historyObject})`;
  if (o.rows === 0 && !o.atLeast && o.unread === undefined) return [];
  const commented = o.commented ?? 0;
  const lines = [
    o.rows === undefined
      ? `${head} may keep the values a run writes over`
      : o.rows === 0
        ? `${head}: none of the posts read, the first of many, holds a value of what a run writes`
        : `${head} keeps ${o.trackedFields.join(', ')}; ${o.atLeast ? 'at least ' : ''}${o.rows} ` +
          `post(s) already hold their values for these records` +
          (commented > 0 ? `, ${commented} of them commented on by people` : ''),
    `    a run asks Salesforce to make no post of what it writes; ${POSTS_MADE_ALL_THE_SAME}`,
  ];
  if (o.unread !== undefined) lines.push(`    not read: ${o.unread}`);
  if (!o.deletable) {
    lines.push(`    they cannot be deleted by this user: ${FEED_SETUP_WAY}`);
    return lines;
  }
  const deletes = asked.purgeHistory ? 'deletes' : 'would delete';
  lines.push(
    `    --purge-history ${deletes} those posts of the records it masks, for good: nothing ` +
      'brings a post back; a post a person wrote stays',
  );
  if (commented > 0) {
    lines.push(
      asked.purgeCommentedPosts
        ? `    ${PURGE_COMMENTED_POSTS} deletes those people commented on too, their comments ` +
            'with them'
        : `    those people commented on are kept, and still say the value: ` +
            `${PURGE_COMMENTED_POSTS} deletes them too, their comments with them`,
    );
  }
  if (o.withOtherFields !== undefined) {
    lines.push(
      `    ${o.withOtherFields} of them also say(s) the change of a field the run does not ` +
        'write, which goes with the post',
    );
  }
  return lines;
}

/**
 * What a dry run, and a run before its question, say of field history: per
 * object the run writes whose history tracks a field it writes, those fields,
 * the lines that already hold their values for its records, and what a run
 * adds; whether --purge-history deletes them, or the two gestures in Setup
 * that let it. And of each feed that holds a value of one, the same of its
 * posts.
 *
 * @param asked - What the line asks for: --purge-history, --purge-commented-posts.
 */
export function historyLines(
  history: readonly MaskingHistoryObject[] | undefined,
  asked: HistoryAskedFor,
): string[] {
  const lines: string[] = [];
  for (const o of history ?? []) {
    if (o.feed) {
      lines.push(...feedLines(o, asked));
      continue;
    }
    const rows =
      o.rows === undefined
        ? ''
        : `; ${o.atLeast ? 'at least ' : ''}${o.rows} line(s) already hold their values for ` +
          'these records';
    const head = `  ${o.objectApiName}: its field history (${o.historyObject})`;
    const valueless = o.withoutValue ?? [];
    const tracedBare =
      `${valueless.join(', ')} ${valueless.length > 1 ? 'are' : 'is'} tracked without ` +
      `${valueless.length > 1 ? 'their' : 'its'} value`;
    if (o.trackedFields.length > 0) {
      lines.push(
        `${head} keeps ${o.trackedFields.join(', ')}${rows}; a run adds a line per record and ` +
          'field it changes, the original value with it',
      );
      if (valueless.length > 0) {
        lines.push(`    ${tracedBare}: its lines hold none, and are neither counted nor deleted`);
      }
    } else if (valueless.length > 0) {
      lines.push(
        `${head}: ${tracedBare}${rows}; a run adds a line per record and field it changes, ` +
          'with no value in it',
      );
    } else {
      lines.push(`${head}${rows}`);
    }
    if (o.unread !== undefined) lines.push(`    not read: ${o.unread}`);
    // A history that keeps no value of what the run writes has nothing to delete.
    if (!historyHoldsValues(o)) continue;
    lines.push(
      o.deletable
        ? asked.purgeHistory
          ? '    --purge-history deletes those lines of the records it masks, for good, as it goes'
          : '    --purge-history would delete those lines of the records it masks, for good'
        : `    they cannot be deleted by this user: ${HISTORY_SETUP_WAY}`,
    );
  }
  return lines;
}

/**
 * Why a run asked for --purge-history is refused before it writes, in the
 * handler's words, or nothing: an object whose history it may not delete.
 */
export function historyRefusedLine(
  history: readonly MaskingHistoryObject[] | undefined,
  purge: boolean,
): string | undefined {
  const blocked = (history ?? []).filter((o) => historyHoldsValues(o) && !o.deletable);
  return purge && blocked.length > 0
    ? `${historyNotDeletableMessage(blocked)} (${HISTORY_NOT_DELETABLE})`
    : undefined;
}

/** What the question before a run adds of what it then deletes; nothing when it deletes none. */
export function historyQuestionWords(
  history: readonly MaskingHistoryObject[] | undefined,
  asked: HistoryAskedFor,
): string {
  if (!asked.purgeHistory) return '';
  const feeds = (history ?? []).filter((o) => o.feed === true && historyHoldsValues(o));
  const commented = feeds.some((o) => (o.commented ?? 0) > 0) && asked.purgeCommentedPosts;
  const posts =
    feeds.length > 0
      ? `, and the posts of its feed that hold a value of it${commented ? ', those people commented on with their comments' : ''},`
      : '';
  return ` The lines of field history of what it masks${posts} are then deleted, for good.`;
}

/** What a run says, once it ends, of one history or feed: what it deleted, and what is left. */
function resultLine(o: MaskingHistoryRunObject): string {
  const count = (word: string, n: number | undefined): string => (n ? `  ${word} ${n}` : '');
  // None left, of records whose posts were not read, would say more than is known.
  const left =
    o.left === undefined ? 'left not known' : `left ${o.atLeast ? 'at least ' : ''}${o.left}`;
  const deleted = `deleted ${o.deleted ?? 0}  refused ${o.refused ?? 0}  `;
  return (
    `  ${o.feed ? 'feed posts   ' : 'field history'} ${o.historyObject.padEnd(22)} ` +
    (o.deleted !== undefined || !o.feed ? deleted : '') +
    left +
    // Why it made them is in the sentence the run ends on.
    count('made by this run', o.made) +
    count('commented on', o.commented) +
    count('comments deleted', o.commentsDeleted) +
    (o.notReached ? `  not reached ${o.notReached} masked record(s)` : '') +
    (o.notRead ? `  not known for ${o.notRead} masked record(s): ${o.unread ?? 'not read'}` : '')
  );
}

/**
 * Whether a run left some of the field history or of the posts it was asked
 * to delete, which a resume deletes: a stop came first, or the org would not
 * read them.
 */
export function historyToDelete(
  history:
    | {
        objects: ReadonlyArray<Pick<MaskingHistoryRunObject, 'deleted' | 'notReached' | 'notRead'>>;
      }
    | undefined,
): boolean {
  return (history?.objects ?? []).some(
    (o) => o.deleted !== undefined && (o.notReached ?? 0) + (o.notRead ?? 0) > 0,
  );
}

/** What a run says last of a stop that cut the count of the posts its feeds still hold, and no more. */
export const POSTS_COUNT_CUT =
  'the stop cut the count of the posts the feed still holds, and nothing of the masking: every ' +
  'record it was for was masked, and nothing is left to resume';

/** Whether a stop came before a run had counted those posts. */
export function postsCountCut(
  history: { objects: ReadonlyArray<Pick<MaskingHistoryRunObject, 'stopped'>> } | undefined,
): boolean {
  return (history?.objects ?? []).some((o) => o.stopped === true);
}

/** What a run's end says of the field history and the feed, one line each. */
export function historyResultLines(history: MaskingHistoryRun | undefined): string[] {
  const objects = history?.objects ?? [];
  const lines = objects.some((o) => !o.feed && o.deleted !== undefined);
  return [...objects.map(resultLine), ...(lines ? [`  ${ARCHIVE_NOT_READ}`] : [])];
}

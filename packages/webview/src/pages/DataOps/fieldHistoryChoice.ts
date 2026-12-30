import type { MaskingHistoryObject } from '@sandforge/shared';
import { historyHoldsValues } from '@sandforge/shared';

/** What an act that writes over values deletes, once written, of what keeps them. */
export interface FieldHistoryChoice {
  /** The lines of field history, and the posts of the feed nobody commented on. */
  history: boolean;
  /** With them, the posts people commented on, their comments with them. */
  commentedPosts: boolean;
}

/** Neither box ticked, as each confirmation opens. */
export const NOTHING_DELETED: FieldHistoryChoice = { history: false, commentedPosts: false };

/**
 * Whether every line and post that keeps a value of what an act writes can be
 * deleted: its boxes are offered then, and what it leaves alone.
 */
export function historyDeletable(history: readonly MaskingHistoryObject[] | undefined): boolean {
  return (history ?? []).every((o) => !historyHoldsValues(o) || o.deletable);
}

/**
 * Whether posts people commented on may be among those of the feed: counted
 * so, or not all read.
 */
export function mayHoldCommentedPosts(
  history: readonly MaskingHistoryObject[] | undefined,
): boolean {
  return (history ?? []).some(
    (o) =>
      o.feed === true &&
      historyHoldsValues(o) &&
      ((o.commented ?? 0) > 0 || o.atLeast === true || o.rows === undefined),
  );
}

/** What of it an act asks for, as its message says it: nothing where a line could not be deleted. */
export function historyAskedFor(
  choice: FieldHistoryChoice,
  history: readonly MaskingHistoryObject[] | undefined,
): { purgeHistory?: true; purgeCommentedPosts?: true } {
  if (!choice.history || !historyDeletable(history)) return {};
  return {
    purgeHistory: true,
    ...(choice.commentedPosts && mayHoldCommentedPosts(history)
      ? { purgeCommentedPosts: true as const }
      : {}),
  };
}

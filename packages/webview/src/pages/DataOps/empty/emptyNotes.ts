import { emptyingReasonWords, type RunNotice } from '@sandforge/shared';
import { noticesWords, writtenParams } from '../../../utils/hostNotices';
import type { Translate } from '../../../utils/refusalSentences';
import { reasonInWords, removalReasonText } from '../../../utils/removalReason';
import { reasonInPassing } from '../dataOpsRefusal';
import { emptyRefusedWords } from './emptyRefusal';

/** What an emptying or its undo notes beside its counts, by its code. */
export const EMPTY_NOTICE_KEYS: Readonly<Record<string, string>> = {
  EMPTY_ALL_KEPT: 'dataopsEmpty.note.allKept',
  EMPTY_DIRECT_RELATIONS_STAY: 'dataopsEmpty.note.directRelationsStay',
  EMPTY_DRAFTS_SAID: 'dataopsEmpty.note.drafts',
  EMPTY_JOBS_RUNNING: 'dataopsEmpty.note.jobsRunning',
  EMPTY_JOURNAL_UNWRITTEN: 'dataopsEmpty.note.journalUnwritten',
  EMPTY_NOTHING_LEFT: 'dataopsEmpty.note.nothingLeft',
  EMPTY_OBJECT_SAID: 'dataopsEmpty.note.object',
  EMPTY_PASS_UNREAD: 'dataopsEmpty.note.passUnread',
  EMPTY_RECORD_SAID: 'dataopsEmpty.note.record',
  EMPTY_REFUSED_AGAIN: 'dataopsEmpty.note.refusedAgain',
  EMPTY_SINCE_UNREAD: 'dataopsEmpty.note.sinceUnread',
  UNDO_BACK_IN_DRAFT: 'dataopsEmpty.note.backInDraft',
  UNDO_BACK_IN_DRAFT_MORE: 'dataopsEmpty.note.backInDraftMore',
  UNDO_DRAFTS_UNREAD: 'dataopsEmpty.note.draftsUnread',
  UNDO_NEVER_ALONE_NOT_READ_AGAIN: 'dataopsEmpty.note.neverAloneNotReadAgain',
  UNDO_NEVER_ALONE_PARENTS_UNREAD: 'dataopsEmpty.note.neverAloneParentsUnread',
  UNDO_NOT_READ_AGAIN: 'dataopsEmpty.note.notReadAgain',
  UNDO_PARENTS_UNREAD: 'dataopsEmpty.note.parentsUnread',
  UNDO_STATUSES_GIVEN_BACK: 'dataopsEmpty.note.statusesGivenBack',
  UNDO_STATUSES_TO_GIVE_BACK: 'dataopsEmpty.note.statusesToGiveBack',
};

/**
 * Why records of an object stay, or what was done before they went, in the
 * interface language where SandForge wrote it; as it came where the org did.
 */
export function emptyReasonText(said: string, t: Translate): string {
  const known = emptyingReasonWords(said);
  if (known) return reasonInWords(known, t, emptyReasonText);
  return emptyRefusedWords({ message: said }, t) ?? removalReasonText(said, t);
}

/** Why the hard delete box is greyed out: whether the user may was not read. */
export function hardUnreadWords(said: string, t: Translate): string {
  return emptyingReasonWords(said)
    ? emptyReasonText(said, t)
    : t('dataopsEmpty.options.hardUnread', { reason: reasonInPassing(said, t) });
}

/** The notices whose reason another sentence follows. */
const FOLLOWED: ReadonlySet<string> = new Set(['EMPTY_DRAFTS_SAID', 'EMPTY_PASS_UNREAD']);

/** `said` as a sentence another follows: with the full stop it may lack, ending on what the org answered. */
const ended = (said: string, t: Translate): string =>
  /[.!?。！？]$/u.test(said) ? said : t('dataopsEmpty.note.ended', { said });

/**
 * What an emptying or its undo notes, each in the interface language by its
 * code; the extension's sentence of one no code here says.
 */
export function emptyNotesWords(notices: readonly RunNotice[] = [], t: Translate): string[] {
  return notices.flatMap(({ code, params, message }) => {
    const key = EMPTY_NOTICE_KEYS[code];
    if (key !== undefined) {
      const written = writtenParams(params);
      if (typeof params?.reason !== 'string') return [t(key, written)];
      const said = emptyReasonText(params.reason, t);
      const reason = FOLLOWED.has(code) ? ended(said, t) : said;
      return [t(key, { ...written, reason })];
    }
    // What another run has a notification for: the duplicate rules, a masking left stopped.
    const [shared] = noticesWords([{ code, params: params ?? {} }], t);
    return [shared ?? emptyRefusedWords({ code, message }, t) ?? message];
  });
}

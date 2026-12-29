import { emptyingReasonWords, type RunNotice } from '@sandforge/shared';
import { noticesWords, writtenParams } from '../../../utils/hostNotices';
import type { Translate } from '../../../utils/refusalSentences';
import { rowNoteText } from '../../../utils/rowNote';
import { emptyRefusedWords } from './emptyRefusal';

/** What an emptying or its undo notes beside its counts, by its code. */
export const EMPTY_NOTICE_KEYS: Readonly<Record<string, string>> = {
  EMPTY_DRAFTS_SAID: 'dataopsEmpty.note.drafts',
  EMPTY_JOBS_RUNNING: 'dataopsEmpty.note.jobsRunning',
  EMPTY_JOURNAL_UNWRITTEN: 'dataopsEmpty.note.journalUnwritten',
  EMPTY_NOTHING_LEFT: 'dataopsEmpty.note.nothingLeft',
  EMPTY_OBJECT_SAID: 'dataopsEmpty.note.object',
  EMPTY_RECORD_SAID: 'dataopsEmpty.note.record',
  EMPTY_REFUSED_AGAIN: 'dataopsEmpty.note.refusedAgain',
  EMPTY_SINCE_UNREAD: 'dataopsEmpty.note.sinceUnread',
  UNDO_BACK_IN_DRAFT: 'dataopsEmpty.note.backInDraft',
  UNDO_BACK_IN_DRAFT_MORE: 'dataopsEmpty.note.backInDraftMore',
  UNDO_DRAFTS_UNREAD: 'dataopsEmpty.note.draftsUnread',
  UNDO_NOT_READ_AGAIN: 'dataopsEmpty.note.notReadAgain',
  UNDO_PARENTS_UNREAD: 'dataopsEmpty.note.parentsUnread',
  UNDO_STATUSES_GIVEN_BACK: 'dataopsEmpty.note.statusesGivenBack',
  UNDO_STATUSES_TO_GIVE_BACK: 'dataopsEmpty.note.statusesToGiveBack',
};

/** What a limit's note names where the org named no trigger, and no limit. */
const UNNAMED: Readonly<Record<string, string>> = {
  "The target's automation": 'dataopsEmpty.said.someAutomation',
  'a Salesforce limit': 'dataopsEmpty.said.someLimit',
};

/**
 * Why records of an object stay, or what was done before they went, in the
 * interface language where SandForge wrote it; as it came where the org did.
 */
export function emptyReasonText(said: string, t: Translate): string {
  const known = emptyingReasonWords(said);
  if (!known) return emptyRefusedWords({ message: said }, t) ?? rowNoteText(t, said);
  const { who, limit, why, ...held } = known.params;
  // The number a sentence turns on: of records, or of the calls a limit cost.
  const count = known.params.count ?? known.params.calls;
  const named = Object.entries({ who, limit }).flatMap(([name, value]) => {
    if (typeof value !== 'string') return [];
    return [[name, value in UNNAMED ? t(UNNAMED[value]) : value]];
  });
  return t(known.key, {
    ...writtenParams(held),
    ...(Object.fromEntries(named) as Record<string, string>),
    ...(typeof why === 'string' ? { why: emptyReasonText(why, t) } : {}),
    ...(count === undefined ? {} : writtenParams({ count, formatted: count })),
  });
}

/** Why the hard delete box is greyed out: whether the user may was not read. */
export function hardUnreadWords(said: string, t: Translate): string {
  return emptyingReasonWords(said)
    ? emptyReasonText(said, t)
    : t('dataopsEmpty.options.hardUnread', { reason: said });
}

/**
 * What an emptying or its undo notes, each in the interface language by its
 * code; the extension's sentence of one no code here says.
 */
export function emptyNotesWords(notices: readonly RunNotice[] = [], t: Translate): string[] {
  return notices.flatMap(({ code, params, message }) => {
    const key = EMPTY_NOTICE_KEYS[code];
    if (key !== undefined) {
      const reason =
        typeof params?.reason === 'string' ? { reason: emptyReasonText(params.reason, t) } : {};
      return [t(key, { ...writtenParams(params), ...reason })];
    }
    // What another run has a notification for: the duplicate rules, a masking left stopped.
    const [shared] = noticesWords([{ code, params: params ?? {} }], t);
    return [shared ?? emptyRefusedWords({ code, message }, t) ?? message];
  });
}

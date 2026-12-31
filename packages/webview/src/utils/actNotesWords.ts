import { UNWORDED, actNote, type RunNotice } from '@sandforge/shared';
import type { Translate } from './refusalSentences';
import { listWords } from './listWords';
import { withoutItsStatement } from './quotedStatement';
import { reasonInWords, removalReasonText } from './removalReason';

/** What of a user itself a note names, beside the accesses it names as the org does. */
const OF_A_USER: Readonly<Record<string, string>> = {
  active: 'actNotes.users.thing.active',
  frozen: 'actNotes.users.thing.frozen',
  profile: 'actNotes.users.thing.profile',
  'the user itself': 'actNotes.users.thing.itself',
};

/** What a note of a run of users holds that is written in English, in the interface language. */
function usersWords(params: NonNullable<RunNotice['params']>, t: Translate): typeof params {
  const { thing, things, sentBy } = params;
  const named = (one: string): string => (one in OF_A_USER ? t(OF_A_USER[one]) : one);
  return {
    ...params,
    ...(typeof thing === 'string' ? { thing: named(thing) } : {}),
    ...(typeof things === 'string' ? { things: things.split(', ').map(named).join(', ') } : {}),
    ...(typeof sentBy === 'string' ? { sentBy: listWords(sentBy.split(' and '), t) } : {}),
  };
}

/** One note in words; the sentence it came as where it has none. */
function inWords({ code, params = {}, message }: RunNotice, t: Translate): string {
  return code === UNWORDED
    ? withoutItsStatement(message)
    : reasonInWords({ key: code, params: usersWords(params, t) }, t, whyInWords);
}

/** Why, as a note gives it: a note of its own, a reason of a removal, or what the org or the disk said. */
function whyInWords(said: string, t: Translate): string {
  const note = actNote(said);
  return note.code === UNWORDED ? removalReasonText(said, t) : inWords(note, t);
}

/**
 * What an act noted beside its counts (`RunNotice`), each once, in the
 * interface language: the extension writes them in English, for the command
 * line and the log.
 */
export function actNotesWords(notices: readonly RunNotice[], t: Translate): string[] {
  return [...new Set(notices.map((notice) => inWords(notice, t)))];
}

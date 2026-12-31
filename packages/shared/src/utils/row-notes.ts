/**
 * What a run writes of its own under a row the target refused — the row went
 * again for a lock, or without what the target had refused of it, or did not
 * and why — told by its words, for a panel to say it in its own language.
 * What the target said is in the language of the org's user, and stays as it
 * came.
 *
 * The run writes them in English, for the command line and the log. Each is
 * recognized word for word, so one changed where it is written is changed
 * here with it: `rowNoteWords.test.ts`, in the extension, reads both.
 */

import {
  RULE_NOTE,
  RULE_NOTE_KEYS,
  ruleNoteSentences,
  SENT_ONCE_WITHOUT,
  SENT_FOR_RULES,
  SENT_SO_OFTEN,
  type NoteSentence,
} from './rule-notes.js';

/** A note of a row: the key of its words, and what they hold. */
export interface RowNoteWords extends NoteSentence {
  /** The sentences that follow the first, of a note said in several. */
  then?: NoteSentence[];
  /** What stands before the note on its line, most often the refusal, and what joins the two. */
  after?: { text: string; joint: string };
}

/** One note: the words the run writes, and the key the panel says it by. */
interface Note {
  key: string;
  said: RegExp;
}

/** A note that may stand at the end of a line another text begins. */
function ending(words: string, flags = ''): RegExp {
  return new RegExp(`^(?:(?<before>[\\s\\S]+?)(?<joint> — | ))?${words}$`, flags);
}

const LOCKED = 'the target still could not lock a record the write needed';
/** The refusal a note answers: `after the first refusal: <what the target said>`. */
const AFTER = 'after the (?:first|\\w+) refusal: (?<why>[\\s\\S]+)$';

const RULE_OFF =
  "To have it written as a new record, turn the target's duplicate rule off while the run writes\\.";
const NOT_ALONE = 'Not sent again on its own, which says the record the rule matched: ';
const SPENT = 'the run had spent the (?<max>\\d+) smaller calls it allows itself\\.';
const NONE_LEFT = 'what the org has left today allowed the run none\\.';
const HONOUR = "or have it honour the bypass Forge's automation mute sets\\.";
const NOT_LINKED = 'Not linked to the record the target names: (?<field>\\S+) ';
const ONLY_AS_READ =
  ', and a row is linked only by a field written as read, whatever value the run wrote in it\\.';
const REFORMED = 'with another form of (?<fields>.+?) that reaches no one';
const VALUES = 'with (?<values>.+? set to ".*")';
const NOT_AGAIN_FORMED =
  'it was not sent again under another form, which would have got it past that check\\.';
const CHANGED_MEANWHILE =
  'This record was changed in the org before its call could go again: it was ';
const UNANSWERED = 'The call was sent and its answer never came back: ';

const NOTES: readonly Note[] = [
  {
    key: 'common.rowNote.emailNobodyDeletes',
    said: ending(
      'Nobody can delete the email (?<email>\\w+), nor the case, the contact or the account it ' +
        'is on: it names a task that is not in this org, most often one of the org it was ' +
        'copied from, and Salesforce lets no one change that\\. Only Salesforce Support can ' +
        'delete it \\(UNKNOWN_EXCEPTION\\)\\.',
    ),
  },
  {
    key: 'common.rowNote.stillLocked',
    said: ending(
      `sent again (?:once|(?<count>\\d+) times), (?:waiting longer each time: )?${LOCKED}\\.?`,
      'i',
    ),
  },
  {
    key: 'common.rowNote.reformedWithout',
    said: new RegExp(
      '^Sent again with (?<fields>.+?) in another form that reaches no one and without ' +
        `(?<others>.+?) ${AFTER}`,
    ),
  },
  {
    key: 'common.rowNote.reformed',
    said: new RegExp(
      `^Sent again with (?<fields>.+?) in another form that reaches no one ${AFTER}`,
    ),
  },
  // A frozen load says the fields it left out first, then those in another form.
  {
    key: 'common.rowNote.reformedWithoutAndWith',
    said: new RegExp(
      `^Sent again without (?<others>[^"]+?) and ${REFORMED} and ${VALUES} ${AFTER}`,
    ),
  },
  {
    key: 'common.rowNote.reformedWith',
    said: new RegExp(`^Sent again ${REFORMED} and ${VALUES} ${AFTER}`),
  },
  {
    key: 'common.rowNote.reformedWithout',
    said: new RegExp(`^Sent again without (?<others>[^"]+?) and ${REFORMED} ${AFTER}`),
  },
  { key: 'common.rowNote.reformed', said: new RegExp(`^Sent again ${REFORMED} ${AFTER}`) },
  {
    key: 'common.rowNote.withoutAndWith',
    said: new RegExp(`^Sent again without (?<fields>[^"]+?) and ${VALUES} ${AFTER}`),
  },
  { key: 'common.rowNote.with', said: new RegExp(`^Sent again ${VALUES} ${AFTER}`) },
  {
    key: 'common.rowNote.without',
    said: new RegExp(`^Sent again without (?<fields>.+?)(?: too)? ${AFTER}`),
  },
  {
    key: 'common.rowNote.withoutOwner',
    said: /^Sent without (?<fields>.+?): the target refused the same owner, inactive there, earlier in the run, (?<why>[\s\S]+)$/,
  },
  {
    key: 'common.rowNote.withoutValue',
    said: /^Sent without (?<fields>.+?): the target refused the same value under the same record type earlier in the run, (?<why>[\s\S]+)$/,
  },
  {
    key: 'common.rowNote.notAgain',
    said: /^Not sent again: a row goes again without the fields the target refused (?<max>\d+) times at most\.$/,
  },
  {
    key: 'common.rowNote.notAgainForRules',
    said: /^Not sent again: a row goes again (?<max>\d+) times at most without the fields the validation rules of the target refused, or its lookup filters\.$/,
  },
  {
    key: 'common.rowNote.noField',
    said: ending(
      'A validation rule of the target, or a trigger with its code, refused the row without ' +
        'naming a field: there was none to send it again without\\.',
    ),
  },
  {
    key: 'common.rowNote.sentSoOften',
    said: ending(`A${SENT_SO_OFTEN}, it was not sent again\\.`),
  },
  {
    key: 'common.rowNote.sentForRules',
    said: ending(`A${SENT_FOR_RULES.replace('forRules', 'max')}, it was not sent again\\.`),
  },
  {
    key: 'common.rowNote.sentOnceWithout',
    said: ending(`A${SENT_ONCE_WITHOUT}, it was not sent again\\.`),
  },
  {
    key: 'common.rowNote.quotesADuplicate',
    said: ending(`The refusal quotes a duplicate: ${NOT_AGAIN_FORMED}`),
  },
  {
    key: 'common.rowNote.duplicateUnread',
    said: ending(
      'The target may have refused the row as a duplicate, and whether it holds a record of ' +
        `(?<object>\\w+) with the same address or number could not be read: ${NOT_AGAIN_FORMED}`,
    ),
  },
  {
    key: 'common.rowNote.duplicateHeld',
    said: ending(
      'The target already holds a record of (?<object>\\w+) with the (?<field>[\\w.]+) the row ' +
        'was sent, (?<id>\\w+), and may have refused it as a duplicate of that one: ' +
        NOT_AGAIN_FORMED,
    ),
  },
  {
    key: 'common.rowNote.relayed',
    said: ending(
      'Not linked to the record this refusal names: a trigger or a flow of the target relays it, ' +
        'and that record is the one the automation met, which may not be this one\\.',
    ),
  },
  {
    key: 'common.rowNote.notLinked',
    said: ending(`${NOT_LINKED}is a field the run anonymizes or cuts${ONLY_AS_READ}`),
  },
  {
    key: 'common.rowNote.notLinkedContact',
    said: ending(
      `${NOT_LINKED}holds a contact point the run replaced with one of its own, which reaches ` +
        `no one${ONLY_AS_READ}`,
    ),
  },
  {
    key: 'common.rowNote.notAloneRows',
    said: ending(
      `${NOT_ALONE}a run does so for (?<max>\\d+) records of an object at most\\. ${RULE_OFF}`,
    ),
  },
  { key: 'common.rowNote.notAloneSpent', said: ending(`${NOT_ALONE}${SPENT} ${RULE_OFF}`) },
  { key: 'common.rowNote.notAloneNone', said: ending(`${NOT_ALONE}${NONE_LEFT} ${RULE_OFF}`) },
  {
    key: 'common.rowNote.notAloneFailed',
    said: ending(
      `${NOT_ALONE}the call before it failed for a reason that is no record's ` +
        `\\((?<why>[\\s\\S]+)\\)\\. ${RULE_OFF}`,
    ),
  },
  {
    key: 'common.rowNote.aloneInVain',
    said: ending(
      'Sent again on its own, which says the record the rule matched, it failed for another ' +
        `reason \\((?<why>[\\s\\S]+)\\)\\. ${RULE_OFF}`,
    ),
  },
  {
    key: 'common.rowNote.limitAlone',
    said: ending(
      "Sent on its own, the record still made the target's automation hit a Salesforce limit: " +
        `the automation does too much for this record alone — fix it, ${HONOUR}`,
    ),
  },
  {
    key: 'common.rowNote.limitKeptWhole',
    said: ending(
      'Not sent in smaller calls: records of the same object sent on their own were refused for ' +
        'a Salesforce limit too, so a smaller call would not take it — ' +
        `fix the target's automation, ${HONOUR}`,
    ),
  },
  { key: 'common.rowNote.limitSpent', said: ending(`Not sent in smaller calls: ${SPENT}`) },
  { key: 'common.rowNote.limitNone', said: ending(`Not sent in smaller calls: ${NONE_LEFT}`) },
  {
    key: 'common.rowNote.unanswered',
    said: ending(
      `${UNANSWERED}the target may hold any of these records, and which of them is unknown\\. ` +
        'Counted as failed and never sent again, they are not among the records the run ' +
        'created, which its removal deletes\\.',
    ),
  },
  {
    key: 'common.rowNote.unansweredOne',
    said: ending(
      `${UNANSWERED}the org may hold this record, and whether it does is unknown\\. Counted as ` +
        'failed and never sent again, it is not among the records the run names as created, ' +
        "which its removal deletes; a sweep of the run's window shows what its user created\\.",
    ),
  },
  {
    key: 'common.rowNote.unansweredChange',
    said: ending(
      `${UNANSWERED}whether the org changed or deleted this record is unknown\\. Run this again ` +
        'once the org answers: doing it twice does no more than once\\.',
    ),
  },
  {
    key: 'common.rowNote.changedMeanwhile',
    said: ending(
      `${CHANGED_MEANWHILE}left as it is\\. Set there what the run was to give it, if it still ` +
        'lacks it\\.',
    ),
  },
  {
    key: 'common.rowNote.notDeletedMeanwhile',
    said: ending(
      `${CHANGED_MEANWHILE}not deleted\\. Look at what changed, and delete it if it is to go\\.`,
    ),
  },
  {
    key: 'common.rowNote.changedBeforeItsDelete',
    said: ending(
      'Someone changed this record in the org after it was read, before its delete went: it was ' +
        'not deleted\\. Look at what changed, and delete it if it is to go\\.',
    ),
  },
  {
    key: 'common.rowNote.changeNotSaid',
    said: ending(
      'Not deleted: just before its delete, the org did not say whether someone had changed it ' +
        'since it was read, or one its delete dates anew\\. Run the same again\\. ' +
        'The org said: (?<why>[\\s\\S]+)',
    ),
  },
  {
    key: 'common.rowNote.datedLater',
    said: ending(
      'Not deleted: just before its delete, the org dated this record later than it was read, ' +
        'and did not say who it deletes as, to tell a change of someone from its own\\. ' +
        'Run the same again\\. The org said: (?<why>[\\s\\S]+)',
    ),
  },
  {
    key: 'common.rowNote.leftInBinMeanwhile',
    said: ending(
      'This record was deleted again in the org before its call could go again: it was left in ' +
        'the recycle bin\\. Bring it back from there if it is to come back\\.',
    ),
  },
  {
    key: 'common.rowNote.mayHoldTheValues',
    said: ending(
      'The answer to the update of this record was lost, and the record was changed in the org ' +
        'before the update could go again: the values of the run may have gone in before that ' +
        'change\\. Look at the record, and set there what it still lacks\\.',
    ),
  },
  {
    key: 'common.rowNote.changedEachTime',
    said: ending(
      "The org's own automation changed it again each time it was about to be given its values " +
        'back, so it was left as it is \\(ENTITY_FAILED_IFLASTMODIFIED_ON_UPDATE: entity failed ' +
        'If-Unmodified-Since test on update\\)\\. Run it again once that automation is through\\.',
    ),
  },
  {
    key: 'common.rowNote.changedUnmasked',
    said: ending(
      'It was changed after it was read, and the run stopped before it was masked again\\.',
    ),
  },
  {
    key: 'common.rowNote.notSentWithAnother',
    said: ending('Not sent: another row of its call was not\\.'),
  },
  {
    key: 'common.rowNote.notSaidEmpty',
    said: ending(
      'The target did not say whether it is still empty \\((?<why>[\\s\\S]+)\\): it was not set, ' +
        'which could have written over what someone set since\\.',
    ),
  },
  {
    key: 'common.rowNote.whoseNotKnown',
    said: ending(
      'It names another record, and nothing says whether it did before the run or someone set ' +
        'it since: left as it is\\. Set it in the target, or empty it there and resume the run ' +
        'or run it again\\.',
    ),
  },
  {
    key: 'common.rowNote.setByOthers',
    said: ending('Set to another record since the run left it empty: left as it is\\.'),
  },
  {
    key: 'common.rowNote.valueSetByOthers',
    said: ending('Set to another value since the run wrote the record: left as it is\\.'),
  },
  {
    key: 'common.rowNote.stillHoldsAfterErasure',
    said: ending(
      '(?<id>\\w+) still holds its (?<fields>[\\w., ]+): the org took no other value there\\. The ' +
        'rest of the record is erased\\. Let the org take an empty value, or another one, in ' +
        'that field, then erase it again, or delete the record\\.',
    ),
  },
  {
    key: 'common.rowNote.jobUnmatched',
    said: ending(
      'Bulk API job (?<job>\\S*) gave them no result of their own, and wrote records no row was ' +
        'matched to: the target may hold any of these records, and which of them is unknown\\.',
    ),
  },
  {
    key: 'common.rowNote.unansweredJob',
    said: ending(
      'Counted as failed and never sent again, they are not among the records the run created; ' +
        "the records the job wrote that no row was matched to are, and the run's removal " +
        'deletes them\\.',
    ),
  },
];

/** The note of a rule read by its words, said in several sentences. */
const BY_RULE = ending(RULE_NOTE);

/** The values a row went again with, `Field set to "value"`, as every language reads them. */
const VALUE_SET = /([\w.]+) set to "/g;

/**
 * What a line under a refused row says, when the run wrote it: the last note
 * of the line, and what stands before it, which may end with another.
 *
 * @param text - The line, what the target said before the note included.
 * @returns The note's words, or nothing for a line of the target's or of no note known.
 */
export function rowNoteWords(text: string): RowNoteWords | undefined {
  const byRule = BY_RULE.exec(text)?.groups as Record<string, string | undefined> | undefined;
  if (byRule) {
    const [first, ...then] = ruleNoteSentences(byRule);
    return { ...first, then, ...standsAfter(byRule) };
  }
  for (const { key, said } of NOTES) {
    const groups = said.exec(text)?.groups;
    if (!groups) continue;
    const { before, joint, count, max, values, ...held } = groups as Record<
      string,
      string | undefined
    >;
    const params: Record<string, string | number> = {};
    for (const [name, value] of Object.entries(held)) if (value !== undefined) params[name] = value;
    if (values !== undefined) params.values = values.replace(VALUE_SET, '$1 = "');
    // "once", when a stop cut the sends short.
    if ('count' in groups) params.count = count === undefined ? 1 : Number(count);
    if (max !== undefined) params.max = Number(max);
    return {
      key,
      params,
      ...standsAfter({ before, joint }),
    };
  }
  return undefined;
}

/** What stands before a note on its line, when something does. */
function standsAfter({
  before,
  joint,
}: Readonly<Record<string, string | undefined>>): Pick<RowNoteWords, 'after'> {
  return before !== undefined && joint !== undefined ? { after: { text: before, joint } } : {};
}

/** The keys the panel must hold words under: what a note of a row may be said by. */
export function rowNoteKeys(): string[] {
  return [...new Set([...NOTES.map(({ key }) => key), ...RULE_NOTE_KEYS])].sort();
}

/** The pattern of every note of a row: read against what the run writes. */
export function rowNoteWordings(): readonly RegExp[] {
  return [BY_RULE, ...NOTES.map(({ said }) => said)];
}

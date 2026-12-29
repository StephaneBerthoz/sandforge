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

/** A note of a row: the key of its words, and what they hold. */
export interface RowNoteWords {
  key: string;
  params: Record<string, string | number>;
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
const AFTER = 'after the \\w+ refusal: (?<why>[\\s\\S]+)$';

const RULE_OFF =
  "To have it written as a new record, turn the target's duplicate rule off while the run writes\\.";
const NOT_ALONE = 'Not sent again on its own, which says the record the rule matched: ';
const SPENT = 'the run had spent the (?<max>\\d+) smaller calls it allows itself\\.';
const NONE_LEFT = 'what the org has left today allowed the run none\\.';
const HONOUR = "or have it honour the bypass Forge's automation mute sets\\.";
const NOT_LINKED = 'Not linked to the record the target names: (?<field>\\S+) ';
const ONLY_AS_READ =
  ', and a row is linked only by a field written as read, whatever value the run wrote in it\\.';
const UNANSWERED = 'The call was sent and its answer never came back: ';

const NOTES: readonly Note[] = [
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
  {
    key: 'common.rowNote.withoutAndWith',
    said: new RegExp(
      `^Sent again without (?<fields>[^"]+?) and with (?<values>.+? set to ".*") ${AFTER}`,
    ),
  },
  {
    key: 'common.rowNote.with',
    said: new RegExp(`^Sent again with (?<values>.+? set to ".*") ${AFTER}`),
  },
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
    key: 'common.rowNote.noField',
    said: ending(
      'A validation rule of the target, or a trigger with its code, refused the row without ' +
        'naming a field: there was none to send it again without\\.',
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
        'created, which removing its records takes back\\.',
    ),
  },
  {
    key: 'common.rowNote.unansweredOne',
    said: ending(
      `${UNANSWERED}the org may hold this record, and whether it does is unknown\\. Counted as ` +
        'failed and never sent again, it is not among the records the run names as created, ' +
        "which its removal takes back; a sweep of the run's window shows what its user created\\.",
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
        "the records the job wrote that no row was matched to are, and removing the run's " +
        'records takes them back\\.',
    ),
  },
];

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
      ...(before !== undefined && joint !== undefined ? { after: { text: before, joint } } : {}),
    };
  }
  return undefined;
}

/** The keys the panel must hold words under: what a note of a row may be said by. */
export function rowNoteKeys(): string[] {
  return NOTES.map(({ key }) => key).sort();
}

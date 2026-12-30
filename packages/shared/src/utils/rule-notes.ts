/**
 * What a run writes under a record a validation rule of the target refused
 * without naming one of its addresses or numbers: which rule it was, when its
 * words tell, what the rule reads, what of the record was tried, and why the
 * record went no further. One note of the run says it in several sentences,
 * told apart here so that a panel says each in its own language.
 *
 * The run writes the note in `refusingRules.ts`, in the extension, for the
 * command line and the log: words changed there are changed here with them
 * (`rowNoteWords.test.ts`, in the extension, reads both).
 */

/** A sentence of a note: the key of its words, and what they hold. */
export interface NoteSentence {
  key: string;
  params: Record<string, string | number>;
}

/** Names of rules or fields, as a note lists them. */
const NAMES = '[\\w.]+(?:, [\\w.]+)*';

/** Why the write sent the record no more while a form of what the rule reads was left. */
export const SENT_SO_OFTEN = 'lready sent again (?<max>\\d+) times, the most a load does';
export const SENT_FOR_RULES =
  'lready sent again (?<forRules>\\d+) times without the fields the validation rules of the ' +
  'target refused, the most a load does';
/** Of the runs that sent a record again once at most, kept to be read. */
export const SENT_ONCE_WITHOUT =
  'lready sent again for a field a refusal named, which a load does once';

/** The fields a rule reads that the run did not follow. */
const NOT_FOLLOWED =
  `(?:(?<formulas>${NAMES}), (?:a formula field|formula fields) the run does not follow)?` +
  `(?:(?:; and )?(?<undescribed>${NAMES}), which the target does not describe to the user the ` +
  'run writes as, and may be (?:a formula field|formula fields))?';

/** What came of the forms of what the rule reads. */
const ENDS =
  `(?:(?<stopped>refused for something else too|a${SENT_SO_OFTEN}|a${SENT_FOR_RULES}|a${SENT_ONCE_WITHOUT}), ` +
  'it was not sent again|(?<none>none of the other forms that reach no one was taken)' +
  '(?:, and a row never goes without (?<guess>a field on a guess)' +
  `|, and the target requires (?<required>${NAMES})|, nor the row without (?<spared>${NAMES}))?)`;

/** The words of the note, as a regular expression's source, its last full stop included. */
export const RULE_NOTE =
  `(?:Validation rule (?<rules>${NAMES}) of the target|The target) refused the row ` +
  `(?:on (?<shownOn>${NAMES})|without naming a field)` +
  '(?:, and (?<readsNone>reads none) of the addresses and phone numbers the run wrote ' +
  'unreachable in it: there was none to send it again without' +
  `|(?:\\. It reads (?<reads>${NAMES}), which the run wrote unreachable` +
  `|(?:\\. It reads ${NOT_FOLLOWED}|, and its (?<unread>formula could not be read)` +
  '|, in the words of no validation rule the run could read)' +
  `\\. The run wrote (?<wrote>${NAMES}) unreachable in it): ${ENDS})\\.`;

/** Every key {@link ruleNoteSentences} may say a sentence by. */
export const RULE_NOTE_KEYS = [
  'common.rowNote.refusedByRule',
  'common.rowNote.refusedByRuleOn',
  'common.rowNote.refusedByNoRule',
  'common.rowNote.ruleReadsNone',
  'common.rowNote.ruleReads',
  'common.rowNote.ruleReadsFormulas',
  'common.rowNote.ruleReadsUndescribed',
  'common.rowNote.ruleFormulaUnread',
  'common.rowNote.wroteUnreachable',
  'common.rowNote.refusedOtherwise',
  'common.rowNote.sentSoOften',
  'common.rowNote.sentForRules',
  'common.rowNote.sentOnceWithout',
  'common.rowNote.noFormTaken',
  'common.rowNote.noFormOnAGuess',
  'common.rowNote.noFormRequired',
  'common.rowNote.noFormNorWithout',
] as const;

/** A sentence of the note, by one of its keys. */
type Said = NoteSentence & { key: (typeof RULE_NOTE_KEYS)[number] };

const say = (key: Said['key'], params: Said['params'] = {}): Said => ({ key, params });

/** The sentence that names the fields the note holds; none when it holds none. */
const naming = (key: Said['key'], fields: string | undefined): Said[] =>
  fields === undefined ? [] : [say(key, { fields })];

/** What a note recognized by {@link RULE_NOTE} holds, by the names of its groups. */
type Held = Readonly<Record<string, string | undefined>>;

/** The rule that refused the record and where it showed its error, or that none of those read did. */
function whichRule({ rules, shownOn }: Held): Said {
  if (rules === undefined) return say('common.rowNote.refusedByNoRule');
  return shownOn === undefined
    ? say('common.rowNote.refusedByRule', { rules })
    : say('common.rowNote.refusedByRuleOn', { rules, shownOn });
}

/** What came of the forms tried of what the rule reads. */
function whatCameOfIt({ stopped, max, forRules, reads, guess, required, spared }: Held): Said {
  if (max !== undefined) return say('common.rowNote.sentSoOften', { max: Number(max) });
  if (forRules !== undefined) {
    return say('common.rowNote.sentForRules', { max: Number(forRules) });
  }
  if (stopped !== undefined) {
    return say(
      stopped.startsWith('refused')
        ? 'common.rowNote.refusedOtherwise'
        : 'common.rowNote.sentOnceWithout',
    );
  }
  if (guess !== undefined) return say('common.rowNote.noFormOnAGuess');
  if (required !== undefined) return say('common.rowNote.noFormRequired', { fields: required });
  if (spared === undefined) return say('common.rowNote.noFormTaken');
  // "it" is what the rule reads.
  return say('common.rowNote.noFormNorWithout', {
    fields: spared === 'it' && reads !== undefined ? reads : spared,
  });
}

/** The sentences of a note {@link RULE_NOTE} recognized, in the order the run says them. */
export function ruleNoteSentences(held: Held): [Said, ...Said[]] {
  const { readsNone, reads, formulas, undescribed, unread, wrote } = held;
  if (readsNone !== undefined) return [whichRule(held), say('common.rowNote.ruleReadsNone')];
  return [
    whichRule(held),
    ...naming('common.rowNote.ruleReads', reads),
    ...naming('common.rowNote.ruleReadsFormulas', formulas),
    ...naming('common.rowNote.ruleReadsUndescribed', undescribed),
    ...(unread === undefined ? [] : [say('common.rowNote.ruleFormulaUnread')]),
    ...naming('common.rowNote.wroteUnreachable', wrote),
    whatCameOfIt(held),
  ];
}

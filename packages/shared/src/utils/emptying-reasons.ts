/**
 * What an emptying or its undo says of an object beside the org's refusals —
 * records sent again, relations that had to go first, a status set back, a
 * record that no longer is in the recycle bin — told by its words, for the
 * page to say it in its own language. What the org said stays as it came.
 *
 * The deletes write them in English, for the command line and the log too.
 * Each is recognized word for word, so one changed where it is written is
 * changed here with it: `emptyingReasonWords.test.ts`, in the extension,
 * reads both.
 */

/** A reason: the key of its words, and what they hold. */
export interface EmptyingReasonWords {
  key: string;
  params: Record<string, string | number>;
}

/** What holds a number: the page writes its thousands. `count` tells the plural too. */
const NUMBERS: ReadonlySet<string> = new Set([
  'count',
  'max',
  'from',
  'size',
  'alone',
  'calls',
  'deleted',
  'gone',
  'refused',
]);

const WHY = '(?<why>[\\s\\S]+)';
/** `Ledger_Trigger (before delete) hit Too many SOQL queries on a call of 116`. */
const HIT = '(?<who>.+) hit (?<limit>.+) on a call of (?<from>\\d+)';
const MORE = '(?<calls>\\d+) calls? more\\.';
const NOT_SMALLER = '(?<count>\\d+) not sent in smaller calls: ';
const FIRST =
  '(?<count>\\d+) relation\\(s\\) of contacts to other accounts were deleted first: Salesforce ' +
  'refuses an account while one of its contacts is related to another\\.';
const NOT_CHECKED =
  'Not checked: (?<count>\\d+) refused record\\(s\\) could not be read back once the rest had ' +
  'gone, to tell whether deleting a parent after them deleted them too';
const SET_TO = 'Status set to (?<draft>.+?) for the delete, ';

const REASONS: ReadonlyArray<readonly [key: string, said: string]> = [
  ['dataopsEmpty.said.noReason', 'The org gave no reason\\.'],
  ['dataopsEmpty.said.noAnswer', 'The org gave no answer for it\\.'],
  ['dataopsEmpty.said.noAnswerDocument', 'The org gave no answer for its document\\.'],
  // What the simulation could not read, by the sentence the panel says it in.
  [
    'dataopsEmpty.options.hardUnread',
    'whether the user has Bulk API Hard Delete could not be read: (?<reason>[\\s\\S]+)',
  ],
  ['dataopsEmpty.said.limitMissing', 'the limits the org answered list no (?<name>\\w+)'],
  [
    'dataopsEmpty.said.noLastChange',
    '(?<object>\\w+) \\(its records keep neither who changed them last nor when\\)',
  ],
  [
    'dataopsEmpty.said.fileNotForGood',
    'A file is never deleted for good: that takes a Bulk API job, which no file was ever sent ' +
      'by\\. Not sent\\.',
  ],
  [
    'dataopsEmpty.said.jobNotHandedOver',
    `Not deleted for good: the job was not handed over — ${WHY}`,
  ],
  [
    'dataopsEmpty.said.hardUnavailable',
    'Records cannot be deleted for good through this connection: nothing was sent\\.',
  ],
  [
    'dataopsEmpty.said.hardRefused',
    'The user SandForge connects as may not delete records for good in this org: Salesforce ' +
      `refused the job before it held a record \\(${WHY}\\)\\. Nothing was deleted for good, and ` +
      'nothing was sent to the recycle bin instead\\.',
  ],
  [
    'dataopsEmpty.said.undated',
    'none of CreatedDate, SystemModstamp and LastModifiedDate dates its records, so nothing ' +
      'tells those the simulation counted from those made since: none was deleted',
  ],
  [
    'dataopsEmpty.said.unkept',
    '(?<count>\\d+) more refused record\\(s\\) were counted, not kept for a second try: the ' +
      'reasons given are those of the records kept\\.',
  ],
  ['dataopsEmpty.said.relationsFirst', FIRST],
  ['dataopsEmpty.said.relationsFirstLost', `${FIRST} Undo does not bring them back\\.`],
  [
    'dataopsEmpty.said.relationsUnread',
    'Relations of its contacts to other accounts were left: which of the accounts refused are ' +
      `kept by other records could not be read: ${WHY}`,
  ],
  [
    'dataopsEmpty.said.relationsNotRead',
    `Relations of its contacts to other accounts could not be read: ${WHY}`,
  ],
  [
    'dataopsEmpty.said.relationsNotDeleted',
    `Relations of its contacts to other accounts could not be deleted: ${WHY}`,
  ],
  ['dataopsEmpty.said.notChecked', `${NOT_CHECKED}\\.`],
  ['dataopsEmpty.said.notCheckedWhy', `${NOT_CHECKED} — ${WHY}`],
  [
    'dataopsEmpty.said.lockResent',
    'The org could not lock (?<count>\\d+) record\\(s\\) \\(UNABLE_TO_LOCK_ROW\\), each sent ' +
      'again up to (?<max>\\d+) times, a wait before each: (?:(?<deleted>\\d+) deleted)?' +
      '(?:, )?(?:(?<gone>\\d+) already gone)?(?:, )?(?:(?<refused>\\d+) still refused)?\\.',
  ],
  ['dataopsEmpty.said.limitHit', `${HIT}\\.`],
  ['dataopsEmpty.said.limitHitCosting', `${HIT}: ${MORE}`],
  ['dataopsEmpty.said.limitSmaller', `${HIT}: sent (?<size>\\d+) at a time, ${MORE}`],
  [
    'dataopsEmpty.said.limitRefusedAlone',
    `${HIT}, and (?<alone>\\d+) records sent on their own were refused too: not sent in smaller ` +
      `calls, ${MORE}`,
  ],
  [
    'dataopsEmpty.said.notSmallerSpent',
    `${NOT_SMALLER}the removal had spent the (?<max>\\d+) smaller calls it allows itself\\.`,
  ],
  [
    'dataopsEmpty.said.notSmallerNone',
    `${NOT_SMALLER}what the org has left today allowed the removal none\\.`,
  ],
  ['dataopsEmpty.said.draftUnread', `${SET_TO}and not read back to be restored: ${WHY}`],
  [
    'dataopsEmpty.said.draftRefused',
    'Not set back to (?<draft>.+?) for the delete, and still (?<status>.+?): the org refused it ' +
      `— ${WHY}`,
  ],
  ['dataopsEmpty.said.draftGivenBack', `${SET_TO}then back to (?<status>.+)\\.`],
  [
    'dataopsEmpty.said.draftLeft',
    `${SET_TO}and left there: the org refused (?<status>.+?) back — ${WHY}`,
  ],

  // An undo.
  ['dataopsEmpty.said.binUnread', `The recycle bin could not be read: ${WHY}`],
  [
    'dataopsEmpty.said.goneFromBin',
    'No longer in the recycle bin, nor in the org: emptied from the bin, or pushed out of it\\.',
  ],
  [
    'dataopsEmpty.said.keptInBin',
    'Salesforce still lists it as deleted but will not bring it back: emptied from the recycle ' +
      'bin, or kept there for good — deleted on its own before a record it hangs from was ' +
      "deleted after it \\(the org answers 'Entity is not in the recycle bin'\\)",
  ],
  [
    'dataopsEmpty.said.anotherUser',
    'Deleted by another user than the one bringing it back: only Modify All Data brings back ' +
      `another's deletions \\(${WHY}\\)`,
  ],
];

const READ = REASONS.map(([key, said]) => ({ key, said: new RegExp(`^${said}$`) }));

/**
 * What a reason given for an object's records says, when SandForge wrote it.
 *
 * @param text - The reason as the result gives it.
 * @returns The key of its words and what they hold; nothing for the org's own words.
 */
export function emptyingReasonWords(text: string): EmptyingReasonWords | undefined {
  for (const { key, said } of READ) {
    const match = said.exec(text);
    if (!match) continue;
    const params = Object.fromEntries(
      Object.entries(match.groups ?? {}).map(([name, value]) => [
        name,
        // A lock's note leaves out what became of none.
        NUMBERS.has(name) ? Number(value ?? 0) : (value ?? ''),
      ]),
    );
    return { key, params };
  }
  return undefined;
}

/** The keys the page must hold words under. */
export function emptyingReasonKeys(): string[] {
  return REASONS.map(([key]) => key).sort();
}

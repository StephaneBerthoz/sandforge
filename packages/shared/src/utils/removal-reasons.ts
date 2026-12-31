/**
 * What a delete says of an object beside the counts of its result — records
 * sent again, relations that had to go first, a status set back, records the
 * user may not delete, a value the org no longer takes — told by its words,
 * for a page to say it in its own language. What the org said stays as it came.
 *
 * Every delete SandForge makes says them: the removal of a clone, a Sync run,
 * a seed or a Frozen load, with what it gives back and brings back, an
 * emptying, a rewind and their undo. They are written in English, for the
 * command line and the log too. Each is recognized word for word, so one
 * changed where it is written is changed here with it:
 * `removalReasonWords.test.ts`, in the extension, reads both.
 */

import { REWIND_REASONS } from './rewind-reasons.js';

/** A reason: the key of its words, and what they hold. */
export interface RemovalReasonWords {
  key: string;
  params: Record<string, string | number>;
}

/**
 * A reason as it is written, `{{name}}` for what it holds; or, of one that
 * leaves out what became of none, its pattern.
 */
export type SaidReason = readonly [key: string, said: string | RegExp];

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
  'held',
  'unread',
  'changed',
  'refused',
  'minutes',
  'made',
]);

/** What holds one API name or one id, and no other word. */
const NAMES: ReadonlySet<string> = new Set(['object', 'name', 'job']);

function patternOf(said: string): string {
  let pattern = '';
  let from = 0;
  for (const hole of said.matchAll(/\{\{(\w+)\}\}/g)) {
    const [whole, name] = hole;
    pattern += said.slice(from, hole.index).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    from = hole.index + whole.length;
    // A reason given for a reason may hold several lines: an org's words do.
    const what = NUMBERS.has(name) ? '\\d+' : NAMES.has(name) ? '\\w+' : '[\\s\\S]+?';
    pattern += `(?<${name}>${what})`;
  }
  return pattern + said.slice(from).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Reads a text as one of `reasons`; nothing of a text that is none of them. */
export function reasonsReader(
  reasons: readonly SaidReason[],
): (text: string) => RemovalReasonWords | undefined {
  const read = reasons.map(([key, said]) => ({
    key,
    said: typeof said === 'string' ? new RegExp(`^${patternOf(said)}$`) : said,
  }));
  return (text) => {
    for (const { key, said } of read) {
      const match = said.exec(text);
      if (!match) continue;
      const params = Object.fromEntries(
        Object.entries(match.groups ?? {}).map(([name, value]) => [
          name,
          // A note of several counts leaves out what became of none.
          NUMBERS.has(name) ? Number(value ?? 0) : (value ?? ''),
        ]),
      );
      return { key, params };
    }
    return undefined;
  };
}

const SECOND_TRY = 'Refused at first, sent again once the rest had gone: ';
const NOT_CHECKED =
  'Not checked: {{count}} refused record(s) could not be read back once the rest had gone, to ' +
  'tell whether deleting a parent after them deleted them too';
/** `Ledger_Trigger (before delete) hit Too many SOQL queries on a call of 116`. */
const HIT = '{{who}} hit {{limit}} on a call of {{from}}';
const NOT_SMALLER = '{{count}} not sent in smaller calls: ';
const SET_TO = 'Status set to {{draft}} for the delete, ';

/** Why records a run may still be writing or deleting wait, each call by why it may still run. */
const CALLS: readonly SaidReason[] = [
  [
    'removalReasons.call.noAnswer',
    /^their (?:delete|update|undelete|insert) got no answer: the org may still be running it, which Salesforce lets last ten minutes at most, and what it writes would come after this read: ask again from (?<until>\S+), in about (?<minutes>\d+) minute\(s\)$/,
  ],
  [
    'removalReasons.call.jobOpen',
    /^Bulk API job (?<job>\w+), which (?:deletes|writes) them, is open and never closed: it (?:deletes|writes) nothing unless it is closed, and is ended when read again from (?<until>\S+)$/,
  ],
  [
    'removalReasons.call.jobWorking',
    /^Bulk API job (?<job>\w+) is still (?:deleting|writing) them in the org: ask again once it has ended$/,
  ],
  [
    'removalReasons.call.jobPriced',
    /^Bulk API job (?<job>\w+), which (?:deletes|writes) them, could not be read back \((?<why>[\s\S]+)\), and is priced to have ended by (?<until>\S+): ask again from then$/,
  ],
  [
    'removalReasons.call.jobUnreadUntil',
    /^Bulk API job (?<job>\w+), which (?:deletes|writes) them, could not be read back \((?<why>[\s\S]+)\), and may still be running: ask again once the org answers for it, or from (?<until>\S+), when no job of that day is left$/,
  ],
  [
    'removalReasons.call.jobUnread',
    /^Bulk API job (?<job>\w+), which (?:deletes|writes) them, could not be read back \((?<why>[\s\S]+)\), and may still be running: ask again once the org answers for it$/,
  ],
];

const REASONS: readonly SaidReason[] = [
  ['removalReasons.noReason', 'The org gave no reason.'],
  // Begun small where another sentence ends on it.
  ['removalReasons.noAnswer', /^the org gave no answer for it\.?$/i],
  ['removalReasons.noAnswerDocument', 'The org gave no answer for its document.'],
  ['removalReasons.noResult', 'The job gave no result for it.'],
  [
    'removalReasons.unkept',
    '{{count}} more refused record(s) were counted, not kept for a second try: the reasons ' +
      'given are those of the records kept.',
  ],

  // What stays: out of the user's rights or sight, held by what stays, not read.
  [
    'removalReasons.undeletable',
    'The user SandForge connects as may not delete {{object}} records in this org: the ' +
      '{{count}} record(s) of the run stay, and were not sent.',
  ],
  [
    'removalReasons.undeletableRewind',
    'The user SandForge connects as may not delete {{object}} records in this org: the ' +
      '{{count}} record(s) the rewind would delete stay, and were not sent.',
  ],
  [
    'removalReasons.notVisible',
    'Not visible: {{count}} record(s) found neither in the org nor in its recycle bin, as the ' +
      "user the removal runs as sees them — out of that user's sight, or deleted for good — are " +
      'not counted as deleted.',
  ],
  [
    'removalReasons.notVisibleBinUnread',
    'Not visible: {{count}} record(s) not found in the org, as the user the removal runs as ' +
      "sees them — out of that user's sight, in the recycle bin, or deleted for good — are not " +
      'counted as deleted (the recycle bin could not be read: {{why}})',
  ],
  [
    'removalReasons.whoChangedUnread',
    'Who last modified them could not be read, and one someone changed while the run was still ' +
      'writing is deleted with the others: {{why}}',
  ],
  [
    'removalReasons.writtenUnanswered',
    "{{count}} record(s) the run's user last changed after an update of the run that got no " +
      'answer, while the org could still run it, are taken for what that update wrote, not for a ' +
      'change made since.',
  ],
  ['removalReasons.changersUnread', 'Who changed them since the run could not be read: {{why}}'],
  [
    'removalReasons.hangsUnread',
    'Kept: the org did not give all the {{object}} records that hang from them ({{why}}), and ' +
      'one that must stay could go with them. Run the same again to have them read again.',
  ],
  [
    'removalReasons.hangsUnsaid',
    'Kept: the org did not say what hangs from {{object}} records ({{why}}), and one that must ' +
      'stay could go with them. Run the same again to have it read again.',
  ],
  [
    'removalReasons.heldByLeft',
    'Kept: {{names}} records that stay hang from them, and the org deletes such records along.',
  ],
  [
    'removalReasons.aboveUnread',
    'Kept: the org did not say what the {{object}} records that stay in it hang from ({{why}}), ' +
      'and deleting these could delete them too. Run the same again to have it read again.',
  ],
  // One email so is said as a row's note is (`row-notes.ts`).
  [
    'removalReasons.emailsNobodyDeletes',
    'Nobody can delete {{count}} emails, nor the cases, the contacts or the accounts they are on: ' +
      '{{emails}}. Each names a task that is not in this org, most often one of the org it was ' +
      'copied from, and Salesforce lets no one change that. Only Salesforce Support can delete ' +
      'them (UNKNOWN_EXCEPTION).',
  ],
  ['removalReasons.recordNoId', 'The org gave a record without its Id.'],
  [
    'removalReasons.hangsUnchecked',
    'Not checked: what hangs from them through {{names}}, which the org deletes along but does ' +
      'not let be read by the record it hangs from.',
  ],
  [
    'removalReasons.notCounted',
    'Not counted: how many of them go from under {{object}} records of another part of the run ' +
      'changed since it, whose changes could not be read.',
  ],
  ['removalReasons.articlesUnread', 'Its articles could not be read: {{why}}'],
  [
    'removalReasons.otherVersions',
    'Kept: its article holds a version the run did not write — a draft begun on it, or a version ' +
      'published since — which deleting the article would delete with it. A removal that deletes ' +
      'what changed since the run deletes it too.',
  ],
  [
    'removalReasons.setsEmptyUnread',
    'Which of them the deletes left empty could not be read ({{why}}): delete the empty ones in ' +
      'the org, from the Duplicate Record Sets tab.',
  ],
  [
    'removalReasons.setsAfter',
    "deleted after the removal's deletes, once these leave them empty: the duplicate rules of " +
      "the target wrote them for the run's records",
  ],
  [
    'removalReasons.setsMaybe',
    '{{count}} of them name a record of the run the removal may keep: deleted only if it goes',
  ],

  // The relations of contacts to other accounts, which hold an account.
  [
    'removalReasons.relationsFirst',
    '{{count}} relation(s) of contacts to other accounts were deleted first: Salesforce refuses ' +
      'an account while one of its contacts is related to another.',
  ],
  [
    'removalReasons.relationsDeleted',
    '{{count}} relation(s) of its contacts to other accounts were deleted first: Salesforce ' +
      'refuses an account while one is there, and never brings one back from the recycle bin.',
  ],
  [
    'removalReasons.relationsToMakeAgain',
    '{{count}} of them are of accounts that stay. Make them again in the org: {{relations}}.',
  ],
  [
    'removalReasons.relationsInTheWay',
    '{{count}} relation(s) to accounts that stay, of contacts that go with them: where ' +
      'Salesforce refuses an account for one, they are deleted first, and it never brings one ' +
      'back from the recycle bin.',
  ],
  [
    'removalReasons.relationsUnread',
    'Relations of its contacts to other accounts were left: which of the accounts refused are ' +
      'kept by other records could not be read: {{why}}',
  ],
  [
    'removalReasons.relationsNotRead',
    'Relations of its contacts to other accounts could not be read: {{why}}',
  ],
  [
    'removalReasons.relationsNotDeleted',
    'Relations of its contacts to other accounts could not be deleted: {{why}}',
  ],

  // Records sent again: once the rest had gone, for a lock, for a limit.
  [
    'removalReasons.secondTry',
    new RegExp(
      `^${SECOND_TRY}(?:(?<deleted>\\d+) deleted)?(?:, )?(?:(?<gone>\\d+) already gone)?(?:, )?` +
        '(?:(?<held>\\d+) kept for records that stay)?(?:, )?' +
        '(?:(?<unread>\\d+) kept, what hangs from them not read)?(?:, )?' +
        '(?:(?<changed>\\d+) kept, changed by someone since they were first sent)?(?:, )?' +
        '(?:(?<refused>\\d+) refused again)?\\.$',
    ),
  ],
  ['removalReasons.refusedAgain', 'Refused again once the rest had gone. {{why}}'],
  ['removalReasons.notChecked', `${NOT_CHECKED}.`],
  ['removalReasons.notCheckedWhy', `${NOT_CHECKED} — {{why}}`],
  [
    'removalReasons.lockResent',
    /^The org could not lock (?<count>\d+) record\(s\) \(UNABLE_TO_LOCK_ROW\), each sent again up to (?<max>\d+) times, a wait before each: (?:(?<deleted>\d+) deleted)?(?:, )?(?:(?<gone>\d+) already gone)?(?:, )?(?:(?<refused>\d+) still refused)?\.$/,
  ],
  ['removalReasons.limitHit', `${HIT}.`],
  [
    'removalReasons.limitHitCosting',
    /^(?<who>.+) hit (?<limit>.+) on a call of (?<from>\d+): (?<calls>\d+) calls? more\.$/,
  ],
  [
    'removalReasons.limitSmaller',
    /^(?<who>.+) hit (?<limit>.+) on a call of (?<from>\d+): sent (?<size>\d+) at a time, (?<calls>\d+) calls? more\.$/,
  ],
  [
    'removalReasons.limitRefusedAlone',
    /^(?<who>.+) hit (?<limit>.+) on a call of (?<from>\d+), and (?<alone>\d+) records sent on their own were refused too: not sent in smaller calls, (?<calls>\d+) calls? more\.$/,
  ],
  [
    'removalReasons.notSmallerSpent',
    `${NOT_SMALLER}the removal had spent the {{max}} smaller calls it allows itself.`,
  ],
  [
    'removalReasons.notSmallerNone',
    `${NOT_SMALLER}what the org has left today allowed the removal none.`,
  ],

  // A status past Draft, set back for the delete.
  ['removalReasons.draftUnread', `${SET_TO}and not read back to be restored: {{why}}`],
  [
    'removalReasons.draftRefused',
    'Not set back to {{draft}} for the delete, and still {{status}}: the org refused it — {{why}}',
  ],
  ['removalReasons.draftGivenBack', `${SET_TO}then back to {{status}}.`],
  [
    'removalReasons.draftLeft',
    `${SET_TO}and left there: the org refused {{status}} back — {{why}}`,
  ],

  // Said of a record of several objects, or of all of an object the pass set to Draft.
  [
    'removalReasons.draftsNamed',
    '{{object}}: {{why}} Set to Draft, with the status each had: {{records}}.',
  ],
  [
    'removalReasons.draftNamed',
    /^(?<object>\w+) (?<record>[0-9A-Za-z]{18}|[0-9A-Za-z]{15}): (?<why>[\s\S]+)$/,
  ],

  // What comes back from the recycle bin.
  ['removalReasons.binUnread', 'The recycle bin could not be read: {{why}}'],
  [
    'removalReasons.keptInBin',
    'Salesforce still lists it as deleted but will not bring it back: emptied from the recycle ' +
      'bin, or kept there for good — deleted on its own before a record it hangs from was ' +
      "deleted after it (the org answers 'Entity is not in the recycle bin')",
  ],
  [
    'removalReasons.keptInBinWith',
    'Salesforce still lists it as deleted but will not bring it back: emptied from the recycle ' +
      'bin, or kept there for good — deleted on its own, then a record it hangs from was deleted ' +
      'after it, it can no longer come back, with that record or without; deleted with a record ' +
      'still in the bin, it comes back only with that record ' +
      "(the org answers 'UNDELETE_FAILED: Entity is not in the recycle bin')",
  ],
  [
    'removalReasons.neverAlone',
    'Salesforce never restores a record of this object on its own: one comes back only with the ' +
      'record its delete went with, and one deleted before that record does not ' +
      "(the org answers 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: Entity type is not undeletable')",
  ],

  // The relations of contacts to other accounts a removal makes again, which no bin gives back.
  [
    'removalReasons.relationEndNotBack',
    'Its contact or its account is not back yet: the next removal of the run makes it again.',
  ],
  [
    'removalReasons.relationEndGone',
    'Its contact or its account is no longer in the org: it cannot be made again.',
  ],
  [
    'removalReasons.relationBackupGone',
    'The backup that kept what it held has been deleted since the run: it cannot be made again.',
  ],
  [
    'removalReasons.relationNotHere',
    'It could not be made again here: the next removal of the run can.',
  ],
  ['removalReasons.relationKeptUnread', 'What the run kept of it could not be read: {{why}}'],

  // What was written over, given its values back.
  [
    'removalReasons.valueNotTaken',
    '{{fields}}: the value from before is no longer taken ({{why}}) — left as the run wrote it',
  ],
  [
    'removalReasons.valueNotTakenRewind',
    "{{fields}}: the checkpoint's value is no longer taken ({{why}}) — left as it is",
  ],
  // The reason of that one, of a price's amount.
  [
    'removalReasons.heldToTheStandardPrice',
    'it uses the standard price (UseStandardPrice), which the org holds at another amount, and ' +
      'Salesforce takes no other',
  ],
  [
    'removalReasons.encrypted',
    "{{fields}}: not kept, encrypted — the run's user lacks View Encrypted Data, and read their " +
      'values from before masked; left as the run wrote them',
  ],
  [
    'removalReasons.encryptedUnread',
    "{{fields}}: not kept, encrypted — whether the run's user has View Encrypted Data could not " +
      'be read ({{why}}), and their values from before may have been masks; left as the run ' +
      'wrote them',
  ],
  ['removalReasons.valuesUnread', 'The values from before the run could not be read: {{why}}'],
  ['removalReasons.valuesUnreadRewind', "The checkpoint's values could not be read: {{why}}"],
  [
    'removalReasons.noWritableValue',
    '{{count}} {{object}} record(s) hold no value of a field that may be written back now: left ' +
      'as they are',
  ],
  [
    'removalReasons.notKeptFirst',
    'What these {{count}} {{object}} record(s) hold now could not be kept before they were ' +
      'written ({{why}}), so none of them was written: nothing is written over that cannot be ' +
      'put back.',
  ],
  [
    'removalReasons.changesUnread',
    'Whether someone changed these {{count}} {{object}} record(s) since they were read could not ' +
      'be read ({{why}}), so none of them was written: what they hold now may be someone else’s.',
  ],
  [
    'removalReasons.othersUnread',
    'What others change in {{object}} as SandForge writes could not be read ({{why}}), so none of ' +
      'these records was written over or deleted: what they hold now may be someone else’s. Run ' +
      'the same again to have them read again.',
  ],
  [
    'removalReasons.stillThereUnread',
    'Whether {{count}} {{object}} record(s) refused as deleted are still in the org could not be ' +
      'read ({{why}}): left to be given back again',
  ],
  ...CALLS,
  ...REWIND_REASONS,
];

/**
 * What a reason given for an object's records says, when SandForge wrote it.
 *
 * @param text - The reason as the result gives it.
 * @returns The key of its words and what they hold; nothing for the org's own words.
 */
export const removalReasonWords = reasonsReader(REASONS);

/** The keys a page that shows such reasons must hold words under. */
export function removalReasonKeys(): string[] {
  return REASONS.map(([key]) => key).sort();
}

/** What every reason says, as {@link SaidReason} writes it: read against what a delete writes. */
export function removalReasonWordings(): ReadonlyArray<string | RegExp> {
  return REASONS.map(([, said]) => said);
}

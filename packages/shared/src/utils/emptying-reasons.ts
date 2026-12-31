/**
 * What an emptying or its undo alone says of an object beside the org's
 * refusals — a delete for good, records nothing dates, a record no longer in
 * the recycle bin —, told by its words, for the page to say it in its own
 * language; what every delete says is in `removal-reasons.ts`. What the org
 * said stays as it came.
 *
 * The extension writes them in English, for the command line and the log too.
 * Each is recognized word for word, so one changed where it is written is
 * changed here with it: `emptyingReasonWords.test.ts`, in the extension,
 * reads both.
 */

import {
  reasonsReader,
  removalReasonWords,
  type RemovalReasonWords,
  type SaidReason,
} from './removal-reasons.js';

const REASONS: readonly SaidReason[] = [
  // What the simulation could not read, by the sentence the panel says it in.
  [
    'dataopsEmpty.options.hardUnread',
    'whether the user has Bulk API Hard Delete could not be read: {{reason}}',
  ],
  ['dataopsEmpty.said.limitMissing', 'the limits the org answered list no {{name}}'],
  [
    'dataopsEmpty.said.noLastChange',
    '{{object}} (its records keep neither who changed them last nor when)',
  ],
  [
    'dataopsEmpty.said.fileNotForGood',
    'A file is never deleted for good: that takes a Bulk API job, which no file was ever sent ' +
      'by. Not sent.',
  ],
  [
    'dataopsEmpty.said.jobNotHandedOver',
    'Not deleted for good: the job was not handed over — {{why}}',
  ],
  [
    'dataopsEmpty.said.changedUnread',
    'Not deleted for good: whether someone changed it since its delete first went could not be ' +
      'read — {{why}}',
  ],
  [
    'dataopsEmpty.said.hardUnavailable',
    'Records cannot be deleted for good through this connection: nothing was sent.',
  ],
  [
    'dataopsEmpty.said.hardRefused',
    'The user SandForge connects as may not delete records for good in this org: Salesforce ' +
      'refused the job before it held a record ({{why}}). Nothing was deleted for good, and ' +
      'nothing was sent to the recycle bin instead.',
  ],
  [
    'dataopsEmpty.said.undated',
    'none of CreatedDate, SystemModstamp and LastModifiedDate dates its records, so nothing ' +
      'tells those the simulation counted from those made since: none was deleted',
  ],
  [
    'dataopsEmpty.said.relationsFirstLost',
    '{{count}} relation(s) of contacts to other accounts were deleted first: Salesforce refuses ' +
      'an account while one of its contacts is related to another. Undo does not bring them back.',
  ],

  // What every record of an emptying that sent nothing is kept by.
  ['dataopsEmpty.said.keptByBlockers', 'kept by what blocks them'],
  ['dataopsEmpty.said.keptBy', /^kept by (?<lookups>\w+\.\w+(?:, \w+\.\w+)*)$/],
  ['dataopsEmpty.said.leftActivated', 'left activated, which refuses its delete'],
  ['dataopsEmpty.said.directRelation', 'deleted only with their contact'],

  // An undo.
  [
    'dataopsEmpty.said.goneFromBin',
    'No longer in the recycle bin, nor in the org: emptied from the bin, or pushed out of it.',
  ],
  [
    'dataopsEmpty.said.anotherUser',
    'Deleted by another user than the one bringing it back: only Modify All Data brings back ' +
      "another's deletions ({{why}})",
  ],
];

const ownWords = reasonsReader(REASONS);

/**
 * What a reason an emptying or its undo gives for an object's records says,
 * when SandForge wrote it.
 *
 * @param text - The reason as the result gives it.
 * @returns The key of its words and what they hold; nothing for the org's own words.
 */
export const emptyingReasonWords = (text: string): RemovalReasonWords | undefined =>
  ownWords(text) ?? removalReasonWords(text);

/** The keys the page must hold words under, those of every delete aside (`removalReasonKeys`). */
export function emptyingReasonKeys(): string[] {
  return REASONS.map(([key]) => key).sort();
}

/** What each of these says, those of every delete aside: read against what an emptying writes. */
export function emptyingReasonWordings(): ReadonlyArray<string | RegExp> {
  return REASONS.map(([, said]) => said);
}

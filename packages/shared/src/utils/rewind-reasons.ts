/**
 * What a rewind says of the records it left, made again without some value,
 * or gave back late: why each is as it is, told by its words, for a page to
 * say it in its own language. They stand among those of every delete, under
 * `removalReasons.rewind`, as one result gives both (`removal-reasons.ts`).
 *
 * The rewind writes them in English, for the command line and the log too.
 * Each is recognized word for word, so one changed where it is written is
 * changed here with it: `rewindReasonWords.test.ts`, in the extension, reads
 * both.
 */

import type { SaidReason } from './removal-reasons.js';

const LEFT_IN_BIN = 'Left in the recycle bin: ';
/** The relation of a contact to its own account, which goes with the contact alone. */
const OWN_RELATION =
  'Kept: the relation of a contact made since to its own account, which Salesforce deletes only ' +
  'with the contact, and ';

/** What a rewind limited to some objects adds, when it knows the object to add. */
const REWIND_IT = '(?: Rewind (?<needs>\\w+) with it to put it back\\.)?';
/** The object that holds the record, by its name, or what stands for one it does not know. */
const OF = '(?<of>\\w+|an object this rewind was not limited to)';

const NOT_ASKED = 'Kept as it is: Salesforce answered it is no longer in the recycle bin, and ';
const ASK =
  ', which this rewind did not ask about\\. Rewind again: its preview counts it to make again, ' +
  'and asks\\.$';

export const REWIND_REASONS: readonly SaidReason[] = [
  // Of records made again.
  ['removalReasons.rewind.noValues', 'The checkpoint holds no values of it.'],
  [
    'removalReasons.rewind.platformUnread',
    'What the platform wrote itself could not be read ({{why}}): made as the checkpoint holds it.',
  ],
  [
    'removalReasons.rewind.madeWithout',
    "{{fields}}: the checkpoint's value is no longer taken ({{why}}) — made again without it",
  ],
  [
    'removalReasons.rewind.statusRefused',
    'Made again as a draft, but its status was refused: {{why}}',
  ],
  [
    'removalReasons.rewind.lookupRefused',
    'Made again, but a lookup to a record made after it was refused: {{why}}',
  ],
  [
    'removalReasons.rewind.statusTheirs',
    'Made again as a draft, then given another status, by someone or by the org’s automation, ' +
      'before the rewind gave it its own: left as it is now.',
  ],
  [
    'removalReasons.rewind.lookupTheirs',
    'Made again, then a lookup to a record made after it filled in with another, by someone or ' +
      'by the org’s automation, before the rewind filled it in: left as it is now.',
  ],
  [
    'removalReasons.rewind.platformTheirs',
    'Written by the platform with the record it hangs from, then changed by someone before the ' +
      'rewind gave it the checkpoint’s values: left as it is now.',
  ],
  [
    'removalReasons.rewind.taskTheirs',
    'changed by someone before the rewind gave it the checkpoint’s values, left as it is now',
  ],
  ['removalReasons.rewind.notWrittenUnread', 'not written, its values not read: {{why}}'],
  [
    'removalReasons.rewind.relationNotRemade',
    'The email in the org does not hold the address of this relation, and Salesforce takes no new ' +
      'one on an email already saved: the relation cannot be made again.',
  ],
  [
    'removalReasons.rewind.emailWithoutAddress',
    'The email in the org does not hold the address of this relation, and Salesforce takes no new ' +
      'one on an email already saved. A rewind made that email again without it. To have it, let ' +
      'the user who rewinds read and write the addresses of emails (FromAddress, ToAddress, ' +
      'CcAddress, BccAddress), delete that email and empty it from the recycle bin, then rewind ' +
      'again: it is made with the addresses the checkpoint holds of it. The content of its ' +
      'attachments is lost, as no checkpoint holds it.',
  ],
  [
    'removalReasons.rewind.emailTaskWithout',
    '{{count}} written by Salesforce with an email went without {{name}}: {{why}}',
  ],
  [
    'removalReasons.rewind.emailTasksUnread',
    'Which tasks Salesforce wrote again as the rewind tied emails to their contacts could not be ' +
      'read ({{why}}): an undo may bring them back beside the others.',
  ],
  ['removalReasons.rewind.fieldFixed', 'the org lets no one update it'],

  // Of records given back once what held their values was deleted.
  [
    'removalReasons.rewind.waitedAny',
    '{{object}}: given back once the child records hanging from it that the rewind deletes were ' +
      'gone, as those records held some of its values in place',
  ],
  [
    'removalReasons.rewind.waited',
    '{{object}}: given back once the {{names}} records hanging from it that the rewind deletes ' +
      'were gone, as those records held some of its values in place',
  ],

  // Of the sets of duplicates its preview named and no pass took.
  ['removalReasons.rewind.setsRefused', /^(?<user>\S+) may not delete DuplicateRecordSet records$/],
  ['removalReasons.rewind.setsReporting', 'they still report records alike that this rewind keeps'],
  [
    'removalReasons.rewind.setsEmpty',
    'they report nothing any more, and no rewind takes an empty set: delete them in {{org}}, ' +
      'from the Duplicate Record Sets tab',
  ],

  // What nothing takes back.
  [
    'removalReasons.rewind.convertedLead',
    "Left converted: Salesforce can't unconvert a lead, and refuses any update of a converted one.",
  ],
  [
    'removalReasons.rewind.activatedContract',
    "Left activated: Salesforce won't set an activated contract back to Draft, so it is not given back.",
  ],
  [
    'removalReasons.rewind.deletedWithCreatedParent',
    `${LEFT_IN_BIN}deleted with a record created since that Salesforce does not undelete on its ` +
      'own, it comes back with that record only.',
  ],
  [
    'removalReasons.rewind.deletedWithParentOutside',
    `${LEFT_IN_BIN}deleted with its parent, a record of an object the checkpoint does not hold, ` +
      'it comes back with that record only. A checkpoint that holds that object brings it back.',
  ],
  [
    'removalReasons.rewind.deletedByOther',
    `${LEFT_IN_BIN}deleted since by another user, which only a user with View All Data and ` +
      'Modify All Data restores. Not made again: it is there still.',
  ],
  [
    'removalReasons.rewind.outOfReach',
    "Left as it is: out of the user's reach. Without View All Data and Modify All Data, nothing " +
      'proves the user sees what others deleted of this object in the recycle bin, so it may be ' +
      'there out of sight, and it is never made again.',
  ],
  [
    'removalReasons.rewind.deletedBeforeMasking',
    `${LEFT_IN_BIN}deleted before DataOps masked fields of its object since the checkpoint, or ` +
      'with such a record, it would come back with the values the masking never read. Not made ' +
      'again. A rewind that gives the masked fields back (--accept-unmask, or its box on the ' +
      "Checkpoints page) brings it back, unmasking the org; a pipeline's Rewind step gives none " +
      'back: have it rewind to a checkpoint taken after the masking.',
  ],

  // What the rewind chose to keep.
  [
    'removalReasons.rewind.outsideNotAccepted',
    'Kept: records outside the checkpoint created since hang from it, and their deletion was not ' +
      'accepted.',
  ],
  [
    'removalReasons.rewind.holdsLeft',
    'Kept: a record the rewind left hangs from it: its deletion would delete that record too, or ' +
      'Salesforce refuses it while that record is there.',
  ],
  [
    'removalReasons.rewind.noUndoNotAccepted',
    "Kept: Undo couldn't bring it back once deleted on its own, and that was not accepted.",
  ],
  [
    'removalReasons.rewind.beforeParentNotAccepted',
    "Kept: Undo couldn't bring it back once deleted before a record it points at, which the " +
      'rewind deletes next, and that was not accepted.',
  ],
  ['removalReasons.rewind.contactKept', `${OWN_RELATION}the rewind left the contact.`],
  [
    'removalReasons.rewind.keyTaken',
    'Kept in the recycle bin: a row of this custom setting made or changed since holds its owner ' +
      'or its name, and brought back beside it the setting would hold two. It comes back once ' +
      'that row is gone.',
  ],
  [
    'removalReasons.rewind.keptFor',
    'Kept: records it does not delete hang from it ({{names}}), and its deletion would delete ' +
      'them too.',
  ],
  [
    'removalReasons.rewind.keptForUnread',
    'Kept: records it does not delete hang from it ({{names}}), or what hangs from it could not ' +
      'all be read, and its deletion would delete them too.',
  ],
  [
    'removalReasons.rewind.heldOnUndo',
    'Kept: records changed or added since the rewind hang from them ({{names}}), and Undo deletes ' +
      'none of those.',
  ],
  [
    'removalReasons.rewind.heldByRefusedOnUndo',
    'Kept: they go with records the org refused to delete ({{names}}).',
  ],
  [
    'removalReasons.rewind.heldUnreadOnUndo',
    'Kept: what hangs from them could not be read, so Undo did not delete them.',
  ],
  [
    'removalReasons.rewind.stillDiffers',
    'It still differs from the checkpoint once the org was read again.',
  ],
  [
    'removalReasons.rewind.notRemade',
    'Salesforce still lists it as deleted but will not bring it back: emptied from the recycle ' +
      "bin, or kept there for good (the org answers 'UNDELETE_FAILED: Entity is not in the " +
      "recycle bin'). Make them again, with new Ids, or --accept-recreate on the command line, " +
      'makes it again with a new Id.',
  ],
  [
    'removalReasons.rewind.notRemadeAlone',
    'Salesforce never restores a record of this object on its own: one comes back only with the ' +
      'record its delete went with, and one deleted before that record does not (the org answers ' +
      "'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: Entity type is not undeletable'). Make them again, " +
      'with new Ids, or --accept-recreate on the command line, makes it again with a new Id.',
  ],
  [
    'removalReasons.rewind.notAsked',
    new RegExp(
      `^${NOT_ASKED}making it again runs what (?<org>.+?) runs as it is created \\((?<runs>.+)\\)${ASK}`,
    ),
  ],
  [
    'removalReasons.rewind.notAskedStatus',
    new RegExp(
      `^${NOT_ASKED}making it again runs what (?<org>.+?) runs as it is created or given its ` +
        `status back \\((?<runs>.+)\\)${ASK}`,
    ),
  ],
  [
    'removalReasons.rewind.notAskedUnread',
    new RegExp(`^${NOT_ASKED}what (?<org>.+?) runs as it is created could not all be read${ASK}`),
  ],
  [
    'removalReasons.rewind.notAskedStatusUnread',
    new RegExp(
      `^${NOT_ASKED}what (?<org>.+?) runs as it is created or given its status back could not ` +
        `all be read${ASK}`,
    ),
  ],

  // What an object it was not limited to holds.
  [
    'removalReasons.rewind.unpicked.parent',
    new RegExp(
      '^Left: it comes back only with a parent this rewind leaves deleted, or a lookup of it ' +
        `names a record this rewind leaves deleted \\(${OF}\\), which the org refuses to point ` +
        `at\\.${REWIND_IT}$`,
    ),
  ],
  [
    'removalReasons.rewind.unpicked.held',
    new RegExp(
      `^Given back but for the values records of ${OF} created since hold in place: this rewind ` +
        `leaves them, so the org refuses to change those values\\.${REWIND_IT}$`,
    ),
  ],
  [
    'removalReasons.rewind.unpicked.outside',
    new RegExp(
      `^Kept: records of ${OF} created since hang from it, which its deletion would delete too, ` +
        `and deleting them was not accepted\\.${REWIND_IT}$`,
    ),
  ],
  [
    'removalReasons.rewind.unpicked.contact',
    new RegExp(`^${OWN_RELATION}this rewind leaves the contact \\(${OF}\\)\\.${REWIND_IT}$`),
  ],
  [
    'removalReasons.rewind.unpicked.left',
    new RegExp(
      `^Kept: records of ${OF} this rewind leaves as they are hang from it: its deletion would ` +
        `delete them too, or Salesforce refuses it while they are there\\.${REWIND_IT}$`,
    ),
  ],

  // Of the links between files and records.
  [
    'removalReasons.rewind.userLink',
    "Kept: a file's link to a user is never removed, and Salesforce refuses to remove its " +
      "owner's ('FIELD_INTEGRITY_EXCEPTION').",
  ],
  [
    'removalReasons.rewind.shareType',
    "Its sharing type stays as it is: Salesforce doesn't change the sharing type of a file's " +
      "link to an account ('The sharing type cannot be updated because updates are not currently " +
      "supported for the linked Entity type').",
  ],
  ['removalReasons.rewind.notReached', 'Not reached: stopped.'],
];

/** Two reasons a rewind gives as one sentence, and what stands between them. */
export interface JoinedReasons {
  first: string;
  joint: string;
  next: string;
}

const JOINED: readonly RegExp[] = [
  // Why it is refused still, and that it had waited for the deletes.
  /^(?<first>[\s\S]+?)(?<joint> — )(?<next>\w+: given back once the [\s\S]+ held some of its values in place)$/,
  // What became of those sent again, and the org's words for the ones refused.
  /^(?<first>Refused at first, sent again once the rest had gone: [^.]*refused again\.)(?<joint> )(?<next>[\s\S]+)$/,
];

/** The two reasons of a text that gives one after the other; nothing of a text that gives one. */
export function joinedReasons(text: string): JoinedReasons | undefined {
  for (const joined of JOINED) {
    const parts = joined.exec(text)?.groups;
    if (parts) return { first: parts.first, joint: parts.joint, next: parts.next };
  }
  return undefined;
}

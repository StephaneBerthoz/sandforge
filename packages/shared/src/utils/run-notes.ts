/**
 * What a run says of its own on a results page, told by its words: why a row
 * the target refused was linked to none of its records and what has it
 * written, why a row was held back with the record it belongs to, why a seed
 * skipped an object, and what it wrote it with.
 *
 * The run writes them in English, for the command line, its `--json` and the
 * log, and the pages drew them as they came. Each is recognized here by its
 * own words, with the names and the counts it holds, for the panel to say it
 * in its own language: what no entry recognizes is shown as it was written,
 * as is what the target said, which is in the language of the org's user.
 * `runNoteWords.test.ts`, in the extension, reads both: a sentence changed
 * where it is written is changed here with it.
 */

import type { ForgeFieldRefusal } from '../types/forge.types.js';
import { CONNECTION_LISTS, CONNECTION_SENTENCES } from './connection-notes.js';
import { FORGE_LISTS, FORGE_SENTENCES, FORGE_WORDS_BEFORE_THE_ORGS } from './forge-notes.js';
import { RESULT_LISTS, RESULT_SENTENCES, RESULT_WORDS_BEFORE_THE_ORGS } from './result-notes.js';
import {
  wording,
  wordsIn,
  type SyncNoteValue,
  type SyncNoteWords,
  type Wording,
  type WordingLists,
} from './wordings.js';

const NOT_LINKED = 'Not linked to the record the target names: ';
const MAY_BE_ANOTHER = 'Not linked to the record the target names, which may be another one: ';
const ONLY_AS_READ =
  ', and a row is linked only by a field written as read, whatever value the run wrote in it.';
const FICTIONAL =
  `${NOT_LINKED}{{fields}} [holds a phone number|hold phone numbers] of the range kept for ` +
  'fiction, which two people may share, and ';
const RULE_MATCHED = `${NOT_LINKED}the target's duplicate rule matched the row on {{fields}}, `;
const RULE_NAMES_SEVERAL =
  'Not linked to one of the {{number}} records the rule names, which may be others: ';
const RULE_NAMES_ONE = 'Not linked to the record the rule names, which may be another one: ';
const RULE_OFF = "turn the target's duplicate rule off while the run writes";
const AS_READ =
  'With the emails and phone numbers written as read ({{keep:keeps}}), it is linked to the ';
const NAMED = 'the {{parent}} record its {{field}} names ';
const WITHOUT_IT = 'written without it this record would stand without its {{_}}.';
const KEEPS_EMPTY = 'this record keeps its {{_}} empty';
const OUTSIDE = `${NAMED}is not among the {{_}} records this run read, and ${KEEPS_EMPTY}`;
const NOTHING_TO_POINT_AT = 'so there is nothing for {{child}} to point at.';
const HAS_NOTHING = 'so {{child}} has nothing to point at.';
const STANDARD_BOOK = "Skipped: {{object}} points at the org's standard price book, and ";
const USES_TYPE = '{{count}} {{object}} record[|s] use[|s] record type {{type}}, which ';
const MAY_NOT_SET =
  '{{fields}}: [it exists|they exist], but the user SandForge connects as may not set ' +
  '[it|them]: give that user Edit on [it|them] (field-level security, in a permission set)';
const TIED_TO_THEIR_CONTACT =
  "The contact roles the platform wrote with the run's opportunities were not looked up, so " +
  'written as generated: an opportunity may hold the role of its contact twice.';

/**
 * Why a row of a seed placed by key was not written: what became of the row
 * above it, whose own reason (`cause`) is one of these.
 */
const ROW_WHYS: readonly Wording[] = [
  wording('runNotes.seed.rowNamesNone', 'it names no {{parent}} row'),
  wording(
    'runNotes.seed.rowUnknownParent',
    'its {{parent}} {{key}} is no {{_}} row this run wrote',
  ),
  wording('runNotes.seed.rowParentHeld', 'its {{parent}} {{key}} was not written, as {{cause}}'),
  wording(
    'runNotes.seed.rowParentNoAnswer',
    'its {{parent}} {{key}} has no id this run can tell: the insert did not answer record by ' +
      'record',
  ),
  wording(
    'runNotes.seed.rowParentUntold',
    'its {{parent}} {{key}} has no id this run can tell: the org did not say which of the ids it ' +
      'answered is its',
  ),
  wording(
    'runNotes.seed.rowParentNotSent',
    'its {{parent}} {{key}} was not sent: the run was stopped before it',
  ),
  wording('runNotes.seed.rowParentRefused', 'its {{parent}} {{key}} was refused ({{why}})'),
];

/** What the platform writes itself, and no run sends. */
export const RUN_NOUNS: readonly Wording[] = [
  wording('runNotes.noun.trackedChange', 'tracked change'),
  wording('runNotes.noun.whatRelation', 'what relation'),
  wording('runNotes.noun.emailRelation', 'email relation'),
  wording('runNotes.noun.directRelation', 'direct relation'),
  wording('runNotes.noun.feedItemUnread', 'feed item whose type the dataset does not carry'),
  wording('runNotes.noun.eventCopy', "copy in an invitee's calendar"),
  wording('runNotes.noun.series', 'series'),
  wording('runNotes.noun.user', 'user'),
];

/** The lists a sentence holds, each item said by a key of its own. */
const LISTS: WordingLists = {
  ...FORGE_LISTS,
  ...RESULT_LISTS,
  ...CONNECTION_LISTS,
  /** What has a row linked, or written all the same. */
  ways: [
    wording(
      'runNotes.ways.leaveEachOut',
      "leave each of them out of {{object}}'s fields (--exclude {{_}}.<Field> for each)",
    ),
    wording(
      'runNotes.ways.leaveThemOut',
      "leave each of them out of {{object}}'s fields ({{flags}})",
    ),
    wording('runNotes.ways.leaveOut', "leave {{field}} out of {{object}}'s fields ({{flags}})"),
    wording('runNotes.ways.keepAsRead', 'keep its contact points as read (--keep-contact-points)'),
    wording('runNotes.ways.anotherNumber', 'give it another number in the source'),
    wording('runNotes.ways.ruleOff', RULE_OFF),
    wording('runNotes.ways.noBlankMatch', 'have its matching rule match no blank field'),
    wording(
      'runNotes.ways.notUnique',
      'make {{fields}} not unique in the target while the run writes',
    ),
  ],
  /** Where a run is told to keep the emails and the phone numbers. */
  keeps: [
    wording('runNotes.ways.tickKeep', 'tick Keep emails and phone numbers as they are'),
    wording(
      'runNotes.ways.untickNeutralize',
      'untick Neutralize emails and phone numbers in the panel, or --keep-contact-points',
    ),
  ],
  /** Why the record a lookup names was not written. */
  notWritten: [
    wording('runNotes.parent.skipped', '{{object}} was skipped in this run'),
    wording('runNotes.parent.writeFailed', "the run's write of {{object}} failed"),
    // Of a copy of a template's records, which holds one back with its parent.
    wording('runNotes.parent.unread', 'this copy could not read {{object}}'),
    wording(
      'runNotes.parent.leftToThePlatform',
      'the platform writes it itself, or what it depends on',
    ),
    wording('runNotes.parent.waiting', 'it goes in after the tasks'),
  ],
  /** Why a lookup cannot be set once its record is in. */
  unsettable: [
    wording(
      'runNotes.parent.newRecordOnly',
      'the target lets the user the run writes as set {{field}} on a new record only',
    ),
    wording('runNotes.parent.noLaterSet', 'this run sets no lookup once a record is in'),
  ],
  nouns: RUN_NOUNS,
  /** Why fields of a template were left out of a seed's records. */
  dropped: [
    wording(
      'runNotes.seed.fieldsUnseen',
      '{{fields}}: this org does not have [that field|those fields], or field-level security ' +
        'hides [it|them] from the user SandForge connects as',
    ),
    wording(
      'runNotes.seed.fieldsComputed',
      '{{fields}}: [a formula or auto-number field|formula or auto-number fields], which the ' +
        'org fills itself and no user sets: take [its rule|their rules] out of the template',
    ),
    wording(
      'runNotes.seed.fieldsNotSettableOrComputed',
      `${MAY_NOT_SET}, unless it is a formula or auto-number field, whose rule comes out of the ` +
        'template',
    ),
    wording('runNotes.seed.fieldsNotSettable', MAY_NOT_SET),
  ],
  rowWhys: ROW_WHYS,
  /** What the states of an address lack in the org's picklist. */
  states: [
    wording('runNotes.seed.noStateFor', 'no state for {{names}}'),
    wording('runNotes.seed.noneOfTheStatesFor', 'none of the states drawn for {{names}}'),
  ],
  /** What became of the rows sent again for a lock. */
  locked: [
    wording('runNotes.lock.written', '{{count}} written'),
    wording('runNotes.lock.stillRefused', '{{count}} still refused for the lock'),
    wording('runNotes.lock.refusedOtherwise', '{{count}} refused for another reason'),
    wording('runNotes.lock.notSent', '{{count}} not sent again: the run was stopped'),
  ],
  /** Why a case was not linked to the article that answers it. */
  unlinked: [
    wording('runNotes.seed.caseNotWritten', 'its case was not written'),
    wording('runNotes.seed.articleNotWritten', 'its article {{key}} was not written'),
    wording(
      'runNotes.seed.articleGone',
      'the article of {{key}} could not be read back: the org no longer holds its version',
    ),
    wording('runNotes.seed.articleUnread', 'the article of {{key}} could not be read back{{why?}}'),
    wording('runNotes.seed.stoppedBeforeIt', 'the run was stopped before it'),
  ],
};

/** Under a row the target refused: why it is linked to none of its records, and the ways out. */
const NOT_LINKED_SENTENCES: readonly Wording[] = [
  wording('runNotes.row.numberOther', `${FICTIONAL}that record does not carry this one's name.`),
  wording(
    'runNotes.row.numberReplaced',
    `${FICTIONAL}this run replaces this one's name, so nothing tells whether that record is its ` +
      'copy.',
  ),
  wording(
    'runNotes.row.numberNameless',
    `${FICTIONAL}this one was written with no name to tell them apart by.`,
  ),
  wording(
    'runNotes.row.numberUnread',
    `${FICTIONAL}the name of that record could not be read ({{why}}).`,
  ),
  wording(
    'common.rowNote.notLinked',
    `${NOT_LINKED}{{field}} is a field the run anonymizes or cuts${ONLY_AS_READ}`,
  ),
  wording(
    'common.rowNote.notLinkedContact',
    `${NOT_LINKED}{{field}} holds a contact point the run replaced with one of its own, which ` +
      `reaches no one${ONLY_AS_READ}`,
  ),
  wording(
    'runNotes.row.unnamedRefusal',
    `${NOT_LINKED}the refusal names no field the row was sent with, and the run wrote {{fields}} ` +
      'itself, a value of its own or none, which that record may hold by chance; a row is linked ' +
      'only by a field written as read.',
  ),
  wording(
    'runNotes.row.ruleOnItsOwn',
    `${RULE_MATCHED}which the run wrote itself, a value of its own or none, so that record may ` +
      "be another person's; a row is linked only by fields written as read.",
  ),
  wording(
    'runNotes.row.ruleOnBlank',
    `${RULE_MATCHED}which it holds no value in, so that record may be any other that holds none.`,
  ),
  wording(
    'runNotes.row.ruleUnsaid',
    `${NOT_LINKED}the target's duplicate rule did not say which fields it matched the row on, ` +
      'and the run anonymized or cut {{fields}}, which that record may hold by chance; a row is ' +
      'linked only by fields written as read.',
  ),
  wording(
    'runNotes.row.copyDrewUnnamed',
    `${MAY_BE_ANOTHER}the refusal names no field, and the copy drew {{fields}} itself.`,
  ),
  wording(
    'runNotes.row.copyDrew',
    `${MAY_BE_ANOTHER}the copy drew {{fields}} itself, a contact point that reaches no one.`,
  ),
  wording(
    'runNotes.row.notAsTheSourceHoldsIt',
    `${MAY_BE_ANOTHER}{{field}} was not written as the source holds it.`,
  ),
  // Sync says what the rule named, then what it matched the row on.
  ...(
    [
      ['runNotes.row.ruleNamesSeveral', RULE_NAMES_SEVERAL],
      ['runNotes.row.ruleNamesOne', RULE_NAMES_ONE],
    ] as const
  ).flatMap(([start, said]) => [
    wording(
      [start, 'runNotes.row.matchedOnBlank'],
      `${said}the rule matched this one on {{fields}}, which it holds no value in.`,
    ),
    wording(
      [start, 'runNotes.row.matchedOnItsOwn'],
      `${said}the rule matched this one on {{fields}}, not written as the source holds it.`,
    ),
    wording(
      [start, 'runNotes.row.matchUnsaid'],
      `${said}the target did not say which fields the rule matched, and {{fields}} was not ` +
        'written as the source holds it.',
    ),
  ]),
  wording(
    'runNotes.row.ruleMatchedSeveral',
    'Not linked: the rule matched {{number}} records of the target, and nothing says which of ' +
      'them it is.',
  ),

  // What has it linked, or written.
  wording(
    'runNotes.row.toLinkOrRuleOff',
    `To have it linked, {{ways:ways}}; or ${RULE_OFF}, and it is written as a new record.`,
  ),
  wording(
    'runNotes.row.leaveOneInTheTarget',
    'To have it linked, leave one of them in the target, the others merged into it or deleted.',
  ),
  wording('runNotes.row.writeAsRead', 'To have it linked, have the run write {{fields}} as read.'),
  wording('runNotes.row.toLink', 'To have it linked, {{ways:ways}}.'),
  wording(
    'runNotes.row.required',
    'The target requires {{fields}}, which a row cannot go without.',
  ),
  wording(
    'runNotes.row.ruleOffEitherWay',
    `To have it written as a new record either way, ${RULE_OFF}.`,
  ),
  wording('runNotes.row.toWriteApart', 'To have it written as a new record, {{ways:ways}}.'),
  wording(
    'runNotes.row.clonedBefore',
    'If that record is the copy an earlier clone made of it, [delete what that clone created|' +
      'remove that clone] first, or match the records by an External ID (--upsert).',
  ),
  wording('runNotes.row.excludeTheField', 'To have it written, exclude the field from the object.'),
  wording('runNotes.row.toWrite', 'To have it written, {{ways:ways}}.'),
  wording(
    'runNotes.row.upsertItsCopy',
    'If the record named is its own copy, made by an earlier run, write the object by upsert, ' +
      'matched on a field written as read.',
  ),
  wording(
    'runNotes.row.linkedToItsOwnValue',
    `${AS_READ}record that holds its own[ value|], or written when none does.`,
  ),
  wording(
    'runNotes.row.linkedToTheMatch',
    `${AS_READ}record the rule then matches, or written as a new record when it matches none.`,
  ),
  wording(
    'runNotes.row.itsOwnValueDecides',
    'To have its own value decide, keep the emails and phone numbers as they are (untick ' +
      'Neutralize emails and phone numbers, or --keep-contact-points); to have it written, make ' +
      '{{field}} not unique in the target while the run writes.',
  ),
];

/** Of a record held back with the one it belongs to, or that keeps a lookup at one empty. */
const PARENT_SENTENCES: readonly Wording[] = [
  wording('runNotes.parent.refused', `${NAMED}was refused in this run.`),
  wording(
    ['runNotes.parent.refused', 'runNotes.parent.without'],
    `${NAMED}was refused in this [run|load], and ${WITHOUT_IT}`,
  ),
  wording(
    ['runNotes.parent.refused', 'runNotes.parent.keptEmptyBefore'],
    `${NAMED}was refused in this run, and this record, written before it, keeps its {{_}} empty.`,
  ),
  wording(
    ['runNotes.parent.cut', 'runNotes.parent.keptEmptyBefore'],
    `${NAMED}stayed out with a record the fit cut, and this record, written before it, keeps ` +
      'its {{_}} empty.',
  ),
  wording(
    ['runNotes.parent.notWritten', 'runNotes.parent.without'],
    `${NAMED}was not written: {{why:notWritten}}, and ${WITHOUT_IT}`,
  ),
  wording(
    ['runNotes.parent.outsideTheCopy', 'runNotes.parent.without'],
    `${NAMED}is not one this copy reads, and the target shows none under its Id: ${WITHOUT_IT}`,
  ),
  wording(
    ['runNotes.parent.notWritten', 'runNotes.parent.keptEmptyBefore'],
    `${NAMED}was not written: {{why:notWritten}}, and this record, written before it, keeps ` +
      'its {{_}} empty.',
  ),
  wording(
    ['runNotes.parent.platformWrites', 'runNotes.parent.keptEmpty'],
    `${NAMED}was not written: it [is a|hangs from a] {{noun:nouns}}, which the platform writes ` +
      `itself, and ${KEEPS_EMPTY}.`,
  ),
  wording(
    ['runNotes.parent.noRunWrites', 'runNotes.parent.keptEmpty'],
    `${NAMED}was not written: it [is a|hangs from a] {{noun:nouns}}, which no run writes, and ` +
      `${KEEPS_EMPTY}.`,
  ),
  wording(
    ['runNotes.parent.writtenAfter', 'runNotes.parent.keptEmpty', 'runNotes.parent.createAgain'],
    `${NAMED}had no copy in the target yet when this record went in, and {{why:unsettable}}: ` +
      `${KEEPS_EMPTY}. The same plan run again writes them in the same order: once its {{_}} is ` +
      'there, delete this record in the target and create it again with its {{_}} set, by hand ' +
      'or with a data loader, or leave its {{_}} empty.',
  ),
  wording(
    ['runNotes.parent.outside', 'runNotes.parent.keptEmpty', 'runNotes.parent.copyMore'],
    `${OUTSIDE}: the run copied the first {{number}} {{_}} records by Id; copy more of them per ` +
      'object to take it in.',
  ),
  wording(
    ['runNotes.parent.outside', 'runNotes.parent.keptEmpty', 'runNotes.parent.goneOrHidden'],
    `${OUTSIDE}: the source no longer holds it, took it in after the run read {{_}}, or hides ` +
      'it from the user it is read as.',
  ),
  wording(
    ['runNotes.parent.outside', 'runNotes.parent.keptEmpty', 'runNotes.parent.planAgain'],
    `${OUTSIDE}: the plan reads by id only the {{_}} records named by those it copies, within ` +
      'its depth, as the source held them then; plan again, with a greater depth if the depth ' +
      'left it out.',
  ),
  wording(['runNotes.parent.outside', 'runNotes.parent.keptEmpty'], `${OUTSIDE}.`),
  // The contact of a person account, which the platform writes with it.
  wording(
    'runNotes.parent.personAccountMissing',
    'it is the contact of a person account, which the platform writes with its account, and the ' +
      'target holds no such account.',
  ),
  wording(
    'runNotes.parent.personAccountMissing',
    'the person account this contact belongs to is not in the target: the platform writes the ' +
      'contact with the account, and sent on its own it would stand as a contact of no account.',
  ),
  wording(
    'runNotes.parent.personAccountRefused',
    'it is the contact of a person account this run could not write.',
  ),
  wording(
    'runNotes.parent.namesPersonRefused',
    'its {{field}} names the contact of a person account this run could not write.',
  ),
  wording(
    'runNotes.parent.personContactUnread',
    'which contact the target holds with its person account could not be read ({{why}}).',
  ),
  wording('runNotes.parent.targetNotRead', 'the target cannot be read here'),
  wording(
    'runNotes.parent.personContactUnread',
    'the contact the platform wrote with its person account could not be looked up ({{why}}): ' +
      'sent, this one would stand beside it as a second contact.',
  ),
  wording(
    'runNotes.parent.namesPersonUnread',
    'whether its {{field}} names the contact of a person account, and which the target holds, ' +
      'could not be read ({{why}}).',
  ),
];

/** Of the records of a record type the target does not take from the run. */
const RECORD_TYPE_SENTENCES: readonly Wording[] = [
  // Of one record of a Sync, under a code of its own.
  wording('runNotes.type.noCounterpart', 'its record type has no counterpart in the target org.'),
  wording(
    'runNotes.type.closedToTheUser',
    'record type {{type}} is closed to the running user in the target org.',
  ),
  wording(
    ['runNotes.type.inactiveInSource', 'runNotes.type.mapIt'],
    `${USES_TYPE}is inactive in the source org: no record type of the target org is mapped to ` +
      'it. Map it to one the running user has on {{_}}.',
  ),
  wording(
    ['runNotes.type.inactiveInSource', 'runNotes.type.activateInBoth'],
    `${USES_TYPE}is inactive in the source org: the run matches only the active record types of ` +
      'the two orgs, by API name. Activate record type {{_}} on {{_}} in the source org, with ' +
      'one of that API name active in the target org.',
  ),
  ...(
    [
      [
        'runNotes.type.missing',
        'has no active {{_}} record type of that API name in the target org. Create or activate ' +
          'record type {{_}} on {{_}} in the target org',
        ', or map it to one the running user has.',
      ],
      [
        'runNotes.type.inactive',
        'is inactive in the target org. Activate record type {{_}} on {{_}} in the target org',
        ', or map it to an active one the running user has.',
      ],
      [
        'runNotes.type.closed',
        'the running user cannot use in the target org. Give the running user access to record ' +
          'type {{_}} on {{_}}',
        ', or map it to one they have.',
      ],
    ] as const
  ).flatMap(([key, said, orMap]) => [
    // The longer first: the name the shorter ends on would take the rest in.
    wording([key, 'runNotes.type.orMapIt'], `${USES_TYPE}${said}${orMap}`),
    wording(key, `${USES_TYPE}${said}.`),
  ]),
];

const EITHER_KIND =
  'Match Account on an External ID field, which both kinds of account can hold, or give the ';

const CREATED_AGAIN =
  'the target does not hold. Created without its {{_}}, no later run would find this {{object}} ' +
  'record by that key, and each would create it again. ';
const NAMES_A_PARENT = `its key ({{fields}}) names by {{field}} a record of {{parent}} ${CREATED_AGAIN}`;
const NAMES_SOME_PARENT = `its key ({{fields}}) names by {{field}} a record ${CREATED_AGAIN}`;
const MATCH_ON_ANOTHER = 'Take {{_}} out of the key, or match {{_}} on an External ID field.';

/** Of a Sync's record whose key finds none of the target's, or too many. */
const KEY_SENTENCES: readonly Wording[] = [
  wording(
    'runNotes.key.empty',
    '{{field}} is empty as the run writes it, so no {{object}} record of the target can be found ' +
      'by its key ({{fields}}). Not written.',
  ),
  wording(
    'runNotes.key.emptyForUpsert',
    'it carries no value in {{field}}, which the upsert matches on.',
  ),
  wording(
    'runNotes.key.repeated',
    '{{number}} {{object}} records of the run hold the same key ({{fields}}), so which one a ' +
      'target record stands for cannot be told. Not written.',
  ),
  wording(
    'runNotes.key.ambiguous',
    'its key ({{fields}}) finds {{number}} {{object}} records in the target org, so none of them ' +
      'was written over. Not written.',
  ),
  wording(
    'runNotes.key.notFound',
    'no {{object}} record of the target holds its key ({{fields}}), and an update creates none. ' +
      'Not written.',
  ),
  wording(
    ['runNotes.key.parentNotHeld', 'runNotes.key.copyThatParent'],
    `${NAMES_A_PARENT}Copy that {{_}} record in the same run, or take {{_}} out of the key. Not written.`,
  ),
  wording(
    ['runNotes.key.parentNotHeld', 'runNotes.key.matchOnAnExternalId'],
    `${NAMES_A_PARENT}${MATCH_ON_ANOTHER} Not written.`,
  ),
  wording(
    ['runNotes.key.someParentNotHeld', 'runNotes.key.copyThatParent'],
    `${NAMES_SOME_PARENT}Copy that record in the same run, or take {{_}} out of the key. Not written.`,
  ),
  wording(
    ['runNotes.key.someParentNotHeld', 'runNotes.key.matchOnAnExternalId'],
    `${NAMES_SOME_PARENT}${MATCH_ON_ANOTHER} Not written.`,
  ),
  // An account whose kind holds no value of the key, and the key that finds it.
  wording('runNotes.key.ofAPersonAccount', 'Salesforce computes the Name of a person account.'),
  wording(
    'runNotes.key.ofABusinessAccount',
    'Only a person account holds that field, and this one is a business account.',
  ),
  wording(
    'runNotes.key.matchPersonAccounts',
    `${EITHER_KIND}person accounts a configuration of their own, filtered by IsPersonAccount = ` +
      'true and matched on PersonEmail, or on LastName and FirstName.',
  ),
  wording(
    'runNotes.key.matchBusinessAccounts',
    `${EITHER_KIND}business accounts a configuration of their own, filtered by IsPersonAccount ` +
      '= false and matched on Name.',
  ),
];

/** Of an object of a seed: why it was skipped, and what its records went in with. */
const SEED_SENTENCES: readonly Wording[] = [
  wording(
    'runNotes.seed.parentsWroteNone',
    `Skipped: {{parents}} wrote no records, ${NOTHING_TO_POINT_AT}`,
  ),
  wording(
    'runNotes.seed.noFieldLeft',
    'Skipped: none of the fields the template names can be written ({{why:dropped}}).',
  ),
  wording(
    'runNotes.seed.lookupClosed',
    'Skipped: this org does not let a seed write {{field}}, the lookup the relation fills.',
  ),
  wording(
    'runNotes.seed.parentsNotReadable',
    `Skipped: this run cannot read the {{parent}} records already in the org, ${HAS_NOTHING}`,
  ),
  wording(
    'runNotes.seed.parentsUnread',
    `Skipped: reading the {{parent}} records already in the org failed ({{why}}), ${HAS_NOTHING}`,
  ),
  wording(
    'runNotes.seed.noParentOfTheRelation',
    `Skipped: no {{parent}} record in the org matches the relation, ${NOTHING_TO_POINT_AT}`,
  ),
  wording(
    'runNotes.seed.noParentMatches',
    `Skipped: no {{parent}} record in the org matches "{{filter}}", ${NOTHING_TO_POINT_AT}`,
  ),
  wording(
    'runNotes.seed.relationGivesNone',
    'Skipped: the relation gives none of the {{number}} {{parent}} records a {{child}}.',
  ),
  wording(
    'runNotes.seed.placesTaken',
    'Skipped: the relation has {{count}} place(s) for {{child}} under {{back}} {{parent}} ' +
      'record(s), which the entries of {{_}} before this one took: raise how many each {{_}} ' +
      'receives, or write more {{_}} records.',
  ),
  wording(
    'runNotes.seed.noRowsToPlaceUnder',
    'Skipped: {{child}} is placed by key, and {{parent}} wrote no rows to place it under.',
  ),
  wording(
    ['runNotes.seed.noSuchObject', 'runNotes.seed.enableKnowledge'],
    'Skipped: this org has no {{object}} object (Salesforce Knowledge is not turned on in it, or ' +
      'the user this seed runs as sees none of it: tick Knowledge User on that user (Setup > ' +
      'Users), then enable it in Setup > Knowledge Settings, or, where it is on, give that user ' +
      'Read and Create on Knowledge in a permission set).',
  ),
  wording(
    ['runNotes.seed.noSuchObject', 'runNotes.seed.checkTheObject'],
    "Skipped: this org has no {{object}} object (check its API name (a custom object's ends in " +
      "__c, its package's prefix first), that the package it comes from is installed, and that " +
      'the user this seed runs as has access to it).',
  ),
  wording('runNotes.seed.noSuchObjectWhy', 'Skipped: this org has no {{object}} object{{why?}}.'),
  wording(
    ['runNotes.seed.mayNotCreate', 'runNotes.seed.marketingUser'],
    'Skipped: the user this seed runs as may not create {{object}} records (a campaign needs the ' +
      'Marketing User box ticked on the user, in Setup > Users).',
  ),
  wording(
    ['runNotes.seed.mayNotCreate', 'runNotes.seed.articleUser'],
    'Skipped: the user this seed runs as may not create {{object}} records (an article needs the ' +
      'Knowledge User box ticked on the user, in Setup > Users, and Create on Knowledge in a ' +
      'permission set).',
  ),
  wording(
    ['runNotes.seed.mayNotCreate', 'runNotes.seed.giveCreate'],
    'Skipped: the user this seed runs as may not create {{object}} records: give that user ' +
      'Create on {{_}} in a permission set.',
  ),
  wording('runNotes.seed.standardBookUnreadable', `${STANDARD_BOOK}this run cannot read it.`),
  wording('runNotes.seed.standardBookUnread', `${STANDARD_BOOK}reading it failed ({{why}}).`),
  wording(
    'runNotes.seed.standardBookHidden',
    `${STANDARD_BOOK}the org shows this user no standard price book (Pricebook2): give that ` +
      'user Read on Price Books in a permission set.',
  ),
  wording('runNotes.seed.writtenWithout', 'Written without {{why:dropped}}.'),
  wording(
    'runNotes.seed.writtenWithRequired',
    'Written with {{fields}}, which this org requires and the template names no rule for.',
  ),
  wording(
    'runNotes.seed.stoppedAtTheMost',
    'Stopped at {{count}} {{child}} records, the most the template asks for: the relation ' +
      'spreads {{limit}} over {{back}} {{parent}} records.',
  ),
  wording('runNotes.seed.rowNotWritten', '{{object}} {{key}} not written: {{why:rowWhys}}.'),
  wording(
    'runNotes.seed.notWrittenAgain',
    '{{count}} record(s) refused on {{fields}} could not be written again without [it|them]: ' +
      '{{why}}',
  ),
  wording(
    'runNotes.seed.notReformedAgain',
    '{{count}} record(s) refused on {{fields}} could not be written again with another form of ' +
      '[it|them], or without [it|them]: {{why}}',
  ),
  wording(
    'runNotes.seed.statesNotListed',
    'Drawn without {{field}} on {{count}} record[|s]: this org takes a state only from its ' +
      'picklist ({{picklistField}}), which lists {{why:states}}.',
  ),
  wording(
    'runNotes.seed.countriesNotListed',
    "Drawn without {{country}} or {{state}} on {{count}} record[|s]: this org's picklist ({{picklistField}}) does " +
      'not list {{names}}.',
  ),
  wording(
    'runNotes.seed.bothSetFromTheAddress',
    '{{country}} and {{state}} set from the rest of the address, in place of their random picks: ' +
      "this org takes a state only from the list of the record's country.",
  ),
  wording(
    'runNotes.seed.setFromTheAddress',
    '{{field}} set from the rest of the address, in place of its random pick: this org takes a ' +
      "state only from the list of the record's country.",
  ),
  wording('runNotes.seed.rolesNotLookedUp', TIED_TO_THEIR_CONTACT),
  wording('runNotes.seed.rolesNotLookedUpWhy', `${TIED_TO_THEIR_CONTACT} {{why}}`),
  wording(
    'runNotes.seed.rolesAlike',
    '{{count}} contact role(s) not linked to the one the platform wrote with their opportunity, ' +
      'so written as [generated|read]: the target holds more than one role of their contact ' +
      'under it made with it, within a second, by the same user, and nothing tells which the ' +
      'platform wrote. The opportunity holds the role of its contact more than once.',
  ),
  wording(
    'runNotes.seed.relationsNotLookedUp',
    'The relations the org holds already of these contacts were not looked up, so written as ' +
      'generated: the one of a contact with its own account is refused as a duplicate. {{why}}',
  ),
  wording(
    'runNotes.seed.relationsLeft',
    '{{count}} of them left as [it is|they are]: the org held [its contact|their contacts] ' +
      'before the run.',
  ),
  wording(
    'runNotes.seed.relationsJoinedAlready',
    '{{count}} relation(s) generated for a contact and an account another one joins already, ' +
      'linked to that one and not written: an org keeps one relation of the two, and the fields ' +
      'generated for [it|them] go nowhere.',
  ),
  wording(
    'runNotes.seed.theirOwnValues',
    '{{count}} of them left with [its|their] own value of {{fields}}: someone has written to ' +
      '[the relation since the run made the contact|the relations since the run made the contact|' +
      'the role since the run made its opportunity|the roles since the run made their ' +
      'opportunities].',
  ),
  wording(
    'runNotes.seed.relationsWithout',
    '{{count}} of them given without {{fields}}, which the org refused ({{why}}).',
  ),
  wording(
    'runNotes.seed.rulesUnread',
    "The org's duplicate rules could not be read (the user SandForge connects as needs View " +
      'Setup and Configuration): {{object}}, which a standard duplicate rule watches, was sent ' +
      'through REST, whose header lets its matches be saved, rather than as a Bulk API job.',
  ),
  wording(
    'runNotes.lock.sentAgain',
    '{{object}}: {{count}} [record(s)|row(s)|relation(s)] refused because the target could not lock a record their ' +
      'write needed ({{code}}), sent again up to {{max}} times, waiting longer each time: ' +
      '{{told:locked}}.',
  ),
  wording(
    'runNotes.seed.noAnswerForTheRecord',
    'No result returned for the record: the org answered {{number}} of the {{limit}} records of ' +
      'its call',
  ),
  // What the articles of a scenario went without.
  wording(
    'runNotes.seed.articlesNotReached',
    'The articles were neither published nor linked: {{why}}',
  ),
  wording(
    'runNotes.seed.noArticleWritten',
    'The run wrote no {{object}} article, so none was published or linked.',
  ),
  wording(
    'runNotes.seed.articleStopped',
    'Left a draft: the run was stopped before it was published.',
  ),
  wording('runNotes.seed.caseNotLinked', 'Not linked: {{why:unlinked}}.'),
  // An import of a file.
  wording(
    'runNotes.seed.fileContactPointsUnread',
    'Which fields of {{object}} hold an email address or a phone number could not be read ' +
      '({{why}}), and the import writes those unreachable. Nothing was written. Execute the ' +
      'import again, or tick Keep emails and phone numbers as they are to write them as the ' +
      'file holds them.',
  ),
];

/**
 * What an article or a case of a scenario went without, in the org's words:
 * asked last, as each takes in whatever follows it.
 */
const IN_THE_ORGS_WORDS: readonly Wording[] = [
  ...RESULT_WORDS_BEFORE_THE_ORGS,
  ...FORGE_WORDS_BEFORE_THE_ORGS,
  wording('runNotes.seed.articleNoId', 'Left a draft: {{text}} is not a record id.'),
  wording('runNotes.seed.articleLeftDraft', 'Left a draft: {{why}}'),
  wording('runNotes.seed.caseNotLinkedWhy', 'Not linked: {{why}}'),
];

/** What refused a field in the run's words, and what a results page calls it. */
const FIELD_REFUSED_BY: Readonly<Record<ForgeFieldRefusal, readonly [said: string, key: string]>> =
  {
    'validation-rule': [
      'a validation rule of the target refused it',
      'runResults.writtenWithoutFields.byValidationRule',
    ],
    'restricted-picklist': [
      'a restricted picklist of the target refused its value',
      'runResults.writtenWithoutFields.byRestrictedPicklist',
    ],
    'lookup-filter': [
      'a lookup filter of the target refused the record it names',
      'runResults.writtenWithoutFields.byLookupFilter',
    ],
    'inactive-owner': [
      'the target holds the owner it names inactive',
      'runResults.writtenWithoutFields.byInactiveOwner',
    ],
    'invalid-email': [
      'the target does not take its value as an email address',
      'runResults.writtenWithoutFields.byInvalidEmail',
    ],
  };
const REFUSED_BY: Readonly<Record<string, string>> = Object.fromEntries(
  Object.values(FIELD_REFUSED_BY),
);

/** The words {@link fieldsLeftOut} reads, as the run writes them. */
const LEFT_OUT_SAID: readonly string[] = [
  '{{number}} record(s) written again without the fields the target refused them on',
  '{{number}} written without {{without}}',
  '{{number}} written with {{given}} set to "{{value}}"',
  '{{number}} written with another form of {{another}} that reaches no one',
  ...Object.keys(REFUSED_BY),
];

/** The fields written again without, one sentence for the records and one for each field. */
const FIELDS_LEFT_OUT =
  /^(?<number>\d+) record\(s\) written again without the fields the target refused them on(?<said>, [\s\S]+)$/;
const FIELD_LEFT_OUT = new RegExp(
  ', (?<number>\\d+) written (?:without (?<without>[\\w.]+)|with another form of ' +
    '(?<another>[\\w.]+) that reaches no one|with (?<given>[\\w.]+) set to ' +
    `"(?<value>[^"]*)"): (?<refusedBy>${Object.keys(REFUSED_BY).join('|')}), ` +
    '(?<why>[\\s\\S]+?)(?=, \\d+ written with|$)',
  'g',
);

/** The records written again without the fields the target refused, field by field. */
function fieldsLeftOut(text: string): SyncNoteWords[] | undefined {
  const all = FIELDS_LEFT_OUT.exec(text)?.groups;
  if (!all) return undefined;
  const fields = [...all.said.matchAll(FIELD_LEFT_OUT)];
  if (fields.map(([said]) => said).join('') !== all.said) return undefined;
  return [
    { key: 'runNotes.left.records', params: { count: Number(all.number) } },
    ...fields.map(({ groups = {} }): SyncNoteWords => {
      const { number, without, another, given, value, refusedBy, why } = groups;
      const by: SyncNoteWords[] = [{ key: REFUSED_BY[refusedBy], params: {} }];
      if (without !== undefined) {
        return { key: 'runNotes.left.without', params: { number, field: without, by, why } };
      }
      return another !== undefined
        ? { key: 'runNotes.left.withAnother', params: { number, field: another, by, why } }
        : { key: 'runNotes.left.with', params: { number, field: given, value, by, why } };
    }),
  ];
}

/** Every sentence a run writes. */
const SENTENCES: readonly Wording[] = [
  ...NOT_LINKED_SENTENCES,
  ...PARENT_SENTENCES,
  ...RECORD_TYPE_SENTENCES,
  ...KEY_SENTENCES,
  ...SEED_SENTENCES,
  ...FORGE_SENTENCES,
  ...RESULT_SENTENCES,
  ...CONNECTION_SENTENCES,
];

/** What a line of a results page says: its sentences, and what stands around them. */
export interface RunNoteWords {
  /** What stands before them: the code they are said under, or what the target said. */
  before: string;
  words: SyncNoteWords[];
  /** What stands after them: the fields a refusal names, in brackets. */
  after: string;
}

/** The shortest start of a sentence told from the target's own words, past the start of a line. */
const TELLING = 12;

/** Where a sentence of the run's may start within a line: after what the target said. */
const STARTS = new RegExp(
  `\\s(?=(?:${[
    ...new Set(
      [...SENTENCES, ...IN_THE_ORGS_WORDS]
        .map(({ said }) => said.split(/\{\{|\[/)[0])
        .filter((head) => head.length >= TELLING),
    ),
  ]
    .map((head) => head.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')}))`,
  'g',
);
/** The code a line starts with, which every language reads as it is. */
const CODE = /^[A-Z][A-Z0-9_]+: /;
/** The record a line gives the reason of, before it: named with its object, or alone. */
const RECORD_NAMED = /^(?:\w+ )?(?:[0-9A-Za-z]{18}|[0-9A-Za-z]{15}): /;
/** The fields a refusal names after its words. */
const FIELDS_NAMED = / \[[\w., ]+\]$/;

/** The sentences of `text`, a reason that holds another said in its turn. */
function wordsOf(text: string): SyncNoteWords[] | undefined {
  return (
    fieldsLeftOut(text) ??
    (wordsIn(text, SENTENCES, LISTS) ?? wordsIn(text, IN_THE_ORGS_WORDS, LISTS))?.map(withItsCause)
  );
}

/** Words with the reason of a row above theirs said in the same words, however far up it goes. */
function withItsCause({ key, params }: SyncNoteWords): SyncNoteWords {
  return {
    key,
    params: Object.fromEntries(
      Object.entries(params).map(([name, value]): [string, SyncNoteValue] => [
        name,
        typeof value === 'object'
          ? value.map(withItsCause)
          : name === 'cause'
            ? (wordsIn(String(value), ROW_WHYS)?.map(withItsCause) ?? value)
            : value,
      ]),
    ),
  };
}

/** What `text` says from its start to its end, the fields named after it apart. */
function sentencesOf(text: string): Omit<RunNoteWords, 'before'> | undefined {
  const words = wordsOf(text);
  if (words) return { words, after: '' };
  const after = FIELDS_NAMED.exec(text)?.[0];
  if (after === undefined) return undefined;
  const named = wordsOf(text.slice(0, -after.length));
  return named && { words: named, after };
}

/**
 * What a line of a results page says, when the run wrote it, or its end.
 *
 * @param text - The line: a refusal of the target with what the run says of
 *   it after, a reason an object was skipped for, a note.
 * @returns Its sentences in order, or nothing for a line no entry recognizes.
 */
export function runNoteWords(text: string): RunNoteWords | undefined {
  const code = CODE.exec(text)?.[0];
  const starts = [
    0,
    ...(code === undefined ? [] : [code.length]),
    ...[...text.matchAll(STARTS)].map(({ index }) => index + 1),
  ];
  for (const at of starts) {
    const said = sentencesOf(text.slice(at));
    if (said) return { before: text.slice(0, at), ...said };
  }
  const record = RECORD_NAMED.exec(text)?.[0];
  const why = record === undefined ? undefined : runNoteWords(text.slice(record.length));
  return why && { ...why, before: `${record}${why.before}` };
}

/** The keys the wordings of a list are said by. */
function keysOf(wordings: readonly Wording[]): string[] {
  return wordings.flatMap(({ keys }) => keys);
}

/** Every key the panel must hold words under: what a line of a run may be said by. */
export function runNoteKeys(): string[] {
  return [
    ...new Set([
      ...keysOf(SENTENCES),
      ...keysOf(IN_THE_ORGS_WORDS),
      ...Object.values(LISTS).flatMap(keysOf),
      ...Object.values(REFUSED_BY),
      'runNotes.left.records',
      'runNotes.left.without',
      'runNotes.left.with',
      'runNotes.left.withAnother',
    ]),
  ].sort();
}

/** Every wording of a run's sentences, and of what they hold: read against what the run writes. */
export function runNoteWordings(): readonly string[] {
  const every = [...SENTENCES, ...IN_THE_ORGS_WORDS, ...Object.values(LISTS).flat()];
  return [...every.map(({ said }) => said), ...LEFT_OUT_SAID];
}

/** The fields a note names, and how many more it counts: five at most are named. */
export function namedAndMore(value: SyncNoteValue): { fields: string; more: string } | undefined {
  const cut = typeof value === 'string' ? /^(.+?),? and (\d+) more$/.exec(value) : null;
  return cut ? { fields: cut[1], more: cut[2] } : undefined;
}

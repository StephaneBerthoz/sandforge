/**
 * What a clone says of its own on its results page: why a row was held back
 * or written without a lookup, why an object was skipped, what a retry does
 * of a record left a draft, what became of its files. Told by its words, as
 * the sentences every run writes are (`run-notes.ts`), which reads these with
 * its own.
 */
import { wording, type Wording, type WordingLists } from './wordings.js';

const MAY_NOT_BE_EMPTY = '{{field}} may not be left empty, and ';
const NAMES_A_RECORD = `${MAY_NOT_BE_EMPTY}names a {{parent}} record {{why:aside}}`;
const NO_ACCOUNT = 'the target refuses the relation of a contact without an account ({{refusal}})';
const MEETS_ONE = ' meets one the target would hold, and the target holds the field unique';
const READ_AS_WRITTEN = 'Not looked up, so written as read: ';
const NOT_COUNTED = 'could not be counted: any ';
const AS_AN_OBJECT_AT_ITSELF = 'a clone does not go down a lookup of an object at itself.';
const UNDER_A_PARENT =
  '{{count}} {{object}} [record|records] under the records cloned [was|were] left out: ' +
  '[it|each] names, in {{fields}}, a record outside the clone, which it cannot be written ' +
  'without. A clone that starts from [that|those] {{parents}} ' +
  '[record brings it|records brings them].';
const UNDER_ITSELF =
  '{{count}} {{object}} [record|records] under those cloned [was|were] left out: ' +
  `[it names|each names] one of them in {{field}}, and ${AS_AN_OBJECT_AT_ITSELF} `;
const CHOOSE_THEM =
  'A query that chooses [that|those] {{_}} as well brings ' +
  '[it, under its parent|them, each under its parent].';
const START_FROM_THEM = 'A clone that starts from [that|those] {{_}} brings [it|them].';
const PAST_THE_GRAPH =
  '{{count}} {{object}} [record|records] of the {{parents:cloned}} records cloned [was|were] ' +
  'left out: the graph of this clone stops before {{_}}. ';
const PAST_THE_GRAPH_BUT_DRAFTS =
  '{{count}} {{object}} [record|records] of the {{parents:cloned}} records cloned [was|were] ' +
  'left out: the graph of this clone stops before {{_}}, and the clone added only those of the ' +
  '{{_}} records past Draft, which need them to get their status back. ';
const NOT_COUNTED_PAST_THE_GRAPH =
  `The {{object}} records of the {{parents:cloned}} records cloned ${NOT_COUNTED}there is was ` +
  'left out, as the graph of this clone stops before {{_}}. ';
const DEEPER = 'A clone {{number}} level[|s] deep brings [it|them].';
const DEEPER_UNCAPPED =
  'A clone {{number}} level[|s] deep, with a higher cap on its objects, brings [it|them].';
/** Rows of an object the graph holds, under records its read did not look under. */
const NOT_UNDER =
  '{{count}} {{object}} [record|records] of the {{parents:cloned}} records cloned [was|were] ' +
  'left out: the clone did not go down to {{_}} from the {{_}} [record it goes|records they go] ' +
  'with. A clone that starts from those {{_}} records brings [it|them].';
/** Rows a filter of the clone left out. */
const BY_FILTER_START = '{{count}} {{object}} [record|records]';
const BY_FILTER_END = ' [was|were] left out by the filter on {{_}}. ';
const UNCOUNTED_BY_FILTER_END =
  ' that the filter on {{_}} leaves out could not be counted: any there is was left out. ';
const WITHOUT_THE_FILTER_KEY = 'runNotes.forge.leftOut.withoutTheFilter';
const WITHOUT_THE_FILTER = 'A clone without that filter reads [it|them].';
const UNDER_THE_CLONED = ' under the records cloned';
/** `delete what the run created`, as the runs before 1.96.0 said it in other words. */
const FROM_THE_COMMAND_LINE = 'From the command line, {{_}} with --remove, then run it again.';
const RETAKES_IT = 'The run that takes this one up, or a retry, ';
const GIVES_IT_BACK = `${RETAKES_IT}gives it back; so does setting its Status to {{status}} in the target`;
const NAMES_A_SPLIT_TYPE = 'Not written: {{field}} names ';
const NOT_ACTIVE =
  ', which the target holds no active one of by that name: sent without it, the split would go ' +
  'in as one of the Revenue type.';
const BY_HAND = ' To change it in the target, open the file there, then Share.';
const SEEN_BY =
  'Seen, from the record it was published on, by {{seen:audiences}}, where the source shows it ' +
  'to {{shown:audiences}}: {{why}}';
const MAY_DO =
  'Those who see it from the record it was published on may {{may:rights}}, where the source ' +
  'lets them {{lets:rights}}: {{why}}';
const ARCHIVED =
  '{{number}} of the {{limit}} {{object}} [record|records] read [is|are] archived in the source ' +
  'org, and ';
const NOT_IN =
  'Object is not in the target org, or the user the run writes as cannot see it: none of its ' +
  'records can be written there';

/** A call an automation of the target broke, over a limit. */
const HIT = '{{who:automation}} hit {{hit:reached}} on a call of {{from}}';
const NOT_SMALLER = '{{count}} not sent in smaller calls: ';

/** The lists a clone's sentence holds, each item said by a key of its own. */
export const FORGE_LISTS: WordingLists = {
  /** What hit a limit: a trigger, named by the org's answer, or something of its. */
  automation: [
    // A seed names the object before it.
    wording('runNotes.forge.limit.automationOf', "{{object}}: The target's automation"),
    wording('runNotes.forge.limit.someAutomation', "The target's automation"),
    wording('runNotes.forge.limit.named', '{{name}}'),
  ],
  /** The limit it hit, in the platform's words. */
  reached: [
    wording('runNotes.forge.limit.aLimit', 'a Salesforce limit'),
    wording('runNotes.forge.limit.named', '{{name}}'),
  ],
  /** What a lookup no row may leave empty met. */
  held: [
    wording(
      'runNotes.forge.held.noneInTarget',
      'the target holds no {{parent}} record of the id it names, outside the run',
    ),
    wording('runNotes.forge.held.parentFailed', 'the {{parent}} it points at failed in this run'),
    wording(
      'runNotes.forge.held.parentNotWritten',
      'the {{parent}} it points at was not written by this run',
    ),
    wording(
      'runNotes.forge.held.platformsOwn',
      'the {{noun:nouns}} it names is one the platform writes itself, which no copy sends',
    ),
    wording(
      'runNotes.forge.held.heldFor',
      'the {{parent}} it names is held back for {{why:forWhat}}',
    ),
    wording('runNotes.forge.held.noInsert', 'the target org takes no insert of {{excluded}}'),
    wording('runNotes.forge.held.notThere', 'the target org does not have {{excluded}}'),
    wording('runNotes.forge.held.excluded', '{{excluded}} is excluded from this run'),
  ],
  /** The objects of the records cloned, whose rows the graph stops before. */
  cloned: [
    wording('runNotes.forge.pastTheGraph.objectAnd', '{{apiName}} and {{others:clonedToo}}'),
    wording('runNotes.forge.pastTheGraph.object', '{{apiName}}'),
  ],
  clonedToo: [
    wording('runNotes.forge.pastTheGraph.objectAnd', '{{apiName}} and {{others:clonedLast}}'),
    wording('runNotes.forge.pastTheGraph.object', '{{apiName}}'),
  ],
  clonedLast: [wording('runNotes.forge.pastTheGraph.object', '{{apiName}}')],
  /** The object rows are held back for, and why. */
  forWhat: [
    wording('runNotes.forge.forWhat.excluded', '{{excluded}}, [which is |]excluded from this run'),
    wording(
      'runNotes.forge.forWhat.noInsert',
      '{{excluded}}, which the target org takes no insert of',
    ),
    wording('runNotes.forge.forWhat.notThere', '{{excluded}}, which the target org does not have'),
  ],
  /** Where the record a row names stands, that leaves the row aside. */
  aside: [
    wording(
      'runNotes.forge.aside.outsideTheSample',
      'outside the sample: changed since the sample',
    ),
    wording('runNotes.forge.aside.outsideTheFilter', 'outside the {{parent}} filter'),
    wording('runNotes.forge.aside.goneSince', 'gone from the source since the sample'),
    wording('runNotes.forge.aside.leftAside', 'left aside'),
    wording('runNotes.forge.aside.notInTheSource', 'the source does not hold'),
  ],
  /** Why an order stays a draft. */
  drafts: [
    wording('runNotes.forge.held.excluded', '{{excluded}} is excluded from this run'),
    wording(
      'runNotes.forge.draft.noneWithout',
      'none of its {{child}} records can be written without {{why:forWhat}}',
    ),
  ],
  /** What the platform writes a row of its own from. */
  origins: [
    wording('runNotes.forge.origin.task', "the task's WhatId"),
    wording('runNotes.forge.origin.event', "the event's WhatId"),
    wording('runNotes.forge.origin.email', "the email's addresses"),
    wording(
      'runNotes.forge.origin.contact',
      "the contact's AccountId, which the second pass fills in once every object is written",
    ),
  ],
  sides: [
    wording('runNotes.forge.side.source', 'the source'),
    wording('runNotes.forge.side.target', 'the target'),
  ],
  /** Why a decision on a record type was not applied. */
  recordTypes: [
    wording(
      'runNotes.forge.recordType.none',
      '{{where:sides}} has no {{object}} record type named {{type}}',
    ),
    wording(
      'runNotes.forge.recordType.severalPackaged',
      '{{name}} names {{number}} {{object}} record types in {{where:sides}}: {{type}}; a ' +
        "package's is named with its namespace: {{packaged}}",
    ),
    wording(
      'runNotes.forge.recordType.several',
      '{{name}} names {{number}} {{object}} record types in {{where:sides}}: {{type}}',
    ),
  ],
  /** Why the contact of a person account went in on its own, or did not. */
  personAccounts: [
    wording('runNotes.forge.person.noneThere', 'the target has no person accounts'),
    wording(
      'runNotes.forge.person.asABusinessOne',
      'their account is no person account in the target',
    ),
    wording('runNotes.forge.person.notWritten', 'which this run did not write'),
    wording('runNotes.forge.person.notFound', 'and the one the platform wrote was not found'),
  ],
  /** Why a run never gives a contact the account it went in without. */
  neverGiven: [
    wording(
      'runNotes.forge.relation.fieldNotWritten',
      "Contact's AccountId is not among the fields it writes",
    ),
    wording(
      'runNotes.forge.relation.newContactOnly',
      'the account is written after the contact, and the target lets the user this run writes as ' +
        "set Contact's AccountId on a new contact only",
    ),
    wording(
      'runNotes.forge.relation.notSettable',
      "the target does not let the user this run writes as set Contact's AccountId",
    ),
    wording(
      'runNotes.forge.relation.ruleRefuses',
      'a validation rule of the target refuses the update that gives the contact its account, ' +
        'once both are written',
    ),
    wording(
      'runNotes.forge.relation.targetRefused',
      'the target refused the update that gives the contact its account, once both were written, ' +
        'as the errors of the second pass say',
    ),
  ],
  /** What has the run give it. */
  givenBy: [
    wording(
      'runNotes.forge.relation.writeTheField',
      "Let the run write Contact's AccountId to write it",
    ),
    wording(
      'runNotes.forge.relation.letThatUserEdit',
      "Let that user edit Contact's AccountId in the target to write it",
    ),
    wording(
      'runNotes.forge.relation.ruleOff',
      'Turn off in the target, while the run writes, the rule the gaps name to write it',
    ),
    wording(
      'runNotes.forge.relation.settleIt',
      'Settle in the target what that refusal names to write it',
    ),
  ],
  /** Who sees a file from the record it hangs on. */
  audiences: [
    wording(
      'runNotes.forge.file.everyone',
      'everyone who can see the record, the users of a site included',
    ),
    wording('runNotes.forge.file.internal', 'internal users only, no user of a site'),
    wording('runNotes.forge.file.feed', 'those who can see the feed it was posted to'),
  ],
  /** What they may do with it. */
  rights: [
    wording('runNotes.forge.file.view', 'view it'),
    wording('runNotes.forge.file.edit', 'view and edit it'),
    wording('runNotes.forge.file.asTheRecord', 'do with it what they may do with the record'),
  ],
  /** Why a clone invites no user in the target, and what has them invited. */
  invites: [
    wording(
      'runNotes.forge.invites.owners',
      'it gives its records to the user it writes as. To invite them, clone with --owners same, ' +
        'and --owner-map for one the target lacks',
    ),
    wording(
      'runNotes.forge.invites.relations',
      'it does not take EventRelation. To invite them, add EventRelation to its objects',
    ),
    wording(
      'runNotes.forge.invites.ownersAndRelations',
      'it does not take EventRelation, and gives its records to the user it writes as. To ' +
        'invite them, add EventRelation and clone with --owners same, and --owner-map for one ' +
        'the target lacks',
    ),
  ],
  /** Names given in quotes. */
  quotes: [
    wording('runNotes.forge.reference.noName', 'no name'),
    wording('runNotes.forge.reference.quoted', '"{{quoted}}"'),
  ],
};

/** Of rows not written, or written without a lookup, for the record it names. */
const HELD_SENTENCES: readonly Wording[] = [
  wording('runNotes.forge.notWritten', `Not written: ${MAY_NOT_BE_EMPTY}{{why:held}}.`),
  wording('runNotes.forge.notWrittenNames', `Not written: ${NAMES_A_RECORD}`),
  wording(
    'runNotes.forge.copiesNoUser',
    `Not written: ${MAY_NOT_BE_EMPTY}names a user: the run copies none.`,
  ),
  wording(
    'runNotes.forge.noSuchUser',
    `Not written: ${MAY_NOT_BE_EMPTY}names a user the target has nobody for.`,
  ),
  wording(
    'runNotes.forge.giveTheUser',
    'Give the target an active user of the same username: in VS Code, Retry failed then writes ' +
      'it.',
  ),
  wording(
    'runNotes.forge.mapTheUser',
    'Or map that user to one the target has, under Owners (Review → Controls, or --owner-map on ' +
      'the command line).',
  ),
  wording(
    'runNotes.forge.deleteThenRunAgain',
    'For a mapping, or from the command line, delete what the run created with --remove, then ' +
      'run it again.',
  ),
  wording(
    'runNotes.forge.keepTheOwners',
    'A run that keeps the owners (--owners same) finds it by username, when the target has an ' +
      'active user of the same one.',
  ),
  wording(
    'runNotes.forge.mappedInstead',
    'A user mapped (--owner-map) goes for the one it is given.',
  ),
  // Under a row held back, the record it waits for and what kept that one out.
  wording(
    'runNotes.forge.waitsFor.refusedEarlier',
    '{{parent}} {{recordId}}: refused or held back by an earlier part of this run',
  ),
  wording(
    'runNotes.forge.waitsFor.personContact',
    "{{parent}} {{recordId}}: a person account's contact goes in with its account, " +
      '{{why:personAccounts}}',
  ),
  wording('runNotes.forge.leftAside', `Left aside, not written: ${NAMES_A_RECORD}`),
  wording(
    'runNotes.forge.namedByHeld',
    'Not written: the only records that name it are {{child}} records held back for ' +
      '{{why:forWhat}}.',
  ),
  wording(
    'runNotes.forge.forNobody',
    'Not written: read for records that cannot be written without it, and none of them goes in: ' +
      'it would stand in the target for nothing. Their own lines say why.',
  ),
  wording(
    'runNotes.forge.forNobodyOf',
    'Not written: read for the {{apiNames}} records that cannot be written without it, and none ' +
      'of them goes in: it would stand in the target for nothing. Their own lines say why.',
  ),
  wording(
    'runNotes.forge.sellingModel',
    "Not written: a price sold under a selling model needs its product's option for that model, " +
      'and {{excluded}} is excluded from this run.',
  ),
  // The rows of a calendar no copy sends, and those that hang from one.
  wording(
    'runNotes.forge.eventCopy',
    "Not written: the platform makes a copy in an invitee's calendar itself, for each user " +
      'invited in the target.',
  ),
  wording(
    'runNotes.forge.eventCopyOfNobody',
    "Not written: no run sends a copy in an invitee's calendar, and this one invites no user in " +
      'the target: {{nobody:invites}}.',
  ),
  wording(
    'runNotes.forge.underEventCopy',
    `Not written: ${MAY_NOT_BE_EMPTY}the copy in an invitee's calendar it names is one no run ` +
      'writes.',
  ),
  wording(
    'runNotes.forge.seriesOfEvents',
    'Not written: Salesforce makes every occurrence of a series as it takes it, and the run ' +
      'writes those it read already, each as an event of its own.',
  ),
  wording(
    'runNotes.forge.seriesOfTasks',
    'Not written: Salesforce makes every occurrence of a series as it takes it, and the run ' +
      'writes those it read already, each as a task of its own.',
  ),
  wording(
    'runNotes.forge.underSeries',
    `Not written: ${MAY_NOT_BE_EMPTY}the series it names is not written, its occurrences are.`,
  ),
  wording(
    'runNotes.forge.platformRefuses',
    'Not written: the platform writes each {{noun:nouns}} itself, and refuses one a copy sends.',
  ),
  wording(
    'runNotes.forge.platformWritesFrom',
    'Not written: the platform writes each {{noun:nouns}} itself, from {{origin:origins}}.',
  ),
  wording(
    ['runNotes.forge.tiedToNobody', 'runNotes.forge.toTieIt'],
    'Not written: no match was found in the target for the contact, lead or user the ' +
      '{{noun:nouns}} is tied to. The platform writes it from {{origin:origins}}, tied to ' +
      'nobody. To have it tied, take the contact or the lead with the email. A user is matched ' +
      'by id, or, when the run keeps the owners (--owners same), by username with an active one.',
  ),
  wording(
    'runNotes.forge.noAddress',
    'Not written: the email in the target does not hold the address of the {{noun:nouns}}, and ' +
      'Salesforce takes no new one on an email already saved. The address (FromAddress, ' +
      'ToAddress, CcAddress or BccAddress of the email, RelationAddress of the relation) was ' +
      "left out of the run, the run's user may not read or write it, or the target held that " +
      'email before. Put that right, delete that email from the target, then run again.',
  ),
  wording(
    'runNotes.forge.teamOwnerUnread',
    'Not written: {{field}} names the owner of its opportunity, whose owner in the target could ' +
      'not be read.',
  ),
  wording(
    'runNotes.forge.teamUserUnknown',
    'Not written: {{field}} names a user the target has no counterpart of: a team member and a ' +
      "split go in for the opportunity's owner, which is the owner of its copy in the target, " +
      'for a user an owner mapping gives, or for a user of the same id the target holds active.',
  ),
  wording(
    'runNotes.forge.splitTypeUnknown',
    `${NAMES_A_SPLIT_TYPE}the split type {{name}}${NOT_ACTIVE}`,
  ),
  wording('runNotes.forge.splitTypeUnnamed', `${NAMES_A_SPLIT_TYPE}a split type${NOT_ACTIVE}`),
  wording(
    'runNotes.forge.notWrittenParentFailed',
    'Not written: its records cannot be written without {{parent}}, which failed in this run.',
  ),
  wording(
    'runNotes.forge.personContact',
    "Not written: a person account's contact goes in with its account, {{why:personAccounts}}.",
  ),
  wording(
    'runNotes.forge.personContactOnItsOwn',
    'Sent as contacts of their own: {{why:personAccounts}}, and wrote no contact with it.',
  ),
  wording(
    'runNotes.forge.standardPriceChanged',
    'Not written: the standard price of its product, which it may not go without, changed since ' +
      'the sample',
  ),
  // The relations of a contact and an account, which an account the contact lacks rules out.
  wording(
    'runNotes.forge.relation.outsideTheClone',
    `Not written: its contact goes in without its account, outside the clone, and ${NO_ACCOUNT}. ` +
      'Add its Account to the clone: {{names}}.',
  ),
  wording(
    'runNotes.forge.relation.accountNotWritten',
    'Not written: its contact goes in without its account, one this run read and did not write, ' +
      `and ${NO_ACCOUNT}: {{names}}.`,
  ),
  wording(
    'runNotes.forge.relation.contactLeftOut',
    'Not written: its contact is outside the clone and so is the account of that contact, and ' +
      `${NO_ACCOUNT}: the contact is not written for it. Add its Account to the clone: {{names}}.`,
  ),
  wording(
    'runNotes.forge.relation.contactLeftOutRead',
    'Not written: its contact is outside the clone and so is the account of that contact, which ' +
      `this run read and did not write, and ${NO_ACCOUNT}: the contact is not written for it. ` +
      '{{names}}.',
  ),
  wording(
    'runNotes.forge.relation.beforeItsAccount',
    'Not written: its contact goes in before its account, which this run gives it only once ' +
      `every object is written, after the relations, and ${NO_ACCOUNT}. A clone from records ` +
      'gives each contact its account before its relations: [delete|remove] what this run wrote, ' +
      'if it ran, then clone from their records the accounts of the relations and of their ' +
      'contacts, {{most}} at most a run: {{names}}.',
  ),
  wording(
    'runNotes.forge.relation.neverGiven',
    'Not written: its contact goes in without its account, and this run never gives it one: ' +
      `{{why:neverGiven}}, and ${NO_ACCOUNT}. {{way:givenBy}}: {{names}}.`,
  ),
  wording(
    'runNotes.forge.relation.heldWithoutOne',
    'Not written: its contact is one the target held already without an account, and ' +
      `${NO_ACCOUNT}. Give the target's contact an account first: {{names}}.`,
  ),
  // What a simulation says of a value the target would refuse as held twice.
  wording(
    'runNotes.forge.meetsOne.drawn',
    `the contact point the run drew in {{field}}${MEETS_ONE}`,
  ),
  wording(
    'runNotes.forge.meetsOne.itsOwn',
    `the value the run wrote in {{field}}, anonymized or cut,${MEETS_ONE}`,
  ),
  wording(
    'runNotes.forge.meetsOne.fiction',
    `the phone number kept for fiction in {{field}}, written as read,${MEETS_ONE}`,
  ),
  wording(
    'runNotes.forge.withoutUnheld',
    'Written without {{field}}: the target holds no record of these ids, outside the run.',
  ),
  wording(
    'runNotes.forge.withoutHeldBack',
    'Written without {{field}}: the record it names is one the run holds back or leaves aside, ' +
      'never written.',
  ),
  wording(
    'runNotes.forge.lookupEmpty',
    'Written with the lookup empty: the record it points at is not in the clone.',
  ),
  wording(
    'runNotes.forge.lookupEmpty',
    'Written with the lookup empty: the {{parent}} record it points at is not in the clone.',
  ),
  wording(
    'runNotes.forge.inactiveOwners',
    'Written with the user the run writes as for owner: the target holds these owners inactive ' +
      '({{names}}) and that user may not give a record an inactive owner (Update Records with ' +
      'Inactive Owners). Map them to an active user under Owners (Review → Controls, or ' +
      '--owner-map on the command line) to give the records to that user.',
  ),
  wording(
    'runNotes.forge.syncedQuote',
    'Left empty on {{count}} opportunit[y|ies]: filled in, the target syncs the quote at once ' +
      "and writes its lines over the opportunity's products the run copied. Start the sync in " +
      'the target to fill it in.',
  ),
  wording(
    'runNotes.forge.recordTypeDecision',
    'The decision was not applied: {{why:recordTypes}}.',
  ),
  wording(
    'runNotes.forge.picklistLeftOut',
    "The target's answer for record type {{type}} leaves out {{fields}}.",
  ),
  wording(
    'runNotes.forge.relationsUnchecked',
    'The target did not let {{count}} contact(s) it holds be read ({{why}}), and it refuses the ' +
      'relation of a contact without an account: those of such a contact fail as they are ' +
      'written.',
  ),
  wording(
    'runNotes.forge.relationsCountedAsNew',
    'The target did not let {{count}} account(s) be read ({{why}}): a relation it holds of one ' +
      'of them is counted among those to insert, and the run links to it.',
  ),
  wording(
    'runNotes.forge.heldRecordsUnread',
    'The run could not read which {{object}} records the target already holds ({{why}}), so it ' +
      'sent this one with a value only a new record takes. Run the clone again once the target ' +
      'answers that read.',
  ),
  wording(
    'runNotes.forge.heldRecordsUnreadNotGiven',
    'The run could not read which {{object}} records the target already holds ({{why}}), so it ' +
      'sent this one without the value a new record needs. Run the clone again once the target ' +
      'answers that read.',
  ),
];

/** Of an object skipped, and of what its read left out. */
const OBJECT_SENTENCES: readonly Wording[] = [
  wording('runNotes.forge.notCreatable', 'Object is not createable on target org'),
  wording('runNotes.forge.notInTheTarget', NOT_IN),
  wording(
    ['runNotes.forge.notInTheTarget', 'runNotes.forge.sourceHoldsAtLeast'],
    `${NOT_IN}; the source holds at least {{count}} of them under what the run read`,
  ),
  wording(
    ['runNotes.forge.notInTheTarget', 'runNotes.forge.sourceHolds'],
    `${NOT_IN}; the source holds {{count}} of them under what the run read`,
  ),
  wording(
    'runNotes.forge.skippedUnread',
    'Skipped before its records were read: how many there were is not known.',
  ),
  wording(
    'runNotes.forge.wholeReadBound',
    'Internal error: {{object}} holds more rows than a clone of the whole org reads ' +
      'whole{{limit?}}, which its gate should have refused before anything was written. The run ' +
      'stopped rather than write part of it: raise sandforge.forge.maxRecordsPerObject, or leave ' +
      'the object out.',
  ),
  wording(
    'runNotes.forge.peopleNotInThePlan',
    "The Name of {{object}} is replaced as a person's name, which the plan did not say: the " +
      'object has a first or last name, a birthdate or a personal email or phone, so its ' +
      'records are treated as people. A number typed there is replaced too.',
  ),
  wording(
    'runNotes.forge.leftOut.uncounted',
    'The {{object}} records under the records cloned that name, in {{fields}}, a record outside ' +
      `the clone ${NOT_COUNTED}such record was left out, as it cannot be written without it. A ` +
      'clone that starts from those {{parents}} records brings them.',
  ),
  wording(
    'runNotes.forge.leftOut.usersKept',
    'One that names a user comes when the clone keeps the same owners (--owners same).',
  ),
  wording(
    'runNotes.forge.leftOut.mayBeTheFilter',
    'The filter on {{object}} may be what keeps [that record|those records] out.',
  ),
  ...(
    [
      {
        atLeast: 'runNotes.forge.leftOut.atLeastByFilterUnder',
        counted: 'runNotes.forge.leftOut.byFilterUnder',
        uncounted: 'runNotes.forge.leftOut.uncountedByFilterUnder',
        among: UNDER_THE_CLONED,
      },
      {
        atLeast: 'runNotes.forge.leftOut.atLeastByFilter',
        counted: 'runNotes.forge.leftOut.byFilter',
        uncounted: 'runNotes.forge.leftOut.uncountedByFilter',
        among: '',
      },
    ] as const
  ).flatMap(({ atLeast, counted, uncounted, among }) => [
    wording(
      [atLeast, WITHOUT_THE_FILTER_KEY],
      `At least ${BY_FILTER_START}${among}${BY_FILTER_END}${WITHOUT_THE_FILTER}`,
    ),
    wording(
      [counted, WITHOUT_THE_FILTER_KEY],
      `${BY_FILTER_START}${among}${BY_FILTER_END}${WITHOUT_THE_FILTER}`,
    ),
    wording(
      [uncounted, WITHOUT_THE_FILTER_KEY],
      `The {{object}} records${among}${UNCOUNTED_BY_FILTER_END}${WITHOUT_THE_FILTER}`,
    ),
  ]),
  // What brings them is told with them: by itself, it would be taken for the object's name.
  // The longer first: the others would hold the end of these in a name said again.
  wording(
    ['runNotes.forge.pastTheGraph.pastDraftAlone', 'runNotes.forge.pastTheGraph.deeperUncapped'],
    `${PAST_THE_GRAPH_BUT_DRAFTS}${DEEPER_UNCAPPED}`,
  ),
  wording(
    ['runNotes.forge.pastTheGraph.pastDraftAlone', 'runNotes.forge.pastTheGraph.deeper'],
    `${PAST_THE_GRAPH_BUT_DRAFTS}${DEEPER}`,
  ),
  wording(
    ['runNotes.forge.pastTheGraph.atLeastNotUnder', 'runNotes.forge.pastTheGraph.startFromThem'],
    `At least ${NOT_UNDER}`,
  ),
  wording(
    ['runNotes.forge.pastTheGraph.notUnder', 'runNotes.forge.pastTheGraph.startFromThem'],
    NOT_UNDER,
  ),
  wording(
    ['runNotes.forge.pastTheGraph.uncountedNotUnder', 'runNotes.forge.pastTheGraph.startFromThem'],
    `The {{object}} records of the {{parents:cloned}} records cloned ${NOT_COUNTED}the clone did ` +
      'not read was left out, as it did not go down to {{_}} from each of them. A clone that ' +
      'starts from those {{_}} records brings them.',
  ),
  wording(
    ['runNotes.forge.pastTheGraph.atLeast', 'runNotes.forge.pastTheGraph.deeperUncapped'],
    `At least ${PAST_THE_GRAPH}${DEEPER_UNCAPPED}`,
  ),
  wording(
    ['runNotes.forge.pastTheGraph.left', 'runNotes.forge.pastTheGraph.deeperUncapped'],
    `${PAST_THE_GRAPH}${DEEPER_UNCAPPED}`,
  ),
  wording(
    ['runNotes.forge.pastTheGraph.uncounted', 'runNotes.forge.pastTheGraph.deeperUncapped'],
    `${NOT_COUNTED_PAST_THE_GRAPH}${DEEPER_UNCAPPED}`,
  ),
  wording(
    ['runNotes.forge.pastTheGraph.atLeast', 'runNotes.forge.pastTheGraph.deeper'],
    `At least ${PAST_THE_GRAPH}${DEEPER}`,
  ),
  wording(
    ['runNotes.forge.pastTheGraph.left', 'runNotes.forge.pastTheGraph.deeper'],
    `${PAST_THE_GRAPH}${DEEPER}`,
  ),
  wording(
    ['runNotes.forge.pastTheGraph.uncounted', 'runNotes.forge.pastTheGraph.deeper'],
    `${NOT_COUNTED_PAST_THE_GRAPH}${DEEPER}`,
  ),
  wording('runNotes.forge.leftOut.atLeastUnderAParent', `At least ${UNDER_A_PARENT}`),
  wording('runNotes.forge.leftOut.underAParent', UNDER_A_PARENT),
  wording(
    ['runNotes.forge.leftOut.uncountedUnderItself', 'runNotes.forge.leftOut.chooseThem'],
    `The {{object}} records that name one of those cloned in {{field}} ${NOT_COUNTED}there is ` +
      `was left out, as ${AS_AN_OBJECT_AT_ITSELF} A query that chooses them as well brings them, ` +
      'each under its parent.',
  ),
  wording(
    ['runNotes.forge.leftOut.uncountedUnderItself', 'runNotes.forge.leftOut.startFromThem'],
    `The {{object}} records that name one of those cloned in {{field}} ${NOT_COUNTED}there is ` +
      `was left out, as ${AS_AN_OBJECT_AT_ITSELF} A clone that starts from them brings them.`,
  ),
  wording(
    ['runNotes.forge.leftOut.atLeastUnderItself', 'runNotes.forge.leftOut.chooseThem'],
    `At least ${UNDER_ITSELF}${CHOOSE_THEM}`,
  ),
  wording(
    ['runNotes.forge.leftOut.atLeastUnderItself', 'runNotes.forge.leftOut.startFromThem'],
    `At least ${UNDER_ITSELF}${START_FROM_THEM}`,
  ),
  wording(
    ['runNotes.forge.leftOut.underItself', 'runNotes.forge.leftOut.chooseThem'],
    `${UNDER_ITSELF}${CHOOSE_THEM}`,
  ),
  wording(
    ['runNotes.forge.leftOut.underItself', 'runNotes.forge.leftOut.startFromThem'],
    `${UNDER_ITSELF}${START_FROM_THEM}`,
  ),
  wording(
    ['runNotes.forge.archived.wouldBeCopied', 'runNotes.forge.archived.leaveOut'],
    `${ARCHIVED}would be copied with the others. A filter on {{_}}, IsArchived = false, leaves ` +
      '[it|them] out.',
  ),
  wording(
    ['runNotes.forge.archived.copied', 'runNotes.forge.archived.leaveOut'],
    `${ARCHIVED}copied with the others. A filter on {{_}}, IsArchived = false, leaves [it|them] ` +
      'out.',
  ),
  // The records of a kind the target makes in its Setup, matched by name.
  wording(
    'runNotes.forge.reference.nameless',
    'This {{object}} has no name to find it by in the target org: the records that point at it ' +
      'are not linked to one.',
  ),
  wording(
    'runNotes.forge.reference.several',
    '{{number}} {{object}} of the target org are named "{{quoted}}", and nothing says which one ' +
      'this is: the records that point at it are not linked to one. In the target’s Setup, keep ' +
      'that name on the one they go to and rename the others, then run again.',
  ),
  wording(
    'runNotes.forge.reference.none',
    'No {{object}} of the target org is named "{{quoted}}": the records that point at it are not ' +
      'linked to one. Create a {{_}} of that name in the target’s Setup, or rename one of the ' +
      'target’s to it, then run again.',
  ),
  wording(
    'runNotes.forge.reference.noneEither',
    'No {{object}} of the target org is named {{quotes:quotes}} either.',
  ),
  wording(
    'runNotes.forge.reference.severalToo',
    'Several {{object}} of the target org are named {{quotes:quotes}} too.',
  ),
];

/** Of a record left a draft, or given its status short of its rows. */
const DRAFT_SENTENCES: readonly Wording[] = [
  wording(
    'runNotes.forge.draft.leftFor',
    'Left a draft: the platform gives {{object}} this status only with {{child}} records under ' +
      'it, and {{why:drafts}}.',
  ),
  wording(
    'runNotes.forge.draft.neverSent',
    'Left a draft: {{child}} records were never sent, and it takes none once it has ' +
      `this status. ${RETAKES_IT}writes them and gives it back.`,
  ),
  ...(
    [
      [
        'runNotes.forge.draft.unanswered',
        'A call that wrote its Status never had its answer, and the run stopped before giving it ' +
          'this one back: it may be a draft. ',
      ],
      [
        'runNotes.forge.draft.notGiven',
        'The run stopped before giving it this status back: it stays a draft. ',
      ],
    ] as const
  ).flatMap(([key, said]) => [
    wording(
      [key, 'runNotes.forge.draft.givesBackOnceIn'],
      `${said}${GIVES_IT_BACK}, once its {{child}} records are in.`,
    ),
    wording([key, 'runNotes.forge.draft.givesBack'], `${said}${GIVES_IT_BACK}.`),
  ]),
  wording(
    'runNotes.forge.draft.givesBackOnceTaken',
    'It stays a draft. Once the target takes it, a retry, or the run that takes this one up, ' +
      'gives it this status back; so does setting its Status to {{status}} in the target.',
  ),
  wording(
    'runNotes.forge.draft.mayHaveIt',
    `The answer never came: it has this status, or is still a draft. ${RETAKES_IT}looks at it in ` +
      'the target, and gives it this status if it is; so does setting its Status to {{status}} ' +
      'there.',
  ),
  wording(
    'runNotes.forge.draft.statusUntold',
    'The target did not say whether it has this status by now ({{why}}).',
  ),
  wording(
    'runNotes.forge.draft.sentNothing',
    'It was sent nothing: the run that takes this one up, or a retry, looks again, and gives it ' +
      'this status if it is still a draft; so does setting its Status to {{status}} in the ' +
      'target.',
  ),
  wording(
    'runNotes.forge.draft.untold',
    'Written as a draft by the run retried, and the target did not say whether it still is ' +
      '({{why}}): it was not given this status back. Retry once it answers.',
  ),
  wording(
    'runNotes.forge.draft.retryGivesBack',
    'Written by the run retried, which never gave them back the status they have in the source: ' +
      'a retry does.',
  ),
  wording(
    'runNotes.forge.draft.setBackByARetry',
    'Takes no {{child}} as it is: a retry sets it back to {{status}}, writes the {{_}} records ' +
      'the run retried could not, and gives it its status back. Should the target refuse it that ' +
      'status then, it stays a draft, and the run says so.',
  ),
  wording(
    'runNotes.forge.draft.setItBack',
    'It takes no {{child}} as it is: set it to {{status}} in the target, retry, then give it its ' +
      'status back.',
  ),
  wording(
    'runNotes.forge.draft.pastDraftUnread',
    'The target did not say whether [it is|they are] past Draft ({{why}}): a {{child}} under one ' +
      'that is will be refused. Retry once it answers.',
  ),
  wording(
    ['runNotes.forge.draft.short', 'runNotes.forge.draft.shortWaysOut'],
    'Given this status without {{number}} of the {{child}} records it has in the source, which ' +
      'did not go in: it is not whole. Settle why first. In VS Code, Retry failed then sets it ' +
      'back to a draft, writes {{_}} and gives it this status again. ' +
      `${FROM_THE_COMMAND_LINE} By hand, set it back to a draft first where the target takes ` +
      'no {{_}} on one past Draft.',
  ),
  // One a retry was to set back to a draft for the rows under it.
  wording(
    'runNotes.forge.draft.setByOthers',
    'Given another status since the run read it: left as it is.',
  ),
  wording(
    'runNotes.forge.draft.stillUntold',
    'The target did not say whether it still has this status ({{why}}): left as it is.',
  ),
  wording('runNotes.forge.draft.statusesUnread', 'its {{object}} statuses could not be read'),
  wording(
    'runNotes.forge.draft.shortToo',
    'Given their status without all of their {{child}} records too: what makes those named whole ' +
      'does the same for these.',
  ),
  // The articles, whose draft is another.
  wording(
    'runNotes.forge.article.sourceUntold',
    'The source did not say whether it is published ({{why}}): it stays a draft.',
  ),
  wording(
    'runNotes.forge.article.looksAgain',
    `${RETAKES_IT}looks again, and publishes it if the source does; so does publishing it there ` +
      'by hand.',
  ),
  wording(
    'runNotes.forge.article.targetUntold',
    'The target did not say whether it is still a draft ({{why}}): it was not published.',
  ),
  wording(
    'runNotes.forge.article.stopped',
    'The run stopped before it was published: it stays a draft.',
  ),
  wording(
    'runNotes.forge.article.stopped',
    'The run stopped before it published the articles the source holds published: it is a draft.',
  ),
  wording(
    'runNotes.forge.article.targetLost',
    'The target could no longer be written to before it was published: it stays a draft.',
  ),
  wording(
    'runNotes.forge.article.unanswered',
    `The answer never came: it is published, or still a draft. ${RETAKES_IT}looks at it in the ` +
      'target, and publishes it if it is one.',
  ),
  wording(
    'runNotes.forge.article.refused',
    'It stays a draft. Once the target lets it, the run that takes this one up, or a retry, ' +
      'publishes it; so does publishing it there by hand.',
  ),
  wording(
    'runNotes.forge.article.publishesIfTheSource',
    `${RETAKES_IT}publishes it if the source does; so does publishing it there by hand.`,
  ),
  wording(
    'runNotes.forge.article.publishes',
    `${RETAKES_IT}publishes it; so does publishing it there by hand.`,
  ),
];

/** Of a call cut short, a job the org never told of, and the lookups filled in last. */
const CALL_SENTENCES: readonly Wording[] = [
  wording(
    'runNotes.forge.call.twins',
    'Kept out of the Bulk API job as twins of other rows, to be written by REST once it ' +
      'answered: never sent, the target holds none of them.',
  ),
  wording(
    'runNotes.forge.call.noAnswer',
    'No result returned for record (API truncated batch: {{done}}/{{of}})',
  ),
  wording('runNotes.forge.call.notSentAfter', '{{count}} record[|s] after them not sent.'),
  wording(
    'runNotes.forge.call.requestLimit',
    'The target refused the call for its API request limit, which no retry gets past: the node ' +
      'stopped there.',
  ),
  wording(
    'runNotes.forge.call.neverReached',
    'Sent {{number}} times, the call never reached the target: it holds none of them.',
  ),
  wording(
    'runNotes.forge.call.jobPastTheMute',
    'Still being written by the org when the run gave back the mute of its automation, after ' +
      'waiting for it: the rows it wrote from then went in with the flows, triggers and rules ' +
      'the mute kept quiet. Look the job up in the target’s Bulk Data Load Jobs.',
  ),
  wording(
    'runNotes.forge.call.jobWithNoId',
    'Closed before the org gave its id, so it could not be waited for: the rows it wrote after ' +
      'the run gave back the mute of its automation went in with the flows, triggers and rules ' +
      'the mute kept quiet.',
  ),
  wording(
    'runNotes.forge.call.cancelled',
    'Forge execution was aborted by user request. No further batches will be processed.',
  ),
  wording(
    'runNotes.forge.call.cancelled',
    'Forge execution was aborted by user request. Remaining objects were not processed.',
  ),
  wording(
    'runNotes.forge.call.cancelled',
    'Forge execution was aborted while paused. No further batches will be processed.',
  ),
  wording('runNotes.forge.call.noReason', 'no reason given'),
  wording('runNotes.forge.call.noReason', 'The target gave no reason.'),
  wording(
    'runNotes.forge.lookup.notCloned',
    "Cycle FK '{{field}}' could not be resolved — referenced parent (source {{id}}) was not " +
      'cloned',
  ),
  // Before the one that names an object: "record" is none.
  wording(
    'runNotes.forge.lookup.recordNotWritten',
    "Lookup '{{field}}' left empty: the record it points at (source {{id}}) was not written by " +
      'this run.',
  ),
  wording(
    'runNotes.forge.lookup.notWritten',
    "Lookup '{{field}}' left empty: the {{apiName}} it points at (source {{id}}) was not " +
      'written by this run.',
  ),
  wording(
    ['runNotes.forge.lookup.insertOnly', 'runNotes.forge.lookup.primaryContact'],
    "Lookup '{{field}}' left empty: only an insert sets it, and the record it names (source " +
      "{{id}}) was written after this one. The platform fills it in from the opportunity's " +
      'primary contact role: add contact {{contact}} to the Contact Roles of this opportunity, ' +
      'as the primary one.',
  ),
  wording(
    'runNotes.forge.lookup.insertOnly',
    "Lookup '{{field}}' left empty: only an insert sets it, and the record it names (source " +
      '{{id}}) was written after this one',
  ),
  wording(
    'runNotes.forge.lookup.conflict',
    'Conflicting cycle FK update for {{field}}: {{id}} vs {{other}}',
  ),
  wording(
    'runNotes.forge.lookup.jobLost',
    'The target may hold any of these lookups: they are counted as left empty.',
  ),
  wording(
    'runNotes.forge.lookup.jobUnsaid',
    'The Bulk API job may have written this update without saying so.',
  ),
  wording(
    'runNotes.forge.lookup.cancelled',
    'The run was cancelled before they were filled in: they stay empty.',
  ),
  wording(
    'runNotes.forge.lookup.stopped',
    'The run stopped before they were filled in: they stay empty until it is taken up, which fills ' +
      'them in.',
  ),
  wording(
    'runNotes.forge.lookup.cancelledAsTheyWere',
    'The run was cancelled before they were set: they stay as they were.',
  ),
  wording(
    'runNotes.forge.lookup.stoppedAsTheyWere',
    'The run stopped before they were set: they stay as they were until it is taken up.',
  ),
  wording(
    'runNotes.forge.lookup.untold',
    'The target did not say which lookups the run retried left empty ({{why}}): none of these ' +
      'was filled in. Retry once it answers.',
  ),
  wording(
    'runNotes.forge.lookup.retryFillsIn',
    'Left empty by the run retried on records it wrote: a retry updates those records to fill ' +
      'them in.',
  ),
  wording(
    'runNotes.forge.lookup.nothingSays',
    'Empty in the target, or not read there, on records a run no longer in the history wrote, or ' +
      'that the target held before: nothing says which, and the retry fills in none. Set in the ' +
      'target those the clone was to fill in.',
  ),
  wording('runNotes.forge.lookup.isEmpty', '{{recordId}} {{apiName}} is empty'),
];

/** Of the files of the records. */
const FILE_SENTENCES: readonly Wording[] = [
  wording(
    'runNotes.forge.file.linksCut',
    'More links than the source reads at once: the files were copied onto the records of the run ' +
      'among those read, and may lack a link to the others.',
  ),
  wording(
    'runNotes.forge.file.documentUnreadAgain',
    'Copied as ContentVersion {{id}} by the run this one is built on, and its document still ' +
      'cannot be read back{{why?}}: the file is not copied again, nor linked to the records it ' +
      'lacks.',
  ),
  wording(
    'runNotes.forge.file.linksUnread',
    'Copied by the run this one is built on; its links could not be read ({{why}}): it is not ' +
      'linked to the records it lacks.',
  ),
  wording(
    'runNotes.forge.file.readShort',
    'Read {{done}} bytes of the {{of}} the source reports: the file was not written.',
  ),
  wording(
    'runNotes.forge.file.documentUnread',
    'Copied as ContentVersion {{id}}, but its document could not be read back: the run keeps the ' +
      'version, which a removal of the run [deletes|takes] with its document, and links it to ' +
      'no other record.',
  ),
  wording(
    'runNotes.forge.file.noRoom',
    'The files to copy take {{size}} and the target has {{left}} of file storage left. Lower the ' +
      'largest file copied, or leave the files out.',
  ),
  wording(
    'runNotes.forge.file.roomUnread',
    'The file storage the target has left could not be read ({{why}}), so the files could not be ' +
      'checked against it.',
  ),
];

/** Of the rows a run was still to write, and that the run going on from it did not read. */
const DUE_SENTENCES: readonly Wording[] = [
  wording(
    'runNotes.forge.due.noLongerRead',
    '{{count}} {{object}} [record|records] this run was still to write [is|are] in the source ' +
      'org, and no longer among those it reads: [it is|they are] not copied ({{text}}).',
  ),
  wording(
    'runNotes.forge.due.notNamed',
    'The run before this one left {{count}} more {{object}} [record|records] to write than the ' +
      'history names. Those the source org still holds are read again; any deleted there since ' +
      'is not told.',
  ),
];

/** Of the calls a limit of the target's automation refused, and what sending them smaller cost. */
const LIMIT_SENTENCES: readonly Wording[] = [
  wording(
    'runNotes.forge.limit.smaller',
    `${HIT}: sent {{size}} at a time, {{count}} [call|calls] more.`,
  ),
  wording(
    'runNotes.forge.limit.refusedAlone',
    `${HIT}, and {{number}} records sent on their own were refused too: not sent in smaller ` +
      'calls, {{count}} [call|calls] more.',
  ),
  wording('runNotes.forge.limit.more', `${HIT}: {{count}} [call|calls] more.`),
  wording('runNotes.forge.limit.hit', `${HIT}.`),
  wording(
    'runNotes.forge.limit.spent',
    `${NOT_SMALLER}the run had spent the {{max}} smaller calls it allows itself.`,
  ),
  wording(
    'runNotes.forge.limit.none',
    `${NOT_SMALLER}what the org has left today allowed the run none.`,
  ),
];

/** What became of the tasks of the emails a retry tied, which the platform deletes and writes again. */
const EMAIL_TASK_SENTENCES: readonly Wording[] = [
  wording(
    'runNotes.forge.emailTasks.given',
    '{{count}} written by the platform in place of one it deleted, and given what that one held.',
  ),
  wording(
    'runNotes.forge.emailTasks.madeAgain',
    '{{count}} made again as it was: the platform deleted it, and wrote none for its contact.',
  ),
  wording(
    'runNotes.forge.emailTasks.deleted',
    '{{count}} deleted: the run retried had written them already.',
  ),
];

/** Every sentence of a clone that stands whole. */
export const FORGE_SENTENCES: readonly Wording[] = [
  ...EMAIL_TASK_SENTENCES,
  ...HELD_SENTENCES,
  ...OBJECT_SENTENCES,
  ...DRAFT_SENTENCES,
  ...CALL_SENTENCES,
  ...LIMIT_SENTENCES,
  ...FILE_SENTENCES,
  ...DUE_SENTENCES,
];

/** What a clone says before the words of an org: asked last, as each takes in whatever follows it. */
export const FORGE_WORDS_BEFORE_THE_ORGS: readonly Wording[] = [
  wording(
    'runNotes.forge.emailTasks.lost',
    "{{count}} deleted by the platform and not made again, in the target's recycle bin ({{ids}}): " +
      '{{why}}',
  ),
  wording(
    'runNotes.forge.emailTasks.twice',
    '{{count}} stand beside those the run retried wrote, for you to delete ({{ids}}): {{why}}',
  ),
  wording(
    'runNotes.forge.emailTasks.unread',
    'Not all looked up: some may stand beside those the run retried wrote. {{why}}',
  ),
  wording('runNotes.forge.creatableUnread', 'isObjectCreatable check failed: {{why}}'),
  wording(
    'runNotes.forge.filesUnread',
    'Not read, so not copied — a run taken up reads them again: {{why}}',
  ),
  wording(
    'runNotes.forge.quoteLinesUnread',
    `${READ_AS_WRITTEN}a quote that syncs with its opportunity may hold a line twice. {{why}}`,
  ),
  wording(
    'runNotes.forge.contactRolesUnread',
    `${READ_AS_WRITTEN}an opportunity may hold the role of its contact twice. {{why}}`,
  ),
  wording('runNotes.forge.writtenAsRead', `${READ_AS_WRITTEN}{{why}}`),
  wording(
    'runNotes.forge.personContactsUnread',
    'Not looked up, so what points at them is left empty: {{why}}',
  ),
  // What a call of updates was refused, one of several set apart by a bar.
  wording('runNotes.forge.updatesFailed', '{{count}} not updated: {{why}}'),
  wording(
    'runNotes.forge.heldUnread',
    'The record the target holds under the same key could not be looked up: {{why}}',
  ),
  wording(
    'runNotes.forge.quoteLinesLeft',
    "Taken, and left as the platform copied them, without the fields of the source's lines: " +
      '{{why}}',
  ),
  wording(
    'runNotes.forge.contactRolesLeft',
    "Linked, and left as the platform wrote them, without the fields of the source's roles: " +
      '{{why}}',
  ),
  wording(
    'runNotes.forge.call.jobLost',
    'Bulk API job {{job}} was closed, and what it wrote could not be read back: {{why}}',
  ),
  wording('runNotes.forge.call.notWithout', 'Not written again without {{fields}}: {{why}}'),
  wording(
    'runNotes.forge.call.notInAnotherForm',
    'Not written again with {{fields}} in another form that reaches no one: {{why}}',
  ),
  wording(
    'runNotes.forge.call.sameKeyUnread',
    'The record the target holds under the same key was not looked up: {{why}}',
  ),
  wording('runNotes.forge.call.notSmaller', 'Not sent again in a smaller call: {{why}}'),
  wording('runNotes.forge.call.notAlone', 'Not sent again on its own: {{why}}'),
  wording('runNotes.forge.call.notAgain', 'Not sent again: {{why}}'),
  wording(
    ['runNotes.forge.file.sharingUnread', 'runNotes.forge.file.shareByHand'],
    'How it is shared on the record it was published on could not be read back, so it may differ ' +
      `from the source: {{why}}${BY_HAND}`,
  ),
  wording(
    ['runNotes.forge.file.seenByOthers', 'runNotes.forge.file.shareByHand'],
    `${SEEN_BY}${BY_HAND}`,
  ),
  wording(
    ['runNotes.forge.file.otherRights', 'runNotes.forge.file.shareByHand'],
    `${MAY_DO}${BY_HAND}`,
  ),
  wording('runNotes.forge.file.otherRights', MAY_DO),
];

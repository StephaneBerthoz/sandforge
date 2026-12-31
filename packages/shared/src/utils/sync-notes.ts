/**
 * The notes of a Sync's simulation and of its runs, told by what they say.
 *
 * The run's modules write them in English, for the command line and its
 * `--json` as much as for the panel, which drew them as they came in every
 * language. Each is recognized here by its own words, with the counts and the
 * names it holds, so that the panel says it in its own: what no entry
 * recognizes is shown as it was written.
 */

import {
  wording,
  wordsIn,
  type SyncNoteWords,
  type Wording,
  type WordingLists,
} from './wordings.js';
import { STANDARD_PRICES_UNREAD } from './standard-price-notes.js';
import { REASONS, RUN_NOTE_LISTS, RUN_SENTENCES } from './sync-run-notes.js';

const HELD_BACK = '{{count}} {{object}} record[|s] held back, not sent: ';
const CONTACTS_HELD_BACK = '{{count}} Contact record[|s] held back, not sent: ';
const ARE_PERSONS = '[it is the contact of a person account|they are contacts of person accounts]';
const NONE_SENT = ' None of its records were sent.';
const LINKED_TO_A_RELATION =
  '{{count}} record(s) would be linked to the relation the target holds of their contact with ' +
  'its account, not inserted';
const LEFT_WITHOUT = '{{count}} record(s) an earlier run of this configuration left without ';
const NO_ADDRESS =
  '{{count}} email relation[|s] not written: [its|their] email in the target does not hold ' +
  '[its|their] address, and Salesforce takes no new one on an email already saved — the ' +
  "address was left out of the run or of the dataset, the run's user may not read or write " +
  'it, or the target held [that email|those emails] before; put that right, delete [that ' +
  'email|those emails] from the target, then run again';
const KEEPS_ITS_VALUE = 'it keeps its own value of {{kept}}, which the source holds another of.';
const CURRENCIES = 'runResults.currencies';

/** The words of a lookup still owed, alone and with what the target answered. */
function owedWhy(reason: string, before: string, after: string): Wording[] {
  const key = `sync.written.owedWhy.${reason}`;
  return [
    wording(key, `${before}${after}`),
    wording([key, 'syncNotes.targetWords'], `${before} ({{refusal}})${after}`),
  ];
}

/** The amounts of rows written in another currency, at each kind of rate. */
function amountsConverted(key: string, rates: string): Wording[] {
  const converted = `${CURRENCIES}.${key}`;
  return [
    wording(
      [converted, `${CURRENCIES}.dated`],
      `amounts converted ${rates}, dated by {{field}} ({{fields}})`,
    ),
    wording(
      [converted, `${CURRENCIES}.datedUnconfirmed`],
      `amounts converted ${rates}, the static ones: dated rates by {{field}} could not be ` +
        'confirmed ({{fields}})',
    ),
    wording(converted, `amounts converted ${rates} ({{fields}})`),
  ];
}

/** The lists a note holds, each item said by a key of its own. */
const LISTS: WordingLists = {
  ...RUN_NOTE_LISTS,
  /** Which currency the rows went in, and by what. */
  currency: [
    wording(`${CURRENCIES}.decision`, 'written in {{to}}, as decided'),
    wording(
      `${CURRENCIES}.recordTypeDefault`,
      'written in {{to}}, the default of their record type, {{_}} not being active in the target',
    ),
    wording(
      `${CURRENCIES}.corporate`,
      "written in {{to}}, the target's corporate currency, {{_}} not being active there",
    ),
    wording(`${CURRENCIES}.parent`, 'written in {{to}}, the currency of the record they belong to'),
    wording(
      `${CURRENCIES}.lines`,
      'written in {{to}}, the currency of the records their lines belong to',
    ),
  ],
  amounts: [
    wording(
      `${CURRENCIES}.notConverted`,
      'amounts written as read: no rate converts {{from}} into {{to}}',
    ),
    wording(`${CURRENCIES}.noAmount`, 'no amount to convert'),
    ...amountsConverted('converted', "at the source's rates"),
    ...amountsConverted(
      'convertedAtTargetRate',
      "at the source's rate for {{from}} and the target's for {{to}}",
    ),
  ],
  /** What holds a value the target keeps unique. */
  holders: [
    wording('syncNotes.heldBySeveral', 'several records of the target hold already ({{number}})'),
    wording('syncNotes.heldByAnEarlier', 'a record sent before them holds ({{number}})'),
  ],
  /** Why a lookup of a record an earlier run wrote is still owed. */
  owedWhy: [
    wording(
      'sync.written.owedWhy.parentNotCopied',
      'the record it names has no copy in the target yet: a run that copies it sets it, or set ' +
        'it by hand and the next run leaves it as it is',
    ),
    ...owedWhy(
      'unread',
      'it could not be read in the target',
      ', so nothing was set; it stays owed until a run can read it',
    ),
    ...owedWhy(
      'limit',
      "the target's automation refused the update for one of its limits",
      "; lower the object's batch size, and the next run sets it a smaller call at a time",
    ),
    ...owedWhy(
      'notInTarget',
      'the target refused it',
      ': the copy of the record it names is no longer there; a run that copies that record again ' +
        'sets it, or set it by hand and the next run leaves it as it is',
    ),
    ...owedWhy('notSet', 'the target refused setting it', '; the next run tries again'),
    wording(
      'sync.written.owedWhy.notReached',
      'the run was stopped before setting it; the next run sets it',
    ),
  ],
  /** What writes an object whose write finds no record by a key. */
  writtenBy: [wording('syncNotes.byInsert', 'insert'), wording('syncNotes.byDelete', 'delete')],
  /** Why the deletions of an object are kept, and what lets them through. */
  kept: [
    wording('syncNotes.keptRefused', 'records of {{names}} were not all written'),
    wording(
      'syncNotes.keptCutAtMost',
      'the read of {{names}} stopped at the most a run reads of an object',
    ),
    wording('syncNotes.keptCut', 'the read of {{names}} stopped at the bound of the run'),
    wording('syncNotes.keptLeftOut', '{{names}} was left out of the run'),
    wording(
      'syncNotes.keptWithoutLookup',
      'records of {{names}} went without a lookup the target would not take or was not given',
    ),
  ],
  keptWays: [
    wording('syncNotes.keptWayRefused', 'fix what refused those records'),
    wording(
      'syncNotes.keptWayCut',
      'raise that bound (sandforge.sync.maxRecordsPerObject, --max-records-per-object on the ' +
        'command line; {{max}} at most) so that the run reads {{names}} whole',
    ),
    wording('syncNotes.keptWayLeftOut', 'settle what left {{names}} out, which its own line says'),
    wording(
      'syncNotes.keptWayWithoutLookup',
      'settle what the lines of {{names}} say of that lookup',
    ),
  ],
  /** What still hangs from the records kept, and what lets their deletion through. */
  hanging: [
    wording(
      ['syncNotes.hangingLeft', 'syncNotes.hangingLeftByFilter'],
      '{{count}} record(s) of {{object}} still hang from them there and would be deleted with ' +
        'them. The filter of {{_}} leaves them out, only the target holds them, someone moved ' +
        'them there, or the run does not write that lookup or leaves it to the target',
    ),
    wording(
      ['syncNotes.hangingLeft', 'syncNotes.hangingLeftByRun'],
      '{{count}} record(s) of {{object}} still hang from them there and would be deleted with ' +
        'them. Only the target holds them, someone moved them there, or the run does not write ' +
        'that lookup or leaves it to the target',
    ),
    wording(
      'syncNotes.hangingKept',
      '{{count}} record(s) of {{object}} the run keeps in the target still hang from them ' +
        'there and would be deleted with them',
    ),
    wording(
      'syncNotes.hangingUnread',
      'the target did not say which records of {{object}} hang from them there{{why?}}',
    ),
  ],
  hangingWays: [
    wording(
      ['syncNotes.hangingWayLeft', 'syncNotes.hangingWayWiden'],
      'move or delete those records of {{object}} there, or widen the filter of {{_}} so that ' +
        'the run reads them',
    ),
    wording('syncNotes.hangingWayLeft', 'move or delete those records of {{object}} there'),
    wording(
      'syncNotes.hangingWayKept',
      'settle what the lines of {{object}} say of those it keeps',
    ),
    wording(
      'syncNotes.hangingWayUnread',
      'give the user the run writes as access to {{object}} there',
    ),
  ],
};

/** Every note, sentence by sentence: those only a run writes last. */
const SENTENCES: readonly Wording[] = [
  // An object the target takes no record of.
  wording(
    'syncNotes.notInTarget',
    'Object is not in the target org, or the user the run writes as cannot see it: {{object}}.' +
      NONE_SENT,
  ),
  wording(
    'syncNotes.notCreateable',
    'Object is not createable on target org: the user the run writes as may not create ' +
      `{{object}} records there.${NONE_SENT}`,
  ),
  wording(
    'syncNotes.notUpdateable',
    'Object is not updateable on target org: the user the run writes as may not edit ' +
      `{{object}} records there.${NONE_SENT}`,
  ),
  wording(
    'syncNotes.notDescribed',
    'The target org did not describe {{object}}{{why?}}, so what it takes could not be told ' +
      'and none of its records were sent.',
  ),
  wording(
    'syncNotes.noFieldToSet',
    "The target org's describe of {{object}} names no field the user the run writes as may set " +
      'on a record it creates, so which of its fields hold an email address, a phone number or ' +
      'a personal value could not be told. Give that user the right to create the object there ' +
      `and Edit access to its fields, or leave it out of the run.${NONE_SENT}`,
  ),
  wording(
    'syncNotes.notAKey',
    'The upsert of {{object}} matches on {{field}}, which the target org does not match an ' +
      'upsert on: it takes an External ID field, the Id, or a field its describe marks ' +
      `idLookup; or, in a run that writes one way only, match on it as a field.${NONE_SENT}`,
  ),
  wording(
    'syncNotes.notAMatchKey',
    '{{object}} is matched on {{field}}, which the target org cannot find a record by as the ' +
      `run writes it. Match on another field, or on an External ID field.${NONE_SENT}`,
  ),
  wording(
    'syncNotes.matchKeyUnread',
    '{{object}} is matched on {{fields}}, and the target org could not be read for its key: ' +
      'none of its records were sent.',
  ),
  wording(
    ['syncNotes.matchKeyReadRefused', 'syncNotes.matchKeyIndexed'],
    '{{object}} is matched on {{fields}}, and the target org refused the read of its key ' +
      '({{why}}). {{field}} is an External ID field already: run it again once the org answers, ' +
      `or match it on another field.${NONE_SENT}`,
  ),
  wording(
    ['syncNotes.matchKeyReadRefused', 'syncNotes.matchKeyNotIndexed'],
    '{{object}} is matched on {{fields}}, and the target org refused the read of its key ' +
      `({{why}}). Match it on an External ID field, which the org indexes.${NONE_SENT}`,
  ),

  // Prices and currencies.
  wording(
    'sync.standardPricebookMatched',
    "The standard price book is matched to the target org's, never written.",
  ),
  wording(
    'syncNotes.pricesReplaced',
    "{{pairs}}: price(s) in a currency the target does not hold active replaced by the source's " +
      'own price in the currency written, for the same product and price book.',
  ),
  wording(
    'syncNotes.pricesConverted',
    '{{pairs}}: no price in the currency written in the source for the same product and price ' +
      "book, written in it at the amount converted at the source's rates.",
  ),
  wording(
    'syncNotes.linePricesReplaced',
    "{{pairs}}: price(s) replaced by the source's own price in the currency of the record their " +
      'lines belong to, for the same product and price book.',
  ),
  wording(
    'syncNotes.linePricesConverted',
    '{{pairs}}: no price in the currency of the record their lines belong to in the source for ' +
      'the same product and price book, written in it at its amount converted.',
  ),
  wording(
    'syncNotes.linePricesNone',
    '{{pairs}}: no price in the currency of the record their lines belong to in the source for ' +
      'the same product and price book, and the price goes in another currency for other lines: ' +
      'the target refuses the lines of a record in it.',
  ),
  wording(
    'syncNotes.pricesHeldWithTheirs',
    `${HELD_BACK}read in a currency the target org does not hold active, [it stands|they stand] ` +
      "for the source's own price[|s] of [its|their] product and price book in the currency " +
      'written, which this run did not write.',
  ),
  wording(
    'syncNotes.currency',
    '{{count}} row(s) in {{from}} {{currency:currency}}: {{amounts:amounts}}.',
  ),
  wording(
    'syncNotes.linesPricedApart',
    '{{count}} OpportunityLineItem record[|s]: [its price goes|their prices go] in {{from}} and ' +
      '[its opportunity|their opportunities] in {{to}}, and the target org refuses a line priced ' +
      'in another currency than its opportunity. Set {{field}} by no mapping, transformation or ' +
      'add-on of Opportunity or PricebookEntry: both then go in one currency.',
  ),

  // Records the platform writes itself, linked to its own or left to it.
  wording(
    'syncNotes.rolesLinked',
    '{{count}} record(s) would be linked to the contact role the platform writes with their ' +
      'opportunity, for its contact, not written.',
  ),
  wording(
    'syncNotes.tasksLinked',
    '{{count}} record(s) would be linked to the task the platform writes for their email, not ' +
      'written.',
  ),
  wording(
    'syncNotes.emailsTiedLate',
    '{{count}} email(s) an earlier run copied would be tied to their contacts: as it ties one, ' +
      'the platform deletes the task it names and writes one a contact. The run would give that ' +
      'one what the task deleted held, and delete the one of a contact who has theirs already.',
  ),
  wording(
    'syncNotes.relationsMade',
    '{{count}} record(s) would be linked to the relation the platform makes with their contact, ' +
      'for its account, not inserted.',
  ),
  wording(
    ['syncNotes.relationsMade', 'syncNotes.relationsGivenLacking'],
    '{{count}} record(s) would be linked to the relation the platform makes with their contact, ' +
      "for its account, not inserted: an update gives it the source's fields it lacks " +
      '({{fields}}).',
  ),
  wording(
    ['syncNotes.relationsHeld', 'syncNotes.relationsGivenOrKept'],
    `${LINKED_TO_A_RELATION}: an update gives it the fields it holds empty, and it keeps its ` +
      'own value of the others.',
  ),
  wording(
    ['syncNotes.relationsHeld', 'syncNotes.relationsGiven', 'syncNotes.relationsKept'],
    `${LINKED_TO_A_RELATION}: an update gives it the fields it holds empty ({{fields}}), and ` +
      KEEPS_ITS_VALUE,
  ),
  wording(
    ['syncNotes.relationsHeld', 'syncNotes.relationsGiven'],
    `${LINKED_TO_A_RELATION}: an update gives it the fields it holds empty ({{fields}}).`,
  ),
  wording(
    ['syncNotes.relationsHeld', 'syncNotes.relationsKept'],
    `${LINKED_TO_A_RELATION}: ${KEEPS_ITS_VALUE}`,
  ),
  wording('syncNotes.relationsHeld', `${LINKED_TO_A_RELATION}.`),
  wording(
    'syncNotes.relationsUnread',
    'The relations the target holds of the contacts this run does not write could not be read: ' +
      "one of the source's with a contact's own account would be refused as a second one. {{why}}",
  ),
  wording(
    'syncNotes.personContacts',
    '{{count}} record(s) written by the platform with their person account, not sent: each ' +
      'would be linked to the contact the target holds with it.',
  ),
  wording(
    'syncNotes.personAccountsGiven',
    '{{count}} of the accounts would be given what [its|their] contact holds and [its|their] ' +
      'own write does not carry ({{fields}}).',
  ),
  wording(
    'sync.written.personContactsKept',
    '{{count}} of the accounts [was|were] in the target before: an insert writes over no ' +
      'record, and [it keeps its|they keep their] fields as they are.',
  ),
  wording(
    'sync.written.personContactsLeft',
    '{{count}} record(s) left as they are: contacts of person accounts, which the platform ' +
      'deletes with their account and never by themselves.',
  ),
  wording(
    'syncNotes.trackedChanges',
    '{{count}} tracked change[|s] left out: the platform writes them itself',
  ),
  wording(
    'syncNotes.taskRelations',
    "{{count}} what relation[|s] left out: the platform writes them itself, from the task's WhatId",
  ),
  wording(
    'syncNotes.eventRelations',
    "{{count}} what relation[|s] left out: the platform writes them itself, from the event's WhatId",
  ),
  wording(
    'syncNotes.emailRelations',
    '{{count}} email relation[|s] left out: the platform writes them itself, from the ' +
      "email's addresses",
  ),
  wording(
    'syncNotes.emailRelationsLinked',
    '{{count}} email relation[|s] the target ties already, linked to it and not sent',
  ),
  wording(
    'syncNotes.emailRelationsUnread',
    'The relations the target holds of these emails were not looked up, so each goes as read, ' +
      'and the target may refuse one of an address its email does not hold: {{why}}',
  ),
  wording(
    'syncNotes.feedPostsLinked',
    '{{count}} post[|s] of a feed written by the platform with the record or the email they ' +
      'tell of: linked to its own and not sent',
  ),
  wording(
    'syncNotes.feedPostsMaybe',
    'Up to {{count}} post[|s] of a feed the platform may write with the record or the email ' +
      'they tell of, where the target follows it: the run then links each to its own and does ' +
      'not send it',
  ),
  wording(
    'syncNotes.feedPostsUnread',
    'The posts Salesforce wrote in the target for the records created and the emails were not ' +
      'looked up, so {{count}} went as read and may stand beside them: {{why}}',
  ),
  wording(
    'syncNotes.feedPostsUntied',
    '{{count}} went as read, with the comments left on them, and may stand beside the posts ' +
      'Salesforce wrote: which email, comment, activity or article each tells of could not be told',
  ),
  wording(
    'syncNotes.emailRelationsNoMatch',
    '{{count}} email relation[|s] tied to nobody: no match was found in the target for the ' +
      "contact, lead or user named, and the platform writes [it|them], from the email's addresses",
  ),
  wording(
    'syncNotes.emailRelationsNoAddressDelta',
    `${NO_ADDRESS} in full, as a delta run reads only what changed: "Run full next time" ` +
      'beside the configuration, or its mode set to full',
  ),
  wording('syncNotes.emailRelationsNoAddress', NO_ADDRESS),
  wording(
    'syncNotes.underTrackedChanges',
    '{{count}} left out: {{field}} names a tracked change, which the platform writes itself',
  ),
  wording(
    'syncNotes.underSeries',
    '{{count}} left out: {{field}} names a series, which is not written, its occurrences are',
  ),
  wording(
    'syncNotes.underEventCopies',
    "{{count}} left out: {{field}} names a copy in an invitee's calendar, which no run writes",
  ),
  wording(
    'syncNotes.eventCopies',
    "{{count}} [copy in an invitee's calendar|copies in invitees' calendars] left out: the " +
      'platform makes one for each user invited in the target',
  ),
  wording(
    'syncNotes.eventCopiesOfNobody',
    "{{count}} [copy in an invitee's calendar|copies in invitees' calendars] left out, and the " +
      'run invites no user in the target: it does not take EventRelation. To invite them, add ' +
      'EventRelation to its objects',
  ),
  wording(
    'syncNotes.seriesOfEvents',
    '{{count}} series left out: the platform would make [its|their] occurrences a second time, ' +
      'and each one read is written as an event of its own',
  ),
  wording(
    'syncNotes.seriesOfTasks',
    '{{count}} series left out: the platform would make [its|their] occurrences a second time, ' +
      'and each one read is written as a task of its own',
  ),

  // Records the target refuses by the key the write matches on.
  wording(
    'syncNotes.emptyUpsertKey',
    '{{count}} record(s) carry no value in {{field}}: an upsert matches on it, and the target ' +
      'refuses a record without one.',
  ),
  wording(
    'syncNotes.noIdToUpdate',
    '{{count}} record(s) carry no Id: an update finds its record by Id, and the target refuses ' +
      'one without it.',
  ),
  wording(
    'syncNotes.noIdToDelete',
    '{{count}} record(s) carry no Id: a delete sends ids alone, so the run leaves them out.',
  ),
  wording(
    'syncNotes.idNotHeld',
    '{{count}} record(s) carry an Id the target does not hold: [an upsert on the Id finds no ' +
      'record there and creates none|an update finds no record there|a delete finds no record ' +
      "there], and the target refuses it. Two orgs share a record's Id only when it was copied " +
      'with the org.',
  ),
  wording(
    'syncNotes.upsertKeyAmbiguous',
    '{{count}} record(s) match more than one record of the target on {{field}}: an upsert finds ' +
      'no single record to update, and the target refuses it.',
  ),
  wording(
    'syncNotes.repeatedInCall',
    '{{count}} record(s) carry the {{field}} of another record of the same call: an upsert ' +
      'finds its record by its key, and the target refuses every record of a call whose key ' +
      'another carries (DUPLICATE_VALUE: Duplicate external id specified).',
  ),
  wording(
    'syncNotes.repeatedInEarlierCall',
    '{{count}} record(s) carry the {{field}} of a record sent in an earlier call: the upsert ' +
      'finds the record that one created and updates it with theirs.',
  ),
  wording(
    'syncNotes.repeatedInBatch',
    '{{count}} record(s) carry the {{field}} of a record in another batch of the Bulk API job: ' +
      'the platform may write the batches at once, so whether each updates the record the other ' +
      'created or creates one of its own cannot be told before the run.',
  ),
  wording(
    'syncNotes.matchKeyAmbiguous',
    '{{count}} record(s) match more than one {{object}} record of the target on their key ' +
      '({{fields}}): MATCH_KEY_AMBIGUOUS, the run writes over none of them.',
  ),
  wording(
    'syncNotes.matchKeyRepeated',
    '{{count}} record(s) hold a key ({{fields}}) another record of the run holds too: ' +
      'MATCH_KEY_REPEATED, the run writes none of them.',
  ),
  wording(
    'syncNotes.matchKeyEmpty',
    '{{count}} record(s) hold an empty field of their key ({{fields}}) as the run writes them: ' +
      'MATCH_KEY_EMPTY, no record of the target can be found by it.',
  ),
  wording(
    ['syncNotes.matchKeyEmptyPerson', 'errors.matchKeyEmpty.person.action'],
    '{{count}} record(s) are person accounts, whose Name Salesforce computes, and hold none in ' +
      'their key ({{fields}}): MATCH_KEY_EMPTY, no record of the target can be found by it. ' +
      'Match Account on an External ID field, which both kinds of account can hold, or give the ' +
      'person accounts a configuration of their own, filtered by IsPersonAccount = true and ' +
      'matched on PersonEmail, or on LastName and FirstName.',
  ),
  wording(
    ['syncNotes.matchKeyEmptyBusiness', 'errors.matchKeyEmpty.business.action'],
    '{{count}} record(s) are business accounts, and their key ({{fields}}) has a field only a ' +
      'person account holds: MATCH_KEY_EMPTY, no record of the target can be found by it. ' +
      'Match Account on an External ID field, which both kinds of account can hold, or give the ' +
      'business accounts a configuration of their own, filtered by IsPersonAccount = false and ' +
      'matched on Name.',
  ),
  wording(
    'syncNotes.matchKeyNotFound',
    '{{count}} record(s) hold a key ({{fields}}) no {{object}} record of the target holds: ' +
      'MATCH_KEY_NOT_FOUND, an update creates none.',
  ),
  wording(
    'syncNotes.matchKeyParentNotFound',
    '{{count}} record(s) hold a key ({{fields}}) whose {{field}} names a record the target does ' +
      'not hold: MATCH_KEY_PARENT_NOT_FOUND, the run writes none of them, which each later run ' +
      'would create again. Copy the record {{_}} names in the same run, or take {{_}} out of the ' +
      'key.',
  ),
  wording(
    'syncNotes.matchKeyOwnParentNotFound',
    '{{count}} record(s) hold a key ({{fields}}) whose {{field}} names a record the target does ' +
      'not hold: MATCH_KEY_PARENT_NOT_FOUND, the run writes none of them, which each later run ' +
      'would create again. Take {{_}} out of the key, or match {{object}} on an External ID field.',
  ),
  wording(
    'syncNotes.matchKeyParentNotAsked',
    '{{count}} record(s) hold a key ({{fields}}) whose {{field}} names a record the target could ' +
      'not be asked about ({{why}}): sent as they are, they may be refused for it. Simulate again ' +
      'once the target answers that read, or take {{_}} out of the key.',
  ),

  // Records the run holds back.
  wording(
    'syncNotes.heldEmptyKey',
    `MATCH_KEY_EMPTY: ${HELD_BACK}[it carries|they carry] no value in {{field}}, which the ` +
      'upsert matches on. Fill {{_}} in the source, or match {{_}} on other fields.',
  ),
  wording(
    'syncNotes.heldParentRefused',
    `PARENT_REFUSED: ${HELD_BACK}the {{parent}} record their {{field}} names was refused in ` +
      'this run, and written without it they would stand without their {{_}}.',
  ),
  wording(
    ['syncNotes.heldRecordTypeMissing', 'syncNotes.recordTypeNamesake'],
    `RECORD_TYPE_UNMAPPED: ${HELD_BACK}their record type {{type}} has no active {{_}} record ` +
      "type of that API name in the target org. The target org's {{others}} carries its " +
      'DeveloperName under another namespace, and a record type is mapped to one of the same ' +
      'namespace only. Create or activate record type {{_}} on {{_}} in the target org.',
  ),
  wording(
    'syncNotes.heldRecordTypeMissing',
    `RECORD_TYPE_UNMAPPED: ${HELD_BACK}their record type {{type}} has no active {{_}} record ` +
      'type of that API name in the target org. Create or activate record type {{_}} on {{_}} ' +
      'in the target org.',
  ),
  wording(
    'syncNotes.heldRecordTypeInactiveInSource',
    `RECORD_TYPE_UNMAPPED: ${HELD_BACK}their record type is inactive in the source org, and has ` +
      'no counterpart in the target org.',
  ),
  wording(
    'syncNotes.heldRecordTypeInactive',
    'RECORD_TYPE_UNAVAILABLE: {{count}} {{object}} record[|s] use[|s] record type {{type}}, ' +
      'which is inactive in the target org. Activate record type {{_}} on {{_}} in the target ' +
      'org, or map it to an active one the running user has. Held back, not sent.',
  ),
  wording(
    'syncNotes.heldRecordTypeClosed',
    'RECORD_TYPE_UNAVAILABLE: {{count}} {{object}} record[|s] use[|s] record type {{type}}, ' +
      'which the running user cannot use in the target org. Give the running user access to ' +
      'record type {{_}} on {{_}}, or map it to one they have. Held back, not sent.',
  ),
  wording(
    'syncNotes.heldPersonAccountMissing',
    `PERSON_ACCOUNT_NOT_WRITTEN: ${CONTACTS_HELD_BACK}${ARE_PERSONS}, which the platform writes ` +
      'with [its|their] account, and the target holds no such account. Add Account to the ' +
      'objects of the Sync, with a filter that reads those accounts: the contacts come with them.',
  ),
  wording(
    'syncNotes.heldPersonAccountRefused',
    `PERSON_ACCOUNT_NOT_WRITTEN: ${CONTACTS_HELD_BACK}${ARE_PERSONS} this run could not write. ` +
      'The lines of Account say why: put that right and run the Sync again, the contacts come ' +
      'with their accounts.',
  ),
  wording(
    'syncNotes.heldPersonContactUnread',
    `PERSON_CONTACT_NOT_LOOKED_UP: ${CONTACTS_HELD_BACK}${ARE_PERSONS}, and which contact the ` +
      'target holds with [its|each] account could not be read ({{why}}). Run the Sync again.',
  ),
  wording(
    'syncNotes.heldNamesPersonRefused',
    `PARENT_REFUSED: ${HELD_BACK}[its|their] {{field}} names the contact of a person account ` +
      'this run could not write. The lines of Account say why: put that right and run the Sync ' +
      'again.',
  ),
  wording(
    'syncNotes.heldNamesPersonUnread',
    `PERSON_CONTACT_NOT_LOOKED_UP: ${HELD_BACK}[its|their] {{field}} may name the contact of a ` +
      'person account, and which one the target holds could not be read ({{why}}). Run the Sync ' +
      'again.',
  ),

  // Records the target refuses, or takes without a field.
  wording(
    'syncNotes.requiredEmpty',
    '{{count}} record(s) leave {{field}} empty, which the target requires: it refuses them ' +
      '(REQUIRED_FIELD_MISSING).',
  ),
  wording(
    'syncNotes.notListed',
    "{{count}} record(s) hold a {{field}} the target's list does not hold: the run writes them " +
      'without it.',
  ),
  wording(
    'syncNotes.notListedFirst',
    "{{count}} record(s) hold a {{field}} the target's list does not hold: the run writes " +
      '"{{value}}" there, the first value of its list, as the target requires one.',
  ),
  wording(
    'syncNotes.notListedFirstOfType',
    "{{count}} record(s) hold a {{field}} the target's list does not hold: the run writes " +
      '"{{value}}" there, the first value [its|their] record type takes, as the target requires ' +
      'one.',
  ),
  wording(
    'syncNotes.notListedRefused',
    "{{count}} record(s) hold a {{field}} the target's list does not hold, and the target takes " +
      'no other value there: it refuses them (REQUIRED_FIELD_MISSING). Add the value to the list ' +
      'in the target, and to the record type if the object has any.',
  ),
  wording(
    'syncNotes.textTooLong',
    "{{count}} record(s) hold a {{field}} longer than the {{limit}} characters the target's " +
      'field takes (the longest, {{longest}}): it refuses them (STRING_TOO_LONG).',
  ),
  wording(
    'syncNotes.numberTooLarge',
    "{{count}} record(s) hold a {{field}} larger than the target's field takes: it refuses them " +
      '(NUMBER_OUTSIDE_VALID_RANGE).',
  ),
  wording(
    'syncNotes.withoutLookups',
    '{{count}} record(s) would be written without {{fields}}: a lookup held an id from the ' +
      'source org that the target does not have, and the run writes the record without it.',
  ),
  wording(
    'syncNotes.refusedWithoutLookups',
    '{{count}} record(s) would be refused: a lookup held an id from the source org that the ' +
      'target does not have, and sent without it, the record lacks {{fields}}, which the target ' +
      'requires (REQUIRED_FIELD_MISSING).',
  ),
  wording(
    'syncNotes.linkedToExisting',
    'LINKED_TO_EXISTING: {{count}} record(s) hold a {{field}} the target keeps unique, which a ' +
      'record of the target holds already: it refuses them as duplicates (DUPLICATE_VALUE) and ' +
      'names that record, which the run links them to — what it writes under them points at ' +
      'that record.',
  ),
  wording(
    'syncNotes.pricesLinked',
    'LINKED_TO_EXISTING: {{count}} price(s) of a product the target already prices in that price ' +
      'book: it refuses a second one (DUPLICATE_VALUE), and the run links each to the price the ' +
      'target holds, which keeps its amount.',
  ),
  wording(
    'syncNotes.pricesUnread',
    'The prices the target holds already could not be read, so one of them is counted here among ' +
      'the records to create, where the run links it. {{why}}',
  ),
  STANDARD_PRICES_UNREAD,
  wording(
    'syncNotes.linkedToEarlierCopy',
    'Of the {{number}} record(s) the run links, {{count}} would be linked to a copy the run of ' +
      '{{time}} made: removing that run deletes it.',
  ),
  wording(
    'syncNotes.onAFictionalNumber',
    '{{count}} of them on a phone number of the range kept for fiction, which two people may ' +
      'share: the run links such a record only when the one named carries its name, and refuses ' +
      'it otherwise.',
  ),
  wording(
    'syncNotes.uniqueValueOfTheRun',
    '{{count}} record(s) hold a {{field}} the target keeps unique, not written as the source ' +
      'holds it, which a record of the target holds already: it refuses them (DUPLICATE_VALUE), ' +
      'and the run links them to none, as that record may be another one.',
  ),
  wording(
    'syncNotes.uniqueValueHeld',
    '{{count}} record(s) hold a {{field}} the target keeps unique, which {{holders:holders}}: ' +
      'it refuses them (DUPLICATE_VALUE).',
  ),
  wording(
    'syncNotes.rulesOnChange',
    '{{count}} active validation rule(s) of the target left out of what may refuse these ' +
      'inserts: their formula holds only on a change of a record (ISCHANGED, PRIORVALUE, ' +
      'NOT(ISNEW())), which an insert never is — {{names}}',
  ),

  // The deletions of the source a delta run carries.
  wording(
    'syncNotes.deletionsStillInSource',
    '{{count}} record(s) deleted in the source share their {{field}} with a record the source ' +
      'still holds: their target record was kept.',
  ),
  wording(
    'syncNotes.deletionsAmbiguous',
    '{{count}} record(s) deleted in the source match more than one target record on {{field}}: ' +
      'none of those target records was deleted.',
  ),
  wording(
    'syncNotes.deletionsWithoutKey',
    '{{count}} record(s) deleted in the source carry no {{field}}: no target record is tied to ' +
      'them.',
  ),
  wording(
    'syncNotes.deletionsUnrelated',
    '{{count}} record(s) deleted in the source are related to none of the records this run ' +
      'reads, and no earlier run of this configuration copied them: what the target holds under ' +
      'their {{field}} was kept.',
  ),
  wording(
    'syncNotes.deletionsCut',
    "The source's deleted records were read up to a bound: the rest are read by the next run, " +
      'from the same watermark.',
  ),
  wording(
    'syncNotes.deletionsOfPersonContacts',
    '{{count}} contact(s) deleted in the source not deleted here: contacts of person accounts, ' +
      'which the platform deletes with their account. A Sync that carries the deletions of ' +
      'Account deletes both.',
  ),
  wording(
    'syncNotes.deletionsMatchedOnFields',
    '{{object}} is matched on fields, and deletions are not carried for an object matched on ' +
      'fields: a deleted source record is not read again to find its key.',
  ),
  wording(
    'syncNotes.deletionsWithoutAKey',
    '{{object}} is written by {{by:writtenBy}}, which finds no record by a key: a deleted source ' +
      'record cannot be tied to a target record.',
  ),
  wording(
    'syncNotes.deletionsKeyByAddOn',
    '{{object}}: an add-on writes {{field}}, the key the upsert matches on, so it ties no ' +
      'deleted source record to one target record.',
  ),
  wording(
    'syncNotes.deletionsKeyNotCarried',
    '{{object}}: no source field is carried onto {{field}}, the key the upsert matches on, so ' +
      'no deleted source record can be tied to a target record.',
  ),
  wording(
    'syncNotes.deletionsUnread',
    "The source's deletions could not be read, so none was carried; the next run looks for them " +
      'again: {{why}}',
  ),
  wording(
    'syncNotes.deletionsFailed',
    'The deletion of what the source deleted of {{object}} failed, some of it maybe done: ' +
      '{{why}}. The next run looks for what is left.',
  ),
  wording(
    'syncNotes.deletionsNoRecycleBin',
    "Deletions need the source's recycle bin, and none was given.",
  ),
  wording(
    'syncNotes.deletionsHanging',
    '{{count}} record(s) of {{object}} the source deleted are kept in the target: ' +
      '{{found:hanging}}. {{ways:hangingWays}}; or delete those records of {{_}} there by hand, ' +
      'with what hangs from them: each run looks for them again until then.',
  ),
  wording(
    'syncNotes.deletionsKept',
    '{{count}} record(s) of {{object}} the source deleted are kept in the target: ' +
      '{{found:kept}}, and one that still hangs from them there would be deleted with them.',
  ),
  wording(
    ['syncNotes.deletionsKeptWays', 'syncNotes.deletionsKeptAgain'],
    '{{ways:keptWays}}. Then run again: the deletions are looked for again.',
  ),
  wording(
    ['syncNotes.deletionsKeptWays', 'syncNotes.deletionsKeptAtMost'],
    '{{ways:keptWays}}. They stay there until a run can read {{names}} whole. Delete them there ' +
      'by hand once nothing the source still holds hangs from them.',
  ),
  wording(
    'syncNotes.deletionsKeptAtMost',
    'They stay there until a run can read {{names}} whole. Delete them there by hand once ' +
      'nothing the source still holds hangs from them.',
  ),

  // Lookups earlier runs left owed.
  wording('syncNotes.owedSet', `${LEFT_WITHOUT}{{fields}}: a run would set it.`),
  wording(
    'syncNotes.owedHeld',
    `${LEFT_WITHOUT}{{fields}} hold a value by now: a run leaves it as it is.`,
  ),
  wording(
    'syncNotes.owedGone',
    `${LEFT_WITHOUT}{{fields}} are no longer in the target, or hidden from the user the run ` +
      'writes as: a run owes it no longer.',
  ),
  wording('syncNotes.owedKept', `${LEFT_WITHOUT}{{fields}} would still lack it: {{why:owedWhy}}.`),

  // Files.
  wording(
    'syncNotes.filesUntied',
    '{{count}} record(s) whose files changed since the last run, and nothing else of them, ' +
      'could not be tied to their copy in the target{{why?}}: their new files are copied when ' +
      'the record changes, or on a full read.',
  ),
  wording('syncNotes.filesTooLarge', '{{count}} file(s) larger than {{size}} MB were not copied.'),
  wording(
    'syncNotes.filesGone',
    '{{count}} file(s) an earlier run copied are no longer in the target, deleted there or ' +
      '[by|gone with] a sandbox refresh: they count as not copied yet.',
  ),
  wording(
    'syncNotes.filesUnhung',
    '{{count}} of them hang on records this run does not read: a run that reads their object ' +
      'whole copies them again ([Run full next time, on the Saved tab|"Run full next time" ' +
      'beside the configuration, or its mode set to full]).',
  ),
  wording(
    'syncNotes.filesPastRun',
    '{{count}} file(s) past the {{size}} MB a run copies were not copied: the next run copies ' +
      'them.',
  ),
  wording(
    'syncNotes.attachmentsLeft',
    '{{count}} legacy attachment(s) the source changed since they were copied were left as ' +
      'copied: replacing one deletes its earlier copy, and this run may not delete in the target.',
  ),
  wording(
    'syncNotes.filesMapFull',
    '{{count}} file(s) were not copied: this configuration keeps the record of {{max}} copied ' +
      'files at most, which it holds already. [Deleting what an earlier run of it created|' +
      'Removing an earlier run of it] frees the entries of the files that run copied: ' +
      '[Delete|Remove] what this run created on its History entry, or --remove on the command ' +
      'line.',
  ),
  wording(
    'syncNotes.mayNotComeBack',
    'Up to {{count}} record(s) of {{object}} would be deleted before a record they hang from or ' +
      'name, which the run would delete too: Salesforce restores none of those from the recycle ' +
      'bin, so the removal of the run could not bring them back. Export them first to keep them.',
  ),
  wording(
    'syncNotes.mayNotComeBackAlone',
    'Up to {{count}} record(s) of {{object}} would be gone for good: Salesforce restores a ' +
      'record of this object only along with the one it hangs from, when it was deleted with ' +
      'it. The removal of the run could not bring them back. Export them first to keep them.',
  ),
  wording(
    'syncNotes.relationsMadeAgain',
    'Up to {{count}} relation(s) of contacts to other accounts would be gone for good: ' +
      'Salesforce restores none of them from the recycle bin. The removal of the run would make ' +
      'each again, with its role and its dates, under a new Id.',
  ),
  wording(
    'syncNotes.wouldGoAlong',
    'With the {{count}} record(s) of {{object}} to delete, the target would also delete what ' +
      'hangs from them there, whoever made it: {{along}}.',
  ),
  wording(
    'syncNotes.goneAlongUnread',
    'What hangs in the target from the records of {{object}} this run deletes could not all be ' +
      'read ({{why}}): more may go with them than is said.',
  ),
  ...RUN_SENTENCES,
  ...REASONS,
];

/**
 * What a note of a Sync's simulation or run says, sentence by sentence, for a panel
 * to say it in its own language.
 *
 * @param note - The note as the run wrote it.
 * @returns Its sentences in order, or nothing for a note no wording recognizes.
 */
export function syncNoteWords(note: string): SyncNoteWords[] | undefined {
  return wordsIn(note, SENTENCES, LISTS);
}

/** The keys the panel must hold words under: what every note may be said by. */
export function syncNoteKeys(): string[] {
  const every = [...SENTENCES, ...Object.values(LISTS).flat()];
  return [...new Set(every.flatMap(({ keys }) => keys))].sort();
}

/** Every wording of a Sync's notes, and of what they hold: read against what the run writes. */
export function syncNoteWordings(): readonly string[] {
  return [...SENTENCES, ...Object.values(LISTS).flat()].map(({ said }) => said);
}

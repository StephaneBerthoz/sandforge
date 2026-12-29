/**
 * What the results of a run say beside their refusals: why a seed's template
 * was refused before the first record, whose contact a copy did not send, what
 * a stop came before, what an update of relations or a purge left undone. Told
 * by its words, as the sentences every run writes are (`run-notes.ts`), which
 * reads these with its own.
 */
import { wording, type Wording, type WordingLists } from './wordings.js';

const TOGETHER =
  'A run writes all the records of an object together[|, whichever entry they are of]';
const IN_ANOTHER_RUN =
  'in another run, with a relation on {{lookup}} to {{parent}} records already in the org.';
const CIRCLE = 'Circular dependency detected: ';
const POINTS_AT_ITSELF =
  `${CIRCLE}{{lookup}} points at {{apiName}} records, and a run writes all the records of an ` +
  'object together';
const PARENTS_FIRST =
  'Write the parents in one run, then these in another, with a relation on {{_}} to {{_}} ' +
  'records already in the org.';
const OF_A_PERSON_ACCOUNT = 'this is the contact of a person account ';
const GOES_WITH_ITS_ACCOUNT =
  'Salesforce creates it with its account and takes no copy of it alone. ';
const COPY_AGAIN =
  'Correct that, click [Delete|Remove] what this run created, then run the clone again.';
const WITH_ITS_ACCOUNT = "Not written: a person account's contact goes in with its account, which ";

/** The lists a result's sentence holds, each item said by a key of its own. */
export const RESULT_LISTS: WordingLists = {
  /** The lookups by which objects wait for one another. */
  waits: [
    wording('runNotes.template.circle.waitsFor', '{{lookup}} waits for the {{apiName}} records'),
  ],
  /** The value a field is sent again with. */
  setTo: [wording('runNotes.load.setTo', '{{field}} set to "{{quoted}}"')],
};

/** Why a seed's template was refused, nothing written: a rule, a relation, objects in a circle. */
const TEMPLATE_SENTENCES: readonly Wording[] = [
  // Where in the template, before a sentence that does not name it.
  wording('runNotes.template.placeOfEntry', '{{apiName}} (entry {{number}}).{{field}}:'),
  wording('runNotes.template.entry', '{{apiName}} (entry {{number}}):'),
  wording('runNotes.template.place', '{{apiName}}.{{field}}:'),
  wording('runNotes.template.nothingWritten', 'No record was written.'),
  wording(
    'runNotes.template.noField',
    '{{apiName}} asks for {{count}} record(s) and names no field to fill: add at least one ' +
      'field rule',
  ),
  wording('runNotes.template.referenceWithoutObject', 'Reference rule requires a referenceObject'),
  wording('runNotes.template.picklistWithoutValue', 'Picklist rule requires at least one value'),
  wording('runNotes.template.fakerWithoutMethod', 'Faker rule requires a fakerMethod'),
  wording(
    'runNotes.template.fakerUnknown',
    'Faker method "{{text}}" of {{lookup}} is not implemented: choose a method SandForge generates.',
  ),
  wording(
    'runNotes.template.aiWritesText',
    'AI generation of {{lookup}} writes text, which a "{{quoted}}" field cannot hold: choose ' +
      'another rule for this field.',
  ),
  wording(
    'runNotes.template.regexWithoutPattern',
    'The Regex rule of {{lookup}} holds no pattern: write the value as it should look, such as ' +
      'ABC-#### for three letters and four digits.',
  ),
  wording(
    'runNotes.template.regexExpression',
    'The pattern "{{text}}" of {{lookup}} is a regular expression, and would be written as it ' +
      'stands: only # is replaced, by a digit. Write the value as it should look, such as ' +
      'ABC-#### for three letters and four digits.',
  ),
  wording(
    'runNotes.template.formulaWithoutText',
    'The Formula rule of {{lookup}} holds no text, and nothing computes one: the field would ' +
      'stay empty on every record. Give the field another rule, such as Static Value.',
  ),
  wording(
    'runNotes.template.formulaComputed',
    'The formula "{{text}}" of {{lookup}} would be written as it stands: nothing computes it. ' +
      'Give the field another rule: static for one value on every record, random, sequence or ' +
      'faker for one that changes.',
  ),
  wording(
    'runNotes.template.fromCsv',
    'The rule of {{lookup}} takes a column of a CSV, and a run reads no file: the field would ' +
      'stay empty on every record. Import the file with CSV Upload in the Seed panel, or give ' +
      'the field another rule.',
  ),
  wording(
    'runNotes.template.relationOnNoObject',
    'The relation on {{lookup}} fills an object the template does not write',
  ),
  wording(
    'runNotes.template.relationsTwice',
    '{{apiName}} has more than one relation: an object takes its record count from one ' +
      'relation, so keep one and let the other lookup draw from its field rule',
  ),
  wording(
    'runNotes.template.relationOnItself',
    '{{apiName}} records cannot point at {{_}} records written by the same insert: draw the ' +
      'parents from records already in the org',
  ),
  wording(
    'runNotes.template.relationWithoutParents',
    "The relation draws {{apiName}}'s parents from the {{parent}} records this run writes, and " +
      'the template writes none',
  ),
  wording(
    'runNotes.template.referenceToNoObject',
    'Reference target "{{quoted}}" is not in the template',
  ),
  wording('runNotes.template.circle.itself', `${POINTS_AT_ITSELF}. ${PARENTS_FIRST}`),
  wording(
    'runNotes.template.circle.itselfWhicheverEntry',
    `${POINTS_AT_ITSELF}, whichever entry they are of. ${PARENTS_FIRST}`,
  ),
  wording(
    'runNotes.template.circle.oneAnother',
    `${CIRCLE}{{waits:waits}}. None can be written first: take one of these lookups out of the ` +
      'template.',
  ),
  wording(
    'runNotes.template.circle.oneEntry',
    `${CIRCLE}{{waits:waits}}. ${TOGETHER}: write entry {{number}} of {{apiName}} ${IN_ANOTHER_RUN}`,
  ),
  wording(
    'runNotes.template.circle.entries',
    `${CIRCLE}{{waits:waits}}. ${TOGETHER}: write entries {{entries}} of {{apiName}} ${IN_ANOTHER_RUN}`,
  ),
];

/** Why the records a relation names by id cannot be the parents of a seed's. */
const PARENTS_BY_ID_SENTENCES: readonly Wording[] = [
  wording('runNotes.parents.nothingWritten', 'Nothing was written.'),
  wording(
    [
      'runNotes.parents.otherObject',
      'runNotes.parents.nothingWritten',
      'runNotes.parents.giveTheirIds',
    ],
    'The relation on {{lookup}} names {{count}} id(s) that are not {{apiName}} ids — the ' +
      "org's {{_}} ids start with {{prefix}}: {{names}}. Nothing was written. Give the ids of " +
      '{{_}} records.',
  ),
  wording(
    'runNotes.parents.notChecked',
    'This run cannot check that the {{number}} {{apiName}} record(s) the relation on {{lookup}} ' +
      'names are in the org.',
  ),
  wording(
    'runNotes.parents.unread',
    'Reading the {{apiName}} records the relation on {{lookup}} names failed ({{why}}).',
  ),
  wording(
    ['runNotes.parents.gone', 'runNotes.parents.nothingWritten', 'runNotes.parents.runAgain'],
    '{{number}} of the {{of}} {{apiName}} record(s) the relation on {{lookup}} names are no ' +
      'longer in the org: {{names}}. Nothing was written. Run again what created them, or give ' +
      'the ids of {{_}} records the org holds.',
  ),
];

/** Why the contact of a person account was not sent by a copy. */
const PERSON_SENTENCES: readonly Wording[] = [
  wording(
    'runNotes.person.accountNotCopied',
    `${OF_A_PERSON_ACCOUNT}that is not in the target. ${GOES_WITH_ITS_ACCOUNT}Add Account to ` +
      'the clone, with a filter that keeps that account, and preview again.',
  ),
  wording(
    'runNotes.person.accountRefused',
    `${OF_A_PERSON_ACCOUNT}this clone read and could not write. ${GOES_WITH_ITS_ACCOUNT}Under ` +
      `Account, these results say why the account was not written. ${COPY_AGAIN}`,
  ),
  wording(
    'runNotes.person.accountFilteredOut',
    `${OF_A_PERSON_ACCOUNT}the filter on Account left out of this clone. ` +
      `${GOES_WITH_ITS_ACCOUNT}Click [Delete|Remove] what this run created, change the filter ` +
      'on Account to keep that account, or the one on Contact to leave this contact out, then ' +
      'preview and run the clone again.',
  ),
  wording(
    'runNotes.person.accountNotWritten',
    `${OF_A_PERSON_ACCOUNT}this clone did not write. ${GOES_WITH_ITS_ACCOUNT}Under Account, ` +
      'these results say why the account was not written; if they do not name it, the filter on ' +
      `Account left it out. ${COPY_AGAIN}`,
  ),
  wording(
    'runNotes.person.contactNotLookedUp',
    'this is the contact of a person account, which Salesforce creates with its account, and ' +
      'the one in the target could not be looked up ({{why}}). Sent, it would stand beside it ' +
      'as a second contact. Click [Delete|Remove] what this run created, then run the clone again.',
  ),
];

/** What a stop came before, or in the middle of. */
const STOPPED_SENTENCES: readonly Wording[] = [
  wording(
    'runNotes.stopped.beforeAny',
    'The write of {{apiName}} was cancelled before any of its records was written.',
  ),
  wording(
    'runNotes.stopped.afterSome',
    'The write of {{apiName}} was cancelled after {{count}} of its records were sent.',
  ),
  wording(
    'runNotes.stopped.personAccounts',
    'Cancelled before {{count}} person [account was|accounts were] given the fields of ' +
      '[its|their] contact: the next run gives them.',
  ),
  wording('runNotes.stopped.oneObject', 'Cancelled before {{names}} was synced.'),
  wording('runNotes.stopped.objects', 'Cancelled before {{names}} were synced.'),
  wording('runNotes.stopped.oneNotReached', 'Stopped before {{names}} was synced.'),
  wording('runNotes.stopped.notReached', 'Stopped before {{names}} were synced.'),
  wording(
    'runNotes.stopped.files',
    'Cancelled while the files of {{apiName}} were copied: those copied stay in the target, the ' +
      'others are copied by the next run.',
  ),
  wording(
    'runNotes.stopped.owed',
    'Cancelled while the lookups earlier runs left owed were set: those not set stay owed.',
  ),
  wording(
    'runNotes.stopped.deletions',
    'Cancelled while the records the source deleted were deleted in the target: the next run ' +
      'looks for those left.',
  ),
  wording('runNotes.stopped.cancelled', 'Cancelled.'),
  wording('runNotes.stopped.object', 'Execution failed for {{apiName}}'),
];

/** Why records linked to the ones the platform wrote were not given the source's fields. */
const RELATION_SENTENCES: readonly Wording[] = [
  wording('runNotes.relations.stopped', 'the run was stopped before they were updated'),
  wording('runNotes.relations.stopped', 'the run was cancelled before it was updated'),
  wording('runNotes.relations.stopped', 'the clone was stopped before they were updated'),
  wording('runNotes.relations.stopped', 'The run was stopped before they were given them.'),
  wording('runNotes.relations.loadStopped', 'the load was cancelled before the update'),
  wording('runNotes.relations.cannotRead', 'This run cannot read the target.'),
  wording('runNotes.relations.cannotUpdate', 'This run cannot update the target.'),
  wording(
    'runNotes.relations.setAtCreation',
    'the platform created the relation, and no update sets a field of its creation',
  ),
  wording(
    'runNotes.relations.idsUntold',
    "The opportunities' insert did not say which record each id it answered is.",
  ),
];

/** What an org did not answer of a record. */
const ANSWER_SENTENCES: readonly Wording[] = [
  wording('runNotes.answer.none', 'The org gave no answer for it.'),
  wording('runNotes.answer.none', 'No result returned for the relation update'),
  wording('runNotes.answer.none', 'No result returned for the status update'),
  wording('runNotes.answer.none', 'No result returned for the record'),
  wording('runNotes.answer.none', 'No result returned for record'),
  wording('runNotes.answer.noneOfTheJob', 'No result returned by Bulk API job'),
  wording('runNotes.answer.notProcessed', 'Record not processed by Bulk API job'),
];

/** What a Frozen load did not write, and what its purge left. */
const LOAD_SENTENCES: readonly Wording[] = [
  wording('runNotes.load.personNotInDataset', `${WITH_ITS_ACCOUNT}the dataset does not hold`),
  wording('runNotes.load.personAccountNotWritten', `${WITH_ITS_ACCOUNT}the load did not write`),
  wording(
    'runNotes.load.notCreateable',
    'Not createable in target org: the running user may not insert it',
  ),
  wording('runNotes.load.cancelledFirst', 'the load was cancelled first'),
  wording('runNotes.load.noAnswerCame', 'no answer came for it'),
  wording(
    'runNotes.purge.outOfSight',
    'Not checked: the purge could not read it before its delete, nor after — gone, or out of ' +
      "the session's sight",
  ),
];

/** Every sentence of this file told by what surrounds the org's words, or by itself. */
export const RESULT_SENTENCES: readonly Wording[] = [
  ...TEMPLATE_SENTENCES,
  ...PARENTS_BY_ID_SENTENCES,
  ...PERSON_SENTENCES,
  ...STOPPED_SENTENCES,
  ...RELATION_SENTENCES,
  ...ANSWER_SENTENCES,
  ...LOAD_SENTENCES,
];

/** What a result says before the words of an org: asked last, as each takes in whatever follows it. */
export const RESULT_WORDS_BEFORE_THE_ORGS: readonly Wording[] = [
  wording(
    'runNotes.again.held',
    '{{count}} record(s) the target already holds could not be written again without ' +
      '{{fields}}, which it takes only as a record is created: {{why}}',
  ),
  wording(
    'runNotes.again.lookup',
    '{{count}} record(s) the target refused for a lookup it does not have could not be written ' +
      'again without {{fields}}: {{why}}',
  ),
  wording(
    'runNotes.again.fields',
    '{{count}} record(s) the target refused on fields it named could not be written again ' +
      'without {{fields}}: {{why}}',
  ),
  wording(
    'runNotes.relations.notLookedUp',
    'The relations the target holds of these contacts with their own accounts were not looked ' +
      "up, so the source's were written as read, and the target refuses a second one: {{why}}",
  ),
  wording(
    'runNotes.load.notInTarget',
    'Not present in target org: {{why}}. Deploy it to the target, or give the loading user Read ' +
      'on it, then load again; or leave it out of the configuration (excludedObjects) and ' +
      'extract again',
  ),
  wording(
    'runNotes.load.notWithoutAndWith',
    'Not written again without {{fields}} and with {{set:setTo}}: {{why}}',
  ),
  wording('runNotes.load.notWith', 'Not written again with {{set:setTo}}: {{why}}'),
  wording(
    'runNotes.purge.leftAtDraft',
    'Status set to {{given}} for the purge, and left there: {{status}} could not be given back ' +
      '— {{why}}',
  ),
  wording(
    'runNotes.purge.notReadBack',
    'Not checked: not read back once the purge was through, to tell whether deleting a parent ' +
      'after it deleted it too — {{why}}',
  ),
];

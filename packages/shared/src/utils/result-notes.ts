/**
 * What the results of a run say beside their refusals: why a seed's template
 * was refused before the first record, whose contact a copy did not send, what
 * a stop came before, what an update of relations or a purge left undone, what
 * the control of a dataset and the verification of its load found. Told by its
 * words, as the sentences every run writes are (`run-notes.ts`), which reads
 * these with its own.
 */
import { STANDARD_PRICES_UNREAD } from './standard-price-notes.js';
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
/** What a run did of a record before the target refused it, said in brackets after the refusal. */
const FROM_THE_SOURCE = "the source's record what the target does not take: ";
const WITH_ITS_ACCOUNT = "Not written: a person account's contact goes in with its account, which ";

/** The lists a result's sentence holds, each item said by a key of its own. */
export const RESULT_LISTS: WordingLists = {
  /** The lookups by which objects wait for one another. */
  waits: [
    wording('runNotes.template.circle.waitsFor', '{{lookup}} waits for the {{apiName}} records'),
  ],
  /** The value a field is sent again with. */
  setTo: [wording('runNotes.load.setTo', '{{field}} set to "{{quoted}}"')],
  /** The objects a load's verification counted otherwise than its contract. */
  counted: [wording('runNotes.verdict.counted', '{{apiName}}: expected {{number}}, got {{done}}')],
  /** Why records went unwritten, each with how many. */
  unwritten: [
    wording('runNotes.verdict.refused', '{{count}} refused by the target org'),
    wording('runNotes.verdict.heldBack', '{{count}} held back for a parent the target org refused'),
  ],
  /** Objects, each with how many of its records. */
  objectsWith: [
    wording('runNotes.verdict.partOf', '{{apiName}} ({{number}} of {{of}} not loaded)'),
    wording('runNotes.verdict.noneOf', '{{apiName}} ({{number}} not loaded)'),
    wording('runNotes.verdict.outOf', '{{apiName}} ({{number}} of {{of}})'),
  ],
  /** The picklist values of a record written otherwise than read. */
  valuesChanged: [
    wording(
      'runNotes.autopilot.valueChangedNotShown',
      '{{field}}: an address or a phone number, not shown here, {{reason:valueReasons}}, ' +
        '{{outcome:valueOutcomes}}',
    ),
    wording(
      'runNotes.autopilot.valueChanged',
      '{{field}}: {{text}} {{reason:valueReasons}}, {{outcome:valueOutcomes}}',
    ),
    wording(
      'runNotes.autopilot.valueEmptied',
      '{{field}}: {{reason:valueEmptied}}, {{outcome:valueOutcomes}}',
    ),
  ],
  /** Of a field the run emptied itself, which says no value. */
  valueEmptied: [wording('runResults.picklists.anonymized', 'emptied by the anonymization')],
  /** Why the target does not take a value, as the list of the values changed says it. */
  valueReasons: [
    wording('runResults.picklists.notInTarget', 'not a value of the field in the target'),
    wording('runResults.picklists.recordType', 'not allowed for record type {{recordType}}'),
    wording(
      'runResults.picklists.controllingUnknown',
      'not allowed with the value of its controlling field',
    ),
    wording('runResults.picklists.controllingValue', 'not allowed with the value of {{field}}'),
  ],
  /** What was written instead of it. */
  valueOutcomes: [
    wording('runResults.picklists.leftOut', 'left out'),
    wording('runResults.picklists.keptInTarget', 'the field left as the target holds it'),
    wording(
      'runResults.picklists.replacedDecision',
      'replaced by "{{value}}", the default you chose for the field',
    ),
    wording(
      'runResults.picklists.replacedFirstOfList',
      'replaced by "{{value}}", the first value of its list: the field is required and has no ' +
        'default there',
    ),
    wording(
      'runResults.picklists.replacedFirstOfItsType',
      'replaced by "{{value}}", the first value its record type takes: the field is required ' +
        'and has no default there',
    ),
    wording(
      'runResults.picklists.replacedFirst',
      'replaced by "{{value}}", the first value record type {{recordType}} allows: the field is ' +
        'required and has no default there',
    ),
    wording(
      'runResults.picklists.replacedDefault',
      'replaced by "{{value}}", the default of record type {{recordType}}',
    ),
  ],
};

/** What an Autopilot run had changed of a record the target refused all the same. */
const CHANGED_SENTENCES: readonly Wording[] = [
  // The longer first: the shorter would take the second list in.
  wording(
    'runNotes.autopilot.leftOutAndReplaced',
    `(the run left out of ${FROM_THE_SOURCE}{{changes:valuesChanged}}; it replaced in ` +
      `${FROM_THE_SOURCE}{{replaced:valuesChanged}})`,
  ),
  wording(
    'runNotes.autopilot.leftOut',
    `(the run left out of ${FROM_THE_SOURCE}{{changes:valuesChanged}})`,
  ),
  wording(
    'runNotes.autopilot.replaced',
    `(the run replaced in ${FROM_THE_SOURCE}{{changes:valuesChanged}})`,
  ),
];

/** Why a seed's template was refused, nothing written: a rule, a relation, objects in a circle. */
const TEMPLATE_SENTENCES: readonly Wording[] = [
  // Where in the template, before a sentence that does not name it.
  wording('runNotes.template.placeOfEntry', '{{apiName}} (entry {{number}}).{{field}}:'),
  wording('runNotes.template.entry', '{{apiName}} (entry {{number}}):'),
  wording('runNotes.template.place', '{{apiName}}.{{field}}:'),
  wording('runNotes.template.nothingWritten', 'No record was written.'),
  wording('runNotes.template.nameless', 'Template name is required'),
  wording('runNotes.template.objectNameless', 'Object API name is required'),
  wording('runNotes.template.fieldNameless', 'Field API name is required'),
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
  wording('runNotes.relations.notSentCancelled', '{{count}} not sent: the run was cancelled first'),
  wording('runNotes.relations.notSent', '{{count}} not sent: the run sends no update'),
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

/** What the results of a Bulk API job no row was matched to say, after why a row has none. */
const JOB_WROTE: ReadonlyArray<readonly [key: string, said: string]> = [
  // Past the first ten, their number.
  [
    'runNotes.answer.jobWroteMore',
    'wrote {{count}} record(s) no row was matched to: {{recordIds}} and {{back}} more',
  ],
  ['runNotes.answer.jobWrote', 'wrote {{count}} record(s) no row was matched to: {{recordIds}}'],
];
const JOB_REFUSED =
  'did not write {{number}} row(s) no row was matched to, the first for: {{refusal}}';
const JOB_ANSWERS: ReadonlyArray<readonly [keys: readonly string[], said: string]> = [
  [['runNotes.answer.noneOfTheJobWhy'], 'No result returned by Bulk API job ({{why}})'],
  [['runNotes.answer.noneOfTheJob'], 'No result returned by Bulk API job'],
];

/** What an org did not answer of a record, or did not say of an object. */
const ANSWER_SENTENCES: readonly Wording[] = [
  wording('runNotes.answer.none', 'The org gave no answer for it.'),
  wording('runNotes.answer.none', 'No result returned for the relation update'),
  wording('runNotes.answer.none', 'No result returned for the status update'),
  wording('runNotes.answer.none', 'No result returned for the record'),
  wording('runNotes.answer.none', 'No result returned for record'),
  // An answer that says nothing of why, each writer in its words.
  ...[
    'Unknown error',
    'Unknown insert error',
    'Insert failed after retries',
    'Refused without a reason',
    'Streaming error',
    'Bulk error',
    'not updated',
    'The org gave no reason.',
  ].map((said) => wording('runNotes.answer.noReason', said)),
  wording('runNotes.answer.wrongShape', 'Salesforce returned a save result of an unexpected shape'),
  wording('runNotes.answer.noNewId', 'Orphan parent expansion produced no new id'),
  wording(
    'runNotes.answer.changedEachTime',
    "The org's own automation changed it again each time it was about to be written, so it was " +
      'not ({{text}}: {{refusal}}).',
  ),
  // Of a row of a Bulk API job, with the results of the job no row was matched to.
  ...JOB_ANSWERS.flatMap(([keys, said]) => [
    ...JOB_WROTE.flatMap(([key, wrote]) => [
      wording(
        [...keys, key, 'runNotes.answer.jobRefused'],
        `${said}; the job ${wrote}; it ${JOB_REFUSED}`,
      ),
      wording([...keys, key], `${said}; the job ${wrote}`),
    ]),
    wording([...keys, 'runNotes.answer.jobRefused'], `${said}; the job ${JOB_REFUSED}`),
    wording(keys, said),
  ]),
  wording('runNotes.answer.notProcessedWhy', 'Record not processed by Bulk API job ({{why}})'),
  wording('runNotes.answer.notProcessed', 'Record not processed by Bulk API job'),
  wording('runNotes.answer.jobDidNotWrite', 'The Bulk API job did not write this row.'),
  wording(
    'runNotes.answer.jobKeptOut',
    'Kept out of the Bulk API job: another row carries the same values, and the ' +
      "job's results could not tell them apart.",
  ),
  wording(
    'runNotes.answer.jobMayHaveWritten',
    'The Bulk API job may have written this row without saying so: it is not sent again.',
  ),
  wording('runNotes.answer.updateUnread', 'The answer of the org to an update could not be read.'),
  wording(
    'runNotes.describe.sourceNoField',
    "The source org's describe of {{object}} names no field, so what its records hold cannot be " +
      'told and none of them is read. Give the user it is read as Read access to its fields, or ' +
      'leave it out.',
  ),
  wording(
    'runNotes.describe.targetNoField',
    "The target org's describe of {{object}} names no field, so which of them it takes cannot " +
      'be told. Give the user the target is written as Edit access to its fields.',
  ),
  // Of an object an Autopilot run leaves out, in the words of a Sync, whose own page reads
  // them from `sync-notes.ts`.
  wording(
    'runNotes.describe.nothingToSet',
    "The target org's describe of {{object}} names no field the user the run writes as may set " +
      'on a record it creates, so which of its fields hold an email address, a phone number or ' +
      'a personal value could not be told. Give that user the right to create the object there ' +
      'and Edit access to its fields, or leave it out of the run. None of its records were sent.',
  ),
  wording(
    'runNotes.describe.targetUnread',
    'The target org did not describe {{object}}{{why?}}, so what it takes could not be told ' +
      'and none of its records were sent.',
  ),
  wording(
    'runNotes.describe.notInTarget',
    'Object is not in the target org, or the user the run writes as cannot see it: {{object}}. ' +
      'None of its records were sent.',
  ),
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

const NO_LONGER_THERE =
  '{{count}} record(s) it wrote or linked are no longer in the target — {{objects:objectsWith}}[|;]';
const SINCE_EXTRACTED = 'Not checked: the dataset was extracted again since this load, so its ';
const DATASET_GONE =
  'Not checked: the dataset this load wrote is no longer in its folder — an extraction started ' +
  'there since did not end, or the dataset was moved —, so its ';
const LOAD_THE_NEW_ONE = ' cannot be checked. Load the new dataset to verify it.';
const EXTRACT_AGAIN =
  ' cannot be checked. Run the extraction again, then load the new dataset to verify it.';

/**
 * What the verification of a Frozen load found, check by check. A line of it
 * holds several findings parted by a semicolon, which goes with the one before.
 */
const VERDICT_SENTENCES: readonly Wording[] = [
  wording(
    'runNotes.verdict.stable',
    'Two identical consecutive measurements — org reads are stable',
  ),
  wording(
    'runNotes.verdict.unstable',
    'No two identical measurements within the attempt budget — org reads are transiently ' +
      'inconsistent',
  ),
  wording('runNotes.verdict.countsMatch', 'All object counts match the counting contract'),
  wording('runNotes.verdict.countsDiffer', 'Count mismatches — {{objects:counted}}'),
  wording('runNotes.verdict.allIn', 'Every record the load had to write went in[|;]'),
  wording(
    'runNotes.verdict.allInThenGone',
    `The load wrote every record it had to, and ${NO_LONGER_THERE}`,
  ),
  wording('runNotes.verdict.gone', NO_LONGER_THERE),
  wording('runNotes.verdict.notLoaded', '{{count}} record(s) not loaded: {{reasons:unwritten}}.'),
  wording(
    'runNotes.verdict.wroteNoneOf',
    'Objects the load wrote none of — {{objects:objectsWith}}[|;]',
  ),
  wording('runNotes.verdict.wrotePartOf', 'Objects it wrote part of — {{objects:objectsWith}}[|;]'),
  wording(
    'runNotes.verdict.notLoadable',
    '{{count}} record(s) not loadable, as the simulation said — {{links}}',
  ),
  wording('runNotes.verdict.noOrphan', 'No orphans on the mandatory lookups of the graph'),
  wording(
    ['runNotes.verdict.orphans', 'runNotes.verdict.leftEmpty'],
    'Orphans — {{text}}; Lookups the load left empty because the record they name was not ' +
      'loaded — {{links}}',
  ),
  wording('runNotes.verdict.orphans', 'Orphans — {{text}}'),
  wording(
    'runNotes.verdict.leftEmpty',
    'Lookups the load left empty because the record they name was not loaded — {{links}}',
  ),
  wording(
    'runNotes.verdict.contactsHeld',
    'All {{count}} person account(s) hold the contact the load linked',
  ),
  wording(
    'runNotes.verdict.contactsMissing',
    'Person accounts without the contact the load linked — accounts: {{names}}',
  ),
  wording('runNotes.verdict.keysPresent', 'All referential keys present in the org'),
  wording('runNotes.verdict.keysMissing', 'Missing keys — {{links}}'),
  wording(
    'runNotes.verdict.keysSinceExtracted',
    `${SINCE_EXTRACTED}presence keys${LOAD_THE_NEW_ONE}`,
  ),
  wording(
    'runNotes.verdict.personsSinceExtracted',
    `${SINCE_EXTRACTED}person accounts${LOAD_THE_NEW_ONE}`,
  ),
  wording('runNotes.verdict.keysDatasetGone', `${DATASET_GONE}presence keys${EXTRACT_AGAIN}`),
  wording('runNotes.verdict.personsDatasetGone', `${DATASET_GONE}person accounts${EXTRACT_AGAIN}`),
];

/** What the control of an extracted dataset found left of the source's values. */
const CONTROL_SENTENCES: readonly Wording[] = [
  wording('runNotes.control.recordMissing', 'record missing from the frozen dataset'),
  wording('runNotes.control.ownValueLeft', 'original value still present in its own field'),
  wording(
    'runNotes.control.valueInAnother',
    'transversal leak: original value of "{{quoted}}" found in "{{field}}"',
  ),
  wording(
    'runNotes.control.valueInText',
    'transversal leak: original value of "{{quoted}}" left in the redacted text "{{field}}"',
  ),
  wording('runNotes.control.notCleared', 'residual value under "clear" generator'),
  wording(
    'runNotes.control.tooPrecise',
    '{{apiName}} left in the value more than it lets the dataset say',
  ),
  wording(
    'runNotes.control.emailInText',
    'an email address outside example.invalid is left in the redacted text',
  ),
  wording('runNotes.control.format', 'format not conserved for {{apiName}}'),
  wording('runNotes.control.idLeft', 'checksum-valid Salesforce ID survived the sweep'),
  wording('runNotes.control.idInText', 'a record id is left within the redacted text'),
  wording(
    'runNotes.control.nameInText',
    'transversal leak: the name of someone the dataset holds or points at left in the redacted text "{{field}}"',
  ),
  wording(
    'runNotes.control.halfNameInText',
    'transversal leak: a first or a last name, of a full name its source says, left in the redacted text "{{field}}"',
  ),
  wording(
    'runNotes.control.companyInText',
    'transversal leak: the name of a company its record is tied to left in the redacted text "{{field}}"',
  ),
  wording('runNotes.control.contactPointKept', 'an address or a phone number kept without a rule'),
  wording(
    'runNotes.control.unlistedKept',
    'a value its picklist does not list, kept without a rule',
  ),
  // The kinds found, each named: an IBAN, a card number, a social security number, a phone number.
  wording('runNotes.control.numberInText', '{{_}} left in the redacted text'),
];

/** Why no record was kept for a combination of a Frozen selection. */
const SELECTION_SENTENCES: readonly Wording[] = [
  wording('runNotes.selection.noCandidate', 'no candidate record'),
  wording('runNotes.selection.noEdgeCase', 'no record matches the edge-case marker'),
  wording(
    'runNotes.selection.noHealthy',
    'no healthy candidate among the {{number}} probed (limit {{limit}})',
  ),
  wording('runNotes.selection.noneInDossier', 'no {{apiName}} record in this dossier'),
];

/** What a seed's scenario says of the file that would keep it for its tests. */
const SCENARIO_SENTENCES: readonly Wording[] = [
  wording('runNotes.scenario.runsNotKept', 'The runs are not kept in this window.'),
];

const LINKED_WITHOUT = '[of these, |]{{count}} linked without {{field}}: ';
const TIED = '{{count}} task(s) the platform deleted as the load tied their emails';

/** What became of the tasks linked to those the platform writes with an email, or as it is tied. */
const EMAIL_TASK_SENTENCES: readonly Wording[] = [
  wording('runNotes.linkedWithout.fixed', `${LINKED_WITHOUT}the target does not let it be updated`),
  wording(
    'runNotes.linkedWithout.stopped',
    `${LINKED_WITHOUT}the run was cancelled before it was updated`,
  ),
  wording(
    'runNotes.linkedWithout.unsaid',
    `${LINKED_WITHOUT}the target refused the update, without saying why`,
  ),
  wording(
    'runNotes.load.emailTasks.given',
    `${TIED}: the ones it wrote in their place were given what they held`,
  ),
  wording('runNotes.load.emailTasks.madeAgain', `${TIED} to others: made again as they were`),
  wording(
    'runNotes.load.emailTasks.deleted',
    '{{count}} task(s) the platform wrote for a contact who had theirs already: deleted',
  ),
  wording('runNotes.emailTasks.noUpdate', 'the run sends no update'),
  wording('runNotes.emailTasks.noInsert', 'the run creates nothing'),
  wording('runNotes.emailTasks.noDelete', 'the run deletes nothing'),
  wording('runNotes.emailTasks.heldUnsaid', 'the target did not say what it held'),
];

/** How many prices go in at the amount of the target's standard one, as an object's result says it. */
const PRICES_AT_STANDARD = wording(
  'runResults.pricesAtStandard',
  '{{count}} price(s) that use the standard price (UseStandardPrice) go in at the amount the ' +
    'target org holds it at, not the one read, as Salesforce requires.',
);

/** Every sentence of this file told by what surrounds the org's words, or by itself. */
export const RESULT_SENTENCES: readonly Wording[] = [
  ...TEMPLATE_SENTENCES,
  ...PARENTS_BY_ID_SENTENCES,
  ...PERSON_SENTENCES,
  ...STOPPED_SENTENCES,
  ...RELATION_SENTENCES,
  ...ANSWER_SENTENCES,
  ...LOAD_SENTENCES,
  ...VERDICT_SENTENCES,
  ...CONTROL_SENTENCES,
  ...SELECTION_SENTENCES,
  ...SCENARIO_SENTENCES,
  ...EMAIL_TASK_SENTENCES,
  ...CHANGED_SENTENCES,
  PRICES_AT_STANDARD,
];

const FOR_SOME_FIELDS =
  '{{count}} record(s) the target refused for some of their fields could not be written again';
const IN_ANOTHER_FORM = 'with another form of {{fields}} that reaches no one';

/** What a result says before the words of an org: asked last, as each takes in whatever follows it. */
export const RESULT_WORDS_BEFORE_THE_ORGS: readonly Wording[] = [
  STANDARD_PRICES_UNREAD,
  wording(
    'runNotes.linkedWithout.refused',
    `${LINKED_WITHOUT}the target refused the update, {{why}}`,
  ),
  wording(
    'runNotes.load.emailTasks.lost',
    `${TIED}, not made again, in the target's recycle bin ({{ids}}): {{why}}`,
  ),
  wording(
    'runNotes.load.emailTasks.twice',
    '{{count}} task(s) the platform wrote for a contact who had theirs, for you to delete ' +
      '({{ids}}): {{why}}',
  ),
  wording(
    'runNotes.load.emailTasks.unread',
    'the tasks of the emails tied were not all looked up: one may stand twice. {{why}}',
  ),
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
    'runNotes.again.valueOfItsList',
    '{{count}} record(s) the target requires a value of {{fields}} for, whose list refused ' +
      'theirs, could not be written again with one it takes there: {{why}}',
  ),
  wording(
    'runNotes.again.fields',
    '{{count}} record(s) the target refused on fields it named could not be written again ' +
      'without {{fields}}: {{why}}',
  ),
  wording(
    'runNotes.again.formsOrWithout',
    `${FOR_SOME_FIELDS} with another form of {{fields}} that reaches no one, or without ` +
      '{{others}}: {{why}}',
  ),
  wording(
    'runNotes.again.forms',
    `${FOR_SOME_FIELDS} with another form of {{fields}} that reaches no one: {{why}}`,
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
  // The longer first: a field of the shorter would take the form in.
  wording(
    'runNotes.load.notReformedWithoutAndWith',
    `Not written again without {{others}} and ${IN_ANOTHER_FORM} and with {{set:setTo}}: {{why}}`,
  ),
  wording(
    'runNotes.load.notReformedAndWith',
    `Not written again ${IN_ANOTHER_FORM} and with {{set:setTo}}: {{why}}`,
  ),
  wording(
    'runNotes.load.notReformedWithout',
    `Not written again without {{others}} and ${IN_ANOTHER_FORM}: {{why}}`,
  ),
  wording('runNotes.forge.call.notInAnotherForm', `Not written again ${IN_ANOTHER_FORM}: {{why}}`),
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
  wording(
    'runNotes.selection.noHealthyLast',
    'no healthy candidate among the {{number}} probed (limit {{limit}}) — last: {{why}}',
  ),
  wording('runNotes.selection.extractionFailed', 'extraction failed: {{why}}'),
];

/**
 * What a clone calls the records a line of its results is about: a lookup and
 * how many records hold it, the call that broke, the files, the object as a
 * whole. Written in English above the sentences `run-notes.ts` tells, for the
 * command line and the saved report, and told by its words as they are.
 *
 * The name of one record — the first values it was sent with, its id and its
 * status — says nothing in a language, and no entry recognizes it.
 */

import { RUN_NOUNS } from './run-notes.js';
import { wording, wordsIn, type SyncNoteWords, type Wording } from './wordings.js';

const RECORDS = '({{count}} record[|s])';
const FROM_THE_FIELDS = " — checked against each field's values)";
/** A lookup at rows the platform writes, named by a noun: `RelationId → user`. */
const LOOKUP_AT = 'runNotes.title.records.lookupAt';
/** What a call of a node's write is named by: its place, or that it went again. */
const CALL = '{{apiName}} batch {{at}}/{{of}}';
const JOB = `${CALL} (Bulk API job)`;
/** Rows of a job sent once more, a call at a time. */
const BY_REST = `${CALL}, by REST`;
const AGAIN = '{{apiName}}, sent again';
const NOT_WRITTEN = '{{count}} record[|s] not written';
const MAY_BE_WRITTEN = '{{count}} record[|s] may have been written';

/** Every title a run gives itself. One that holds the words of another comes before it. */
const TITLES: readonly Wording[] = [
  // The object as a whole, and the reads made for it.
  wording('runNotes.title.wholeObject', '(node-level skip)'),
  wording(
    'runNotes.title.describedBySource',
    '(target describe failed — falling back to source schema)',
  ),
  wording('runNotes.title.describeFailed', '(target describe failed)'),
  wording('runNotes.title.stageFailed', '(stage failed before insert)'),
  wording('runNotes.title.runStopped', '(the run stopped)'),
  // A record sent with nothing in it has no value to be named by.
  wording('runNotes.title.noField', '(empty)'),
  wording(
    'runNotes.title.describedFor',
    '(describe, for the {{apiName}} records that cannot be written without its records)',
  ),
  wording(
    'runNotes.title.readByIdFor',
    '(read by id, for the {{apiName}} records that cannot be written without them)',
  ),
  wording(
    'runNotes.title.readUnderParent',
    '(more rows, under the {{parent}} records read after it)',
  ),
  wording(
    'runNotes.title.readForRequired',
    '(more rows, which the {{apiName}} records read after it cannot be written without)',
  ),
  wording('runNotes.title.readForLater', '(more rows, named by records read after the catalog)'),
  wording('runNotes.title.readForItsOwn', '(more rows, named by its own records read before them)'),
  wording('runNotes.title.readForCatalog', '(more rows, for what the catalog read again brought)'),

  wording('runNotes.title.peopleNotInThePlan', "{{apiName}}: its Name, as a person's"),

  // What the platform writes itself, and what is asked of the target for it.
  wording('runNotes.title.standardBook', '(standard price book lookup)'),
  wording('runNotes.title.standardPrices', '(standard price book entries)'),
  wording('runNotes.title.pricesInCurrency', '(prices in the currency written)'),
  wording('runNotes.title.tasksOfEmails', '(tasks the platform wrote with the emails)'),
  wording(
    'runNotes.title.tasksOfTiedEmails',
    '(tasks the platform wrote as this run tied their emails)',
  ),
  wording(
    'runNotes.title.quoteLines',
    '(quote lines the platform copied from their opportunity products)',
  ),
  wording(
    'runNotes.title.contactRoles',
    '(contact roles the platform wrote with their opportunities)',
  ),
  wording(
    'runNotes.title.personContacts',
    '(contacts the platform wrote with the person accounts)',
  ),
  wording(
    'runNotes.title.contactsNotChecked',
    'Not checked: whether their contacts have an account in the target',
  ),
  wording('runNotes.title.heldNotChecked', 'Not checked: which of them the target holds already'),

  // Record types, and the values each takes.
  wording('runNotes.title.recordTypeDefault', '(record type {{type}} → the default)'),
  wording('runNotes.title.recordType', '(record type {{type}} → {{to}})'),
  wording(
    'runNotes.title.picklistsUnread',
    `(picklist values of record type {{type}} could not be read${FROM_THE_FIELDS}`,
  ),
  wording(
    'runNotes.title.picklistsNotGiven',
    `(picklist values of record type {{type}} not given for {{fields}}${FROM_THE_FIELDS}`,
  ),

  // Files.
  wording('runNotes.title.files', '(files)'),
  wording('runNotes.title.filesLatest', '(latest versions of the files)'),
  wording('runNotes.title.filesAfter', '(files after {{id}})'),
  wording('runNotes.title.linksOfFiles', '(links of {{count}} files)'),
  wording('runNotes.title.linksInScope', '(links of the records in scope)'),
  wording('runNotes.title.attachmentsInScope', '(attachments of the records in scope)'),

  // The calls of a write, and the jobs.
  wording('runNotes.title.notWritten.inJob', `${JOB}: ${NOT_WRITTEN}`),
  wording('runNotes.title.notWritten.byRest', `${BY_REST}: ${NOT_WRITTEN}`),
  wording('runNotes.title.notWritten.inCall', `${CALL}: ${NOT_WRITTEN}`),
  wording('runNotes.title.notWritten.sentAgain', `${AGAIN}: ${NOT_WRITTEN}`),
  wording('runNotes.title.mayBeWritten.inJob', `${JOB}: ${MAY_BE_WRITTEN}`),
  wording('runNotes.title.mayBeWritten.byRest', `${BY_REST}: ${MAY_BE_WRITTEN}`),
  wording('runNotes.title.mayBeWritten.inCall', `${CALL}: ${MAY_BE_WRITTEN}`),
  wording('runNotes.title.mayBeWritten.sentAgain', `${AGAIN}: ${MAY_BE_WRITTEN}`),
  wording('runNotes.title.callFailed', '{{apiName}} batch failed'),
  wording('runNotes.title.jobNoId', 'Bulk API job (the org gave no id)'),
  wording('runNotes.title.job', 'Bulk API job {{recordId}}'),
  wording('runNotes.title.jobLost', '{{apiName}}: a Bulk API job of {{count}} updates was lost'),
  wording('runNotes.title.sentSmaller', '{{apiName}}: {{count}} records sent {{limit}} at a time'),
  wording(
    'runNotes.title.updatesSentSmaller',
    '{{apiName}}: {{count}} lookup updates sent {{limit}} at a time',
  ),
  wording(
    'runNotes.title.refusedForLimit',
    '{{apiName}}: {{count}} records refused for a Salesforce limit',
  ),
  wording(
    'runNotes.title.updatesRefusedForLimit',
    '{{apiName}}: {{count}} lookup updates refused for a Salesforce limit',
  ),

  // Lookups filled in once every record is written.
  wording('runNotes.title.lookupsNotSent', '{{objects}}: {{count}} lookup[|s] not sent'),
  wording('runNotes.title.lookupsNotSeen', '{{apiName}}: {{count}} lookup[|s] not looked at'),
  wording('runNotes.title.lookupsEmpty', '{{apiName}} ({{count}} lookup[|s] empty in the target)'),
  wording(
    'runNotes.title.lookupNotSetOnMore',
    '{{apiName}} {{recordIds}} and {{count}} more: {{field}} not set',
  ),
  wording('runNotes.title.lookupNotSet', '{{apiName}} {{recordIds}}: {{field}} not set'),
  wording('runNotes.title.lookupOnMore', '{{recordIds}} and {{count}} more: {{field}}'),
  wording(
    'runNotes.title.lookupsLeft',
    '{{apiName}} ({{count}} lookup[|s] left as [it is|they are])',
  ),

  // Records left a draft, archived, or left out.
  wording('runNotes.title.leftDrafts', '{{apiName}} ({{count}} left as [a draft|drafts])'),
  wording('runNotes.title.pastDraft', '{{apiName}} ({{count}} past Draft in the target)'),
  wording('runNotes.title.notSeen', '{{apiName}} ({{count}} not looked at)'),
  wording('runNotes.title.moreOfThem', '{{apiName}} ({{count}} more)'),
  wording('runNotes.title.more', '{{count}} more'),
  wording('runNotes.title.archived', '{{apiName}}: {{count}} archived in the source org'),
  wording(
    'runNotes.title.pastTheGraph.atLeast',
    '{{apiName}}: at least {{count}} left out, past the graph',
  ),
  wording('runNotes.title.pastTheGraph.counted', '{{apiName}}: {{count}} left out, past the graph'),
  wording(
    'runNotes.title.pastTheGraph.notCounted',
    '{{apiName}}: left out, past the graph, not counted',
  ),
  wording(
    'runNotes.title.leftOut.atLeastUnder',
    '{{apiName}}: at least {{count}} left out under {{field}}',
  ),
  wording('runNotes.title.leftOut.atLeast', '{{apiName}}: at least {{count}} left out'),
  wording('runNotes.title.leftOut.under', '{{apiName}}: {{count}} left out under {{field}}'),
  wording('runNotes.title.leftOut.counted', '{{apiName}}: {{count}} left out'),
  wording(
    'runNotes.title.leftOut.underNotCounted',
    '{{apiName}}: left out under {{field}}, not counted',
  ),
  wording('runNotes.title.leftOut.notCounted', '{{apiName}}: left out, not counted'),
  wording(
    'runNotes.title.notUnder.atLeast',
    '{{apiName}}: at least {{count}} left out, not read under {{parents}}',
  ),
  wording(
    'runNotes.title.notUnder.notCounted',
    '{{apiName}}: left out, not read under {{parents}}, not counted',
  ),
  wording(
    'runNotes.title.notUnder.counted',
    '{{apiName}}: {{count}} left out, not read under {{parents}}',
  ),
  wording(
    'runNotes.title.byFilter.atLeast',
    '{{apiName}}: at least {{count}} left out by its filter',
  ),
  wording('runNotes.title.byFilter.notCounted', '{{apiName}}: left out by its filter, not counted'),
  wording('runNotes.title.byFilter.counted', '{{apiName}}: {{count}} left out by its filter'),
  // Of the rows the run before was still to write.
  wording('runNotes.title.due.noLongerRead', '{{apiName}}: {{count}} no longer read'),
  wording(
    'runNotes.title.due.notNamed',
    '{{apiName}}: {{count}} left by the run before, not named',
  ),

  // How many records hold a lookup, a record type or a value.
  wording('runNotes.title.records.every', `every {{noun:nouns}} ${RECORDS}`),
  wording(LOOKUP_AT, `{{field}} → {{noun:nouns}} ${RECORDS}`),
  wording('runNotes.title.records.empty', `{{field}} empty ${RECORDS}`),
  wording('runNotes.title.records.noMatch', `{{field}} with no match in the target ${RECORDS}`),
  wording(
    'runNotes.title.records.noAddress',
    `{{field}} not held by the email in the target ${RECORDS}`,
  ),
  wording('runNotes.title.records.namedBy', `named by {{field}} ${RECORDS}`),
  wording('runNotes.title.records.of', `{{field}} ${RECORDS}`),
];

const LISTS = { nouns: RUN_NOUNS };

/** A lookup at an object, by its name in the org: `OwnerId → User` is not at the noun `user`. */
const AT_AN_OBJECT = / → [A-Z]\w* \([\d,]+ records?\)$/;
const TITLES_OF_OBJECTS = TITLES.filter(({ keys }) => !keys.includes(LOOKUP_AT));

/**
 * What the title of a line of a clone's results says, when the run gave it.
 *
 * @param text - The title: a lookup and its records, a call, the files.
 * @returns Its words, or nothing for the name of one record.
 */
export function runTitleWords(text: string): SyncNoteWords | undefined {
  const words = wordsIn(text, AT_AN_OBJECT.test(text) ? TITLES_OF_OBJECTS : TITLES, LISTS);
  // A title is one phrase: two in a row are values that happen to read alike.
  return words?.length === 1 ? words[0] : undefined;
}

/** Every key the panel must hold words under for a title. */
export function runTitleKeys(): string[] {
  return [...new Set(TITLES.flatMap(({ keys }) => keys))].sort();
}

/** Every wording of a title: read against what the run writes. */
export function runTitleWordings(): readonly string[] {
  return [...TITLES, ...RUN_NOUNS].map(({ said }) => said);
}

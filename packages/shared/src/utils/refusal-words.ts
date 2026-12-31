/**
 * What SandForge refuses a request or leaves an object out for, as the
 * extension writes it, for the page to say it in its own language: a page
 * showed the English it came in, in every one. The command line and the log
 * keep the English.
 *
 * Each of these stands on a page of its own, with no code beside it. A refusal
 * that has one, or a module that has its own list, is worded there. A new
 * sentence of a file `refusalSources.test.ts` reads, in the extension, has its
 * wording here: the page shows one it does not know as it came.
 */
import { CONNECTION_LISTS, CONNECTION_SENTENCES } from './connection-notes.js';
import { DRAW_LISTS, NOT_DRAWN } from './draw-refusals.js';
import { NOT_A_KEY, RUN_FAILED } from './run-failures.js';
import { NO_APEX_CLASS, NOT_PLANNED, NOT_READ } from './unread-refusals.js';
import {
  wording,
  wordsIn,
  type SyncNoteWords,
  type Wording,
  type WordingLists,
} from './wordings.js';

/** What a scenario could not tell of its org, or did not do of its articles. */
const KNOWLEDGE: readonly Wording[] = [
  wording('refusals.caseStatusUnread', 'the org would not read its case statuses: {{why}}'),
  wording('refusals.noOpenStatus', 'the org has no case status that leaves a case open'),
  wording('refusals.noClosedStatus', 'the org has no case status that closes a case'),
  wording('refusals.draftStopped', 'Left a draft: the run was stopped before it was published.'),
  wording('refusals.draftNoId', 'Left a draft: {{_}} is not a record id.'),
  wording('refusals.draft', 'Left a draft: {{why}}'),
  wording('refusals.linkNoCase', 'Not linked: its case was not written.'),
  wording('refusals.linkNoArticle', 'Not linked: its article {{name}} was not written.'),
  wording(
    'refusals.linkUnread',
    'Not linked: the article of {{name}} could not be read back ({{why}}).',
  ),
  wording(
    'refusals.linkGone',
    'Not linked: the article of {{name}} could not be read back: the org no longer holds its version.',
  ),
  wording('refusals.linkStopped', 'Not linked: the run was stopped before it.'),
  wording('refusals.link', 'Not linked: {{why}}'),
  wording('refusals.runGoneHere', 'Nothing of this run is kept any more.'),
  wording(
    'refusals.runOrgGone',
    'The org this run wrote to is no longer connected to SandForge: reconnect it on the Organizations page, then write the test file again.',
  ),
  wording('refusals.runsNotKept', 'The runs are not kept in this window.'),
];

/** What a comparison or a deployment of Compare is refused for. */
const COMPARE: readonly Wording[] = [
  wording(
    'refusals.managed',
    'A managed package installed {{text}} in the source, and it owns them: untick them and validate again. Nothing was sent to the target.',
  ),
  wording(
    'refusals.notValidated',
    'No successful validation {{_}} is waiting in this window: validate the deployment, then deploy it. Nothing was deployed.',
  ),
  wording(
    'refusals.validatedElsewhere',
    'Validation {{_}} was run in another org than the one named. Nothing was deployed.',
  ),
  wording(
    'refusals.deploymentUnread',
    'Deployment {{quoted}} was sent, and its status could not be read {{number}} times in a row ({{why}}); it may go on in the target org, and Setup › Deployment Status follows it.',
  ),
  wording(
    'refusals.retrievalUnread',
    'Retrieval {{quoted}}: its status could not be read {{number}} times in a row ({{why}}); nothing was deployed.',
  ),
  wording(
    'refusals.deploymentRunning',
    'Deployment {{quoted}} was still {{deployState}} after {{number}} min; it goes on in the target org, and Setup › Deployment Status follows it.',
  ),
  wording(
    'refusals.retrievalRunning',
    'Retrieval {{quoted}} was still {{deployState}} after {{number}} min; nothing was deployed.',
  ),
  wording('refusals.retrievalFailed', 'Retrieval {{_}} from the source failed: {{why}}'),
  wording(
    'refusals.sourceCountsUnread',
    'The source org answered its record counts in no form known: nothing was compared.',
  ),
  wording(
    'refusals.targetCountsUnread',
    'The target org answered its record counts in no form known: nothing was compared.',
  ),
  wording(
    'refusals.targetCountsUnread',
    'The target org answered its record counts in no form known.',
  ),
];

/** What a schedule, a saved configuration or the history of Sync answers. */
const SCHEDULE: readonly Wording[] = [
  wording(
    'refusals.syncConfigGone',
    'Sync configuration not found: {{_}}. Save it from the Sync tab first.',
  ),
  wording(
    'refusals.cronUnreadable',
    'The schedule was not saved: SandForge cannot read the cron expression "{{quoted}}" ({{why}}).',
  ),
  wording(
    'refusals.cronFields',
    'a schedule takes five fields (minute, hour, day of the month, month, day of the week); this one has {{number}}',
  ),
  wording(
    'refusals.unknownZone',
    'The schedule was not saved. SandForge does not know the time zone "{{quoted}}".',
  ),
  wording(
    'refusals.noRunWithinYear',
    'The schedule was not saved. No date in the coming year matches this cron expression: a day of the month its months do not have, such as the 31st of February or April, never comes, and 29 February comes only once in four years.',
  ),
  wording('refusals.scheduleGone', 'Schedule not found: {{_}}'),
  wording('refusals.runGone', 'History entry not found: {{_}}'),
  wording(
    'refusals.nothingToReset',
    'This configuration is no longer saved: there is nothing to reset.',
  ),
];

/** What a Sync run is refused for. */
const SYNC: readonly Wording[] = [
  wording(
    'refusals.fieldTypes',
    "Field types do not match between the orgs, so the sync was not started and nothing was written: {{text}}. Map each field onto a field of a compatible type, convert the value with a transform, or leave the field out: Exclude as its mapping on the Field Mapping step, or in the object's excludedFields in a saved configuration.",
  ),
  wording(
    'refusals.sourceDescribe',
    'The source org described {{object}} in a shape field types cannot be compared on ({{why}}), so the sync was not started and nothing was written.',
  ),
  wording(
    'refusals.targetDescribe',
    'The target org described {{object}} in a shape field types cannot be compared on ({{why}}), so the sync was not started and nothing was written.',
  ),
  wording(
    'refusals.recordTypesUnread',
    'The record types of the two orgs could not be read, so none of these records was sent: {{why}}',
  ),
  wording('refusals.mayNotWrite', 'CRUD/FLS check failed for {{_}} on {{object}}: {{why}}'),
  wording(
    'refusals.personalDataUntold',
    '{{object}}: the target org did not describe its fields, so which of them hold personal data cannot be told, and the run anonymizes before it writes. Nothing of it was written.',
  ),
  wording(
    'refusals.sharedKey',
    'The target holds more than {{number}} records of {{object}} under the same few values of {{field}}: match the object on a field each record holds a value of its own in.',
  ),
  wording(
    'refusals.syncFilesNotSaved',
    'Files are copied by a saved configuration only: it keeps which file it copied where, so that running it again copies none of them twice. Save the configuration, then run it. Nothing was read or written.',
  ),
  wording(
    'refusals.syncFilesRecordUnread',
    'The record of the files this configuration copied could not be read ({{why}}), so a run could copy them a second time. Turn the files off, or save the configuration again under a new name. Nothing was read or written.',
  ),
  wording(
    'refusals.fileStorageUnread',
    'The file storage the target has left could not be read ({{why}}), so the files could not be measured against it. Nothing was written.',
  ),
  wording(
    'refusals.filesGainedUnread',
    '{{object}}: the files its records gained since the last run could not be looked up ({{why}}). Run it again, or turn the files off. Nothing was written.',
  ),
  wording(
    'refusals.filesUnread',
    '{{object}}: the files of its records could not all be looked up in the source ({{why}}). Run it again, or turn the files off. Nothing was written.',
  ),
  wording(
    'refusals.filesCopiedUnread',
    '{{object}}: the files an earlier run copied could not be looked up ({{why}}), so a run could copy them twice. Nothing was written.',
  ),
  wording(
    'refusals.deletedUntold',
    'whether {{number}} deleted {{object}} record(s) are related to those the run reads cannot be told, the {{text}} records not having been read whole. Narrow the filter of {{_}}, or raise the bound of the run (sandforge.sync.maxRecordsPerObject, --max-records-per-object on the command line; {{max}} at most).',
  ),
  wording(
    'refusals.deletedUntoldFilter',
    'whether {{number}} deleted {{object}} record(s) are related to those the run reads cannot be told, the {{text}} records not having been read whole. Narrow the filter of {{_}}.',
  ),
  wording('refusals.noCount', 'the source answered no count of {{object}}'),
];

/** What the removal or the verification of a Sync or a Seed run is refused for, a file it kept not read. */
const KEPT_RUN: readonly Wording[] = [
  wording(
    'refusals.runRemovalsUnread',
    'What the removals of the run {{_}} did is kept in {{file}}, which does not read ({{why}}). Put that file back as it was; without it, move it away, and the run is read as one no removal deleted anything of.',
  ),
  wording(
    'refusals.runFileUnread',
    '{{file}} is kept for the run {{_}} and does not read as the file of a run. Put that file back as it was, or use the version of SandForge that wrote it; without it, move it away, and the run is read as one no longer kept.',
  ),
  wording('refusals.notJson', 'it is not JSON'),
];

/** What a discovery or a clone of Forge is refused for. */
const FORGE: readonly Wording[] = [
  wording('refusals.notReady', 'Forge module is not initialized'),
  wording('refusals.notReady', 'Plan generator not configured'),
  wording('refusals.notReady', 'Compliance service not configured'),
  wording('refusals.notReady', 'Metadata diff service not configured'),
  wording('refusals.notReady', 'Target automation reader not configured'),
  wording('refusals.notReady', 'Target gap reader not configured'),
  wording('refusals.notReady', 'Migration services not available.'),
  wording('refusals.notReady', 'Pipeline Marketplace not available.'),
  wording(
    'refusals.noObjectForId',
    'No object found for record ID prefix "{{quoted}}". The ID may not belong to any accessible object in this org.',
  ),
  wording(
    'refusals.rootAccess',
    "Discovery starts from {{_}}, and no clone writes {{object}} records: users and their access are not data a copy carries. Start from a record of data; sandforge users gives the target's users a profile, permission sets, groups and queues.",
  ),
  wording(
    'refusals.rootFile',
    'Discovery starts from {{object}}, and a file goes with the record it hangs on, never as a record to start from: start from that record.',
  ),
  wording(
    'refusals.rootNeverCloned',
    "Discovery starts from {{_}}, and no clone writes {{object}} records: metadata, a record's history, feed or sharing rows, and the records the platform keeps for itself are not data a copy carries. Start from a record of data.",
  ),
  wording(
    'refusals.noFrom',
    'Could not parse object name from SOQL query. Ensure the query uses standard "SELECT ... FROM ObjectName" syntax.',
  ),
  wording(
    'refusals.leftOutMany',
    'The source org lists {{number}} objects a clone of the whole org leaves out, more than the {{max}} one graph says. Nothing was written. Clone the org in parts instead: a run from a record or from a query for each part.',
  ),
  wording(
    'refusals.tooManyObjects',
    'The source org holds records in {{number}} objects a clone of the whole org would take, more than the {{max}} one run writes. Nothing was written. Leave {{over}} of them out or more, or clone the org in parts instead: a run from a record or from a query for each part.',
  ),
  wording(
    'refusals.tooManyPairs',
    'The {{objects}} objects of the source org a clone of the whole org would take relate {{number}} pairs of objects, more than the {{max}} one run writes in order. Nothing was written. Clone the org in parts instead: a run from a record or from a query for each part.',
  ),
  wording(
    'refusals.rootMissing',
    'Cannot run scoped clone with root "{{quoted}}" missing from the graph. The root node was excluded or filtered out — re-include it before executing.',
  ),
  wording(
    'refusals.rootUnmeasured',
    'Cannot run scoped clone: root "{{quoted}}" could not be measured during discovery ({{why}}), and nothing was read or written. Run discovery again once the org answers for it; if it refuses again, the user the clone reads as may not read {{_}}: start from a record the user can read.',
  ),
  wording(
    'refusals.rootExcluded',
    'Cannot run scoped clone with root "{{quoted}}" excluded: the clone starts from its record, and the records that point at it would be written without it. Include it again, or clone from a query instead of a record.',
  ),
  wording('refusals.sampleBudget', 'No budget of the sample could be read. Nothing was written.'),
  wording(
    'refusals.stopAmbiguous',
    '{{number}} Forge operations are under way in this window, and the stop did not say which one it was for: nothing was stopped. Stop it from its own screen, or from Live Operations.',
  ),
  wording(
    'refusals.classificationUnread',
    'This session cannot read how the org classifies its fields.',
  ),
  wording('refusals.sourceUnread', 'This session cannot read the records of the source org.'),
  wording(
    'refusals.contactWithAccount',
    "Not copied: a person account's contact is written by the platform with its account, never on its own",
  ),
  wording(
    'refusals.forgeRunning',
    'Another Forge run is still under way in this window: start this one once it has ended. A run asked to stop ends once the step under way is done.',
  ),
  wording('refusals.notInForgeHistory', 'This run is no longer in the Forge history.'),
  wording(
    'refusals.orgWrittenNotKept',
    'This run was recorded before Forge kept the org it wrote to.',
  ),
  wording(
    'refusals.rehearsalProduction',
    '{{name}} is a production org, or an org SandForge cannot tell is a sandbox, a scratch org or a Developer Edition org: a rehearsal creates records in those only. Nothing was read or sent.',
  ),
  wording(
    'refusals.rehearsalRunning',
    'A rehearsal is already under way in this window: rehearse once it has ended.',
  ),
  wording(
    'refusals.rehearsalOverRun',
    'A Forge run is under way in this window: rehearse once it has ended.',
  ),
  wording(
    'refusals.rehearsalUnasked',
    'The rehearsal needed a confirmation, and there was no one to ask. Nothing was sent to the target.',
  ),
  wording(
    'refusals.rehearsalKept',
    'A rehearsal call was not rolled back: the {{_}} record(s) it created stay in the target ({{text}}). The rehearsal stopped there; delete them from the target.',
  ),
  wording(
    'refusals.rehearsalStopped',
    'The rehearsal was cancelled after {{_}} call(s), each rolled back whole: nothing stays in the target.',
  ),
  wording(
    'refusals.rehearsalUnsent',
    'The rehearsal was cancelled before its first call. Nothing was sent to the target.',
  ),
  wording('refusals.rehearsalAnswer', 'The target answered the rehearsal with no composite answer'),
  wording(
    'refusals.rehearsalAnswer',
    'The target answered {{_}} subrequests of the {{_}} the rehearsal sent',
  ),
  wording(
    'refusals.rehearsalAnswer',
    "The target ran the rehearsal's subrequests out of the order sent ({{_}}): no verdict can be read from it",
  ),
  wording(
    'refusals.rehearsalAnswer',
    'The target refused to read back the contact the platform wrote with a person account (status {{_}}): no verdict can be read past it',
  ),
  wording('refusals.rehearsalAnswer', 'The target answered {{_}} rows of the {{_}} a request sent'),
  wording(
    'refusals.rehearsalAnswer',
    'The target answered a request of the rehearsal with status {{_}}',
  ),
  wording(
    'refusals.rehearsalAnswer',
    'The target answered an update of the rehearsal with status {{_}}',
  ),
  wording(
    'refusals.rehearsalAnswer',
    'The target stopped the rehearsal at a request whose answer names no refusal',
  ),
];

/** What a seed, a clone of the Seed page or a filter is refused for. */
const SEED: readonly Wording[] = [
  wording('refusals.templateGone', 'Template not found: {{_}}'),
  wording('refusals.templateGone', 'Template "{{_}}" not found.'),
  wording(
    'refusals.fakerMethod',
    'Faker method "{{quoted}}" is not implemented: choose a method SandForge generates, or remove it from the field rule.',
  ),
  wording('refusals.circular', 'Circular dependency detected involving: {{object}}'),
  wording(
    'refusals.cycle',
    'Cycle detected among objects: {{text}}. {{links}} must be set when the record is created, so no object of the cycle can be written first.',
  ),
  wording(
    'refusals.sourceNotDescribed',
    '{{object}} could not be described in the source org: {{why}}',
  ),
  wording(
    'refusals.targetNotDescribed',
    '{{object}} could not be described in the target org: {{why}}',
  ),
  wording('refusals.noResult', 'The seed ended without a result.'),
  wording('refusals.whereTooLong', 'SOQL WHERE clause too long ({{number}} > {{max}} chars)'),
  wording(
    'refusals.badWhere',
    'Invalid SOQL WHERE clause: "{{filter}}". A WHERE clause may only filter: no LIMIT, OFFSET, ORDER BY, GROUP BY, HAVING, FOR, WITH, ALL ROWS, subquery or DML keyword, no semicolon or comment, and every parenthesis and quote closed.',
  ),
  wording(
    'refusals.badOrderBy',
    'Invalid SOQL ORDER BY clause: "{{filter}}". Only field names, optional ASC/DESC and optional NULLS FIRST/LAST are allowed (no LIMIT, OFFSET, FOR UPDATE or subquery).',
  ),
  wording(
    'refusals.badApiName',
    'Invalid Salesforce API name: "{{quoted}}". Must start with a letter, contain only alphanumeric characters and underscores, and be at most 255 characters.',
  ),
];

/** What a scenario's test file is refused for, and what it leaves out. */
const AGENT_TESTS: readonly Wording[] = [
  wording('refusals.agentAbsent', '"{{quoted}}" is not one of this org\'s agents'),
  wording('refusals.topicAbsent', '"{{quoted}}" is not a topic of the agent {{name}}'),
  wording('refusals.packTopicUnknown', '"{{quoted}}" is not a topic of the scenario'),
  wording(
    'refusals.actionNotOfTopic',
    '"{{quoted}}" is not an action of the topic {{name}}, which the agent answers "{{text}}" from',
  ),
  wording('refusals.actionAbsent', '"{{quoted}}" is not an action of the agent {{name}}'),
  wording(
    'refusals.topicUnmatched',
    'The topic "{{quoted}}" of the scenario is matched to no topic of the agent',
  ),
  wording('refusals.noTestLeft', 'No test of the scenario is left to write: {{tests:leftOut}}'),
  wording(
    'refusals.noGuardTopic',
    '"{{text}}" is on no topic of the scenario, and no topic of the agent is chosen to decline it: the test is left out',
  ),
  wording(
    'refusals.caseNotWritten',
    'The case {{text}} the test is about was not written by the run: the test is left out',
  ),
  wording('refusals.packNotOfRun', 'The run was seeded from the scenario {{text}}, not {{name}}'),
  wording(
    'refusals.packChanged',
    'The scenario {{text}} has changed since the run: its tests would be about subjects and addresses no record of the run holds',
  ),
  wording(
    'refusals.packChanged',
    'The scenario {{text}} this run was seeded from is no longer in the workspace as it was: its tests would be about subjects and addresses no record of the run holds.',
  ),
  wording('refusals.noWorkspace', 'Open a folder in VS Code: the test file is written into it.'),
  wording(
    'refusals.noCompanion',
    'This run kept no companion file: it was not seeded from a scenario, or it wrote no open case for a test to be about.',
  ),
  wording('refusals.companionNotJson', '{{file}} is not JSON'),
  wording('refusals.companionOfAnother', '{{file}} is the companion of the run {{_}}, not {{_}}'),
  wording('refusals.catalogUnread', 'The org would not read {{object}}: {{why}}'),
];

/** What an Autopilot scan, fit or run is refused for. */
const AUTOPILOT: readonly Wording[] = [
  wording(
    'refusals.chooseObjects',
    'Choose the objects to copy: a scan starts from them, and with none chosen it would describe and count every object of the org.',
  ),
  wording(
    'refusals.scanFirst',
    'Autopilot: no scanned connections available. Run scan-schema before execute.',
  ),
  wording(
    'refusals.fitReadCut',
    'the read of {{object}} stopped at {{number}} of the {{max}} records the plan copies, and a fit would choose among those alone: copy fewer records per object, then fit again',
  ),
  wording(
    'refusals.noFieldsGiven',
    'This plan anonymizes every personal field, and the run was not given the fields of its source: its one-line texts would go unread. Nothing was written.',
  ),
];

/** What a file to import is refused for. */
const MIGRATION: readonly Wording[] = [
  wording('refusals.pathEmpty', 'Invalid import path: path is empty.'),
  wording(
    'refusals.pathNotAbsolute',
    'Invalid import path: "{{_}}" is not absolute. Pick a file inside the workspace or your home directory.',
  ),
  wording(
    'refusals.pathExtension',
    'Invalid import path: "{{quoted}}" is not a supported extension (expected {{text}}).',
  ),
  wording(
    'refusals.pathOutside',
    'Invalid import path: the file must be inside an open workspace folder or your home directory.',
  ),
  wording(
    'refusals.fileTooLarge',
    'Import file is too large: {{size}} MB exceeds the {{max}} MB limit. Split the file into smaller chunks and retry.',
  ),
];

/** What an import of a configuration left out. */
const PROFILE: readonly Wording[] = [
  wording('refusals.categoryEmpty', 'Category "{{_}}" has no data, skipped.'),
  wording(
    'refusals.keyNotOfCategory',
    'Key "{{quoted}}" does not match expected prefix "{{_}}" for category "{{_}}", skipped.',
  ),
  wording('refusals.keyThere', 'Key "{{quoted}}" already exists, skipped.'),
  wording(
    'refusals.pipelineOver',
    'Pipeline "{{quoted}}" was written over: confirm its Rewind [step|steps] again.',
  ),
  wording('refusals.noTemplates', 'Key "{{quoted}}" holds no list of templates, skipped.'),
  wording('refusals.entryNoId', 'An entry of "{{quoted}}" has no id, skipped.'),
  wording('refusals.templateThere', 'Forge template "{{quoted}}" already exists, skipped.'),
];

/** An org this window does not hold, or cannot open. */
const ORG: readonly Wording[] = [
  wording('refusals.orgGone', 'No registered org has the id "{{_}}".'),
  wording('refusals.orgGone', 'Unknown org: {{_}}'),
  wording('refusals.orgGone', 'Org not found: {{_}}'),
  wording('refusals.orgGone', 'The org asked for is not registered in this window.'),
  wording('refusals.orgGone', 'No connection to the org in this window.'),
  wording('refusals.orgGone', 'No connection for the org {{_}}.'),
  wording(
    'refusals.noCredentials',
    'No credentials for org "{{name}}" ({{_}}). Reconnect the org.',
  ),
  wording(
    'refusals.jobsNotHttps',
    'Cannot open Apex Jobs for "{{name}}": its instance URL must use HTTPS, got "{{_}}".',
  ),
  wording(
    'refusals.jobsNotHttps',
    'Cannot open "{{name}}": its instance URL must use HTTPS, got "{{_}}".',
  ),
  wording(
    'refusals.jobsNoUrl',
    'Cannot open Apex Jobs for "{{name}}": its instance URL is not a valid URL.',
  ),
  wording('refusals.jobsNoUrl', 'Cannot open "{{name}}": its instance URL is not a valid URL.'),
  wording('refusals.pageNotOpened', 'VS Code did not open the page.'),
  wording('refusals.signInCancelled', 'Sign-in cancelled.'),
];

/** Why the preview of a rewind could not read an object. */
const CHECKPOINT: readonly Wording[] = [
  wording('refusals.newestUnread', 'Its newest record was not read.'),
  wording('refusals.changesUnread', 'Its changes were not read.'),
  wording('refusals.describeUnread', 'Its describe was not read.'),
  wording('refusals.describeUnread', 'The describe of {{_}} does not read as one.'),
  wording('refusals.describeRefused', 'The org did not answer the describe of {{_}}: {{why}}'),
  wording(
    'refusals.linksUnread',
    'The links of its files to the records of the checkpoint could not be read: {{why}}',
  ),
  wording(
    'refusals.binUnread',
    'The checkpoint’s list of what {{_}} held in the recycle bin is not on this machine.',
  ),
  wording(
    'refusals.parentsNotAll',
    '{{user}} no longer has View All and Modify All on every record {{_}} hangs from',
  ),
  wording(
    'refusals.parentsNotAll',
    '{{user}} no longer has View All and Modify All on every record {{_}} hangs from ({{_}})',
  ),
  wording(
    'refusals.parentsNotAll',
    "{{user}} doesn't have View All and Modify All on every record {{_}} hangs from",
  ),
  wording(
    'refusals.parentsNotAll',
    "{{user}} doesn't have View All and Modify All on every record {{_}} hangs from ({{_}})",
  ),
  wording(
    'refusals.allDataNeeded',
    "{{user}} doesn't have View All Data and Modify All Data, which tasks and events need: Salesforce has no View All for activities",
  ),
  wording(
    'refusals.allDataNeeded',
    "{{user}} doesn't have View All Data and Modify All Data, which products and price books need: Salesforce has no View All or Modify All for them",
  ),
  wording(
    'refusals.allDataNeeded',
    "{{user}} doesn't have View All Data and Modify All Data, which files need: nothing else proves who sees every file",
  ),
  wording(
    'refusals.allDataNeeded',
    "{{user}} doesn't have View All Data and Modify All Data, which custom settings need: no permission on an object proves who sees and writes every row",
  ),
  wording('refusals.noLongerAll', '{{user}} no longer has View All and Modify All on {{_}}'),
  wording('refusals.notAll', "{{user}} doesn't have View All and Modify All on {{_}}"),
];

/** What a file of the sas, or a pilot load of Frozen, is refused for. */
const FROZEN: readonly Wording[] = [
  wording(
    'refusals.orgUnsaid',
    '{{name}} did not say which org it is: nothing was read or written.',
  ),
  wording('refusals.userUnsaid', '{{name}} did not say which user the replay writes as.'),
  wording('refusals.previewStopped', 'The removal preview stopped before it was through.'),
  wording(
    'refusals.extractionTimeout',
    'The extraction ran out of its {{number}} minutes and stopped, and nothing was written: it reads every record of the roots the selection kept, so run again it would stop again. Keep fewer roots: lower the budget in the configuration, or narrow the axes, then run the selection and the extraction again.',
  ),
  wording(
    'refusals.noDataset',
    'No frozen dataset found at {{file}} — run a selection (frozen:select) then an extraction (frozen:extract) first.',
  ),
  wording('refusals.noDataset', 'No frozen dataset at {{file}}: it holds no manifest.json.'),
  wording('refusals.datasetVersion', 'version must be semver, got {{_}}'),
  wording('refusals.manifestOdd', 'status must be "frozen", got {{_}}'),
  wording('refusals.manifestOdd', 'frozenAt is required'),
  wording('refusals.manifestOdd', 'source.orgId and source.decisionDate are required'),
  wording(
    'refusals.manifestOdd',
    'saltFingerprint must be 12 lowercase hex chars of the salt SHA-256',
  ),
  wording('refusals.manifestOdd', 'rulesVersion must be semver, got {{_}}'),
  wording('refusals.manifestOdd', 'volumetry.budgetMax and volumetry.measured are required'),
  wording('refusals.manifestOdd', 'controls.nonReidentification is required'),
  wording('refusals.manifestOdd', 'controls.author and controls.date are required'),
  wording('refusals.manifestOdd', 'coverage, when present, needs {{_}}'),
  wording('refusals.manifestOdd', 'Manifest must be a JSON object'),
  wording('refusals.manifestOdd', 'The manifest of the dataset at {{_}} stamps no version.'),
  wording('refusals.selectionOdd', 'Invalid selection file at {{file}} (expected fileVersion 1)'),
  wording(
    'refusals.contractOdd',
    'Invalid counting contract at {{file}}: version 1 with objects expected',
  ),
  wording(
    'refusals.mappingOdd',
    'The mapping of the loads of this sas, {{file}}, does not read as JSON: a write of it was cut short. Put back a copy of it from a backup of the sas; without one, move it out of the sas: the loads it recorded are then no longer known, and the records they created stay in the org until you delete them or refresh the sandbox.',
  ),
  wording(
    'refusals.mappingUnread',
    'The mapping of the loads of this sas, {{file}}, holds what does not read: {{why}}. The next write of it would lose that. Put back a copy of it from a backup of the sas; without one, move it out of the sas: the loads it recorded are then no longer known, and the records they created stay in the org until you delete them or refresh the sandbox.',
  ),
  wording('refusals.journalUnread', 'The journal {{file}} of a load could not be read'),
  wording(
    'refusals.axisAlias',
    'Axis "{{quoted}}" query must alias its grouped value as axisValue (e.g. {{text}})',
  ),
  wording(
    'refusals.tokensMissing',
    'Query template references token(s) without a value: {{text}}. Token values (ID lists, date bounds) must be provided from the sas at execution time.',
  ),
  wording('refusals.tokensOdd', 'Token file {{file}} must contain a JSON object'),
  wording('refusals.tokensOdd', 'Invalid token name {{_}} in {{file}}'),
  wording('refusals.tokensOdd', 'Token {{_}} in {{file}} must be a string'),
  wording(
    'refusals.pilotNoRoot',
    'Pilot mode requires config.rootObjectApiName (the business-folder root object).',
  ),
  wording(
    'refusals.pilotRootGone',
    'Pilot root {{_}} not found in {{object}} records ({{_}} in dataset). Provide pilot.rootReferenceId of an existing root record.',
  ),
  wording(
    'refusals.placeholderLocked',
    'Placeholder insert failed for required lookup {{lookup}} on {{object}}: {{why}}. Load again once what holds the record lets go of it.',
  ),
  wording(
    'refusals.placeholderRefused',
    'Placeholder insert failed for required lookup {{lookup}} on {{object}}: {{why}}. Fix the target org configuration and retry.',
  ),
  wording('refusals.rulesNotFile', '{{file}} is not a file: no rules file can be written there.'),
  wording('refusals.rulesOdd', 'Invalid rules file:'),
  wording('refusals.rulesOdd', 'Invalid rules file'),
  wording('refusals.rulesNoObject', 'Rules file must be a JSON object'),
  wording('refusals.rulesNoVersion', 'rulesVersion is required and must be semver (e.g. "1.0.0")'),
  wording('refusals.rulesNone', 'rules is required and must be an object keyed by "Object.Field"'),
  wording('refusals.ruleKey', '"{{quoted}}": key must match "ObjectApiName.FieldApiName"'),
  wording(
    'refusals.ruleNoGenerator',
    '"{{quoted}}": rule must be an object with a "generator" property',
  ),
  wording(
    'refusals.ruleGenerator',
    '"{{quoted}}": unknown generator {{name}} (supported: {{text}})',
  ),
  wording(
    'refusals.ruleKeep',
    '"{{quoted}}": generator "keep" requires "approved": true (explicit human review)',
  ),
  wording(
    'refusals.jsonAt',
    '{{text}} in JSON at position {{_}} (line {{number}} column {{over}})',
  ),
];

/**
 * What a load of the Frozen page is refused for before it writes: the records
 * of earlier loads a reload would delete or leave, the call one of them left
 * open. And what one that failed part way left in the target, which follows
 * why it failed.
 */
const FROZEN_LOAD: readonly Wording[] = [
  wording(
    ['refusals.leavesRecords', 'refusals.nothingWritten'],
    'A removal of the loads this reload replaces would leave {{number}} of their records in the org — {{items:leaves}}: loaded again, the dataset would stand beside them, and the reload would delete what was changed since, and what stays under them along with them. Nothing was written.',
  ),
  wording(
    'refusals.leaveThem',
    "To delete nothing of anyone's, delete the records of the load with a removal that is not told to include these: it leaves them, with what was changed and added since. Then load the dataset without reloading: it stands beside them.",
  ),
  wording(
    'refusals.deactivateThem',
    'Or, for {{apiNames}}, deactivate what stays under them and is still active ({{items:deactivated}}): the reload then keeps each in place with what it hangs from, beside the one it writes.',
  ),
  wording(
    'refusals.takeThem',
    'Or delete the records of the load first with these — those changed since, and what was added under them since, are deleted too when the removal is told to include them, whoever changed or made them — then load the dataset again.',
  ),
  wording(
    ['refusals.loadUnrecorded', 'refusals.nothingWritten'],
    'A load recorded before loads kept what they created is in this sas: which of its records it created cannot be told, and a reload leaves in place those it may have linked, so it would not replace that load whole, and no removal deletes it. Refresh the sandbox to start again from its copy, or find the records the loading user created that day and delete them yourself, then load without reloading. Nothing was written.',
  ),
  wording(
    'refusals.takenAlong',
    '[This reload finds in the target|It finds] {{number}} record(s) that its purge would delete along with what the loads before it created — {{items:found}}: the target deletes them with the record they hang from, which the reload does not find again, and the load would then write against records no longer there.',
  ),
  wording(
    'refusals.cutLoose',
    '[This reload finds in the target|It finds] {{number}} record(s) whose lookup names a record its purge deletes — {{items:found}}: the target empties such a lookup, or refuses the delete, and the reload does not find that record again, so they would stand without it.',
  ),
  wording(
    'refusals.onDeactivated',
    '[This reload finds in the target|It finds] {{number}} record(s) whose lookup names a record its purge deactivates — {{items:found}}: the reload does not find that record again and writes another in its place, so they would stay on the deactivated one.',
  ),
  wording(
    ['refusals.giveThemKeys', 'refusals.giveAccountKeys'],
    "Give the records they [hang from or name|hang from|name] identity keys too — for a person account's contact, give them to Account, with which the reload finds it —, so that the reload finds them again, or delete first, with a removal, what the load created, then load the dataset again.",
  ),
  wording(
    'refusals.giveThemKeys',
    'Give the records they [hang from or name|hang from|name] identity keys too, so that the reload finds them again, or delete first, with a removal, what the load created, then load the dataset again.',
  ),
  wording(
    'refusals.loadCallOpen',
    'An earlier load of this sas into {{org}} [stopped during a call|left a call no answer came back for]: {{items:loadCall}}. {{_}} may hold records of it whose ids never came back, in no file: this load would write them a second time.',
  ),
  wording(
    'refusals.loadElsewhere',
    'A load of this sas into {{org}} is under way elsewhere, or its process ended and another took its id: {{items:loadProcess}}. What it sends cannot be told while that process runs.',
  ),
  wording(
    'refusals.loadElsewhereWay',
    'Load again once that load has ended. If no window or command line of yours runs it, that process is another program that took its id: restart this machine, end that program, or wait: once its journal has had no new line for 24 hours, the load is read as one that stopped, and named, whatever runs under that id.',
  ),
  wording(
    ['refusals.loadCallsUnread', 'refusals.nothingWritten'],
    'The calls the earlier loads of this sas into {{org}} were under way when they stopped could not be read ({{why}}): one of them may have left records in {{_}} that no file names, which this load would write a second time. Nothing was written.',
  ),
  wording(
    ['refusals.loadJobJoined', 'refusals.loadAgainToGoOn'],
    '{{items:jobJoined}}, which this reload deletes with the rest. Nothing was written: load again to go on.',
  ),
  wording(
    'refusals.loadTooMany',
    'This load would insert {{number}} record(s), more than the {{max}} it may: nothing was written. Its dry run counts them per object: to load them all, give a bound that holds them (--max-total).',
  ),
  wording('refusals.guardStopped', 'Production guard refused {{_}} on {{object}}: {{why}}'),
  wording('refusals.guardNotConfirmed', 'confirmation declined'),
  wording('refusals.loadFailedEarly', 'The load failed before it had written the whole dataset.'),
  wording(
    'refusals.loadFailedBoth',
    'The load failed after it had created {{number}} record(s) ({{text}}) and deleted {{over}} record(s) that earlier loads created.',
  ),
  wording(
    'refusals.loadFailedCreated',
    'The load failed after it had created {{number}} record(s) ({{text}}).',
  ),
  wording(
    'refusals.loadFailedDeleted',
    'The load failed after it had deleted {{number}} record(s) that earlier loads created.',
  ),
  wording('refusals.loadStillToWrite', 'Still to write ({{text}}).'),
  wording('refusals.loadStillToSet', 'Lookups still to set ({{text}}).'),
  wording(
    'refusals.loadStatusesToSet',
    'Statuses still to set, the records created still drafts ({{text}}).',
  ),
  wording(
    'refusals.loadKept',
    'What it created is kept in the mapping: a removal deletes it, and a reload deletes it or finds it again.',
  ),
  wording('refusals.reloadWritesAll', 'The reload then writes the whole dataset.'),
  wording(
    'refusals.earlierLoadsKept',
    'What the earlier loads created and it did not delete is still named in the mapping, for a removal or the next reload.',
  ),
  wording(
    'refusals.loadNotKept',
    'The mapping could not be written, and nothing names what it created — no removal or reload will find it: {{why}}',
  ),
  wording('refusals.mappingNotWritten', 'The mapping could not be written: {{why}}'),
  // How the calls of `refusals.loadCallOpen` are settled, by the card of their load.
  wording('refusals.loadWays', '{{items:loadWay}}.'),
];

/** What a schedule or a step of a pipeline is refused for, or stopped at. */
const STARTED: readonly Wording[] = [
  wording(
    'common.refusal.seedWriteDeclined',
    'The seed was cancelled before it wrote anything. Nothing was written.',
  ),
  wording(
    'refusals.seedSimulationStopped',
    'The simulation of the seed was stopped before it said what the seed would meet. Nothing was written.',
  ),
  wording('refusals.syncDeclined', 'Pipeline sync cancelled (confirmation declined).'),
  wording('refusals.syncDeclined', 'Scheduled sync cancelled (confirmation declined).'),
  wording('refusals.syncConfigOdd', 'Pipeline sync config failed validation: {{why}}'),
  wording('refusals.syncConfigOdd', 'Scheduled sync config failed validation: {{why}}'),
  wording(
    'refusals.syncsUnderWay',
    'Scheduled sync skipped: {{_}} execution(s) already in flight (max {{max}})',
  ),
  wording('common.refusal.guardBlocked', 'Operation blocked by Production Guard: {{reason}}'),
];

/** Why a Frozen selection found no root for a combination. */
const SELECTION: readonly Wording[] = [
  wording('refusals.noCandidate', 'no candidate record'),
  wording('refusals.noEdgeCase', 'no record matches the edge-case marker'),
  wording(
    'refusals.noneHealthyLast',
    'no healthy candidate among the {{number}} probed (limit {{max}}) — last: {{why}}',
  ),
  wording(
    'refusals.noneHealthy',
    'no healthy candidate among the {{number}} probed (limit {{max}})',
  ),
  // What the last of them lacked, said in its turn.
  wording('refusals.noneInDossier', 'no {{apiName}} record in this dossier'),
  wording('refusals.dossierUnread', 'extraction failed: {{why}}'),
];

/** What stops a run before it writes, or part way: sentences its run builds from what it counted. */
const RUNS: readonly Wording[] = [
  // Why the classification of an object stands unread, when the org refused nothing.
  wording('refusals.noFieldListed', 'the org listed no field there'),
  wording('refusals.nothingWritten', 'Nothing was written.'),
  wording('refusals.nothingReadWritten', 'Nothing was read or written.'),
  wording('refusals.runDeclined', 'The sync was cancelled before it wrote anything.'),
  wording(
    'refusals.noOneToAsk',
    'The sync needed a confirmation before it wrote, and there was no one to ask.',
  ),
  wording(
    'refusals.runningInCode',
    '"{{name}}" is already running into this org: a run in VS Code started at {{until}} (process {{job}} on {{text}}) has not ended, and both would create the same records. Nothing was written. Run this one again once that run ends, or cancel that run first: in Live Operations on the Monitor page.',
  ),
  wording(
    'refusals.runningInShell',
    '"{{name}}" is already running into this org: a run from the command line started at {{until}} (process {{job}} on {{text}}) has not ended, and both would create the same records. Nothing was written. Run this one again once that run ends, or cancel that run first: with Ctrl+C where it runs.',
  ),
  wording(
    'refusals.earlierUnread',
    'What earlier runs of this configuration copied could not be read ({{why}}), and {{apiNames}} [is|are] inserted: the records they copied would be copied a second time.',
  ),
  wording(
    'refusals.earlierNotFound',
    'What earlier runs of this configuration copied could not be looked up in the target ({{why}}), so nothing was written.',
  ),
  wording(
    'refusals.ruleNoField',
    'The rule[|s] {{text}} name[s|] no field: open the configuration and pick [its field|their fields]. Without one [it|each] would change every field of every record, record types and lookups among them.',
  ),
  wording(
    'refusals.rulePattern',
    'The rule[|s] {{text}} [has a pattern that is no regular expression|have patterns that are no regular expressions]: open the configuration and correct [it|them], or remove the rule[|s]. Run, [it|each] would stop the run at [that|its] object before any of its records is written.',
  ),
  wording('refusals.cancelledBefore', 'Cancelled before {{apiNames}} [was|were] synced.'),
  wording('refusals.cancelledRun', 'Cancelled.'),
  wording(
    'refusals.cancelledPersons',
    'Cancelled before {{number}} person account[ was|s were] given the fields of [its|their] contact: the next run gives them.',
  ),
  wording(
    'refusals.cancelledFiles',
    'Cancelled while the files of {{apiName}} were copied: those copied stay in the target, the others are copied by the next run.',
  ),
  wording(
    'refusals.filesPastStorage',
    'The files to copy take {{total}} and the target has {{left}} of file storage left. Lower the largest file or the most a run copies, or leave the files out.',
  ),
  wording(
    'refusals.uncounted',
    'The records to write could not be counted ({{why}}), so nothing was written.',
  ),
  wording(
    'refusals.heavyRead',
    'Salesforce gave up on the count: filter the object on an indexed field (CreatedDate, SystemModstamp, Id, Name or an External ID) or on a narrower range of CreatedDate, then run it again. A user with View All Data reads the source without its sharing, which is what slows such a count most.',
  ),
  wording(
    'refusals.keyRewritten',
    "{{number}} {{apiName}} record[|s] an earlier run {{how:rewritten}} ({{files}}) [no longer holds|no longer hold|does not hold|do not hold] the source's value in {{apiNames}}: matched on it, [it|each] would be written a second time. Match {{_}} on a field no run {{_}}, such as an External ID; or {{way:way}}, then run again.",
  ),
  wording(
    'refusals.earlierStopped',
    'An earlier run of this configuration into this org stopped part way, and {{apiNames}} [is|are] inserted: what it left there would be copied a second time.',
  ),
  wording(
    'refusals.earlierBroke',
    'An earlier run of this configuration into this org ended after a call that broke once it was out, and {{apiNames}} [is|are] inserted: what it left there would be copied a second time.',
  ),
  wording(
    'refusals.earlierBoth',
    'Earlier runs of this configuration into this org stopped part way, or ended after a call that broke once it was out, and {{apiNames}} [is|are] inserted: what it left there would be copied a second time.',
  ),
  wording(
    'refusals.earlierUntold',
    'An earlier run of this configuration into this org ended before all it wrote could be read back, and {{apiNames}} [is|are] inserted: what it left there would be copied a second time.',
  ),
  wording(
    'refusals.earlierBothUntold',
    'Earlier runs of this configuration into this org stopped part way, or ended before all they wrote could be read back, and {{apiNames}} [is|are] inserted: what it left there would be copied a second time.',
  ),
  wording('refusals.earlierHolds', '{{file}} holds {{held:open}}: {{way:way}}.'),
  wording(
    'refusals.unwritableOne',
    '{{org}} would take no record of one object the sync writes — {{named:unwritable}}.',
  ),
  wording(
    'refusals.unwritable',
    '{{org}} would take no record of {{number}} objects the sync writes — {{named:unwritable}}.',
  ),
  wording('refusals.unwritableHeld', 'Left out, [it holds|they hold] back {{held:heldBack}}.'),
  wording(
    'refusals.giveAccess',
    'Leave [it|them] out of the run, or give the user SandForge writes as access to [it|them] in {{org}}.',
  ),
  wording(
    'refusals.matchElsewhere',
    'Leave [it|them] out of the run, or match on an External ID field of {{org}} or, in a run that writes one way only, on other fields.',
  ),
  wording(
    'refusals.accessAndMatch',
    'Leave them out of the run, give the user SandForge writes as access to {{text}} in {{org}}, or match {{label}} on an External ID field of {{_}} or, in a run that writes one way only, on other fields.',
  ),
  wording(
    'refusals.compareDeploys',
    'Where {{org}} has not {{text}}, Compare deploys [it|them] from the source: on its page, tick Data Model, compare, then Deploy from Diff; on a command line, {{filter}}.',
  ),
  wording(
    'refusals.syncStorage',
    'The records to write take {{takes:takes}}, and {{room:room}}: leave objects out, narrow their filters, or free data storage in {{org}}.',
  ),
  wording(
    'refusals.sampleThatFits',
    'To copy a sample of the source that fits {{org}} instead, use Forge with Depth ALL and a sample that fits the target (sandforge clone --depth all --fit share).',
  ),
  wording(
    'refusals.runStorage',
    'The records to write take {{takes:takes}}, and {{room:room}}: leave objects out, lower the records per object, or free data storage in {{org}}.',
  ),
  wording(
    'refusals.leftStorage',
    'What the run has left to write takes {{takes:takes}}, and {{room:room}}: free data storage in {{org}}, then take the run up again.',
  ),
  wording(
    'refusals.filesStorage',
    'The files to copy take about {{mb}} MB of file storage, and {{room:room}}: leave out the objects whose files take it, turn the copy of files off on Review, or free file storage in {{org}}.',
  ),
  wording(
    'refusals.apiPast',
    'The run takes about {{number}} API requests, and {{org}} has {{left}} of its {{max}} daily requests left: it would stop part way through, its records refused with REQUEST_LIMIT_EXCEEDED.',
  ),
  wording(
    'refusals.apiPastParts',
    'The run takes about {{number}} API requests ({{parts:parts}}), and {{org}} has {{left}} of its {{max}} daily requests left: it would stop part way through, its records refused with REQUEST_LIMIT_EXCEEDED.',
  ),
  wording(
    'refusals.apiReadsPast',
    "The run reads the source records in about {{number}} API requests, and {{org}} has {{left}} of its {{max}} daily requests left: the reads would stop part way through, and the org's own integrations with them.",
  ),
  wording(
    'refusals.apiSpare',
    'Run it once the org has requests to spare — the limit is counted over the last 24 hours — or write fewer records.',
  ),
  wording(
    'refusals.apiSpareObjects',
    'Run it once the org has requests to spare — the limit is counted over the last 24 hours — or leave objects out.',
  ),
  wording(
    'refusals.locksNotCounted',
    'Rows the target refuses for a record lock go again on their own, up to {{number}} times each: up to {{_}} more requests for every {{over}} of them, which no estimate made before the write can count.',
  ),
  wording(
    'refusals.readsNotCounted',
    'A read of the target that fails for a passing reason is sent again whole, up to {{number}} more times: its requests are not counted either.',
  ),
  wording(
    'refusals.deletionsNotCounted',
    'The requests that delete what was deleted in the source are not counted either.',
  ),
  wording(
    'refusals.emailsPast',
    "The target's automation would make {{org}} send {{said:emailsPast}}: past them, each record whose flow fails in the save is refused (CANNOT_EXECUTE_FLOW_TRIGGER), and the org's own emails stop for the rest of the day.",
  ),
  wording(
    'refusals.emailsWays',
    "Assign the user a bypass that keeps what sends quiet — muting the target's automation for the run (--mute-automation on the command line, the Mute box on a page) assigns, for the run alone, those the target's flows test — or write fewer records.",
  ),
  wording(
    'refusals.checkpointGone',
    'The checkpoint taken before the run was deleted: the run wrote nothing.',
  ),
  wording(
    'refusals.notRunAgain',
    'It is not run again by itself once the org answers: some of its records may already be in the target. Look at what it wrote before you run it again.',
  ),
  wording(
    'common.refusal.muteProduction',
    'The target is a production org: its automation is never muted there, whatever the setting says. Nothing was assigned; run without the option.',
  ),
  wording(
    'common.refusal.muteProduction',
    'The target did not say what org it is ({{_}}), and its automation is muted on no org that cannot be told from a production one. Nothing was assigned.',
  ),
  wording(
    'common.refusal.muteNoRight',
    "The target's automation cannot be muted: {{_}}. Nothing was assigned: run it without muting the target's automation, or have that user given Assign Permission Sets.",
  ),
  wording('refusals.muteUserUnread', 'The target would not say who the run writes as ({{why}}).'),
  wording('refusals.muteSetsUnread', 'The permission sets to assign could not be read ({{why}}).'),
  wording(
    'refusals.muteSetsGone',
    'The target holds no permission set {{names}}: nothing was assigned.',
  ),
  wording(
    'refusals.muteNotAssigned',
    '{{apiName}} could not be assigned to the user the run writes as: {{why}}.',
  ),
  wording('refusals.muteNotHeld', 'Read back, the user the run writes as does not hold {{names}}.'),
  wording('refusals.nothingAssigned', 'Nothing was assigned.'),
];

/** Every wording, a module after another. */
export const REFUSAL_WORDINGS: readonly Wording[] = [
  ...KNOWLEDGE,
  ...COMPARE,
  ...SCHEDULE,
  ...SYNC,
  ...KEPT_RUN,
  ...FORGE,
  ...NOT_DRAWN,
  ...SEED,
  ...AGENT_TESTS,
  ...AUTOPILOT,
  ...MIGRATION,
  ...PROFILE,
  ...ORG,
  ...CHECKPOINT,
  ...FROZEN,
  ...FROZEN_LOAD,
  ...STARTED,
  ...SELECTION,
  ...RUNS,
  ...RUN_FAILED,
  ...NOT_PLANNED,
  // Last: one of them holds whatever a checkpoint says of its files.
  ...NO_APEX_CLASS,
  ...NOT_READ,
];

/** A call an earlier load of the Frozen page left open: its load, its rows, when it went. */
const LOAD_CALLS: readonly Wording[] = [
  wording(
    'refusals.loadCallStopped',
    'the load of {{loadedAt}} stopped during a call of {{number}} {{apiName}} row(s), sent at {{sentAt}}',
  ),
  wording(
    'refusals.loadCallBroken',
    'the load of {{loadedAt}} sent a call that broke once it was out, of {{number}} {{apiName}} row(s), sent at {{sentAt}}',
  ),
  wording(
    'refusals.loadCallJob',
    'the load of {{loadedAt}} sent Bulk API job {{job}} of {{number}} {{apiName}} row(s), sent at {{sentAt}}',
  ),
  wording(
    'refusals.namelessCallStopped',
    'a load begun at {{beganAt}}, before it named a record it created, stopped during a call of {{number}} {{apiName}} row(s), sent at {{sentAt}}',
  ),
  wording(
    'refusals.namelessCallBroken',
    'a load begun at {{beganAt}}, before it named a record it created, sent a call that broke once it was out, of {{number}} {{apiName}} row(s), sent at {{sentAt}}',
  ),
  wording(
    'refusals.namelessCallJob',
    'a load begun at {{beganAt}}, before it named a record it created, sent Bulk API job {{job}} of {{number}} {{apiName}} row(s), sent at {{sentAt}}',
  ),
];

/**
 * What settles such a call. The extension names the lines of the command
 * line that do; a page has the card of the load, and says what it offers.
 */
const LOAD_WAYS: readonly Wording[] = [
  wording(
    'refusals.jobUnclosed',
    "Bulk API job {{job}} is open, never closed: it writes nothing unless it is closed; load again from {{until}}, the org's clock: that load ends it and goes on",
  ),
  // As the versions before 1.96.0 said it, which the history kept.
  wording(
    'refusals.jobUnclosed',
    "Bulk API job {{job}} is open, never closed: it writes nothing unless it is closed; from {{until}}, the org's clock, the next load ends it and goes on",
  ),
  wording(
    'refusals.jobRunsOn',
    'Bulk API job {{job}} is still running in the org: load again once it has ended, and what it created is named with its load',
  ),
  wording(
    'refusals.jobNotRead',
    'Bulk API job {{job}} could not be read back ({{why}}): load again later; an org keeps a job seven days, and past them, once you are sure nothing it wrote is left, {{_}} settles it at your word, deleting nothing',
  ),
  wording(
    'refusals.jobNotTaken',
    'Bulk API job {{job}} has ended, but the sas could not take what it answered: load again',
  ),
  wording(
    'refusals.jobReadBack',
    'Bulk API job {{job}} of {{number}} {{apiName}} row(s) runs on to its end in the org whatever became of the load: {{_}} reads it back by its id, and what it created is deleted with the load',
  ),
  wording(
    'refusals.settleMaybeJob',
    '{{number}} row(s) may have gone as a Bulk API job, which the org runs on to its end whatever stopped the load, and which nothing names by its id: no sweep can tell what it wrote, nor that it ended; once you have dealt with what it left, delete all the load created — {{_}} —, then {{_}} settles it at your word, deleting nothing',
  ),
  wording(
    'refusals.settleBySweep',
    "list what that load left with {{_}}, then delete it with `--sweep`: the call is settled once the sweep finds nothing of it left in the call's window, which reaches a minute past the call while the load's records date it; a window the org's clock could not be read for stops a minute past the load's last record: delete all the load created ({{_}}), then {{_}} settles it at your word, deleting nothing",
  ),
  wording(
    'refusals.settleFromItsCard',
    'delete what that call left from the page of the load, or with {{_}} (`--sweep-list` lists it first): the call is settled once the sweep finds nothing of it left in its window; or settle it at your word, deleting nothing, there or with {{_}}',
  ),
  wording(
    'refusals.settleAtYourWord',
    'nothing of the load that sent the call of {{_}} is left in the org to set the call in its window by, and no sweep settles it: {{_}} settles it at your word, deleting nothing',
  ),
];

/**
 * The lists a refusal holds, each item said by a key of its own. One that
 * begins as another does stands before it.
 */
const LISTS: WordingLists = {
  ...DRAW_LISTS,
  /** Why the target cannot find a record by the field a configuration matches on. */
  notAKey: NOT_A_KEY,
  /** What a removal of the loads a reload replaces would leave, an object after another. */
  leaves: [wording('refusals.leavesOf', '{{apiName}} ({{number}}: {{items:stays}})')],
  /** Why it would leave them. */
  stays: [
    wording('refusals.staysChanged', '{{number}} changed since the load'),
    wording(
      'refusals.staysChangedDuring',
      '{{number}} changed by someone else while the load was still writing',
    ),
    wording(
      ['refusals.staysHeld', 'refusals.staysSweptBut'],
      "{{number}} kept for records that stay under them ({{apiNames}}), {{over}} of them for what the target's automation likely made for the load, which a sweep deletes first, but for {{declared}}, left in place with what it hangs from",
    ),
    wording(
      ['refusals.staysHeld', 'refusals.staysSwept'],
      "{{number}} kept for records that stay under them ({{apiNames}}), {{over}} of them for what the target's automation likely made for the load, which a sweep deletes first",
    ),
    wording(
      ['refusals.staysHeld', 'refusals.staysUnswept'],
      "{{number}} kept for records that stay under them ({{apiNames}}), {{over}} of them for what the target's automation likely made for the load, which a reload that sweeps leaves in place, and them with it",
    ),
    wording(
      'refusals.staysHeld',
      '{{number}} kept for records that stay under them ({{apiNames}})',
    ),
    wording(
      'refusals.staysHeldUnread',
      '{{number}} kept as what hangs from them could not be read',
    ),
    wording('refusals.staysUndeletable', '{{number}} the user may not delete'),
    wording('refusals.staysUnseen', "{{number}} out of the user's sight"),
    wording('refusals.staysUnread', '{{number}} that could not be read'),
  ],
  /** The records of an object to deactivate, and the field that says one is. */
  deactivated: [wording('refusals.deactivatedBy', '{{apiName}}, by {{field}}')],
  /** What a reload finds that hangs from, or names, a record its purge deletes. */
  found: [
    wording('refusals.foundUnder', '{{apiName}} ({{number}}, under {{apiNames}})'),
    wording('refusals.foundBy', '{{apiName}} ({{number}}, {{lookups}} to {{apiNames}})'),
  ],
  /** The calls earlier loads left open. */
  loadCall: LOAD_CALLS,
  /** A load another process writes. */
  loadProcess: [
    wording('refusals.loadProcess', 'process {{pid}}, its journal {{file}}, begun at {{beganAt}}'),
  ],
  /** What settles each call. */
  loadWay: LOAD_WAYS,
  /** The jobs that ended since, their records now named. */
  jobJoined: [
    wording(
      'refusals.jobJoined',
      'Bulk API job {{job}} ended in the org: the {{number}} {{apiName}} record(s) it created are now named with the load of {{loadedAt}}',
    ),
    wording(
      'refusals.jobJoinedUnnamed',
      'Bulk API job {{job}} ended in the org: the {{number}} {{apiName}} record(s) it created are now named with the load begun at {{beganAt}}',
    ),
  ],
  /** The tests a scenario leaves out, when none is left to write. */
  leftOut: AGENT_TESTS.filter(({ said }) => said.endsWith(': the test is left out')),
  /** What an earlier run did of the field a run finds its records by. */
  rewritten: [
    wording('refusals.keyMixed', 'copied with a field left out, anonymized or made unreachable'),
    wording(
      'refusals.keyMixed',
      'copied, anonymized or with its emails and phone numbers made unreachable',
    ),
    wording('refusals.keyAnonymized', 'copied and anonymized'),
    wording('refusals.keyUnreachable', 'copied with its emails and phone numbers made unreachable'),
    wording('refusals.keyLeftOut', 'copied without that field'),
  ],
  /** What an earlier run left open. */
  open: [
    wording(
      'refusals.openCall',
      'a call of {{number}} {{apiName}} row(s) it stopped during, whose records the target gave no id of',
    ),
    wording(
      'refusals.openBroken',
      'a call of {{number}} {{apiName}} row(s) that broke once it was out, whose records the target may hold',
    ),
    wording(
      'refusals.openJob',
      'a Bulk API job of {{number}} {{apiName}} row(s) no line of its file answers',
    ),
    wording(
      'refusals.openUnpaired',
      '{{number}} {{apiName}} record(s) it created whose source record no pair of the configuration names',
    ),
  ],
  /** How an earlier run is taken back: where, then what settles its call. */
  way: [
    wording(
      'refusals.waySession',
      'under Earlier sessions, at the bottom of the Real-Time tab, delete what that session created once it has stopped',
    ),
    wording(
      [
        'refusals.wayUnlisted',
        'refusals.settlesCall',
        'refusals.settlesBroken',
        'refusals.settlesAtYourWord',
      ],
      'in History on the Sync page, under "Runs the history does not list", delete what it created with "Sweep first" ticked: a call it stopped during, or that broke once it was out, is settled once that sweep finds nothing of it left in the call\'s window, or its list does, deleting nothing; when nothing the run created is left in the org to date it, or it holds what the call or someone made, the run\'s card names the command that settles the call at your word: the run\'s removal, which undoes the rest of the run',
    ),
    wording(
      ['refusals.wayUnlisted', 'refusals.settlesBroken', 'refusals.settlesAtYourWord'],
      'in History on the Sync page, under "Runs the history does not list", delete what it created with "Sweep first" ticked: a call that broke once it was out is settled once that sweep finds nothing of it left in the call\'s window, or its list does, deleting nothing; when nothing the run created is left in the org to date it, or it holds what the call or someone made, the run\'s card names the command that settles the call at your word: the run\'s removal, which undoes the rest of the run',
    ),
    wording(
      ['refusals.wayUnlisted', 'refusals.settlesCall', 'refusals.settlesAtYourWord'],
      'in History on the Sync page, under "Runs the history does not list", delete what it created with "Sweep first" ticked: a call it stopped during is settled once that sweep finds nothing of it left in the call\'s window; when nothing the run created is left in the org to date it, or it holds what the call or someone made, the run\'s card names the command that settles the call at your word: the run\'s removal, which undoes the rest of the run',
    ),
    wording(
      'refusals.wayUnlisted',
      'in History on the Sync page, under "Runs the history does not list", delete what it created with "Sweep first" ticked',
    ),
    wording(
      [
        'refusals.wayHistory',
        'refusals.settlesCall',
        'refusals.settlesBroken',
        'refusals.settlesAtYourWord',
      ],
      "in History on the Sync page, delete what it created with \"Sweep first\" ticked: a call it stopped during, or that broke once it was out, is settled once that sweep finds nothing of it left in the call's window, or its list does, deleting nothing; when nothing the run created is left in the org to date it, or it holds what the call or someone made, the run's card names the command that settles the call at your word: the run's removal, which undoes the rest of the run",
    ),
    wording(
      ['refusals.wayHistory', 'refusals.settlesBroken', 'refusals.settlesAtYourWord'],
      "in History on the Sync page, delete what it created with \"Sweep first\" ticked: a call that broke once it was out is settled once that sweep finds nothing of it left in the call's window, or its list does, deleting nothing; when nothing the run created is left in the org to date it, or it holds what the call or someone made, the run's card names the command that settles the call at your word: the run's removal, which undoes the rest of the run",
    ),
    wording(
      ['refusals.wayHistory', 'refusals.settlesCall', 'refusals.settlesAtYourWord'],
      "in History on the Sync page, delete what it created with \"Sweep first\" ticked: a call it stopped during is settled once that sweep finds nothing of it left in the call's window; when nothing the run created is left in the org to date it, or it holds what the call or someone made, the run's card names the command that settles the call at your word: the run's removal, which undoes the rest of the run",
    ),
    wording(
      'refusals.wayHistory',
      'in History on the Sync page, delete what it created with "Sweep first" ticked',
    ),
  ],
  /** Why the target takes no record of an object. */
  unwritable: [
    wording(
      'refusals.lacks',
      '{{apiName}} ({{number}} record[|s]): {{org}} has no such object, or the user the run writes as cannot see it',
    ),
    wording(
      'refusals.noCreate',
      '{{apiName}} ({{number}} record[|s]): the user the run writes as may not create its records in {{org}}',
    ),
    wording(
      'refusals.noEdit',
      '{{apiName}} ({{number}} record[|s]): the user the run writes as may not edit its records in {{org}}',
    ),
    wording(
      'refusals.notDescribed',
      '{{apiName}} ({{number}} record[|s]): {{org}} did not describe it, so what it takes could not be told',
    ),
    wording(
      'refusals.noKey',
      '{{apiName}} ({{number}} record[|s]): its upsert matches on {{field}}, neither an External ID nor an idLookup field in {{org}}',
    ),
    wording(
      'refusals.noMatch',
      '{{apiName}} ({{number}} record[|s]): it is matched on {{field}}, which {{org}} cannot find a record by as the run writes it',
    ),
  ],
  /** The records an object left out holds back. */
  heldBack: [
    wording(
      'refusals.heldLeftOut',
      '{{number}} {{apiName}} record[|s], whose {{field}} names [a|an] {{parent}} record left out',
    ),
    wording(
      'refusals.heldHeldBack',
      '{{number}} {{apiName}} record[|s], whose {{field}} names [a|an] {{parent}} record held back',
    ),
  ],
  /** What the records take of the storage. */
  takes: [
    wording(
      'refusals.takesAlong',
      "about {{mb}} MB of data storage, about {{over}} MB of it for what the target's automation creates under them",
    ),
    wording('refusals.takes', 'about {{mb}} MB of data storage'),
  ],
  /** What an org has left of it. */
  room: [
    wording(
      'refusals.roomCounted',
      '{{org}} has {{left}} MB left of {{max}} MB ({{counted:counted}})',
    ),
    wording('refusals.room', '{{org}} has {{left}} MB left of {{max}} MB'),
  ],
  /** What a gate counted off what an org says it has left. */
  counted: [
    wording(
      'refusals.stillWriting',
      'about {{mb}} MB of it taken by what a run from this machine is still writing to {{_}}, begun {{minutes}} minute(s) ago, which Salesforce has not counted yet',
    ),
    wording(
      'refusals.justWritten',
      'about {{mb}} MB of it taken by what a run from this machine wrote to {{_}} in the last {{minutes}} minute(s), which Salesforce has not counted yet',
    ),
    wording(
      'refusals.justWritten',
      'about {{mb}} MB of it taken by what a run from this machine wrote to {{_}} in the last {{minutes}} minute(s), {{_}} of them still writing, which Salesforce has not counted yet',
    ),
    wording(
      'refusals.justWritten',
      'about {{mb}} MB of it taken by what {{_}} runs from this machine wrote to {{_}} in the last {{minutes}} minute(s), which Salesforce has not counted yet',
    ),
    wording(
      'refusals.justWritten',
      'about {{mb}} MB of it taken by what {{_}} runs from this machine wrote to {{_}} in the last {{minutes}} minute(s), {{_}} of them still writing, which Salesforce has not counted yet',
    ),
    wording(
      'refusals.rounded',
      'up to {{mb}} MB of it may be taken already: Salesforce says it to the MB',
    ),
  ],
  /** What a run's requests are for, beside its own writes. */
  parts: [
    wording('refusals.partCheckpoint', '{{number}}[| of them] for the checkpoint taken first'),
    wording(
      'refusals.partMute',
      "{{number}}[| of them] to assign and take back the permission sets that mute the target's automation",
    ),
    wording(
      'refusals.partReadBack',
      '{{number}}[| of them] to read back the record types the target gave',
    ),
    wording(
      'refusals.partDelivers',
      '{{number}}[| of them] to read whether the target delivers its emails',
    ),
    wording('refusals.partFit', '{{number}}[| of them] to fit the run to the storage'),
    wording(
      'refusals.partObserve',
      "{{number}}[| of them] to read what the target's automation did after the run",
    ),
    wording(
      'refusals.partDuplicates',
      '{{number}}[| of them] at most to send again, each on its own, the records a duplicate rule refuses',
    ),
  ],
  /** The emails of a limit a run would go past. */
  emailsPast: [
    wording(
      'refusals.singleEmails',
      'about {{number}} single email[|s][| (its email alerts among them, as a Developer Edition counts them)], {{left}} of {{max}} left today',
    ),
    wording(
      'refusals.workflowEmails',
      'about {{number}} workflow email[|s][| (its email alerts among them, as a Developer Edition counts them)], {{left}} of {{max}} left today',
    ),
  ],
};

/** The code the message of a failed connection starts with, for its log: its words say it all. */
const CODE = /^[A-Z][A-Z0-9_]+: /;

/**
 * What a refusal says, sentence by sentence, or nothing when a part of it is
 * not known. An org that was not reached is one, wherever its message stands
 * with no code beside it: the reason a read failed, the last error of a schedule.
 */
export function refusalWords(text: string): SyncNoteWords[] | undefined {
  return (
    wordsIn(text, REFUSAL_WORDINGS, LISTS) ??
    wordsIn(text.replace(CODE, ''), CONNECTION_SENTENCES, CONNECTION_LISTS)
  );
}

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
    'Deployment {{quoted}} was still {{type}} after {{number}} min; it goes on in the target org, and Setup › Deployment Status follows it.',
  ),
  wording(
    'refusals.retrievalRunning',
    'Retrieval {{quoted}} was still {{type}} after {{number}} min; nothing was deployed.',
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
];

/** Every wording, a module after another. */
export const REFUSAL_WORDINGS: readonly Wording[] = [
  ...KNOWLEDGE,
  ...COMPARE,
  ...SCHEDULE,
  ...SYNC,
  ...FORGE,
  ...SEED,
  ...AGENT_TESTS,
  ...AUTOPILOT,
  ...MIGRATION,
  ...PROFILE,
  ...ORG,
  ...CHECKPOINT,
  ...FROZEN,
  ...STARTED,
  ...SELECTION,
];

/** The tests a scenario leaves out, when none is left to write. */
const LISTS: WordingLists = {
  leftOut: AGENT_TESTS.filter(({ said }) => said.endsWith(': the test is left out')),
};

/** What a refusal says, sentence by sentence, or nothing when a part of it is not known. */
export function refusalWords(text: string): SyncNoteWords[] | undefined {
  return wordsIn(text, REFUSAL_WORDINGS, LISTS);
}

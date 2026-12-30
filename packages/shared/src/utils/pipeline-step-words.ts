/**
 * What a step of a pipeline says, as its run or its simulation writes it, and
 * the keys a page words it by. A step's text is kept with the run and printed
 * by the command line in English: the Automation page reads it here piece by
 * piece, and says each in its own language.
 */
import { piecesIn, wording, type TextPieces, type Wording, type WordingLists } from './wordings.js';

/** How a step opens what it says of itself. */
const STEP =
  '[Backup|Compare|Pre-check|Notification|Approval|Sync|Seed|Anonymize|Checkpoint|Rewind|Delay|Condition] step "{{name}}"';

/** What a run is called where its emails are told. */
const A_RUN = '[rewind|masking|sync|seed|clone|load|restore|cleanup|undo|emptying|Autopilot run]';

/** What lets a run send its emails all the same, by who answers for it. */
const EMAILS_LIFTED: ReadonlyArray<readonly [key: string, said: string]> = [
  [
    'stepWords.emails.liftedByApproval',
    'Approve an Approval step put before this Sync step to sync all the same',
  ],
  [
    'stepWords.emails.liftedOnPage',
    'Run it from the Sync page, which asks before it writes, to sync all the same',
  ],
  [
    'stepWords.emails.liftedByAsking',
    'Untick Mute automation to be asked about them and [sync|run it] all the same',
  ],
  [
    'stepWords.emails.liftedByFlag',
    'Add --accept-emails to [sync|seed|clone|load|restore|delete|empty|mask|rewind|undo|run it] all the same',
  ],
];

/** What else keeps those emails from going out. */
const EMAILS_ELSE: ReadonlyArray<readonly [key: string, said: string]> = [
  [
    'stepWords.emails.elseTurnOff',
    "set the org's deliverability to System email only, or turn off what sends them",
  ],
  [
    'stepWords.emails.elseCheck',
    'or check Setup > Deliverability: on System email only or No access, none of them goes out',
  ],
  ['stepWords.emails.elseAgain', 'or run it again once the lease can assign them'],
];

/** The lists those wordings hold. */
const STEP_LISTS: WordingLists = {
  records: [wording('stepWords.count.records', '{{count}} [records|record]')],
  objectCount: [wording('stepWords.count.objectCount', '{{count}} [objects|object]')],
  types: [wording('stepWords.count.types', '{{count}} component [types|type]')],
  requests: [wording('stepWords.count.requests', '{{count}} API [requests|request]')],
  defects: [
    wording('stepWords.defect.noField', 'names no field to test'),
    wording('stepWords.defect.operator', 'uses an unknown operator: {{operator}}'),
    wording('stepWords.defect.noValue', 'compares "{{field}}" with no value'),
    wording(
      'stepWords.defect.notANumber',
      'compares "{{field}}" with {{value}}, which is not a number',
    ),
    wording(
      'stepWords.defect.pattern',
      'matches "{{field}}" against {{value}}, which is not a valid pattern',
    ),
  ],
  readings: [
    wording('stepWords.reading.limits', 'limits'),
    wording('stepWords.reading.storage', 'storage'),
    wording('stepWords.reading.logs', 'error logs'),
    wording('stepWords.reading.jobs', 'jobs'),
  ],
  perObject: [wording('stepWords.mask.perObject', '{{number}} of {{apiName}}')],
  madeBecause: [
    wording(
      'dataops.history.feed.madeBecause.refused',
      '[because |]the SOAP API of the org, which alone takes an update that makes no post, refused its calls',
    ),
    wording(
      'dataops.history.feed.madeBecause.character',
      '[because |]a value it wrote holds a character that an update that makes no post cannot carry, or its record is named by a key that does',
    ),
    wording(
      'dataops.history.feed.madeBecause.held',
      '[because |]it redacts a text only where nobody changed the record since it read it, which an update that makes no post cannot ask',
    ),
    wording(
      'dataops.history.feed.madeBecause.duplicate',
      '[because |]a duplicate rule refused the update that makes no post, and the org then took the other',
    ),
  ],
  inPart: [
    wording('stepWords.mask.aValueKept', '{{apiName}}: a value kept'),
    wording('stepWords.mask.fieldsKept', '{{apiName}}: {{fieldsKept}} kept'),
  ],
  keptOf: [wording('stepWords.mask.perObject', '{{apiName}} ({{number}})')],
  automation: [
    wording('automationMute.kind.flow', 'flow "{{name}}"'),
    wording('automationMute.kind.trigger', 'Apex trigger "{{name}}"'),
    wording('automationMute.kind.process', 'process "{{name}}"'),
    wording('automationMute.kind.workflowRule', 'workflow rule "{{name}}"'),
    wording('automationMute.kind.validationRule', 'validation rule "{{name}}"'),
  ],
  lifted: [
    wording('automationMute.kind.flow', 'flow "{{name}}" on {{_}}'),
    wording('automationMute.kind.trigger', 'Apex trigger "{{name}}" on {{_}}'),
    wording('automationMute.kind.process', 'process "{{name}}" on {{_}}'),
    wording('automationMute.kind.workflowRule', 'workflow rule "{{name}}" on {{_}}'),
    wording('automationMute.kind.validationRule', 'validation rule "{{name}}" on {{_}}'),
  ],
  stillWhy: [
    wording('automationMute.why.noBypass', 'no bypass in its condition'),
    wording('automationMute.why.managedPackage', 'installed by a managed package'),
    wording('automationMute.why.notRead', 'its condition was not read'),
    wording('automationMute.why.noPermissionSet', 'no permission set holds its bypass'),
  ],
  parts: [
    wording('stepWords.part.flows', 'flows'),
    wording('stepWords.part.triggers', 'Apex triggers'),
    wording('stepWords.part.processes', 'Process Builder processes'),
    wording('stepWords.part.workflowRules', 'workflow rules'),
    wording('stepWords.part.automation', 'automation'),
  ],
  cronFields: [
    wording('stepWords.cron.field.minute', 'minute'),
    wording('stepWords.cron.field.hour', 'hour'),
    wording('stepWords.cron.field.dayOfMonth', 'day of the month'),
    wording('stepWords.cron.field.dayOfWeek', 'day of the week'),
    wording('stepWords.cron.field.month', 'month'),
  ],
};

/** Every piece a step's text is made of, the longer of two that begin alike first. */
const STEP_WORDINGS: readonly Wording[] = [
  // A masking, run or simulated.
  wording('stepWords.mask.leftWhy', '{{counts:perObject}} still hold their values ({{why}})'),
  // The storage and the requests it takes.
  wording(
    'stepWords.storage.tooMuch',
    'The records to write take about {{mb}} MB of data storage, and {{org}} has {{left}} MB left of {{total}} MB: leave objects out, lower the records per object, or free data storage in {{_}}',
  ),
  // A checkpoint.
  wording(
    'stepWords.checkpoint.requests',
    'about {{sent:requests}} of the {{number}} the org has left today',
  ),
  wording('stepWords.notStarted', 'Pipeline did not start'),
  wording('stepWords.stoppedBefore', 'Step "{{name}}" was stopped before it started'),
  wording('stepWords.stoppedDuring', 'Step "{{name}}" was stopped before it finished'),
  wording('stepWords.timedOut', 'Step "{{name}}" timed out after {{number}} ms'),
  wording(
    'stepWords.muteMayStay',
    'It was set to mute the automation of its org, which may still be muted: once the step has ended, sandforge audit --left --release-mute --org <alias> gives it back, as the next run that mutes that org does',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.writesToOrg'],
    'Step "{{name}}" is a {{type}} step: Restore and Delete write to an org and run only from their own pages (DataOps); remove it from the pipeline',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.noLongerSupported'],
    'Step "{{name}}" is a {{type}} step, which SandForge no longer supports: remove it from the pipeline',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.unknownType'],
    'Step "{{name}}" is a "{{type}}" step, a step type this release of SandForge does not have: the pipeline was saved by a later release, or written by hand. Remove the step, or update SandForge',
  ),
  wording(
    'stepWords.typeNotYet',
    'Step "{{name}}" is a {{type}} step, and this step type cannot run in a pipeline yet',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.timeoutTooLong'],
    'Step "{{name}}" has a timeout that is not a number of milliseconds: {{why}}',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.timeoutTooLong'],
    'Step "{{name}}" has a timeout of {{number}} ms, longer than a step can be given: set at most 24 days ({{max}} ms)',
  ),
  wording(
    'stepWords.routeNotAhead',
    'Step "{{name}}" routes on [success|failure] to "{{label}}", which [is not a step of this pipeline|does not come after it]: a route can only skip ahead',
  ),
  wording(
    'stepWords.conditionUnread',
    'Step "{{name}}" did not run: its condition could not be evaluated, as {{why}}',
  ),
  wording('stepWords.condition', '[the condition |]{{what:defects}}'),
  wording('stepWords.stepCondition', 'Condition step "{{name}}" {{what:defects}}'),
  wording(
    'stepWords.stepCondition',
    'Step "{{name}}" runs only when its condition holds, and the condition {{what:defects}}',
  ),
  wording('stepWords.noValueToCompare', '"{{field}}" has no value to compare with {{value}}'),
  wording(
    'stepWords.notANumber',
    '"{{field}}" is {{held}}, not a number to compare with {{value}}',
  ),
  wording('stepWords.invalid', 'Validation failed'),
  wording('stepWords.pipelineNeedsName', 'Pipeline name is required'),
  wording('stepWords.pipelineNeedsStep', 'Pipeline must have at least one step'),
  wording('stepWords.duplicateStep', 'Duplicate step ID: {{id}}'),
  wording('stepWords.stepNeedsName', 'Step must have a name (step ID: {{id}})'),
  wording(
    'stepWords.routeToNowhere',
    'Step "{{name}}" references non-existent [onSuccess|onFailure] step: {{id}}',
  ),
  wording('stepWords.variableNeedsName', 'Variable must have a name'),
  wording(
    'stepWords.variableNeedsDefault',
    'Required variable "{{name}}" must have a default value',
  ),
  wording('stepWords.duplicateTrigger', 'Duplicate trigger ID: {{id}}'),
  wording('stepWords.triggerNeedsCron', 'Schedule trigger "{{name}}" requires a cron expression'),
  wording(
    ['stepWords.at', 'automation.runnability.needsOrg'],
    STEP + ' names no org: choose the {{role}}',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.orgNotConnected'],
    STEP +
      ' names an org SandForge does not know ({{id}}): connect it, or choose the {{role}} again',
  ),
  wording(
    'stepWords.notAvailable',
    STEP +
      ' cannot run here: [Sync is|Seed is|DataOps is|Checkpoints are] not available in this window',
  ),
  wording('stepWords.doesNotRead', STEP + ' does not read ({{why}})'),
  wording(
    ['stepWords.at', 'automation.runnability.writeNoRetries'],
    STEP +
      ' is given retries, and is never tried again: [a try that timed out may still be writing, and a second one would copy its records again|a second try would write a second set of records|a second try would read the org after the first one wrote, with nobody to read its preview]. Set its retries to 0',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.writeRefusedOnProduction'],
    STEP +
      ' writes to {{org}}, a production org or one SandForge cannot tell is not: a pipeline never [seeds|masks] one, whatever an Approval step answers. Choose a sandbox, a scratch org or a Developer Edition org',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.writeRefusedOnProduction'],
    STEP +
      ' writes to {{org}}, a production org or one SandForge cannot tell is not: SandForge rewinds none',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.writeNeedsApproval'],
    STEP +
      ' writes to {{org}}, a sandbox marked Staging, which a pipeline [seeds|masks] only once an Approval step before it has approved the run: put an Approval step before it',
  ),
  wording(
    'automation.runnability.writeRefusedOnProduction',
    '{{org}} is a production org, or one SandForge cannot tell is not: a pipeline never [seeds|masks] one, whatever an Approval step answers. [Seed|Mask] a sandbox, a scratch org or a Developer Edition org',
  ),
  wording(
    'automation.runnability.writeNeedsApproval',
    '{{org}} is a sandbox marked Staging, which a pipeline [seeds|masks] only once an Approval step before the [seed|masking] has approved the run, and none did: put an Approval step before it',
  ),
  wording('stepWords.nothingWritten', '[Nothing|No record] was written'),
  wording('stepWords.nothingMasked', 'Nothing was masked'),
  wording('stepWords.nothingTaken', 'Nothing was taken'),
  wording(
    ['stepWords.at', 'automation.runnability.backupNeedsObjects'],
    STEP + ' names no object: list the API names of the objects it backs up',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.backupNeedsObjects'],
    STEP + ' backs up more objects than one backup takes: at most 100',
  ),
  wording('stepWords.notObjectNames', STEP + ' names what is not an object API name: {{names}}'),
  // What a Backup step says.
  wording(
    'stepWords.backup.done',
    'Backed up {{held:records}} of {{objects:objectCount}} from {{org}}',
  ),
  wording(
    'stepWords.backup.cut',
    'only part of {{objects}}: the org holds more rows than one backup reads',
  ),
  wording(
    'stepWords.backup.bounded',
    'The user SandForge reads {{org}} as has no View All Data: what that user cannot see is neither counted nor copied',
  ),
  wording(
    'stepWords.backup.boundUnread',
    'Permissions not read: whether the user SandForge reads {{org}} as has View All Data is not known ({{why}}); without it, what that user cannot see is neither counted nor copied',
  ),
  wording(
    'stepWords.backup.encrypted',
    '{{apiName}}: {{fields}} not kept, encrypted fields: {{why}}, and a restore leaves them as the org holds them',
  ),
  wording(
    'stepWords.backup.files',
    '{{apiName}}: {{fields}} not kept, the content of files, which the org answers as an address: a restore leaves it as the org holds it',
  ),
  wording(
    'stepWords.backup.notWritable',
    '{{apiName}}: {{fields}} kept, and a restore leaves them as the org holds them, naming the records that then hold another value: Salesforce sets them itself, or the user SandForge connects as has no edit access to them',
  ),
  wording('stepWords.backup.archived', '{{apiName}}: {{number}} archived record(s) among them'),
  wording(
    'stepWords.backup.would',
    'Would take a snapshot of {{objects:objectCount}} of {{org}} ({{names}}): a simulation takes none',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.compareNeedsOrgs'],
    STEP + ' compares an org with itself: choose two different orgs',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.compareNeedsTypes'],
    STEP + ' names no component type: choose what it compares',
  ),
  // A comparison.
  wording(
    'stepWords.compare.types',
    STEP + ' names component types the Compare page would not send: at most 50, each a type name',
  ),
  wording('stepWords.compare.done', 'Compared {{types:types}} of {{source}} with {{org}}'),
  wording('stepWords.compare.onlyIn', '{{number}} only in {{org}}'),
  wording('stepWords.compare.modified', '{{number}} modified'),
  wording('stepWords.compare.unchanged', '{{number}} unchanged'),
  wording('stepWords.compare.notCompared', '{{number}} not compared'),
  wording(
    ['stepWords.at', 'automation.runnability.precheckNeedsChecks'],
    STEP + ' names no check: choose what it checks ({{names}})',
  ),
  // A Pre-check, and what it read.
  wording(
    'stepWords.check.unknown',
    STEP + ' names checks SandForge does not have: {{names}}. It can check {{others}}',
  ),
  wording('stepWords.check.twice', STEP + ' names the same check twice'),
  wording('stepWords.check.failed', 'Pre-check "{{name}}" failed on {{org}}'),
  wording('stepWords.check.passed', 'The check passed on {{org}}'),
  wording('stepWords.check.passed', '{{number}} checks passed on {{org}}'),
  wording('stepWords.check.api', 'API usage at {{percent}}%{{level?}}'),
  wording('stepWords.check.storage', 'Storage usage at {{percent}}%{{level?}}'),
  wording('stepWords.check.errors', '{{number}} recent errors{{level?}}'),
  wording(
    'stepWords.check.jobs',
    '{{running}} active, {{failed}} failed of {{of}} recent jobs{{level?}}',
  ),
  wording('stepWords.check.noApi', 'No API limit reported{{level?}}'),
  wording('stepWords.check.noStorage', 'No storage limit reported{{level?}}'),
  wording('stepWords.check.unreadAlone', 'Unable to fetch {{what:readings}}{{level?}}'),
  wording('stepWords.check.unread', 'Unable to fetch {{what:readings}}: {{why}}'),
  // A notification.
  wording(
    'stepWords.notification.noWindow',
    STEP + ' cannot show a notification: there is no VS Code window to show it in',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.notificationNeedsMessage'],
    STEP + ' has no message: write what the notification says',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.notificationNeedsMessage'],
    STEP + ' has a message longer than {{number}} characters',
  ),
  wording(
    'stepWords.notification.printed',
    'Printed the message: a run from the command line has no VS Code window to show it in',
  ),
  wording('stepWords.notification.shown', 'Showed a notification in VS Code'),
  wording(
    'stepWords.notification.wouldPrint',
    'Not printed in a simulation; the run would print: "{{label}}"',
  ),
  wording(
    'stepWords.notification.wouldShow',
    'Not shown in a simulation; the run would show in VS Code: "{{label}}"',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.approvalTimeout'],
    STEP +
      ' waits for a time it cannot keep: set a whole number of minutes from 1 to {{number}} (a day)',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.approvalMessageTooLong'],
    STEP + ' has a message that is not text, or is longer than {{number}} characters',
  ),
  // An approval.
  wording(
    'stepWords.approval.noWindow',
    STEP + ' cannot ask anyone: there is no VS Code window to ask in',
  ),
  wording(
    'stepWords.approval.noTerminal',
    STEP + ' cannot ask anyone: this run has no terminal to ask in. Run it in a terminal',
  ),
  wording(
    'stepWords.approval.staging',
    'it stands before a write to {{org}}, a sandbox marked Staging, which only a person at a terminal approves, never --approve',
  ),
  wording('stepWords.approval.ahead', 'or answer it ahead with --approve "{{label}}"'),
  wording(
    'automation.approval.record.approvedOnPage',
    'Approved on the Automation page at {{until}}',
  ),
  wording(
    ['stepWords.at', 'automation.approval.record.rejectedOnPage'],
    STEP + ' was rejected on the Automation page at {{until}}',
  ),
  wording(
    'automation.approval.record.approvedOnNotification',
    'Approved in the VS Code notification at {{until}}',
  ),
  wording(
    ['stepWords.at', 'automation.approval.record.rejectedOnNotification'],
    STEP + ' was rejected in the VS Code notification at {{until}}',
  ),
  wording('automation.approval.record.approvedAtTerminal', 'Approved at the terminal at {{until}}'),
  wording(
    ['stepWords.at', 'automation.approval.record.rejectedAtTerminal'],
    STEP + ' was rejected at the terminal at {{until}}',
  ),
  wording(
    'automation.approval.record.approvedAhead',
    'Approved ahead, on the command line (--approve) at {{until}}',
  ),
  wording(
    ['stepWords.at', 'automation.approval.record.rejectedOnCommandLine'],
    STEP + ' was rejected ahead, on the command line (--approve) at {{until}}',
  ),
  wording('stepWords.approval.given', 'Approved at {{until}}'),
  wording('stepWords.approval.rejected', STEP + ' was rejected at {{until}}'),
  wording(
    'stepWords.approval.timedOut',
    STEP + ' was not approved in time: nobody answered within {{number}} [minute|minutes]',
  ),
  wording('stepWords.approval.stopped', STEP + ' was stopped before anyone answered'),
  wording(
    'stepWords.approval.notAsked',
    'Not asked in a simulation: the route goes on as if it were approved',
  ),
  // A wait.
  wording('stepWords.delay.waited', 'Waited {{seconds}} s'),
  wording(
    'stepWords.delay.waitedLonger',
    "Waited {{seconds}} s by the wall clock, {{over}} s more than the {{asked}} s asked: the machine's clock or a sleep may account for it",
  ),
  wording('stepWords.delay.would', 'Would wait {{wait}}: a simulation does not wait'),
  wording(
    ['stepWords.at', 'automation.runnability.delayNeedsSeconds'],
    STEP + ' has no duration: set how many seconds it waits',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.delayNeedsSeconds'],
    STEP + ' has no usable duration: set a number of seconds, from 0 up to 24 days',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.conditionNeedsEarlierStep'],
    STEP + ' tests how the previous step went, and no step comes before it',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.conditionNeedsCompare'],
    STEP + ' tests how many differences a comparison found, and no Compare step comes before it',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.conditionNeedsPrecheck'],
    STEP +
      ' tests {{field}}, which a Pre-check hands on, and no Pre-check before it takes that reading',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.conditionNeedsCondition'],
    STEP + ' has no condition to evaluate',
  ),
  wording(
    'stepWords.delay.stopped',
    'Delay step "{{name}}" was stopped before its {{number}} ms wait ended',
  ),
  wording('stepWords.conditionHeld', 'The condition held'),
  wording('stepWords.conditionNotHeld', 'The condition did not hold'),
  wording(
    'stepWords.conditionNotEvaluated',
    'Condition step "{{name}}" could not be evaluated: {{why}}',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.syncNeedsConfig'],
    STEP + ' names no saved Sync configuration: choose the one it runs',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.syncConfigMissing'],
    STEP + ' names a Sync configuration that is no longer saved ({{id}}): choose another',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.syncConfigInvalid'],
    STEP +
      ' names a Sync configuration that no longer validates ({{why}}): open it on the Sync page and save it again',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.syncGuardRefuses'],
    STEP + ' writes where Production Guard refuses it, whatever anyone answers: {{why}}',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.syncNeedsApproval'],
    STEP +
      ' writes to {{org}}, which Production Guard asks about before a write, and nobody may be there to answer when the pipeline runs: put an Approval step before it',
  ),
  // A Sync, run or simulated.
  wording(
    'stepWords.sync.filesAsIs',
    STEP +
      ' copies the files of its records, and anonymizes the records in the mode everything, as [its configuration says anonymize: true|sandforge.anonymization.mode asks]: a file cannot be anonymized, its content and its name go as the source holds them. Accept under Options on the Sync page that the files are copied as they are, or turn the copy off, and save the configuration',
  ),
  wording('stepWords.sync.done', 'Synced "{{label}}" into {{org}}'),
  wording('stepWords.sync.ran', STEP + ' ran "{{label}}" into {{org}} and did not complete'),
  wording('stepWords.sync.would', 'Would sync "{{label}}" into {{org}}'),
  wording('stepWords.sync.wouldNot', STEP + ' would run "{{label}}" into {{org}} and not complete'),
  wording('stepWords.sync.stopped', '[the run|it] stopped before it synced every object'),
  wording(
    'stepWords.sync.counts',
    '{{number}} [record|records] written, {{failed}} failed and {{back}} skipped of {{of}} read',
  ),
  wording(
    'stepWords.sync.wouldCounts',
    '{{number}} to create, {{done}} to update, {{max}} to delete, {{back}} skipped and {{failed}} refused of {{of}} read',
  ),
  wording(
    'stepWords.sync.first',
    'first run from this store for {{names}}: no watermark yet, every record [was|is] read',
  ),
  wording(
    'sync.delta.full.target_refreshed',
    'the target sandbox was refreshed since the last run',
  ),
  wording('sync.delta.full.target_emptied', 'the target held none of its records'),
  wording(
    'sync.delta.full.source_refreshed',
    'the source sandbox was refreshed since the last run',
  ),
  wording(
    'sync.delta.full.anonymization_rule_changed',
    'SandForge was updated with other anonymization rules since the last run',
  ),
  wording(
    'sync.delta.full.anonymization_changed',
    'the last run did not anonymize as this one does, or under another SANDFORGE_FROZEN_SALT',
  ),
  wording(
    'sync.delta.full.scope_changed',
    'its filter, fields, mapping, key or files changed since the last run',
  ),
  wording('sync.delta.full.removed', 'a removal deleted copies the last runs wrote'),
  wording(
    'sync.delta.full.related_only',
    'only the records related to those of the other objects are read, all each run',
  ),
  wording('sync.delta.full.reset', 'a full run was asked'),
  wording('sync.delta.full.unreadable', 'the watermark this store kept could not be read'),
  wording('sync.delta.full.no_modstamp', 'the source gives no SystemModstamp to read from'),
  wording(
    'sync.delta.full.not_saved',
    'the configuration is not a saved one, and keeps no watermark',
  ),
  wording('stepWords.sync.whole', 'every record of {{names}} [was|is] read'),
  wording('stepWords.sync.once', 'once'),
  wording('stepWords.sync.fromWatermark', "{{names}} read from the last run's watermark"),
  wording(
    'stepWords.sync.textsOwed',
    'texts of {{names}} that may say a name of {{others}} are not written since {{until}}, as these names could not be read, and a delta run reads only what changed: give the user read access to {{_}}, to their fields and to their records, then have the texts written by a full run: "Run full next time" beside the configuration, or its mode set to full',
  ),
  wording(
    'stepWords.sync.fieldsSince',
    'the run writes {{others}} of {{names}}, which it did not when it last read that object in full: {{number}} [record|records] not changed since [holds|hold] a value there that no delta run writes: have it written by a full run, "Run full next time" beside the configuration, or its mode set to full',
  ),
  wording(
    'stepWords.sync.fieldsSinceUncounted',
    'the run writes {{others}} of {{names}}, which it did not when it last read that object in full: records not changed since may hold a value there that no delta run writes: have it written by a full run, "Run full next time" beside the configuration, or its mode set to full',
  ),
  wording(
    'stepWords.sync.copiedAsHeld',
    'personal data copied as the source holds it, but for emails and phone numbers unless kept: its configuration says anonymize: false, which sandforge.anonymization.mode does not change',
  ),
  wording(
    'stepWords.sync.everything',
    'personal data in the mode everything, as [its configuration says anonymize: true|sandforge.anonymization.mode asks]',
  ),
  wording(
    'stepWords.sync.keysAsHeld',
    'but for the keys that go as the source holds them ({{names}})',
  ),
  wording(
    'stepWords.sync.earlierCopies',
    "{{number}} [record|records] an earlier run copied left as [it is|they are], not anonymized by this run: if that earlier run did not anonymize, [it keeps|they keep] the source's personal data; delete what that run created and run this again, or mask [it|them] in the target with Data operations",
  ),
  wording('stepWords.otherReasons', 'and {{number}} other [reason|reasons]'),
  wording(
    'stepWords.sync.cut',
    'the read of the source stopped at {{number}} records of {{names}} (sandforge.sync.maxRecordsPerObject): the run copied part of [it|each]. {{_raise}}a filter on CreatedDate, one range per run. To copy a sample of the source that fits the target instead, use Forge, with Depth ALL and Records per object set to A sample that fits the target',
  ),
  wording(
    'stepWords.sync.wouldCut',
    '{{names}} read only up to {{number}} records (sync.maxRecordsPerObject): the run copies part of each',
  ),
  wording('stepWords.sync.namesUnread', 'the names of {{names}} could not be read'),
  wording(
    'stepWords.sync.textsLeft',
    'and {{number}} text(s) that may say one of them were not written',
  ),
  wording(
    'stepWords.sync.namesAgain',
    '{{apiNames}}: the failure may pass, so the next run reads the same records again, once, for their texts to be written with these names',
  ),
  wording(
    'stepWords.sync.namesChanged',
    '{{apiNames}}: the next run reads only what changed since this one. Give the user read access to the object, to its fields and to its records, then have the texts written by a full run: "Run full next time" beside the configuration, or its mode set to full',
  ),
  wording(
    'stepWords.sync.goingOn',
    'A run of this configuration into this org, started at {{until}} [in VS Code|from the command line], has not ended, and both would create the same records. Run this one once that run ends, or cancel that run first: [in Live Operations on the Monitor page|with Ctrl+C where it runs]',
  ),
  wording(
    'stepWords.sync.uncounted',
    'The records to write could not be counted ({{why}}), so nothing was written',
  ),
  wording(
    'stepWords.sync.simulationStopped',
    STEP + ' was stopped before its simulation read every object',
  ),
  wording(
    'stepWords.cannotSimulate',
    STEP + ' cannot be simulated here: nothing can read what it would do',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.seedNeedsTemplate'],
    STEP + ' names no Seed template: choose the one it seeds with',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.seedTemplateMissing'],
    STEP +
      ': No Seed template is saved under {{id}}, and SandForge ships none: it was deleted on the Seed page. Choose another',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.seedTemplateInvalid'],
    STEP +
      ': The Seed template "{{label}}" no longer validates ({{why}}): open it on the Seed page and save it again',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.seedTemplateUsesAi'],
    STEP +
      ': The Seed template "{{label}}" fills {{names}} with AI rules: a pipeline runs where nobody watches, and an AI rule sends field names to Anthropic on each run. Give [it a Faker rule|them Faker rules] on the Seed page',
  ),
  wording(
    'automation.runnability.seedTemplateMissing',
    'No Seed template is saved under {{id}}, and SandForge ships none: it was deleted on the Seed page. Choose another',
  ),
  wording(
    'automation.runnability.seedTemplateInvalid',
    'The Seed template "{{label}}" no longer validates ({{why}}): open it on the Seed page and save it again',
  ),
  wording(
    'automation.runnability.seedTemplateUsesAi',
    'The Seed template "{{label}}" fills {{names}} with AI rules: a pipeline runs where nobody watches, and an AI rule sends field names to Anthropic on each run. Give [it a Faker rule|them Faker rules] on the Seed page',
  ),
  // A seed, run or simulated.
  wording('stepWords.seed.done', 'Seeded {{number}} [record|records] into {{org}}'),
  wording(
    'stepWords.seed.short',
    STEP +
      ' seeded {{org}} and did not complete: {{number}} [record|records] created, {{failed}} refused',
  ),
  wording(
    'stepWords.seed.cancelled',
    STEP +
      ' was cancelled: it had created {{number}} [record|records] in {{org}}, which stay there',
  ),
  wording('stepWords.seed.hadCreated', 'It had created {{number}} [record|records] in {{org}}'),
  wording('stepWords.seed.nothing', 'Nothing was created in {{org}}'),
  wording(
    'stepWords.seed.unanswered',
    "A call it sent was never answered, so {{org}} may hold records of it: look in Seed's History",
  ),
  wording(
    'stepWords.seed.freeSpace',
    "Free some disk space, or restore the right to write in the extension's storage folder, before running it again",
  ),
  wording('stepWords.seed.takeBack', "delete them from Seed's History"),
  wording('stepWords.seed.would', 'Would seed "{{label}}" into {{org}}'),
  wording(
    'stepWords.seed.asTemplate',
    '{{held:records}} of {{objects:objectCount}}, as its template asks',
  ),
  wording('stepWords.storage.toWrite', 'data storage: about {{mb}} MB to write'),
  wording(
    'stepWords.storage.automation',
    "about {{mb}} MB of it for what the target's automation creates under them",
  ),
  wording('stepWords.storage.atMost', '{{mb}} MB of it at most'),
  wording(
    'stepWords.storage.flowMayNot',
    "{{label}} on {{apiName}} starts only on a record whose {{fields}} [is|are] filled, which the seed [may leave empty|leaves empty and the target's automation may fill first]",
  ),
  wording(
    'stepWords.storage.flowNot',
    'nothing counted for {{label}} on {{apiName}}: it starts only on a record whose {{fields}} [is|are] filled, which the seed leaves empty',
  ),
  wording('stepWords.storage.left', '{{org}} has {{mb}} MB left of {{total}} MB'),
  wording('stepWords.storage.near', 'close to what it has left'),
  wording('stepWords.storage.unread', 'what {{org}} has left could not be read ({{why}})'),
  wording(
    'stepWords.requests.unread',
    'about {{sent:requests}}; what {{org}} has left today could not be read ({{why}})',
  ),
  wording(
    'stepWords.requests.left',
    'about {{sent:requests}} of the {{number}} {{org}} has left today',
  ),
  wording('stepWords.seconds', 'about {{seconds}} s'),
  wording(
    ['stepWords.at', 'automation.runnability.anonymizeNeedsTemplate'],
    STEP + ' names no masking template: choose the one it masks with',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.writeNoRetries'],
    STEP +
      ': A masking step is never tried again: a second try masks again what the first one masked — an address it hashed is hashed once more, and no longer gives the same pseudonym on Contact and on Lead. Set its retries to 0',
  ),
  wording(
    'automation.runnability.writeNoRetries',
    'A masking step is never tried again: a second try masks again what the first one masked — an address it hashed is hashed once more, and no longer gives the same pseudonym on Contact and on Lead. Set its retries to 0',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.anonymizeFilterNeedsObject'],
    STEP +
      ': A masking condition filters the rows of one object: name the object it holds, or remove the condition',
  ),
  wording(
    'automation.runnability.anonymizeFilterNeedsObject',
    'A masking condition filters the rows of one object: name the object it holds, or remove the condition',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.anonymizeTemplateMissing'],
    STEP +
      ': No masking template a pipeline can use is under {{id}}: deleted since, or for DataOps alone. Choose another',
  ),
  wording(
    'automation.runnability.anonymizeTemplateMissing',
    'No masking template a pipeline can use is under {{id}}: deleted since, or for DataOps alone. Choose another',
  ),
  wording(
    'stepWords.mask.notOne',
    'The masking step is not one the DataOps page would run ({{why}})',
  ),
  wording(
    'stepWords.mask.cannotVerify',
    STEP +
      " cannot verify the masking here: DataOps's verification is not available in this window. Turn off its verification, or run the pipeline where it is",
  ),
  wording('stepWords.mask.done', 'Masked {{number}} [record|records] in {{org}}'),
  wording('stepWords.mask.rowsWhere', 'the {{apiName}} rows where {{filter}}'),
  wording('stepWords.mask.everyRow', 'every {{apiName}} row'),
  wording('stepWords.mask.everyRowOf', 'every row of {{apiNames}}'),
  wording('stepWords.mask.nothingHeld', '{{number}} more held nothing to mask'),
  wording(
    'stepWords.mask.snapshot',
    'the snapshot {{id}} keeps the values it wrote over, in clear, until it is deleted on the DataOps page, where a restore writes them back',
  ),
  wording(
    'stepWords.mask.snapshotTaken',
    'The snapshot {{id}} it took keeps the values it wrote over, in clear, until it is deleted on the DataOps page',
  ),
  wording('stepWords.mask.noSnapshot', 'no snapshot was kept'),
  // Two pieces in one where no bracket parts them: the name of the org took in the second.
  wording(
    'stepWords.mask.cancelledWithLeft',
    STEP +
      ' was cancelled: it masked {{number}} [record|records] in {{orgNamed}} before the stop, and {{back}} still hold their values',
  ),
  wording(
    'stepWords.mask.cancelledWithInPart',
    STEP +
      ' was cancelled: it masked {{number}} [record|records] in {{orgNamed}} before the stop, and {{back}} masked in part ({{parts:inPart}})',
  ),
  wording(
    'stepWords.mask.cancelled',
    STEP + ' was cancelled: it masked {{number}} [record|records] in {{org}}',
  ),
  wording(
    'stepWords.mask.cancelledLeft',
    'before the stop, and {{number}} still hold their values',
  ),
  wording(
    'stepWords.mask.cancelledInPart',
    'before the stop, and {{number}} masked in part ({{parts:inPart}})',
  ),
  wording('stepWords.mask.inPart', '[and |]{{number}} masked in part ({{parts:inPart}})'),
  wording(
    'stepWords.mask.cancelledVerifying',
    STEP +
      ' was cancelled as it verified the masking: it masked {{number}} [record|records] in {{org}}',
  ),
  wording('stepWords.mask.short', STEP + ' masked {{org}} and did not complete'),
  wording('stepWords.mask.left', '{{counts:perObject}} still hold their values'),
  wording('stepWords.refusedByOrg', 'refused by the org: {{apiName}}: {{why}}'),
  wording(
    'stepWords.mask.notInSnapshot',
    '{{number}} of them because the snapshot holds no copy of them, left as they are until the step runs again',
  ),
  wording(
    'stepWords.mask.changedMeanwhile',
    '{{number}} of them changed by someone while their update waited to go again, and left so: the step masks them as it runs again',
  ),
  wording(
    'stepWords.mask.during',
    '{{number}} of them created while the step ran, too late for it to mask them: they keep their values until it runs again',
  ),
  wording(
    'stepWords.mask.own',
    '{{number}} of them created by the user the step writes as, most likely by a flow or a trigger its updates start, which the step would start again: [turn off what the mute left running|muteAutomation in the step keeps quiet what the org has a bypass for]',
  ),
  wording(
    'stepWords.mask.copies',
    "{{number}} of them copies of events in invitees' calendars, which Salesforce writes with their event alone: mask the event itself, or widen the filter of the step",
  ),
  wording(
    'stepWords.mask.untold',
    'it could not check whether records were created in {{names}} while it ran. Any that were keep their values: run it again while nothing else writes to the org',
  ),
  wording(
    'stepWords.mask.untold',
    'Yet it could not check whether records were created in {{names}} while it ran. Any that were keep their values: run it again while nothing else writes to the org',
  ),
  wording(
    'stepWords.mask.leftNotKept',
    'Yet that it left none could not be kept with its snapshot, whose verification says incomplete: this machine took no more writes',
  ),
  wording(
    'stepWords.mask.namesNotRead',
    'Yet the run could not tell, in {{names}}, whom the texts it masked are about: names may stay in those texts, which a verification of the masking finds',
  ),
  // The field history of what it masks.
  wording(
    'stepWords.history.deleted',
    'Field history: {{number}} line(s) deleted for good ({{names}}), {{failed}} refused by the org, {{back}} left holding a value of a masked field',
  ),
  wording(
    'stepWords.history.notReached',
    'The history of {{number}} masked record(s) was not reached before the run stopped',
  ),
  wording('stepWords.orgSaid', '[Yet |]The org said: {{why}}'),
  wording(
    'stepWords.history.stillHeld',
    '[Yet |]its field history still holds values it masked: {{failed}} refused by the org, {{back}} left',
  ),
  wording('stepWords.history.notReached', 'the history of {{number}} masked record(s) not reached'),
  wording(
    'stepWords.history.notKnown',
    '[Yet |And |and |]whether its field history still holds a value it masked is not known for {{number}} masked record(s)',
  ),
  // Its verification.
  wording(
    'stepWords.verify.clean',
    'Verified against the [set of slices|snapshot] {{id}}: no value left, {{done}} of {{of}} [record|records] read again',
  ),
  wording('stepWords.verify.cleanHistory', 'and no line of field history holds one'),
  wording(
    'stepWords.verify.left',
    'Verified against the [set of slices|snapshot] {{id}}: values left',
  ),
  wording('stepWords.verify.fieldLeft', '{{lookup}} on {{number}} [record|records]'),
  wording(
    'stepWords.verify.elsewhereEmail',
    'an email address kept from a masked field in {{lookup}} on {{number}} [record|records]',
  ),
  wording(
    'stepWords.verify.elsewherePhone',
    'a phone number kept from a masked field in {{lookup}} on {{number}} [record|records]',
  ),
  wording(
    'stepWords.verify.elsewhereName',
    'a full name kept from a masked field in {{lookup}} on {{number}} [record|records]',
  ),
  wording(
    'stepWords.verify.historyLeft',
    '{{number}} [line|lines] of {{label}} still hold a value of a masked field',
  ),
  wording(
    'stepWords.verify.open',
    "The DataOps page's Backups tab verifies {{id}} again and opens those records; on a command line, sandforge dataops verify --org <alias> --backup {{_}} reads them again",
  ),
  wording(
    'stepWords.verify.incomplete',
    'Verified against the [set of slices|snapshot] {{id}}: no value found left, but {{done}} of {{of}} [record|records] were read again',
  ),
  wording('stepWords.verify.gone', '{{number}} gone since'),
  wording('stepWords.verify.notRead', '{{number}} not read'),
  wording('stepWords.verify.bound', 'the bound of {{number}} requests came first'),
  wording('stepWords.verify.noSlice', '{{number}} no slice kept'),
  wording(
    'stepWords.verify.notKept',
    '{{number}} more [record|records] left as they were, the snapshot holding no copy of them',
  ),
  wording(
    'stepWords.verify.leftUnsaid',
    'the run did not say, with its snapshot, every record it left as it was',
  ),
  wording('stepWords.verify.notReached', '{{number}} {{apiName}} record(s) no slice reached'),
  wording(
    'stepWords.verify.notReachedUnknown',
    '{{apiName}} records no slice reached, how many is not known',
  ),
  wording(
    'stepWords.verify.lateNotCounted',
    '{{apiName}} records created during the run not counted',
  ),
  wording('stepWords.verify.historyUnread', 'the field history of {{apiName}} not read ({{why}})'),
  wording('stepWords.verify.nothing', 'Nothing to verify: the run masked no record'),
  wording(
    'stepWords.verify.noSnapshot',
    'Yet its verification has nothing to read the records against: the run kept no snapshot',
  ),
  wording(
    'stepWords.verify.notHere',
    "Yet its masking was not verified: DataOps's verification is not available here",
  ),
  wording('stepWords.verify.refused', 'Yet its verification was refused{{code?}}: {{why}}'),
  wording('stepWords.mask.would', 'Would mask {{number}} [record|records] in {{org}}'),
  wording(
    'stepWords.mask.wouldNothing',
    'Would mask nothing in {{org}}: no row of {{names}} holds anything to mask',
  ),
  wording(
    'stepWords.mask.archivedUncounted',
    'those the org archived among them, which it would not count',
  ),
  wording(
    'stepWords.mask.archived',
    '{{number}} of them archived by the org, which a run masks too',
  ),
  wording('stepWords.mask.fieldsOf', '{{number}} of {{apiName}} ({{apiNames}})'),
  wording('stepWords.mask.perObject', '{{number}} of {{apiName}}'),
  wording('stepWords.mask.afterSnapshot', 'after a snapshot of them'),
  wording(
    'stepWords.mask.wouldVerify',
    'Once it ended, the step would verify the masking against that snapshot: a value left fails it',
  ),
  wording(
    'stepWords.history.keeps',
    "{{apiName}}'s field history ({{names}}) keeps {{fields}}, [at least |]{{number}} line(s) already holding their values for these records: the masking adds a line per record and field it changes, the original value with it",
  ),
  wording(
    'stepWords.history.keepsUncounted',
    "{{apiName}}'s field history ({{names}}) keeps {{fields}}: the masking adds a line per record and field it changes, the original value with it",
  ),
  wording(
    'stepWords.history.lines',
    "{{apiName}}'s field history ({{names}}), [at least |]{{number}} line(s) already holding their values for these records",
  ),
  wording('stepWords.history.of', "{{apiName}}'s field history ({{names}})"),
  wording(
    'stepWords.history.wouldDelete',
    'The step deletes those lines of the records it masks, for good, as it goes',
  ),
  wording(
    'stepWords.history.couldDelete',
    'purgeHistory would delete those lines of the records it masks, for good',
  ),
  wording(
    'stepWords.history.cannotDelete',
    'They cannot be deleted by this user: In Setup, turn on "Enable Delete from Field History" (User Interface), then give the user the "Delete From Field History" permission in a permission set',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.checkpointRefusedOnProduction'],
    STEP +
      ' names {{org}}, a production org or one SandForge cannot tell is not: SandForge takes no checkpoint of one',
  ),
  wording(
    'stepWords.checkpoint.done',
    "Took the checkpoint '{{label}}' of {{org}}: {{held:records}} of {{objects:objectCount}}, {{size}} on this machine",
  ),
  wording('stepWords.checkpoint.keptUntilDeleted', 'kept until it is deleted'),
  wording('stepWords.checkpoint.keptDays', 'kept {{number}} [day|days]'),
  wording('stepWords.checkpoint.moved', '{{number}} [record|records] changed while it was taken'),
  wording(
    'stepWords.checkpoint.would',
    'Would take a checkpoint of {{org}}: {{held:records}} of {{objects:objectCount}} now',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.rewindNotConfirmed'],
    STEP +
      " has never been confirmed: open it and type the org's alias, or, for an org that has none, its name or Organization Id",
  ),
  wording(
    ['stepWords.at', 'automation.runnability.rewindChangedSinceConfirmed'],
    STEP +
      " has not been confirmed since it was changed: open it and type the org's alias, or, for an org that has none, its name or Organization Id",
  ),
  wording(
    ['stepWords.at', 'automation.runnability.rewindCheckpointMissing'],
    STEP +
      ' rewinds to the checkpoint {{id}}, which is not kept on this machine: it was deleted or expired, or the pipeline came from another machine. Take a checkpoint here, choose it, and confirm the step again',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.rewindCheckpointOtherOrg'],
    STEP + ' rewinds {{org}} to the checkpoint {{label}}, which was taken of another org',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.rewindCheckpointRefreshed'],
    STEP +
      ' rewinds to the checkpoint {{label}}, of the org a sandbox was before its refresh: the sandbox is another org now, which the checkpoint no longer rewinds; exported, it is still replayed in another org. Take a checkpoint of the sandbox again, and choose it',
  ),
  wording(
    ['stepWords.at', 'automation.runnability.rewindCheckpointUnusable'],
    STEP +
      ' rewinds to the checkpoint {{label}}, [whose file cannot be read: it can only be deleted|whose take is under way or never ended|whose take failed: it can only be deleted|of a scratch org that has expired, which it no longer rewinds; exported, it is still replayed in another org]',
  ),
  // A rewind.
  wording('stepWords.rewind.done', 'Rewound {{org}} to the checkpoint {{id}}'),
  wording('stepWords.rewind.short', STEP + ' rewound {{org}} and did not complete ({{id}})'),
  wording('stepWords.rewind.stopped', STEP + ' was stopped part way in {{org}}'),
  wording(
    'stepWords.rewind.counts',
    '{{number}} deleted, {{done}} given their values back, {{back}} brought back from the recycle bin',
  ),
  wording('stepWords.rewind.madeAgain', '{{number}} made again with new Ids'),
  wording('stepWords.rewind.requests', 'with {{sent:requests}}'),
  wording(
    'stepWords.rewind.differ',
    '{{number}} [record|records] still [differs|differ] from the checkpoint',
  ),
  wording('stepWords.rewind.unread', 'and {{names}} could not be read'),
  wording(
    'stepWords.rewind.writtenOver',
    'and what someone changed on {{number}} [record|records] in the second before the rewind wrote them may have been written over',
  ),
  wording('stepWords.rewind.undo', 'Undo on the Checkpoints page reverses it until {{until}}'),
  wording('stepWords.rewind.nothingToUndo', 'it wrote nothing Undo would reverse'),
  wording('stepWords.rewind.would', 'Would rewind {{org}} to the checkpoint {{id}}'),
  wording(
    'stepWords.rewind.wouldCounts',
    '{{number}} to delete, {{done}} to give their values back, {{back}} to bring back from the recycle bin',
  ),
  wording('stepWords.rewind.wouldMakeAgain', '{{number}} to make again with new Ids'),
  wording(
    'stepWords.rewind.wouldBeRefused',
    '{{number}} of them Salesforce will refuse for a required field the rewind leaves out, which its preview names, in the Checkpoint panel or by sandforge checkpoint rewind --dry-run',
  ),
  // What a step's mute did.
  wording(
    'stepWords.mute.nothingFound',
    'mute: nothing found can be muted: no flow, process or workflow rule the run fires has a bypass a permission set of the target holds; the run goes on as without the option',
  ),
  wording(
    'stepWords.mute.allHeld',
    'mute: assigned nothing; {{names}} held already to the user the run writes as in {{org}}, for the run alone',
  ),
  wording(
    'stepWords.mute.assignedHeld',
    'mute: assigned {{names}}; {{others}} held already to the user the run writes as in {{org}}, for the run alone',
  ),
  wording(
    'stepWords.mute.assigned',
    'mute: assigned {{names}} to the user the run writes as in {{org}}, for the run alone',
  ),
  wording(
    'stepWords.mute.tookBackBefore',
    'taken back before the run: {{names}}, found assigned to the user the run writes as for a run whose process ended as it assigned [it|them]; found by user and set, not by id: had an admin assigned [it|them] to that user since, theirs went with [it|them]',
  ),
  wording(
    'stepWords.mute.silenced',
    'silenced: {{apiName}}: {{what:automation}} (bypass {{label}})',
  ),
  wording(
    'stepWords.mute.stillRuns',
    'still runs: {{apiName}}: {{what:automation}} ({{reason:stillWhy}})',
  ),
  wording('stepWords.mute.alsoLifts', 'also lifts: {{what:lifted}} ({{label}}, in {{names}})'),
  wording(
    'stepWords.mute.grantsUnread',
    'what {{names}} grants could not be read{{why?}}: what else it lifts is not known',
  ),
  wording(
    'stepWords.mute.rulesUnread',
    '{{number}} validation rule formula(s) not read: whether the sets lift those rules is not known',
  ),
  wording(
    'stepWords.mute.rulesUnreadAll',
    'the validation rules of the objects written could not be read{{why?}}: whether the sets lift any is not known',
  ),
  wording('stepWords.mute.takenBack', 'taken back: {{names}}, as the run ended'),
  wording(
    'stepWords.mute.passed',
    'stays assigned: {{names}}, for another run that mutes {{org}} as the same user, which takes [it|them] back as it ends',
  ),
  wording('stepWords.mute.notTakenBack', 'not taken back: {{why}}'),
  wording('stepWords.mute.leaseHeld', 'lease not released: {{why}}'),
  wording('stepWords.mute.untilLease', 'the assignments stay until the lease ends'),
  wording(
    'checkpoint.refused.emailsDelivered.all',
    `{{org}} delivers every email its automation sends (Setup > Deliverability: All email), and what still runs as this ${A_RUN} writes its records sends some: {{senders}}`,
  ),
  wording(
    'checkpoint.refused.emailsDelivered.unread',
    `Whether {{org}} delivers the emails its automation sends could not be read ({{why}}), and what still runs as this ${A_RUN} writes its records sends some: {{senders}}`,
  ),
  // The emails the org sends as a step writes, which refuse it.
  wording(
    'stepWords.emails.allMaySend',
    `{{org}} delivers every email its automation sends (Setup > Deliverability: All email), and what runs as this ${A_RUN} writes its records could not all be read ({{cause}}), so it may send some`,
  ),
  wording(
    'stepWords.emails.unreadMaySend',
    `Whether {{org}} delivers the emails its automation sends could not be read ({{why}}), and what runs as this ${A_RUN} writes its records could not all be read ({{cause}}), so it may send some`,
  ),
  wording('stepWords.checkpointFirst', 'The checkpoint before the run could not be taken: {{why}}'),
  wording('stepWords.emails.unlisted', 'what could not be read may send more ({{why}})'),
  wording(
    'stepWords.emails.toHeld',
    `They go to the addresses the records and the alerts name: those of the records this ${A_RUN} writes, as they hold them, the records' owners, the records already in {{_}}, and an address an alert names`,
  ),
  wording(
    'stepWords.emails.toNeutralized',
    `They go to the addresses the records and the alerts name: those this ${A_RUN} writes are under .invalid, but not the records' owners, the records already in {{_}}, nor an address an alert names`,
  ),
  wording(
    'stepWords.emails.accept',
    "Turn on acceptEmails in the step [to mask all the same|and confirm it again to rewind all the same], set the org's deliverability to System email only, or turn off what sends them",
  ),
  wording(
    'stepWords.emails.acceptOrCheck',
    'Turn on acceptEmails in the step [to mask all the same|and confirm it again to rewind all the same], or check Setup > Deliverability: on System email only or No access, none of them goes out',
  ),
  // Nobody is asked in a step: what lifts it is said for the run, then what else does.
  ...EMAILS_LIFTED.flatMap(([lift, lifted]) =>
    EMAILS_ELSE.map(([other, otherwise]) => wording([lift, other], `${lifted}, ${otherwise}`)),
  ),
  wording(
    'stepWords.emails.quietedRun',
    '--mute-automation keeps quiet {{senders}}, which [tests|test] a bypass a permission set of {{_}} holds',
  ),
  wording(
    'stepWords.emails.quieted',
    'muteAutomation in the step keeps quiet {{senders}}, which [tests|test] a bypass a permission set of {{_}} holds',
  ),
  wording('stepWords.emails.notQuieted', 'it cannot quiet {{senders}}'),
  wording(
    'checkpoint.refused.emailsDelivered.notMuted',
    `The mute's lease does not hold every permission set it was to assign, and what they were to keep quiet still runs for this ${A_RUN}: {{senders}} may send emails, and whether {{_}} delivers them was not read, as nothing that sends one was to run`,
  ),
  wording(
    'checkpoint.refused.emailsDelivered.notMuted',
    `The mute's lease does not hold every permission set it was to assign, and what they were to keep quiet still runs for this ${A_RUN}: {{senders}} may send emails, and whether {{_}} delivers them could not be read ({{_}})`,
  ),
  wording(
    'checkpoint.refused.emailsDelivered.notMuted',
    `The mute's lease does not hold every permission set it was to assign, and what they were to keep quiet still runs for this ${A_RUN}: {{senders}} may send emails, and {{_}} delivers every one of them (All email)`,
  ),
  wording('stepWords.emails.notAsked', "The run's question did not ask about them"),
  wording(
    'stepWords.emails.acceptOrAgain',
    'Turn on acceptEmails in the step [to mask all the same|and confirm it again to rewind all the same], or run it again once the lease can assign them',
  ),
  wording(
    'stepWords.emails.muteWay',
    'Turn off what sends them, give the user it writes as the bypass that keeps them quiet (muteAutomation in the step assigns {{names}} for {{_}} alone, and what still sends then fits what is left today), or mask fewer records',
  ),
  wording(
    'stepWords.emails.muteShort',
    'muteAutomation in the step would not keep enough of them quiet',
  ),
  // What the org runs as a masking writes, which refuses it.
  wording(
    'stepWords.fires.masking',
    '{{org}} runs automation as this masking writes over its records: {{fired}}',
  ),
  wording(
    'stepWords.fires.partUnread',
    'The {{part:parts}} of {{org}} could not be read ({{why}}), so what fires as the masking writes over its records is not known',
  ),
  wording(
    'stepWords.fires.unread',
    'What {{org}} runs as this masking writes over its records could not be read ({{why}}), so what fires is not known',
  ),
  wording(
    'stepWords.fires.accept',
    'Turn on acceptAutomation in the step to mask all the same, or turn that automation off in {{_}} first',
  ),
  wording(
    'stepWords.fires.mute',
    'With muteAutomation in the step, the masking assigns {{names}} to the user it writes as for the masking alone, under a lease, and what [it keeps|they keep] quiet does not fire',
  ),
  wording(
    'stepWords.fires.cannotMute',
    'muteAutomation in the step would be refused: the user the run writes as cannot assign permission sets (neither Assign Permission Sets nor Manage Users)',
  ),
  wording(
    'stepWords.fires.smallest',
    '{{apiNames}} is the smallest permission set of {{org}} that holds {{apiName}}',
  ),
  wording('stepWords.fires.holdToo', '{{apiNames}} [holds|hold] it too'),
  wording(
    'stepWords.fires.assigned',
    'Assigned to the user the masking writes as, it keeps quiet what {{apiName}} excludes',
  ),
  wording(
    'stepWords.fires.noneHolds',
    'No permission set of {{org}} holds {{apiName}}: an admin creates one that includes it, and assigns it to the user the masking writes as',
  ),
  wording(
    'stepWords.rewind.tooMany',
    "The rewind of {{org}} would rewind {{number}} records ({{max}} to delete, {{done}} to give back, {{back}} to bring back), past this step's limit of {{limit}}",
  ),
  wording(
    'stepWords.rewind.tooManyWithNew',
    "The rewind of {{org}} would rewind {{number}} records ({{max}} to delete, {{done}} to give back, {{back}} to bring back, {{failed}} to make again), past this step's limit of {{limit}}",
  ),
  wording(
    'stepWords.rewind.active',
    "{{number}} [person|people] other than the user the rewind writes as changed records of the checkpoint's objects in {{org}} in the hour before the rewind read it: it would undo their work",
  ),
  wording('stepWords.rewind.refused', 'Rewind refused'),
  wording(
    'stepWords.rewind.lift.automation',
    'turn on muteAutomation in the step for what a bypass keeps quiet, or acceptAutomation to let it run, and confirm it again to rewind all the same',
  ),
  wording(
    'stepWords.rewind.lift.automationMuted',
    'turn on acceptAutomation in the step to let what no bypass keeps quiet run, and confirm it again to rewind all the same',
  ),
  wording(
    'stepWords.rewind.lift.noUndo',
    'turn on acceptNoUndo in the step and confirm it again to rewind all the same',
  ),
  wording(
    'stepWords.rewind.lift.recreate',
    'turn on acceptRecreate in the step and confirm it again to rewind all the same',
  ),
  wording(
    'stepWords.rewind.lift.unseen',
    'turn on acceptUnseen in the step and confirm it again to rewind all the same',
  ),
  wording(
    'stepWords.rewind.lift.maxRecords',
    "preview the rewind, then raise the step's maxRecords to what it rewinds and confirm it again",
  ),
  wording(
    'stepWords.rewind.lift.whenActive',
    'run it once they are done, or turn off refuseWhenActive in the step and confirm it again',
  ),
  wording(
    'stepWords.rewind.mayNotDelete',
    'The user SandForge connects to {{org}} as may not delete the {{links}} record(s) this rewind deletes',
  ),
  wording(
    'stepWords.rewind.nobodyToAsk',
    'With nobody to ask whether to delete the rest, the deletion was left untouched',
  ),
  wording(
    'stepWords.rewind.giveDelete',
    'Give the user Delete on those objects, or rewind from the Checkpoints page, which asks',
  ),
  wording(
    'stepWords.rewind.firstPass',
    "What the rewind's first pass wrote stays: its result says what, and Undo reverses it",
  ),
  // The posts of the feed of what it masks.
  wording('stepWords.feed.held', "{{apiName}}'s feed ({{label}})"),
  wording(
    'stepWords.feed.mayHold',
    "{{apiName}}'s feed ({{label}}) may hold values it writes over",
  ),
  wording(
    'stepWords.feed.posts',
    '{{number}} post(s) already holding values of {{apiNames}} for these records',
  ),
  wording(
    'stepWords.feed.postsAtLeast',
    'at least {{number}} post(s) already holding values of {{apiNames}} for these records',
  ),
  wording('stepWords.feed.commented', '{{number}} of them commented on by people'),
  wording('stepWords.feed.asksForNone', 'the masking asks for no post of what it writes'),
  wording(
    'stepWords.feed.keepsCommented',
    'Those people commented on are kept: purgeCommentedPosts deletes them too, their comments with them',
  ),
  wording(
    'stepWords.feed.wouldDelete',
    'The step deletes those posts of the records it masks, for good, as it goes',
  ),
  wording(
    'stepWords.feed.couldDelete',
    'purgeHistory would delete those posts of the records it masks, for good',
  ),
  wording(
    'stepWords.feed.way',
    'The posts of a feed are deleted by a user who has access to Chatter',
  ),
  wording('stepWords.feed.cannotDelete', 'They cannot be deleted by this user'),
  wording(
    'stepWords.feed.right',
    'Deleting a post someone else made takes the "Modify All Data" permission, or "Moderate Chatter"',
  ),
  wording(
    'stepWords.feed.deleted',
    'Feed: {{number}} post(s) deleted for good ({{names}}), {{failed}} refused by the org, {{back}} left holding a value of a masked field',
  ),
  wording(
    'stepWords.feed.deletedWithComments',
    'Feed: {{number}} post(s) deleted for good ({{names}}), {{max}} comment(s) with them, {{failed}} refused by the org, {{back}} left holding a value of a masked field',
  ),
  wording('stepWords.feed.leftCommented', '{{number}} of them because people commented on them'),
  wording(
    'stepWords.feed.stillCommented',
    '{{number}} of them posts people commented on, which purgeCommentedPosts deletes too',
  ),
  wording(
    'stepWords.feed.notReached',
    'The feed of {{number}} masked record(s) was not reached before the run stopped',
  ),
  wording('stepWords.feed.notReached', 'the feed of {{number}} masked record(s) not reached'),
  wording(
    'stepWords.feed.notKnown',
    '[Yet |And |and |]whether its feed still holds a value it masked is not known for {{number}} masked record(s)',
  ),
  wording(
    'stepWords.feed.stillHeld',
    '[Yet |And |]its feed still holds values it masked: {{failed}} refused by the org, {{back}} left',
  ),
  wording(
    'stepWords.history.stillHeld',
    'And its field history still holds values it masked: {{failed}} refused by the org, {{back}} left',
  ),
  wording(
    'stepWords.feed.stillHold',
    'Feed: {{number}} post(s) of the masked records still hold a value of a masked field ({{names}})',
  ),
  wording(
    'stepWords.feed.stillHoldAtLeast',
    'Feed: at least {{number}} post(s) of the masked records still hold a value of a masked field ({{names}})',
  ),
  // Whose changes they say, and why the run made some all the same.
  wording('stepWords.feed.madeBefore', 'they say changes made before the run'),
  wording('stepWords.feed.madeByOthers', 'they say changes this run did not make'),
  wording('stepWords.feed.madeByTheRun', 'this run made them, because {{why:madeBecause}}'),
  wording(
    'stepWords.feed.someByTheRun',
    'this run made {{number}} of them, because {{why:madeBecause}}',
  ),
  wording('stepWords.feed.theOthers', 'the others say changes it did not make'),
  wording(
    'stepWords.feed.purgeTakesThem',
    'A run asked to delete the field history deletes them[ too| all|]',
  ),
  wording(
    'stepWords.feed.notCounted',
    'The run stopped before it counted those of {{number}} masked record(s)',
  ),
  wording(
    'stepWords.feed.unknown',
    'Feed: whether a post still holds a value of a masked field is not known',
  ),
  wording(
    'stepWords.history.archive',
    'Field Audit Trail, where the org keeps one, holds its own copy of such lines, which is not read',
  ),
  // Where what it masked may stay.
  wording(
    'stepWords.elsewhere.names',
    'Not read: records that point at a masked {{names}} keep the names from before where that lookup changed, as a case does for its contact, in their field history and their feed; and Field Audit Trail. A verification does not read them either: the page of DataOps, under "Out of reach", says how to delete them',
  ),
  wording(
    'stepWords.elsewhere.activities',
    'Not read: the history of activities (ActivityFieldHistory), where Setup tracks it: the fields it tracks of {{names}} keep there their values from before; the page of DataOps, under "Out of reach", says how to delete them',
  ),
  wording('stepWords.verify.cleanFeed', 'and no post of the feed holds one'),
  wording(
    'stepWords.verify.cleanBoth',
    'and no line of field history or post of the feed holds one',
  ),
  wording(
    'stepWords.verify.postsLeft',
    '{{number}} [post|posts] of {{label}} still hold a value of a masked field',
  ),
  wording('stepWords.verify.feedUnread', 'the feed of {{apiName}} not read ({{why}})'),
  // Why a schedule starts nothing, or no other scheduler can follow it.
  wording(
    'stepWords.cron.fields',
    'A schedule takes five fields (minute, hour, day of the month, month, day of the week); this one has {{number}}',
  ),
  wording(
    'stepWords.cron.fieldsOrSix',
    'A cron expression has five fields, or six with the seconds first; this one has {{number}}',
  ),
  wording('stepWords.cron.zone', 'SandForge does not know the time zone "{{label}}"'),
  wording(
    'stepWords.cron.noDate',
    'No date in the coming year matches this cron expression: a day of the month its months do not have, such as the 31st of February or April, never comes, and 29 February comes only once in four years',
  ),
  wording(
    'stepWords.cron.valueNotPortable',
    '"{{label}}" is not a value of the {{field:cronFields}} field, which runs {{range}}; the schedulers a launcher uses do not read L, W, # or H',
  ),
  wording(
    'stepWords.cron.value',
    '"{{label}}" is not a value of the {{field:cronFields}} field, which runs {{range}}',
  ),
  wording(
    'stepWords.cron.outOfRange',
    'Constraint error, got value {{label}} expected range {{range}}',
  ),
  wording(
    'stepWords.cron.seconds',
    'It starts at second "{{label}}" of a minute; cron, Task Scheduler and GitHub Actions start a run on a whole minute. Set its seconds to 0',
  ),
  wording(
    'stepWords.cron.bothDays',
    'It names both days of the month ({{label}}) and days of the week ({{range}}): SandForge runs it on either, and other schedulers read such a line their own way. Keep one of the two, and set the other to *',
  ),
  wording(
    'stepWords.cron.twoDays',
    'At the times it names, the clock of {{org}} is on two days, and a line there cannot follow the days it runs on: no single line runs at the same moments. Choose times that stay on one day in {{_}}, or run it every day',
  ),
  wording(
    'stepWords.cron.otherDay',
    "At the times it names, the clock of {{org}} is on another day, and its day of the month or its month would move across a month's end: no single line runs at the same moments. Choose times that stay on the same day in {{_}}",
  ),
  wording(
    'stepWords.cron.minutes',
    'In {{org}}, its minutes no longer go with each of its hours (the zones are [-|]{{number}} minutes apart): no single line runs at the same moments. Name one minute, or one hour',
  ),
  wording(
    'stepWords.cron.monthsByHand',
    'It names days of the month or months, which a daily or weekly trigger does not: create the task in Task Scheduler by hand',
  ),
  wording(
    'stepWords.cron.manyByHand',
    'It starts {{number}} times a day; a task of that many daily triggers is better made with a repetition: create the task in Task Scheduler by hand',
  ),
  wording('stepWords.cron.pipelineUnread', 'The saved pipeline cannot be read'),
  // What an export was refused for.
  wording(
    'stepWords.export.schedules',
    'Pipeline "{{name}}" has {{number}} schedules, and a pipeline file carries one: keep one schedule, save, and export again',
  ),
  wording(
    'stepWords.export.syncGone',
    'Sync step "{{name}}" runs the configuration "{{label}}", which is no longer saved: pick a saved configuration in the step, save the pipeline, and export again',
  ),
  wording(
    'stepWords.export.orgGone',
    'Step "{{name}}" names an org that is no longer registered in SandForge: pick an org in the step, or in its Sync configuration, save, and export again',
  ),
  wording(
    'stepWords.export.issues',
    'The pipeline file would not read: {{number}} [issues|issue]. Fix each where the pipeline, its orgs or the settings hold it, and export again',
  ),
  wording(
    'automation.export.refused.NOT_SAVED',
    'No pipeline is saved under this id: save the pipeline, then export it. An export takes the pipeline as saved',
  ),
  wording(
    'automation.export.refused.VERSION_UNKNOWN',
    'This SandForge does not say which release it is, which the file and its launchers name: nothing was exported',
  ),
  wording('stepWords.refusedFor', '{{apiName}}, {{number}} × {{why}}'),
  wording('stepWords.refusedNote', 'refused: {{apiName}}, {{why}}'),
  wording('stepWords.refusals', 'refused'),
  wording('stepWords.cancelled', STEP + ' was cancelled: {{why}}'),
  wording('stepWords.notDone', 'Step "{{name}}" failed'),
  wording('stepWords.seed.stoppedBefore', STEP + ' stopped before its end: {{why}}'),
  wording('stepWords.sync.wouldStop', STEP + ' would stop on {{label}}: {{why}}'),
  wording('stepWords.wouldBeRefusedToo', 'It would be refused too ({{id}}): {{why}}'),
  wording('stepWords.wouldBeRefused', STEP + ' would be refused: {{why}}'),
  wording('stepWords.mute.nothing', 'mute: {{why}}'),
  wording('stepWords.rewind.kept', '{{objects:keptOf}}: {{why}}'),
  wording('stepWords.step', STEP),
  wording(
    'stepWords.history.valueless',
    '{{fields}} [is|are] tracked without [its|their] value: those lines hold none',
  ),
  wording('stepWords.check.notRead', '{{check}} was not read'),
  wording('stepWords.history.notRead', 'Not read: {{why}}'),
];

/**
 * What a step's text says, piece by piece, up to the first no wording knows.
 *
 * @param text - The summary or the error of a step, as its run kept it.
 */
export function stepPieces(text: string): TextPieces {
  return piecesIn(text, STEP_WORDINGS, STEP_LISTS);
}

/** What every piece is written as, for a test to find in it the words the steps write. */
export function stepWordings(): string[] {
  return [...STEP_WORDINGS, ...Object.values(STEP_LISTS).flat()].map(({ said }) => said);
}

/** The keys the panel must hold words under: what every piece may be said by. */
export function stepWordKeys(): string[] {
  const every = [...STEP_WORDINGS, ...Object.values(STEP_LISTS).flat()];
  return [...new Set(every.flatMap(({ keys }) => keys))].sort();
}

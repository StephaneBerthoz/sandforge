#!/usr/bin/env tsx
/**
 * sandforge-autopilot — headless Autopilot runner.
 *
 * The fourth of these. The first three found eighteen defects between them,
 * every one against a real org and none against any gate. Autopilot is the
 * module that orchestrates the others, so it is where a defect of composition
 * shows: it scans both orgs, builds a dependency graph, generates waves and
 * writes them, with its own query and insert paths rather than Forge's or
 * Seed's.
 *
 * It drives the same `AutopilotOrchestrator` the panel drives, through the
 * same executor, scanner, graph builder, plan generator and remapper, the
 * same personal-field detector and the same write gate. What it leaves out is
 * what the panel adds around a run: events posted to a webview and grappe
 * partitioning.
 *
 * Usage:
 *   pnpm exec tsx packages/extension/cli/sandforge-autopilot.ts \
 *     --source SRC --target TGT --object Account --object Contact
 *
 * Run from the repository root of a checkout, after pnpm install and
 * pnpm build:shared.
 */

import type { Connection } from 'jsforce';
import type {
  AutopilotFitMode,
  AutopilotPlanScope,
  AutopilotRefusal,
  ComplianceFrameworkType,
  ExecutionPlan,
  ForgeContactPointsReport,
  ForgeTargetAutomation,
  FrozenSmallerCalls,
  RecordTypeGiven,
  RunCheckpointEstimate,
  RunCheckpointInfo,
  RunCheckpointRequest,
  RunCheckpointTaken,
  StorageRoomNotCounted,
} from '@sandforge/shared';
import {
  ANONYMIZATION_ENV,
  ANONYMIZE_EVERYTHING_FLAG,
  FORGE_MAX_RECORDS_PER_OBJECT_BOUND,
  stillRunningOf,
} from '@sandforge/shared';
import { elapsedSince } from './elapsedSince.js';
import { loadOrgPair } from './orgPair.js';
import {
  ACCEPT_SECOND_COPY,
  earlierRunsUnreadLine,
  secondCopyArgsOf,
  secondCopyHelp,
  secondCopyLines,
  secondCopyStop,
  takeBackLine,
  type SecondCopyArgs,
} from './secondCopyAsk.js';
import { lostCallLines } from './autopilotLostCalls.js';
import { autopilotWayOnLines } from './autopilotStop.js';
import { countInTargetOver } from '../src/core/common/earlierCopies.js';
import { autopilotAuditObjects } from '../src/modules/autopilot/autopilotAudit.js';
import { expectedRequestsOf, planWriteGateOf } from '../src/modules/autopilot/autopilotPlanGate.js';
import { autopilotRunDroppedWords } from '../src/modules/autopilot/autopilotRunsDropped.js';
import {
  AutopilotRunKeeper,
  autopilotRuns,
  earlierAutopilotCopies,
} from '../src/modules/autopilot/autopilotRuns.js';
import { makeConn } from './sfSession.js';
import { refuseOneOrgTwice } from './oneOrgTwice.js';
import { typeDryRunTarget } from './dryRunTarget.js';
import { isProductionTarget, refuseProductionTarget } from './targetKind.js';
import { refuseUnreadArguments, type CommandFlags } from './commandLine.js';
import { lineRunMode } from './anonymizationSetting.js';
import {
  heardUntilOver,
  onStopSignal,
  sayInterrupted,
  stopCutNothingLine,
  stopExitCode,
  workOverWords,
  type StopSignal,
} from './stopSignals.js';
import { dryRunExit, endWith, runExitCode } from './exitCodes.js';
import {
  nothingWrittenWords,
  refusedLine,
  refusedSummary,
  wouldBeRefusedJson,
  wouldBeRefusedLine,
  type RunRefusal,
} from './runRefused.js';
import { lostSessionFirst } from './lostSession.js';
import {
  ACCEPT_STAGING,
  runStagingHelp,
  runStagingStop,
  stagingArgsOf,
  type StagingArgs,
} from './stagingGate.js';
import {
  ACCEPT_UNREAD_CLASSIFICATION,
  CLASSIFICATION_UNREAD,
  classificationUnreadRefusal,
  unreadNotAccepted,
} from '../src/core/precheck/unreadClassification.js';
import {
  ACCEPT_UNREAD_CLASSIFICATION_HELP,
  acceptUnreadClassificationOf,
  type AcceptUnreadClassificationArgs,
} from './acceptUnreadClassification.js';
import { realRunWords, sayDryRunVerdict } from './dryRunVerdict.js';
import { autopilotRefusalLines, cutShortLines, leftOutOfTheAutopilot } from './autopilotLeftOut.js';
import { sayPartialRun } from './partialRun.js';
import { askedHelp, missingWords, shortHelp } from './shortHelp.js';
import {
  AutopilotOrchestrator,
  type AutopilotPlanFit,
} from '../src/modules/autopilot/AutopilotOrchestrator.js';
import {
  DEFAULT_SCAN_DEPTH,
  DEFAULT_SCAN_OBJECTS,
  SchemaScanner,
} from '../src/modules/autopilot/SchemaScanner.js';
import type {
  AutopilotConnection,
  LookupsPastTheCut,
} from '../src/modules/autopilot/SchemaScanner.js';
import { DependencyGraphBuilder } from '../src/modules/autopilot/DependencyGraphBuilder.js';
import { ComplianceEngine } from '../src/modules/autopilot/ComplianceEngine.js';
import { refusedFormsLines } from '../src/modules/forge/stages/contactPointForms.js';
import {
  duplicateRuleLines,
  duplicateRulesOnWritten,
  duplicateRulesReadIn,
} from '../src/modules/autopilot/autopilotDuplicateRules.js';
import { changeEventsLines } from '../src/modules/forge/changeEventsRead.js';
import { SmartAnonymizer } from '../src/modules/autopilot/SmartAnonymizer.js';
import { ExecutionPlanGenerator } from '../src/modules/autopilot/ExecutionPlanGenerator.js';
import { RecordIdRemapper } from '../src/modules/autopilot/RecordIdRemapper.js';
import {
  AutopilotExecutor,
  CUT_WITH_PARENT,
  PARENT_OUTSIDE_RUN,
  outsideTheCutForeseen,
  refusedPastTheCutForeseen,
  pageSoql,
  type AutopilotExecutorDeps,
  type ExecutionResult,
} from '../src/modules/autopilot/AutopilotExecutor.js';
import { AutopilotGrappeAdapter } from '../src/modules/autopilot/AutopilotGrappeAdapter.js';
import { autopilotRunStatus } from '../src/modules/autopilot/autopilotRunStatus.js';
import { autopilotWrites } from '../src/modules/autopilot/autopilotWrites.js';
import type { FieldInfo } from '../src/modules/forge/ForgeExecutor.js';
import { targetFieldInfosOf } from '../src/modules/autopilot/autopilotPicklists.js';
import { picklistReadsOf, planPicklistLines } from '../src/modules/autopilot/planPicklists.js';
import { lookupsOfCycles, planInWriteOrder } from '../src/modules/autopilot/planOrder.js';
import { describePicklistChange } from '../src/modules/forge/stages/RecordTypePicklists.js';
import { readRecordTypePicklists } from '../src/core/metadata/recordTypePicklists.js';
import {
  parseRecordTypeCountsWithMaster,
  parseRecordTypeInfos,
  recordTypeCountSoql,
  type RecordTypeAvailability,
} from '../src/core/metadata/recordTypeAvailability.js';
import { describedLookups, type DescribedLookup } from '../src/core/metadata/describedLookups.js';
import { FORGE_QUERY_MAX_RECORDS, queryAllPages } from '../src/modules/forge/queryAllPages.js';
import { leftToThePlatformNote, linkedWithoutNote } from '../src/core/common/platformRecords.js';
import {
  feedPostsUnreadWords,
  feedPostsUntiedWords,
} from '../src/core/common/feedPostsOfTheRun.js';
import { directRelationsLines } from '../src/core/common/directRelations.js';
import { fieldsLeftOutNote } from '../src/core/common/refusedFields.js';
import { listPricesLeftOutLines } from '../src/core/common/orderLineListPrices.js';
import { pricesAtStandardLines } from '../src/core/common/standardPriceAmounts.js';
import { currencyFieldsOf, describeCurrencyReplaced } from '../src/core/common/recordCurrencies.js';
import { directRelationsPlanLines } from '../src/modules/autopilot/autopilotDirectRelations.js';
import { emailTasksPlanLines } from '../src/core/common/emailTaskLinks.js';
import { pricesPlanLines } from '../src/modules/autopilot/autopilotPrices.js';
import { describeSettledPrices } from '../src/modules/forge/stages/PriceCurrencies.js';
import { sanitizeSoqlValue } from '../src/core/common/soqlValidator.js';
import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import { splitAllowanceAnswerOf } from '../src/core/common/governorLimit.js';
import { whatTheWriteLeft } from '../src/core/common/thrownWrite.js';
import { LOCK_RESENDS_NOT_COUNTED, lockedRowsLine } from '../src/core/engine/lockedRows.js';
import { PIIDetector } from '../src/core/precheck/PIIDetector.js';
import { contactPointsOfRun } from '../src/modules/autopilot/keptContactPoints.js';
import { withArchivedActivities } from '../src/modules/dataops/archivedActivities.js';
import { valuesSetSinceLines } from './valuesSetSince.js';
import {
  relationsLeftOutLines,
  withoutRowsNotWritten,
} from '../src/modules/autopilot/planEmailRelations.js';
import {
  leftToThePlatformLines,
  leftToThePlatformOf,
  rowsLeftOutOfThePlan,
  rowsNotWritten,
} from '../src/modules/autopilot/planPlatformRows.js';
import {
  readRequiredInTarget,
  requiredInTargetLines,
  writtenWithout,
  type TargetField,
} from '../src/modules/autopilot/requiredInTarget.js';
import {
  classificationLines,
  classificationNotReadOf,
  copiedCheckboxesOf,
  detectPersonalFields,
  withClassificationRefusals,
  withCopiedCheckboxes,
} from '../src/modules/autopilot/personalFields.js';
import {
  readOrgClassification,
  toolingReadOf,
} from '../src/core/precheck/readOrgClassification.js';
import {
  autopilotApiCheck,
  autopilotEmails,
  autopilotReadBackOf,
  autopilotSourceApiCheck,
  autopilotWritePlan,
  objectsThePlanWrites,
  sourceReadBeforeOf,
  AUTOPILOT_FIT_CODES,
  AUTOPILOT_GATE_CODES,
} from '../src/modules/autopilot/AutopilotRunGate.js';
import {
  fitBudgetOf,
  storageRecountWords,
  uncountedFitWords,
} from '../src/modules/forge/fitBudget.js';
import {
  CHECKPOINT_REFUSED,
  DEFAULT_MAX_TOTAL,
  apiBudgetRefusal,
  checkpointPartOf,
  deliverabilityPartOf,
  emailCheckLines,
  emailRefusal,
  formatMB,
  limitsOfOrg,
  readApiBudget,
  readDataStorage,
  readEmailLimits,
  sourceApiBudgetRefusal,
  rowBytesOf,
  storageCheckOf,
  storageRefusal,
  takeCheckpointFirst,
  writePlanLines,
  type ApiBudget,
  type ApiBudgetCheck,
  type DataStorage,
} from '../src/modules/forge/ForgeRunGate.js';
import { emptyCounts, noteRunBegun, noteRunWritten } from '../src/modules/audit/auditTrail.js';
import { auditCliRun, stoppedRunOutcome } from './auditTrail.js';
import { beforeRunFailedWords } from '../src/modules/checkpoint/beforeRunCheckpoint.js';
import { keepRunUser } from '../src/modules/sync/runUser.js';
import { notedCalls } from '../src/modules/sync/sessionCallsOut.js';
import { apiRequestsLine } from './clone/apiRequests.js';
import { journalDirOf, targetAutomationReader } from './sandforge-clone.js';
import { fitOfArgs, type CliFit } from './sandforge-seed.js';
import { recordTypeGivenOfObjectsLines } from './sandforge-sync.js';
import {
  CHECKPOINT_FIRST_FLAGS,
  checkpointEstimateLines,
  checkpointFirstArgs,
  checkpointFirstHelp,
  checkpointOrgOf,
  checkpointRefusedWords,
  checkpointSettledLines,
  checkpointStopWords,
  checkpointTakenLines,
  commandCheckpoints,
  type CommandCheckpointAsk,
} from './beforeRunCheckpoint.js';
import {
  dryRunMuteOf,
  isMuteRefusedError,
  muteForRun,
  muteLines,
  muteOrgOf,
  mutePartOf,
  type RunMute,
} from '../src/modules/forge/AutomationMuteLease.js';
import type { MutedAutomation } from '@sandforge/shared';
import { holdOutputWhole } from './wholeOutput.js';
import { commandOf } from './invocation.js';
import { saidLine, saidLines, saidThrown } from './saidLine.js';
import {
  NO_APEX_IN_PRODUCTION,
  readEmailDeliverability,
  runEmailsOf,
  type RunEmailsInput,
} from '../src/modules/forge/targetDeliverability.js';
import {
  planRulesReadsOver,
  planValidationRuleLines,
  readPlanValidationRules,
} from '../src/modules/autopilot/autopilotValidationRules.js';
import type { AutopilotOneLineTexts, AutopilotPlanValidationRules } from '@sandforge/shared';
import { plannedOneLineTexts } from '../src/modules/autopilot/oneLineTexts.js';
import { heldInKeysLines } from '../src/modules/dataops/keysHolding.js';
import { textsCutLines } from '../src/modules/dataops/textsCut.js';
import { peopleByTheirFieldsLine } from '../src/modules/dataops/personObjects.js';
import { encryptedLeftOutLines } from './clone/fieldsLeftEmpty.js';
import { shortTextsSummaryLines } from '../src/modules/forge/anonymizedAsWritten.js';
import {
  NAME_ALONE_STAYS,
  namesInTextsLines,
  pastWords,
} from '../src/modules/dataops/namesInTexts.js';

const HELP = `sandforge autopilot — run an Autopilot copy between two orgs, without the editor.

Examples (SRC and DEV stand for the sf aliases of your orgs):
  pnpm exec tsx packages/extension/cli/sandforge-autopilot.ts --source SRC --target DEV --object Account --object Contact --dry-run
  pnpm exec tsx packages/extension/cli/sandforge-autopilot.ts --source SRC --target DEV --object Account --object Contact
  pnpm exec tsx packages/extension/cli/sandforge-autopilot.ts --source SRC --target DEV --object Account --object Contact --checkpoint-first

Usage:
  pnpm exec tsx packages/extension/cli/sandforge-autopilot.ts \\
    --source <alias> --target <alias> --object <ApiName> [options]

Required:
  --source <alias>       sf CLI alias of the source org
  --target <alias>       sf CLI alias of the target org
  --object <ApiName>     object to carry; repeat for more. Autopilot works out
                         the order from the dependencies between them.

Options:
  --standard-objects     include standard objects the scan finds  (default: off)
                         The accounts the selection references are taken
                         either way, as is a standard object a record cannot
                         be written without, and said.
  --max-depth <n>        lookups followed from a selected object  (default: 5)
  --max-objects <n>      objects the plan holds, the selected ones included;
                         each parent a record needs raises it, to twice
                                                                   (default: 50)
  --max-total <n>        most records the run may write in all    (default: 10000)
  --max-records-per-object <n>
                         records of a selected object copied at most, the
                         first by Id, 1 to 1000000               (default: 50000)
  --compliance <name>    none | gdpr | ccpa | hipaa | pci_dss | every_personal_field
                         (default: none). every_personal_field anonymizes the
                         fields the detector names (the first and last names of
                         people among them) and those the org classifies, and
                         account and company names, an assistant's name, a
                         name in a field such as Spouse_Name__c, the Name of a
                         custom object whose own fields say its records are
                         people, websites, the
                         rest of most addresses, a person's number in a Number
                         field such as Mobile__c and a birthdate under a name
                         such as Born_On__c, and the long texts, replaced whole. It
                         unticks a checkbox that says something of a person,
                         such as Disability__c, which the others copy and the
                         plan names; one that says what the person chose, an
                         opt-out or a consent, is copied under every one. In a
                         one-line text, emails, phones, the full names of the
                         people the run copies or its records point at, their
                         last name after a title such as Mrs, the first or last
                         name alone of those its record points at and the
                         company it is tied to are replaced; any other first or
                         last name alone, the name of someone the run does not
                         copy and none of its records points at, and a field
                         SandForge does not recognize are copied. Those names
                         are read before the first write, a request for every
                         2,000 records of a selected object and for every 200
                         of one read by id or of people pointed at, and
                         --dry-run says how many at most, or about how many
                         where the source does not count the people tied to
                         these records
  --anonymize-everything the same as --compliance every_personal_field;
                         ${ANONYMIZATION_ENV}=everything does the same when
                         --compliance is not given; a value other than
                         everything and standard is refused, exit 2
  --keep-contact-points  write emails and phone numbers as read. Without it,
                         as in the panel, every address is written under
                         .invalid and every phone number as a fictional one,
                         whatever the framework                   (default: off)
  --batch-size <n>       records per read of the source and per write
                         call, 1 to 200                           (default: 200)
  --dry-run              scan, graph and plan, then stop, writing nothing
                                                                  (default: off)
                         Says what a real run would be refused for, each under
                         its code: a real run would be refused (CODE): ...;
                         with --json, under wouldBeRefused, the codes under
                         wouldBeRefusedCodes (and under writeGate.refusals
                         and writeGate.refusalCodes). It ends 1 as soon as
                         there is one, or when every record would go without
                         a field the target requires; 3 when some would for
                         sure, with --fail-on-partial; 0 otherwise
  --plan-only            the same as --dry-run, its older name, still read
  --mute-automation      mute the target's automation for the run through
                         its own bypass: assign the user the run writes as,
                         for the run alone, the permission sets holding the
                         custom permissions its flows, processes and
                         workflow rules test to stay quiet, and take them
                         back as it ends; what no bypass keeps quiet still
                         runs, and is named. Refused on a production org and
                         for a user who cannot assign permission sets, exit
                         1; with --dry-run, says what would be muted and
                         assigns nothing                   (default: off)
  --fit share            fit the plan to the data storage the target has left:
                         keep the largest share of every selected object that
                         fits, spread over its ids. A record follows the
                         parent written before it: a contact of a cut account
                         is cut, an account kept comes with all its contacts.
                         A self-reference and a lookup filled after its wave
                         stay empty when their record is cut, and are named.
                         It may take 80 % of what the target says it has left,
                         half a MB off first for the rounding of what it says,
                         less room for what its flows still running create
                         under the records (what --mute-automation keeps quiet
                         creates nothing); what its Apex triggers create is
                         named, not counted. Its writes leave a tenth of the
                         day's API requests, and --max-total holds. It reads
                         the lookups of each selected object first. The
                         records are said object by object, then the gate is
                         met again by them; a plan that cannot be cut to fit
                         is refused, exit 1. With --dry-run, says them and
                         what they meet, and --json names the ids kept
                                                           (default: off)
  --fit-cap <Object>=<n> | <n>
                         at most n records of that selected object, or of
                         every one another --fit-cap does not name; repeat for
                         more. What follows them goes with them. Caps alone
                         that leave the plan past what fits refuse it; with
                         --fit share, the share is taken of what the caps leave
  --fit-within <MB>      with --fit or --fit-cap: take no more than this many
                         MB, whatever the target has left
${ACCEPT_UNREAD_CLASSIFICATION_HELP}  --accept-emails        write although the target delivers the emails its
                         flows, processes and workflow rules send as the plan
                         writes (Setup > Deliverability: All email), or would
                         not say whether it does. Read only when something
                         that still runs sends one, with one line of
                         anonymous Apex that sends nothing; without the flag
                         the run is refused, exit 1 (EMAILS_NOT_ACCEPTED),
                         nothing written. On System email only or No access
                         it is not needed. --mute-automation keeps quiet what
                         tests the org's bypass; what an Apex trigger sends is
                         read nowhere                     (default: off)
${runStagingHelp()}${secondCopyHelp('run')}${checkpointFirstHelp({
  run: 'the run',
  simulation: '--dry-run',
  note: [
    'A rewind to it undoes the run; what the run created',
    'is deleted from its run file too, sandforge sync',
    '--remove <file> --target <alias>.',
  ],
})}
  --json                 emit the run summary as JSON, with the id
                         of every record the run created          (default: off)
  --fail-on-partial      exit 3, not 0, when the run was partial: the target
                         refused some of its records, or a record it wrote keeps
                         a lookup it could not fill or stays a draft, its
                         status refused, or the relation of a contact with its
                         account, or of an event with whom it invites, went
                         without what the source holds of it, or
                         it could not read names its one-line texts may say
                                                                  (default: off)
  --help                 this text

A selected object is copied whole up to --max-records-per-object records, its
first by Id past them, unless the plan is fitted. Of any other
object, only the records the selection references are read, by id; a lookup
past the bounds is left empty, and the plan says which. Before it writes, the
run is held to --max-total, to the data storage and the daily API requests the
target has left, and to the daily emails the target's flows would send for its
records: past any, nothing is written. Where the target delivers those emails,
or would not say whether it does, it writes only with --accept-emails.

Ctrl-C stops the run between two calls, as the panel's Stop does: the summary
says what it wrote, which objects it did not, and the records it left with a
lookup empty or as drafts, and --json names every record it created. It ends
on the line that deletes them. Ctrl-C again ends the process at once.

A production target is refused before the scan: Autopilot writes to sandboxes
and Developer Edition orgs only, and --dry-run, which only reads, runs
against any org.

A run refused before its first write says each reason on a line of its own,
refused (CODE): ..., and --json prints "refused": {"code", "message"}, the
other reasons under "alsoRefused": past --max-total (MAX_TOTAL_EXCEEDED), the
data storage (AUTOPILOT_STORAGE_EXCEEDED), the API requests
(API_BUDGET_EXCEEDED) or the emails (AUTOPILOT_EMAILS_EXCEEDED) the target has
left, its emails not accepted (EMAILS_NOT_ACCEPTED), more than 10,000 records
in a sandbox marked Staging without --accept-staging (STAGING_UNCONFIRMED),
records the last run between the two orgs copied, still in the target, without
--accept-second-copy (SECOND_COPY_UNCONFIRMED), objects it anonymizes whose
classification the source org did not give (CLASSIFICATION_UNREAD), its
checkpoint (CHECKPOINT_REFUSED), its mute (MUTE_PRODUCTION, MUTE_NO_RIGHT,
MUTE_FAILED), or its fit (AUTOPILOT_CANNOT_FIT, AUTOPILOT_FIT_STORAGE_UNREAD,
AUTOPILOT_FIT_READ_REFUSED).

Exit codes: 0 the run finished, some of its records refused, left without a
lookup or left a draft, or names it could not read, included (read the summary
for per-object failures, and --json's result.status); 1 the run could not be started or was
refused, among them emails not accepted (EMAILS_NOT_ACCEPTED) and a checkpoint
asked first refused or not taken, or a dry run says it would be, or it died or produced only failures -- a run
that died prints no summary, and what it wrote before it died stays; 2 a bad
command line; 3 the run was partial and --fail-on-partial was given; 130 Ctrl-C
stopped the run, 143 a SIGTERM (a CI job cancelled or timed out), 129 a SIGHUP;
one that comes once its last record is in cuts nothing, and the run ends with
the code of its work.
`;

/** What `--help` prints. */
export function helpText(): string {
  return HELP;
}

/** Everything the command line settled. */
interface CliArgs extends StagingArgs, SecondCopyArgs, AcceptUnreadClassificationArgs {
  source: string;
  target: string;
  objects: string[];
  includeStandardObjects: boolean;
  compliance: ComplianceFrameworkType;
  batchSize: number;
  maxDepth: number;
  maxObjects: number;
  maxTotal: number;
  /** Records of a selected object the run copies at most, the first by Id. */
  maxRecordsPerObject: number;
  planOnly: boolean;
  /** Write emails and phone numbers as read rather than neutralized. */
  keepContactPoints: boolean;
  json: boolean;
  /** Exit 3, not 0, when the run wrote some records and the target refused others. */
  failOnPartial: boolean;
  /** Mute the target's automation for the run, through its own bypass (`--mute-automation`). */
  muteAutomation: boolean;
  /**
   * Write although the target delivers the emails of what still runs, or
   * would not say whether it does (`--accept-emails`).
   */
  acceptEmails: boolean;
  /**
   * Take a checkpoint of what the run writes before its first write
   * (`--checkpoint-first`): the days it is kept and the objects left out of
   * it. undefined = none.
   */
  checkpointFirst?: RunCheckpointRequest;
  /** The fit asked of the plan (`--fit`, `--fit-cap`, `--fit-within`); absent when none was. */
  fit?: CliFit;
}

/** SObject API name — letter-prefixed, alphanumeric and underscore. */
const API_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** Why one org given as source and target is refused, wherever it is told. */
const COPIES_BETWEEN_TWO_ORGS = 'Autopilot copies records from one org to another';

/**
 * The codes a run of the command is refused under that the panel never
 * meets, beside those it shares with it (`AUTOPILOT_GATE_CODES`,
 * `AUTOPILOT_FIT_CODES`): past --max-total, as a clone past its own; past a
 * daily email limit the target's automation sends against, as a Sync or a
 * seed past one; and a plan --fit could not cut to fit.
 */
const MAX_TOTAL_EXCEEDED = 'MAX_TOTAL_EXCEEDED';
const AUTOPILOT_EMAILS_EXCEEDED = 'AUTOPILOT_EMAILS_EXCEEDED';
const AUTOPILOT_CANNOT_FIT = 'AUTOPILOT_CANNOT_FIT';

/** What the line reads. */
const FLAGS: CommandFlags = {
  switches: [
    '--standard-objects',
    '--keep-contact-points',
    '--plan-only',
    // The word every other command writes nothing with: --plan-only's.
    '--dry-run',
    '--json',
    '--fail-on-partial',
    '--mute-automation',
    '--accept-emails',
    ACCEPT_STAGING,
    ACCEPT_SECOND_COPY,
    ANONYMIZE_EVERYTHING_FLAG,
    ...CHECKPOINT_FIRST_FLAGS.switches,
  ],
  values: [
    '--source',
    '--target',
    '--object',
    '--max-depth',
    '--max-objects',
    '--max-total',
    '--max-records-per-object',
    '--compliance',
    '--batch-size',
    '--fit',
    '--fit-cap',
    '--fit-within',
    ACCEPT_UNREAD_CLASSIFICATION,
    ...CHECKPOINT_FIRST_FLAGS.values,
  ],
};

/** What a run of a framework anonymizes by default, as `--json` says it. */
function modeOfCompliance(compliance: ComplianceFrameworkType): 'standard' | 'everything' {
  return compliance === 'every_personal_field' ? 'everything' : 'standard';
}

/**
 * What a run says when its line names a framework and the environment asks for
 * everything. With `none`, the emails and phone numbers are neutralized all
 * the same, unless the line keeps them.
 */
function frameworkBeforeTheVariable(
  compliance: ComplianceFrameworkType,
  keepContactPoints: boolean,
): string {
  return (
    `${ANONYMIZATION_ENV}=everything is set, and --compliance ${compliance} on the line goes first: ` +
    (compliance !== 'none'
      ? 'only the personal fields its rules cover are anonymized.'
      : keepContactPoints
        ? 'nothing is anonymized: names, addresses, emails, phone numbers and the other personal fields go as the source holds them.'
        : 'nothing is anonymized beyond the emails and phone numbers the run neutralizes: names, addresses and the other personal fields go as the source holds them.') +
    ` Leave --compliance out, or give ${ANONYMIZE_EVERYTHING_FLAG}, to anonymize the personal fields SandForge recognizes.`
  );
}

/**
 * Read the command line, or explain why it cannot be read.
 *
 * @param env - The environment, for {@link ANONYMIZATION_ENV}: the framework
 *   a line that names none goes with.
 */
export function parseArgs(
  argv: string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): CliArgs {
  const args = argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(askedHelp(args, HELP, 'autopilot'));
    process.exit(0);
  }
  // `--plan-only=true` or `--planonly` dropped without a word ran for real.
  refuseUnreadArguments(args, FLAGS);
  const get = (flag: string, fallback?: string): string | undefined => {
    const at = args.indexOf(flag);
    return at >= 0 && at + 1 < args.length ? args[at + 1] : fallback;
  };
  const collect = (flag: string): string[] => {
    const out: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === flag && i + 1 < args.length) out.push(args[i + 1]);
    }
    return out;
  };

  const source = get('--source');
  const target = get('--target');
  const objects = collect('--object');
  if (!source || !target || objects.length === 0) {
    const short = (): string => shortHelp(HELP, 'autopilot');
    const json = args.includes('--json');
    process.stderr.write(missingWords('Missing --source, --target or --object.', short, json));
    process.exit(2);
  }
  // Copied into itself, every selected record was written again beside it:
  // one alias twice is refused before sf is started.
  refuseOneOrgTwice({ alias: source }, { alias: target }, COPIES_BETWEEN_TWO_ORGS);
  for (const name of objects) {
    if (!API_NAME_RE.test(name)) {
      process.stderr.write(`Not an SObject API name: "${name}"\n`);
      process.exit(2);
    }
  }

  const frameworks: ComplianceFrameworkType[] = [
    'none',
    'gdpr',
    'ccpa',
    'hipaa',
    'pci_dss',
    'every_personal_field',
  ];
  const named = get('--compliance');
  const everythingAsked = args.includes(ANONYMIZE_EVERYTHING_FLAG);
  if (everythingAsked && named !== undefined && named !== 'every_personal_field') {
    process.stderr.write(
      `${ANONYMIZE_EVERYTHING_FLAG} anonymizes the personal fields SandForge recognizes: drop --compliance ${named}, ` +
        'or the flag.\n',
    );
    process.exit(2);
  }
  // The flag, or the variable, when the line names no framework: nothing
  // changes silently, a line that names one goes with it.
  const mode = lineRunMode(everythingAsked, env);
  const compliance = (named ??
    (mode === 'everything' ? 'every_personal_field' : 'none')) as ComplianceFrameworkType;
  if (!frameworks.includes(compliance)) {
    process.stderr.write(`--compliance takes ${frameworks.join(', ')} — not "${compliance}".\n`);
    process.exit(2);
  }
  // Set for a whole job to anonymize everything, the variable gives way to a
  // line that names a framework: said, or the job is thought to anonymize.
  const keepContactPoints = args.includes('--keep-contact-points');
  if (mode === 'everything' && compliance !== 'every_personal_field') {
    process.stderr.write(
      `${saidLine(frameworkBeforeTheVariable(compliance, keepContactPoints))}\n`,
    );
  }

  // A page of the source reads FIELDS(ALL), which takes LIMIT 200 at most,
  // and one create call takes 200 records: the run reads and writes by it.
  const batchSize = Number(get('--batch-size', '200') ?? '200');
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 200) {
    process.stderr.write('--batch-size takes a whole number of records, 1 to 200.\n');
    process.exit(2);
  }
  /** A whole number of 1 or more given to `flag`, or its default. */
  const whole = (flag: string, fallback: number): number => {
    const value = Number(get(flag, String(fallback)) ?? fallback);
    if (!Number.isInteger(value) || value < 1) {
      process.stderr.write(`${flag} takes a whole number, 1 or more.\n`);
      process.exit(2);
    }
    return value;
  };
  const maxDepth = whole('--max-depth', DEFAULT_SCAN_DEPTH);
  const maxObjects = whole('--max-objects', DEFAULT_SCAN_OBJECTS);
  const maxTotal = whole('--max-total', DEFAULT_MAX_TOTAL);
  // Forge's bound and setting, a million at most: fixed at 50 000, a table of
  // millions had no way to more.
  const maxRecordsPerObject = whole('--max-records-per-object', FORGE_QUERY_MAX_RECORDS);
  if (maxRecordsPerObject > FORGE_MAX_RECORDS_PER_OBJECT_BOUND) {
    process.stderr.write(
      `--max-records-per-object takes a whole number of records, 1 to ` +
        `${FORGE_MAX_RECORDS_PER_OBJECT_BOUND}.\n`,
    );
    process.exit(2);
  }
  // A checkpoint of what the run writes, taken before its first write; with
  // --plan-only, what it would hold and cost.
  const checkpointFirst = checkpointFirstArgs(args);
  /** A line that does not read: said, exit 2. */
  const refuse = (line: string): never => {
    process.stderr.write(`${saidLines(line)}\n`);
    process.exit(2);
  };
  const fit = fitOfArgs(args, refuse);
  // A cap holds an object the run selects: a parent is read by id, and follows
  // the records that name it.
  for (const name of Object.keys(fit?.caps?.objects ?? {})) {
    if (!objects.includes(name)) refuse(`--fit-cap ${name}: give ${name} with --object too.`);
  }

  return {
    source,
    target,
    objects,
    includeStandardObjects: args.includes('--standard-objects'),
    compliance,
    batchSize,
    maxDepth,
    maxObjects,
    maxTotal,
    maxRecordsPerObject,
    planOnly: args.includes('--plan-only') || args.includes('--dry-run'),
    keepContactPoints,
    json: args.includes('--json'),
    failOnPartial: args.includes('--fail-on-partial'),
    muteAutomation: args.includes('--mute-automation'),
    acceptEmails: args.includes('--accept-emails'),
    ...stagingArgsOf(args),
    ...secondCopyArgsOf(args),
    ...acceptUnreadClassificationOf(args),
    ...(checkpointFirst !== undefined ? { checkpointFirst } : {}),
    ...(fit ? { fit } : {}),
  };
}

/** The fit the line asks, as the engine reads it. */
function fitModeOf(fit: CliFit): AutopilotFitMode {
  return {
    ...(fit.share ? { share: true as const } : {}),
    ...(fit.caps?.objects ? { caps: fit.caps.objects } : {}),
    ...(fit.caps?.all !== undefined ? { all: fit.caps.all } : {}),
    ...(fit.withinMB !== undefined ? { withinMB: fit.withinMB } : {}),
  };
}

/**
 * A read of every page of what `conn` answers, as the panel reads the target:
 * asked of two hundred activities at a time, the target answers with every
 * relation they hold, and an event's invitees take it past the 2 000 records
 * of a page. Exported so the read can be tested.
 */
export function everyPage(
  conn: Pick<Connection, 'query' | 'queryMore'>,
): (soql: string) => Promise<Record<string, unknown>[]> {
  return async (soql) =>
    (
      await queryAllPages<Record<string, unknown>>(
        {
          query: async (q) => conn.query<Record<string, unknown>>(q),
          queryMore: async (url) => conn.queryMore<Record<string, unknown>>(url),
        },
        soql,
      )
    ).records;
}

/** Run one autopilot from the given command line; exported so its parsing can be tested. */
export async function main(argv: string[] = process.argv): Promise<void> {
  await heardUntilOver((hold) => autopilotMain(argv, hold));
}

/** One autopilot, `hold` given what lets its stop signals go once it is over. */
async function autopilotMain(argv: string[], hold: (release: () => void) => void): Promise<void> {
  const t0 = Date.now();
  const args = parseArgs(argv);
  // On stderr with --json, where stdout carries the summary alone: dropped
  // there, the plan and the gate's counts said nothing beside the JSON.
  const log = (line: string): void => {
    process[args.json ? 'stderr' : 'stdout'].write(`${saidLine(line)}\n`);
  };

  log(`sandforge autopilot  ${args.source} -> ${args.target}`);
  log(`objects: ${args.objects.join(', ')}`);

  const [sourceSession, targetSession] = await loadOrgPair(args.source, args.target);
  refuseOneOrgTwice(sourceSession, targetSession, COPIES_BETWEEN_TWO_ORGS);
  const sourceConn = makeConn(sourceSession);
  const targetConn = makeConn(targetSession);
  // Refused before the scan on a production org, or one that will not say
  // what it is: its write gate held it to volumes alone, and no removal
  // deletes there what it would have created. --dry-run only reads: it reads a
  // production org, and says the refusal its run meets there, where it said
  // a real run would go and gave the command.
  const refusing = {
    tool: 'sandforge autopilot',
    action: 'write',
    readOnly: '--dry-run',
  } as const;
  const dryRunTarget = args.planOnly
    ? await typeDryRunTarget(targetConn, args.target, refusing, {
        json: args.json,
        tool: 'sandforge-autopilot',
        elapsedMs: () => elapsedSince(t0),
      })
    : undefined;
  const typedTarget =
    dryRunTarget?.org ?? (await refuseProductionTarget(targetConn, args.target, refusing));
  // A target sf showed no id for is told by its Organization record: the run
  // copied every selected record again beside itself.
  refuseOneOrgTwice(
    sourceSession,
    { alias: args.target, orgId: typedTarget.id },
    COPIES_BETWEEN_TWO_ORGS,
  );
  // The checkpoint the run takes of what it writes before its first write:
  // scoped once the plan and its mute are known, taken once the gate lets the
  // run through and before the mute's lease, kept or deleted as the run ends.
  // With --plan-only, what it would hold and cost. It reads the target
  // through a connection of its own.
  const checkpoints = args.checkpointFirst
    ? commandCheckpoints({
        module: 'autopilot',
        operationId: `sandforge-autopilot-${t0}`,
        request: args.checkpointFirst,
        session: targetSession,
        org: checkpointOrgOf(targetSession, typedTarget),
        connect: makeConn,
        journalDir: journalDirOf(),
        say: log,
      })
    : undefined;
  /** Whether the target took a write of the run: what keeps the checkpoint it took first. */
  let wroteToTarget = false;
  /** Ids of the records this run created, per object. */
  const created = new Map<string, string[]>();

  // One describe of the target per object, shared across the executors a run
  // creates: the fields it may send, the record types the running user may
  // use and the key prefix of the records a refusal may name are read from it.
  const targetByObject = new Map<
    string,
    {
      creatable: ReadonlySet<string>;
      fixedAtInsert: ReadonlySet<string>;
      recordTypes: RecordTypeAvailability[];
      keyPrefix: string | null;
      lookups: DescribedLookup[];
      currencyFields: ReadonlyMap<string, number | undefined>;
      fields: FieldInfo[];
      described: readonly TargetField[];
    }
  >();
  const describeTarget = async (objectApiName: string) => {
    const cached = targetByObject.get(objectApiName);
    if (cached) return cached;
    const described = await targetConn.sobject(objectApiName).describe();
    const answer = {
      creatable: new Set(described.fields.filter((f) => f.createable).map((f) => f.name)),
      fixedAtInsert: new Set(
        described.fields.filter((f) => f.updateable === false).map((f) => f.name),
      ),
      recordTypes: parseRecordTypeInfos(described.recordTypeInfos),
      keyPrefix: described.keyPrefix ?? null,
      lookups: describedLookups(described.fields),
      currencyFields: currencyFieldsOf(described.fields),
      // What the emails and phone numbers are found by, as the panel finds
      // them, and what each picklist takes.
      fields: targetFieldInfosOf(described.fields),
      // As the target describes them: which a record may not go without.
      described: described.fields,
    };
    targetByObject.set(objectApiName, answer);
    return answer;
  };
  const anonymizer = new SmartAnonymizer();
  /** What an executor of the run reads and writes the two orgs with: the run's, and the plan's. */
  const executorDeps = (): AutopilotExecutorDeps => ({
    // Read only by the plan's estimate, the run wrote 200 records a call.
    batchSize: args.batchSize,
    // A page of the table after the last id read, as the panel reads it:
    // an OFFSET past 2 000 is refused.
    query: async (objectApiName, afterId, limit) => {
      const result = await sourceConn.query<Record<string, unknown>>(
        pageSoql(objectApiName, afterId, limit),
      );
      return result.records;
    },
    // A parent of the selection, by the ids its records reference.
    queryByIds: async (objectApiName, ids) => {
      const list = ids.map((id) => `'${sanitizeSoqlValue(id)}'`).join(', ');
      const result = await sourceConn.query<Record<string, unknown>>(
        `SELECT FIELDS(ALL) FROM ${objectApiName} WHERE Id IN (${list}) LIMIT ${ids.length}`,
      );
      return result.records;
    },
    ...autopilotWrites(targetConn, {
      answered: (op, objectApiName, outcomes) => {
        if (outcomes.some((o) => o.success)) wroteToTarget = true;
        if (op !== 'insert') return;
        // Every id a run creates is reported, so the run can be undone to
        // the record: nothing else tells its records from anyone else's.
        const ids = outcomes.filter((o) => o.success && o.id).map((o) => o.id);
        created.set(objectApiName, [...(created.get(objectApiName) ?? []), ...ids]);
      },
      // A call that threw, its answer lost once it was out: the target may
      // have taken it.
      threw: (err) => {
        if (whatTheWriteLeft(err) === 'may-have-written') wroteToTarget = true;
      },
      // A rewind of the org waits for one no answer came of.
      noted: notedCalls({
        by: 'autopilot',
        runId: `sandforge-autopilot-${t0}`,
        orgId: async () => typedTarget.id,
      }),
    }),
    // Each read of the source is bounded, as it is for the panel; the
    // target is read to its last page.
    querySource: async (soql) => (await sourceConn.query<Record<string, unknown>>(soql)).records,
    queryTarget: everyPage(withArchivedActivities(targetConn)),
    // In whose currency a price sent with none goes in.
    runningUser: async () => (await targetConn.identity()).user_id,
    // Each org's currency settings: whether advanced currency management
    // is on, which the user's access to dated rates cannot always tell.
    toolingSource: async (soql) =>
      (await sourceConn.tooling.query<Record<string, unknown>>(soql)).records,
    toolingTarget: async (soql) =>
      (await targetConn.tooling.query<Record<string, unknown>>(soql)).records,
    describeKeyPrefix: async (objectApiName) => (await describeTarget(objectApiName)).keyPrefix,
    describeLookups: async (objectApiName) => (await describeTarget(objectApiName)).lookups,
    // Emails and phone numbers neutralized before they are written, unless
    // --keep-contact-points: found by the target's types.
    describeFields: async (objectApiName) => (await describeTarget(objectApiName)).fields,
    // What a record type allows of an object's picklists: one request, kept for the run.
    recordTypePicklists: (objectApiName, recordTypeId) =>
      readRecordTypePicklists(targetConn, objectApiName, recordTypeId),
    anonymizer,
    remapper: new RecordIdRemapper(),
    describeCreateableFields: async (objectApiName) =>
      (await describeTarget(objectApiName)).creatable,
    // What an update may give a relation the run linked to, as the panel asks it.
    describeFieldsFixedAtInsert: async (objectApiName) =>
      (await describeTarget(objectApiName)).fixedAtInsert,
    describeRecordTypes: async (objectApiName) => (await describeTarget(objectApiName)).recordTypes,
    // The same, asked of the org again once the mute's lease assigned a
    // permission set, which may have opened record types to the user.
    describeRecordTypesAgain: async (objectApiName) =>
      parseRecordTypeInfos((await targetConn.sobject(objectApiName).describe()).recordTypeInfos),
    // From the same describe: what a record's amounts are converted in
    // when its currency is one the target does not hold active.
    describeCurrencyFields: async (objectApiName) =>
      (await describeTarget(objectApiName)).currencyFields,
    // The same count the panel asks, for the same reason: whether any
    // record of an object carries a type the running user cannot use,
    // known before its first page. The records on Master kept: what a
    // plan says goes in with the type the target gives.
    countRecordTypes: async (objectApiName) => {
      const counted = await sourceConn.query<Record<string, unknown>>(
        recordTypeCountSoql(objectApiName),
      );
      return parseRecordTypeCountsWithMaster(counted.records);
    },
  });
  const orchestrator = new AutopilotOrchestrator({
    schemaScanner: new SchemaScanner(),
    graphBuilder: new DependencyGraphBuilder(),
    complianceEngine: new ComplianceEngine(),
    anonymizer,
    planGenerator: new ExecutionPlanGenerator(),
    remapper: new RecordIdRemapper(),
    createExecutor: () => new AutopilotExecutor(executorDeps()),
    grappeAdapter: new AutopilotGrappeAdapter(),
  });

  log('\nscanning…');
  let scan = await orchestrator.scanSchemas(
    sourceConn as unknown as AutopilotConnection,
    targetConn as unknown as AutopilotConnection,
    {
      selectedObjects: args.objects,
      includeStandardObjects: args.includeStandardObjects,
      maxDepth: args.maxDepth,
      maxObjects: args.maxObjects,
      maxRecordsPerObject: args.maxRecordsPerObject,
    },
    (line) => log(`  ${line}`),
  );
  /** What the scan read of the source, before any gate: a fit replaces the scan, not this. */
  const scanRequests = scan.sourceRequests;
  let graph = orchestrator.buildGraph(scan, args.batchSize);
  log(`graph: ${graph.nodes.length} node(s), ${graph.edges.length} edge(s)`);

  // The personal fields the detector names, whenever the framework
  // anonymizes: the compliance engine maps them to its rules. Without them a
  // GDPR plan anonymized nothing.
  // With them, the fields the source org classifies as personal in Setup:
  // one Tooling request per object of the plan.
  const classification =
    args.compliance === 'none'
      ? undefined
      : await readOrgClassification(toolingReadOf(sourceConn), [...scan.objectDescribes.keys()]);
  const detected =
    args.compliance === 'none'
      ? []
      : detectPersonalFields(
          new PIIDetector(),
          scan.objectDescribes,
          classification?.objects,
          args.compliance === 'every_personal_field',
        );
  if (classification) {
    for (const line of classificationLines(classification, detected, scan.objectDescribes)) {
      log(line);
    }
  }
  const { rules } = orchestrator.buildCompliance(args.compliance, [], detected);
  // Those it copies as they are, said: a run that anonymizes everything unticks
  // all but the opt-outs.
  const checkboxesCopied =
    args.compliance === 'none'
      ? []
      : copiedCheckboxesOf(
          new PIIDetector(),
          scan.objectDescribes,
          classification?.objects,
          args.compliance === 'every_personal_field',
        );
  // Each wave as the run writes it: the objects that point at each other by
  // what the target requires of them too.
  const cycleLookupsOf = await lookupsOfCycles(
    graph,
    async (objectApiName) => (await describeTarget(objectApiName)).lookups,
  );
  let plan = withCopiedCheckboxes(
    withClassificationRefusals(
      planInWriteOrder(
        orchestrator.generatePlan(graph, args.compliance, rules, scan.scope),
        graph.edges,
        cycleLookupsOf,
      ),
      classification,
      scan.objectDescribes,
    ),
    checkboxesCopied,
  );
  // The records its run reads and does not write, which the plan counted among
  // those to write: the relations of emails for want of an address or tied to
  // nobody, and what it leaves to the platform. Counted before it runs, and
  // again of what a fit keeps.
  const countLeftOut = () =>
    rowsLeftOutOfThePlan(
      {
        source: sourceConn,
        queryTarget: async (soql) =>
          (await targetConn.query<Record<string, unknown>>(soql)).records,
        targetFields: async (objectApiName) => (await describeTarget(objectApiName)).fields,
      },
      { plan, scan, rules },
    );
  let leftOut = await countLeftOut();
  let relationsRequests = leftOut.requests;
  let platformRequests = leftOut.platformRequests;
  /** What the plan writes and in what order, and what it copies of each object. */
  const sayThePlan = (): void => {
    const { totalRecords } = withoutRowsNotWritten({ plan, graph }, rowsNotWritten(leftOut)).plan;
    log(`plan: ${plan.waves.length} wave(s), ${totalRecords} record(s)`);
    plan.waves.forEach((wave, index) => {
      log(`  wave ${index + 1}: ${wave.objects.join(', ')}`);
    });
    for (const line of scopeLines(scan.scope, args)) log(line);
    for (const line of anonymizationLines(plan)) log(line);
  };
  sayThePlan();

  /** Records per object, as the graph of the plan counts them. */
  const countsOf = (nodes: typeof graph.nodes): Map<string, number> =>
    new Map<string, number>(nodes.map((node) => [node.objectApiName, node.recordCount]));
  let recordCounts = countsOf(graph.nodes);

  // The records the plan writes and the data storage they take, held to
  // --max-total and to what the target has left, as a clone is. With
  // --plan-only, what a real run would meet there.
  const writePlanNow = () =>
    autopilotWritePlan(plan, recordCounts, scan.personAccounts, rowsNotWritten(leftOut));
  let writePlan = writePlanNow();
  /** What the target says of its storage, or why it said nothing. */
  const readStorage = async (): Promise<DataStorage | { unread: string }> => {
    try {
      return await readDataStorage(limitsOfOrg(targetConn, typedTarget.id));
    } catch (err: unknown) {
      return { unread: extractErrorMessage(err) };
    }
  };
  let storage = await readStorage();
  let check = storageCheckOf(writePlan, storage);
  // Its calls against the daily API requests the target has left, as the
  // panel's run is held to them: a run past them stopped part way through,
  // its records refused with REQUEST_LIMIT_EXCEEDED. Asked of the target
  // once, whatever counts them again.
  let budget: Promise<ApiBudget> | undefined;
  const readBudget = (): Promise<ApiBudget> => (budget ??= readApiBudget(targetConn));
  // The emails the target's flows send as the plan's records go in, against
  // what it has left today: its automation read as Forge reads it, its limits
  // when something sends. Past them, the run is refused, as past the storage.
  // Asked to mute, the run plans it from what the target runs on the objects
  // it writes before it counts their emails, which then leave out what the
  // mute keeps quiet. Refused on a production org or for a user who cannot
  // assign, a real run writes nothing; --plan-only says so, and assigns nothing.
  /** What the target runs on the objects the plan writes, read once for its mute and its checkpoint. */
  let automationRead: Promise<ForgeTargetAutomation | { unread: string }> | undefined;
  const readTheAutomation = (): Promise<ForgeTargetAutomation | { unread: string }> =>
    (automationRead ??= targetAutomationReader(targetConn)
      .read(args.target, objectsThePlanWrites(plan))
      .catch((err: unknown) => ({ unread: err instanceof Error ? err.message : String(err) })));
  let mute: RunMute | undefined;
  let muteRefused: RunRefusal | undefined;
  // Planned before the plan's requests are priced, said after them: the
  // lease of the mute is among them. Priced nowhere, a run that muted the
  // target sent six requests or more beside what its price said.
  if (args.muteAutomation) {
    const read = await readTheAutomation();
    try {
      mute = await muteForRun(async () => muteOrgOf(targetConn), read, {
        writes: (_objectApiName, write) => write === 'insert' || write === 'update',
      });
    } catch (err: unknown) {
      if (!isMuteRefusedError(err)) throw err;
      muteRefused = {
        code: err.code,
        message: err.message.replace(/ Nothing was assigned\.$/, ''),
      };
    }
  }
  /** What the run reads of the target beside its writes: the types given back, its record types' lists. */
  const readsBeside = async (of: typeof writePlan) => ({
    readBack: autopilotReadBackOf(of),
    picklistReads: await picklistReadsOf(of.objects, async (objectApiName) => {
      const { described, recordTypes } = await describeTarget(objectApiName);
      return { fields: described, recordTypes: recordTypes.filter((t) => !t.master).length };
    }),
  });
  let api = await autopilotApiCheck(writePlan, storage, readBudget, undefined, {
    ...(await readsBeside(writePlan)),
    ...mutePartOf(mute?.plan),
  });
  log('');
  for (const line of writePlanLines(writePlan, check, args.target)) log(line);
  // A run that takes a checkpoint first says them once it is scoped, its
  // requests among them.
  if (!checkpoints) log(apiRequestsLine(api, args.target));
  for (const line of personAccountLines(scan.personAccounts)) log(line);
  for (const line of directRelationsPlanLines(writePlan.objects)) log(line);
  for (const line of emailTasksPlanLines(writePlan.objects)) log(line);
  for (const line of relationsLeftOutLines(leftOut)) log(line);
  for (const line of leftToThePlatformLines(leftOut)) log(line);
  for (const line of pricesPlanLines(writePlan.objects)) log(line);
  if (mute) for (const line of muteLines(mute.muted, args.target)) log(`  ${line}`);
  // The checkpoint asked first, scoped from the objects the plan writes and
  // what still runs as it inserts and updates them — what the mute keeps
  // quiet held quiet — before its requests are counted with the plan's.
  // What could not be read creates nothing the scope can name.
  let checkpointPlanned: { ask: CommandCheckpointAsk; estimate: RunCheckpointEstimate } | undefined;
  let checkpointFailed: string | undefined;
  if (checkpoints && writePlan.totalRows > 0) {
    const writing = new Set(writePlan.objects.map(({ objectApiName }) => objectApiName));
    const read = mute?.automation ?? (await readTheAutomation());
    const ask: CommandCheckpointAsk = {
      written: objectsThePlanWrites(plan).filter((name) => writing.has(name)),
      running:
        typeof read.unread === 'string'
          ? { firing: [] }
          : stillRunningOf(
              read as ForgeTargetAutomation,
              undefined,
              (_objectApiName, write) => write === 'insert' || write === 'update',
            ),
    };
    try {
      checkpointPlanned = { ask, estimate: await checkpoints.scope(ask) };
    } catch (err: unknown) {
      checkpointFailed = beforeRunFailedWords(err).replace(/ Nothing was written\.$/, '');
    }
  }
  if (checkpoints) {
    api = await autopilotApiCheck(writePlan, storage, readBudget, checkpointPlanned?.estimate, {
      ...(await readsBeside(writePlan)),
      ...mutePartOf(mute?.plan),
    });
    log(apiRequestsLine(api, args.target));
    if (checkpointPlanned) {
      for (const line of checkpointEstimateLines(checkpointPlanned.estimate)) log(line);
    }
  }
  // The fit asked: what still runs once the mute's plan holds is known and
  // nothing is assigned or taken yet, and the room it needs is computed from
  // it. The plan it answers replaces the plan, and meets the run's gate again
  // from here on, /limits read again: a fit is never a pass.
  let fit: AutopilotPlanFit | undefined;
  let fitRefused: RunRefusal | undefined;
  if (args.fit) {
    log('\nfitting…');
    const fitBudget = fitBudgetOf({
      storage,
      ...(args.fit.withinMB !== undefined ? { withinMB: args.fit.withinMB } : {}),
      api:
        'unread' in storage
          ? await readBudget().catch((err: unknown) => ({ unread: extractErrorMessage(err) }))
          : (storage.dailyApiRequests ?? { unread: `${args.target}'s /limits did not list them` }),
      otherRequests: checkpointPartOf(checkpointPlanned?.estimate),
    });
    if ('unread' in fitBudget) {
      fitRefused = {
        code: AUTOPILOT_FIT_CODES.STORAGE_UNREAD,
        message:
          `The plan cannot be fitted to ${args.target}, whose data storage left could not be ` +
          `read (${fitBudget.unread}): give --fit-within <MB>, the most it may take, to fit it ` +
          'to that.',
      };
    } else {
      try {
        fit = await orchestrator.fitPlan(sourceConn as unknown as AutopilotConnection, {
          scan,
          graph,
          plan,
          rules,
          mode: fitModeOf(args.fit),
          budget: fitBudget,
          automation: await readTheAutomation(),
          ...(mute?.plan ? { mutePlan: mute.plan } : {}),
          describeLookups: async (objectApiName) => (await describeTarget(objectApiName)).lookups,
          maxRecords: args.maxTotal,
          addressListsLeftOut: leftOut.lists,
          batchSize: args.batchSize,
          onProgress: (line) => log(`  ${line}`),
        });
        const muted = (mute?.plan?.assign.length ?? 0) > 0;
        for (const line of autopilotFitLines(fit, args.target, muted)) log(line);
        if (fit.cannotFit !== undefined) {
          fitRefused = {
            code: AUTOPILOT_CANNOT_FIT,
            message: `The plan cannot be fitted to ${args.target}: ${fit.cannotFit}.`,
          };
        }
      } catch (err: unknown) {
        // Nothing is chosen from what was not read: a refusal, which
        // --plan-only reports and a real run stops on.
        fitRefused = {
          code: AUTOPILOT_FIT_CODES.READ_REFUSED,
          message:
            'The plan could not be fitted: the source refused a read of it ' +
            `(${extractErrorMessage(err)}). Run it again; if the source refuses again, narrow ` +
            'the selection (--object, --max-depth), or run it without --fit where it fits.',
        };
      }
    }
    if (fit?.fitted) {
      ({ scan, graph, plan } = fit.fitted);
      recordCounts = countsOf(graph.nodes);
      leftOut = await countLeftOut();
      relationsRequests += leftOut.requests;
      platformRequests += leftOut.platformRequests;
      writePlan = writePlanNow();
      storage = await readStorage();
      check = storageCheckOf(writePlan, storage);
      budget = undefined;
      // An object the fit left no record of takes nothing in the checkpoint.
      const writing = new Set(writePlan.objects.map(({ objectApiName }) => objectApiName));
      if (checkpoints && checkpointPlanned) {
        const { ask } = checkpointPlanned;
        const written = ask.written.filter((name) => writing.has(name));
        if (written.length < ask.written.length) {
          const narrowed: CommandCheckpointAsk = {
            written,
            running: {
              ...ask.running,
              firing: ask.running.firing.filter((entry) => writing.has(entry.objectApiName)),
            },
          };
          try {
            checkpointPlanned = { ask: narrowed, estimate: await checkpoints.scope(narrowed) };
          } catch (err: unknown) {
            checkpointPlanned = undefined;
            checkpointFailed = beforeRunFailedWords(err).replace(/ Nothing was written\.$/, '');
          }
        }
      }
      api = await autopilotApiCheck(writePlan, storage, readBudget, checkpointPlanned?.estimate, {
        ...(await readsBeside(writePlan)),
        ...mutePartOf(mute?.plan),
      });
      log('');
      sayThePlan();
      log('');
      for (const line of writePlanLines(writePlan, check, args.target)) log(line);
      log(apiRequestsLine(api, args.target));
      for (const line of personAccountLines(scan.personAccounts)) log(line);
      for (const line of directRelationsPlanLines(writePlan.objects)) log(line);
      for (const line of emailTasksPlanLines(writePlan.objects)) log(line);
      for (const line of relationsLeftOutLines(leftOut)) log(line);
      for (const line of leftToThePlatformLines(leftOut)) log(line);
      for (const line of pricesPlanLines(writePlan.objects)) log(line);
    }
  }
  const emails = await autopilotEmails({
    plan: writePlan,
    objects: objectsThePlanWrites(plan),
    readAutomation: async (objects) => {
      if (mute?.automation) return mute.automation;
      // The read the mute or the checkpoint made, when it was made and held.
      const read = automationRead ? await automationRead : undefined;
      return read !== undefined && typeof read.unread !== 'string'
        ? (read as ForgeTargetAutomation)
        : targetAutomationReader(targetConn).read(args.target, objects);
    },
    readLimits: () => readEmailLimits(targetConn),
  });
  for (const line of emailCheckLines(emails.checks, args.target)) log(line);
  if (emails.unread !== undefined) {
    log(`  emails: not counted, ${emails.unread} could not be read`);
  }
  // Whether the target delivers the emails of what still runs once the
  // mute's plan holds, on the objects the plan writes records of: read last
  // before the run's gate, as the user the run writes as, only when something
  // may send one, and never in a production org, which --plan-only reads. Its
  // requests are the run's: counted, and said. The emails go out on
  // --accept-emails alone: nothing else on the line stands for it.
  const planObjects = new Set(writePlan.objects.map(({ objectApiName }) => objectApiName));
  const writes: RunEmailsInput['writes'] = (objectApiName, write) =>
    planObjects.has(objectApiName) && (write === 'insert' || write === 'update');
  const runEmails =
    writePlan.totalRows > 0
      ? await runEmailsOf({
          read: await readTheAutomation(),
          ...(mute?.plan ? { plan: mute.plan } : {}),
          writes,
          readDeliverability: async () =>
            isProductionTarget(typedTarget)
              ? NO_APEX_IN_PRODUCTION
              : readEmailDeliverability(targetConn),
          accepted: args.acceptEmails,
          target: args.target,
          run: 'autopilot',
          keepsAddresses: args.keepContactPoints,
          mayMute: !args.muteAutomation,
        })
      : undefined;
  const emailsGate = runEmails?.gate;
  if (emailsGate?.line !== undefined) log(`  ${emailsGate.line}`);
  // What Change Data Capture publishes as the plan's records go in, and what
  // of the target subscribes to it, which no mute reaches: said with the
  // plan, never asked about.
  const planAutomation = writePlan.totalRows > 0 ? await readTheAutomation() : undefined;
  const changeEvents =
    planAutomation && 'objects' in planAutomation ? planAutomation.changeEvents : undefined;
  for (const line of changeEventsLines(changeEvents, args.target)) log(line);
  // The target's duplicate rules on what the plan writes, out of the same
  // read: what one reports stays once the records are deleted by hand.
  const duplicateRules =
    planAutomation &&
    duplicateRulesReadIn(
      planAutomation,
      writePlan.objects.filter(({ rows }) => rows > 0).map(({ objectApiName }) => objectApiName),
    );
  for (const line of duplicateRuleLines(duplicateRules, args.target)) log(line);
  const deliverability = deliverabilityPartOf(runEmails?.ofRun);
  if (deliverability.deliverability !== undefined) {
    api = await autopilotApiCheck(writePlan, storage, readBudget, checkpointPlanned?.estimate, {
      ...(await readsBeside(writePlan)),
      ...mutePartOf(mute?.plan),
      ...deliverability,
    });
    log(apiRequestsLine(api, args.target));
  }
  // Of a plan that reads its texts of one line, what it reads them for, and
  // the requests that read who it copies before its first write among them.
  const oneLineTexts =
    args.compliance === 'every_personal_field' && writePlan.totalRows > 0
      ? await plannedOneLineTexts({
          objects: objectsThePlanWrites(plan),
          describes: scan.objectDescribes,
          rules,
          recordCounts,
          parentIds: scan.parentIds,
          personAccounts: scan.personAccounts,
          targetFields: async (objectApiName) => (await describeTarget(objectApiName)).fields,
          countSource: async (soql) => (await sourceConn.query(soql)).totalSize,
        })
      : undefined;
  if (oneLineTexts) for (const line of oneLineTextsLines(oneLineTexts)) log(line);
  // The plan's reads of the source against what the source has left today,
  // as the panel's run is held to them: only the target's requests were
  // judged. A source that would not say is said so, and not judged.
  const sourceApi =
    writePlan.totalRows > 0
      ? await autopilotSourceApiCheck(
          writePlan,
          () => readApiBudget(sourceConn),
          oneLineTexts?.requests,
        )
      : undefined;
  // What a dry run says of the record types of the records the run copies,
  // read here, before the line below, which counts its requests of the
  // source: a table cut short is read a page of 2 000 at a time, up to five
  // hundred requests for a million records, and the line said none of them.
  let recordTypesRead = 0;
  const planRecordTypes = args.planOnly
    ? await (async () => {
        const deps = executorDeps();
        const { querySource, countRecordTypes } = deps;
        // Both read the record types of the records the run copies, once.
        const recordTypes = new AutopilotExecutor({
          ...deps,
          ...(querySource
            ? {
                querySource: (soql: string) => {
                  recordTypesRead++;
                  return querySource(soql);
                },
              }
            : {}),
          ...(countRecordTypes
            ? {
                countRecordTypes: (objectApiName: string) => {
                  recordTypesRead++;
                  return countRecordTypes(objectApiName);
                },
              }
            : {}),
        });
        const cutShort = scan.scope.cutShort;
        return {
          given: await recordTypes.recordTypesGivenOf(plan, recordCounts, scan.parentIds, cutShort),
          heldBack: await recordTypes.recordTypesHeldBackOf(
            plan,
            recordCounts,
            scan.parentIds,
            cutShort,
          ),
          mappings: () => recordTypes.recordTypeMappingsOf(plan),
        };
      })()
    : undefined;
  // And the lookups the run leaves empty, the record they name past the
  // first records by Id it copies of a table cut short: a plan of five
  // opportunities whose accounts were cut to the first five said nothing of
  // the three the run then wrote without their account. Read as the run
  // reads those tables, before the line below, which counts the requests.
  const pastTheCut = args.planOnly
    ? await new SchemaScanner().lookupsPastTheCut(
        sourceConn as unknown as AutopilotConnection,
        scan,
      )
    : undefined;
  // The fields the target requires and the run does not write, and the records
  // that stay out for them, those under a refused one read by their lookups:
  // a plan of 1,287 records named none, and its run wrote 2.
  const required =
    writePlan.totalRows > 0
      ? await readRequiredInTarget(
          {
            targetFields: async (objectApiName) => (await describeTarget(objectApiName)).described,
            source: sourceConn,
            // And, in a dry run, the picklist values the target does not take,
            // which the run leaves out: a plan said nothing of them, and its
            // run wrote no email. A real run says them as it ends.
            ...(planRecordTypes
              ? {
                  picklists: {
                    recordTypePicklists: executorDeps().recordTypePicklists,
                    describeRecordTypes: executorDeps().describeRecordTypes,
                    recordTypeMappings: planRecordTypes.mappings,
                  },
                }
              : {}),
          },
          { plan, graph, scan, rules },
        )
      : undefined;
  // And beside them, what the scan, the fit and those reads took of it before any gate.
  const sourceRequestsRead = sourceReadBeforeOf(scanRequests, fit?.report, {
    recordTypes: recordTypesRead,
    lookups: pastTheCut?.requests,
    required: required?.requests,
    picklists: required?.picklistRequests,
    emailRelations: relationsRequests,
    leftToThePlatform: platformRequests,
  });
  if (sourceApi) log(sourceReadsLine(sourceApi, args.source, sourceRequestsRead));
  // The target's validation rules on the objects the plan writes records of,
  // read as Sync's simulation reads them and never evaluated: each that may
  // refuse an insert, and whether the user the run writes as holds what lifts
  // it, or the mute assigns it. A plan of six records said nothing of them,
  // and its run wrote none.
  const validationRules =
    writePlan.totalRows > 0
      ? await readPlanValidationRules(
          planRulesReadsOver(targetConn),
          // In the order its waves write them: the plan's lines name them so.
          objectsThePlanWrites(plan).filter((name) =>
            writePlan.objects.some(({ objectApiName, rows }) => objectApiName === name && rows > 0),
          ),
          mute?.plan?.alsoLifts,
        )
      : undefined;
  if (validationRules) {
    for (const line of planValidationRuleLines(
      validationRules,
      args.target,
      args.keepContactPoints,
    )) {
      log(line);
    }
  }
  if (required) for (const line of requiredInTargetLines(required.list, args.target)) log(line);
  const picklistValues =
    required?.picklists && (required.picklists.changes.length > 0 || required.picklists.notRead)
      ? required.picklists
      : undefined;
  if (picklistValues) for (const line of planPicklistLines(picklistValues, args.target)) log(line);
  const requiredInTarget =
    required && (required.list.fields.length > 0 || required.list.notRead)
      ? required.list
      : undefined;
  /** Each reason a real run is refused for, under its code, in the order the lines say them. */
  const coded = (code: string, message: string | undefined): RunRefusal | undefined =>
    message === undefined ? undefined : { code, message };
  const unread = unreadNotAccepted(
    classificationNotReadOf(plan, writePlan),
    args.acceptUnreadClassification,
  );
  const refusedFor = [
    dryRunTarget?.production,
    // The checkpoint's refusal in the command's words, said with the rest.
    coded(
      CHECKPOINT_REFUSED,
      checkpointFailed ??
        (checkpointPlanned?.estimate.refusal !== undefined
          ? checkpointRefusedWords(checkpointPlanned.estimate.refusal)
          : undefined),
    ),
    coded(
      MAX_TOTAL_EXCEEDED,
      writePlan.totalRows > args.maxTotal
        ? `The run would write ${writePlan.totalRows} records, more than --max-total ` +
            `${args.maxTotal}: narrow it (--object, --max-depth, --max-objects), or raise --max-total.`
        : undefined,
    ),
    coded(AUTOPILOT_GATE_CODES.STORAGE_EXCEEDED, storageRefusal(check, args.target)),
    // Its own refusal closes on the sentence the summary adds once. The
    // records a lock refuses go again past what was counted: said, with
    // their bound, as the panel's gate says them.
    coded(
      AUTOPILOT_GATE_CODES.API_BUDGET_EXCEEDED,
      apiBudgetRefusal(api, args.target, LOCK_RESENDS_NOT_COUNTED)?.replace(
        / Nothing was written\.$/,
        '',
      ),
    ),
    coded(
      AUTOPILOT_GATE_CODES.API_BUDGET_EXCEEDED,
      sourceApi &&
        sourceApiBudgetRefusal(sourceApi, args.source)?.replace(/ Nothing was written\.$/, ''),
    ),
    coded(AUTOPILOT_EMAILS_EXCEEDED, emailRefusal(emails.checks, args.target)),
    // Its own refusal says nothing was written before what lifts it: the
    // sentence the summary closes on says it once.
    emailsGate?.stop
      ? coded(emailsGate.stop.code, emailsGate.stop.message.replace(/ Nothing was written\./, ''))
      : undefined,
    muteRefused,
    fitRefused,
    coded(
      CLASSIFICATION_UNREAD,
      unread.length > 0 ? classificationUnreadRefusal(unread) : undefined,
    ),
  ].filter((refused): refused is RunRefusal => refused !== undefined);
  // The records the last run between the two orgs copied that are still in the
  // target, which this one makes again: said nowhere, the same line given
  // twice left two of each.
  const runs = autopilotRuns(journalDirOf(), (dropped) =>
    log(autopilotRunDroppedWords(dropped, commandOf('cleanup'))),
  );
  const sourceOrgId = sourceSession.orgId ?? args.source;
  const { earlierCopies, earlierRunsUnread } = await earlierAutopilotCopies(
    runs,
    {
      source: sourceOrgId,
      target: typedTarget.id,
      takeBack: (runId, sweeps) => takeBackLine('sync', runs.pathOf(runId), args.target, sweeps),
    },
    writePlan.objects.flatMap(({ objectApiName, rows }) => (rows > 0 ? [objectApiName] : [])),
    args.objects,
    countInTargetOver(targetConn),
  );
  if (earlierRunsUnread) log(earlierRunsUnreadLine('Autopilot runs', earlierRunsUnread));
  const again = { ...args, name: 'Autopilot run' as const };
  for (const line of secondCopyLines(earlierCopies, again)) log(line);
  const second = await secondCopyStop(earlierCopies, again, {
    json: args.json,
    dryRun: args.planOnly,
    refused: refusedFor.length > 0,
  });
  if (second) refusedFor.push(second);
  // Last, what Production Guard asks in the panel: past 10,000 records in a
  // sandbox marked Staging.
  const staged = await runStagingStop(
    {
      act: 'autopilot',
      target: args.target,
      organizationId: typedTarget.id,
      deletes: 0,
      others: writePlan.totalRows,
      ...(args.acceptStaging ? { acceptStaging: true } : {}),
    },
    { json: args.json, dryRun: args.planOnly, refused: refusedFor.length > 0 },
  );
  if (staged) refusedFor.push(staged);
  const refusals = refusedFor.map(({ message }) => message);
  // Past what the org or --max-total allow, a person is told there is a way
  // through: unasked, a fit reads nothing.
  if (
    !args.fit &&
    !('unread' in storage) &&
    (check.verdict === 'exceeds' ||
      writePlan.totalRows > args.maxTotal ||
      apiBudgetRefusal(api, args.target) !== undefined)
  ) {
    log('  --fit share keeps the largest share of the plan that fits, its records whole');
  }

  if (args.planOnly) {
    // What the target gives the records that go in without a record type,
    // as the describe of the user the run writes as says: on each node of
    // the graph, its lines said, and in --json. A real run reads it back.
    const given = planRecordTypes?.given ?? new Map<string, RecordTypeGiven>();
    for (const node of graph.nodes) {
      const entry = given.get(node.objectApiName);
      if (entry) node.recordTypeGiven = entry;
    }
    const muteAssigns = (mute?.plan?.assign.length ?? 0) > 0;
    for (const line of recordTypeGivenOfObjectsLines(graph.nodes, true, muteAssigns)) log(line);
    // And the records a record type closed to the user the run writes as
    // holds back, as the run holds them: a plan of five opportunities, two on
    // such a type, said nothing of them, and the run wrote three.
    const heldBack = planRecordTypes?.heldBack ?? new Map<string, AutopilotRefusal[]>();
    for (const line of recordTypesHeldBackLines(heldBack)) log(line);
    const outsideRun = lookupsOutsideRunOf(pastTheCut, scan.scope);
    for (const line of lookupsOutsideRunLines(outsideRun, pastTheCut?.unread ?? [])) log(line);
    const refusedOutsideRun = requiredLookupsOutsideRunOf(pastTheCut, scan.scope);
    for (const line of requiredLookupsOutsideRunLines(refusedOutsideRun)) log(line);
    for (const refused of refusedFor) log(`  ${wouldBeRefusedLine(refused)}`);
    const elapsedMs = elapsedSince(t0);
    if (args.json) {
      // The calls it is expected to make, as the page shows them: what the
      // gate weighs of the two orgs, where the plan alone counts its batches.
      const estimatedApiCalls = expectedRequestsOf(
        plan,
        planWriteGateOf(writePlan, check, api, sourceApi && { org: args.source, check: sourceApi }),
      );
      process.stdout.write(
        `${JSON.stringify(
          {
            tool: 'sandforge-autopilot',
            planOnly: true,
            anonymizationMode: modeOfCompliance(args.compliance),
            // The records it writes: of the relations of emails, those left out
            // for want of an address, and those tied to nobody, are counted
            // beside, absent when none is, and why they could not be, when the
            // source would not say, or how many may be left out at most. So is
            // what it leaves to the platform.
            ...withoutRowsNotWritten(
              { graph, plan: { ...plan, estimatedApiCalls } },
              rowsNotWritten(leftOut),
            ),
            ...(leftOut.count > 0 ? { emailRelationsWithoutAddress: leftOut.count } : {}),
            ...(leftOut.unread !== undefined ? { emailRelationsNotCounted: leftOut.unread } : {}),
            ...(leftOut.tiedToNobody.size > 0
              ? { emailRelationsUntied: leftOut.tiedToNobody.size }
              : {}),
            ...(leftOut.mayBeUntied !== undefined
              ? { emailRelationsMayBeUntied: leftOut.mayBeUntied }
              : {}),
            ...(leftOut.ofThePlatform.length > 0
              ? { leftToThePlatform: leftToThePlatformOf(leftOut) }
              : {}),
            // The texts of one line a run that anonymizes every personal field
            // reads, whose names it reads first and what that takes of the
            // source, counted in `sourceApiRequests`: absent under any other
            // framework. Counts, objects and fields, never a value.
            ...(oneLineTexts ? { oneLineTexts } : {}),
            writeGate: {
              records: writePlan.totalRows,
              storage: check,
              apiRequests: api,
              // The plan's reads of the source, against what it has left today.
              ...(sourceApi ? { sourceApiRequests: sourceApi } : {}),
              // What the scan and the fit read of the source, before any gate.
              ...(sourceRequestsRead ? { sourceRequestsRead } : {}),
              personAccounts: Object.fromEntries(scan.personAccounts),
              emails: emails.checks,
              ...(emails.unread !== undefined ? { emailsUnread: emails.unread } : {}),
              // Whether the target delivers them: absent when nothing sends.
              ...(emailsGate?.deliverability ? { deliverability: emailsGate.deliverability } : {}),
              refusals,
              // The code a real run is refused with for each, in their order:
              // the words alone, a pipeline could not tell them apart.
              refusalCodes: refusedFor.map(({ code }) => code),
            },
            // The target's rules that may refuse its inserts, and what lifts each.
            ...(validationRules ? { validationRules } : {}),
            // The fields it requires that records of the run go without, and
            // the records left out for them: absent when it asks no more.
            ...(requiredInTarget ? { requiredInTarget } : {}),
            // The picklist values it does not take, which the run does not
            // write as read, as a real run's objectOutcomes count them: absent
            // when it takes them all.
            ...(picklistValues ? { picklistValues } : {}),
            // Its active duplicate rules on what the plan writes: absent for a plan of no record.
            ...(duplicateRules ? { duplicateRules } : {}),
            // The records a closed record type holds back, per object, as a
            // real run's objectOutcomes count them: absent when none.
            ...(heldBack.size > 0 ? { recordTypesHeldBack: Object.fromEntries(heldBack) } : {}),
            // The lookups a table cut short leaves empty, per object, in the
            // shape of a real run's lookups, each `count` the records copied
            // that name such a record — at most what the run says, which
            // counts those it writes: absent when none. And the reads that
            // did not finish, of which nothing is told: absent when none.
            ...(outsideRun.size > 0 ? { lookupsOutsideRun: Object.fromEntries(outsideRun) } : {}),
            // The records the target refuses for such a lookup, which they
            // cannot be written without, in the same shape: absent when none.
            ...(refusedOutsideRun.size > 0
              ? { requiredLookupsOutsideRun: Object.fromEntries(refusedOutsideRun) }
              : {}),
            ...((pastTheCut?.unread.length ?? 0) > 0
              ? { lookupsOutsideRunUnread: pastTheCut?.unread }
              : {}),
            // What Change Data Capture publishes as it writes: absent when nothing applies.
            ...(changeEvents ? { changeEvents } : {}),
            // What the last run between the two orgs created that a real run
            // makes again, still in the target: absent when none is.
            ...(earlierCopies ? { earlierCopies } : {}),
            ...(earlierRunsUnread ? { earlierRunsUnread } : {}),
            // What a real run's mute would assign, silence, leave running
            // and lift beside, as the lines say it.
            ...dryRunMuteOf(mute),
            // What the checkpoint a real run takes first would hold and cost.
            ...(checkpointPlanned ? { checkpoint: checkpointPlanned.estimate } : {}),
            // What the fit kept and cut, and the ids a real run would copy.
            ...(fit ? { fit: autopilotFitJson(fit) } : {}),
            // The refusals of `writeGate`, under the keys every dry run gives them.
            ...wouldBeRefusedJson(refusedFor),
            elapsedMs,
          },
          null,
          2,
        )}\n`,
      );
    } else {
      log(`\ndone in ${elapsedMs}ms`);
    }
    // What it ends on, last on stderr under --json: what a real run would
    // copy, and its line or what would refuse it.
    const written = writtenWithout(writePlan.objects, requiredInTarget);
    const { atBest } = written;
    const mayCopyNone = atBest !== undefined && written.objects.every(({ count }) => count === 0);
    const reasons = new Set(requiredInTarget?.fields.map(({ reason }) => reason));
    const maybeEmpty = reasons.has('emptyInSource') || reasons.has('emptyNotRead');
    const valueRefused = reasons.has('valueNotInTarget');
    sayDryRunVerdict(
      {
        target: args.target,
        writes: {
          verb: 'copy',
          objects: written.objects,
          failed: written.leftOut,
          ...(atBest
            ? {
                atBest: {
                  objects: atBest.objects,
                  failed: atBest.leftOut,
                  why: `the records of ${atBest.notRead.join(', ')} were not read`,
                },
              }
            : {}),
        },
        ...(written.leftOut > 0
          ? {
              asksFirst:
                `A real run would go without them${mayCopyNone ? ', and may copy none' : ''}, ` +
                // A list, a lookup both ways or a field left empty: the source may require it as well.
                `unless the fields ${reasons.has('requiredCycle') || maybeEmpty || valueRefused ? '' : 'only '}` +
                `${args.target} requires, named above, are made optional there` +
                (maybeEmpty ? `${valueRefused ? '' : ','} or filled in the source` : '') +
                `${valueRefused ? ', or their lists take the values they do not' : ''}.`,
            }
          : {}),
        refusals: refusedFor,
        realRun: {
          tool: 'autopilot',
          words: realRunWords(argv.slice(2), { drop: ['--dry-run', '--plan-only'] }),
        },
      },
      log,
    );
    // As its run would end: 1 when every record goes without a field the
    // target requires, 3 under --fail-on-partial when some alone do.
    // Of records it could not count, some may be copied, and none may be
    // refused: never 1 on those, nor 3 where none is refused for sure.
    const surely = atBest ?? written;
    const copies = surely.objects.some(({ count }) => count > 0);
    const wouldEnd = surely.leftOut === 0 ? 'success' : copies ? 'partial' : 'failure';
    endWith(dryRunExit(refusedFor, runExitCode(wouldEnd, args.failOnPartial)));
    return;
  }
  /**
   * Refuse the run before its first write: each reason on its line under its
   * code, and with --json the summary on stdout, where a CI job reads
   * `.refused.code`. Refused once the gate let it through — at its
   * checkpoint's take, its lease, or the lease read back —, a run said a
   * sentence on stderr alone and left stdout empty.
   */
  const refuse = (asRefused: RunRefusal, asAlso: readonly RunRefusal[] = []): never => {
    const [refused, ...also] = lostSessionFirst([asRefused, ...asAlso]);
    if (args.json) {
      process.stdout.write(
        refusedSummary(
          {
            tool: 'sandforge-autopilot',
            source: args.source,
            target: args.target,
            elapsedMs: elapsedSince(t0),
          },
          refused,
          also,
        ),
      );
    }
    throw new Error([refused, ...also].map(refusedLine).join('\n'));
  };
  if (refusedFor.length > 0) {
    // Every reason under its code, as a clone refused for several says them:
    // the first under `refused`, the others under `alsoRefused`, each its own
    // line, so a CI job told of one is not refused again for the next. A run
    // refused past --max-total, its storage or its API requests said a
    // sentence with no code, and printed nothing on stdout.
    const [refused, ...also] = refusedFor.map(({ code, message }) => ({
      code,
      message: nothingWrittenWords(message),
    }));
    refuse(refused, also);
  }

  log('\nexecuting… (REAL)');
  // What it creates, kept on this machine as each call answers: what the next
  // run between the two orgs is told of, and what deletes it.
  const kept = new AutopilotRunKeeper(runs, {
    runId: `sandforge-autopilot-${t0}`,
    sourceOrgId,
    targetOrgId: typedTarget.id,
    targetAlias: args.target,
    targetOrganizationId: typedTarget.id,
  });
  // Who it writes as, for the sweep of its removal, once the target says.
  keepRunUser(kept, () => targetConn.identity(), 'sandforge autopilot');
  log(
    `run file: ${kept.file} (to delete what the run creates: ` +
      `${takeBackLine('sync', kept.file, args.target)})`,
  );
  /** Whether the run went to its end, whatever the target refused: absent, it died. */
  let ended: ExecutionResult | undefined;
  // Ctrl-C stops the run as the panel's Stop does: between two calls, the
  // batch in flight let through, and the result says what it wrote and which
  // objects it did not. Killed outright, a run printed nothing of the records
  // it had created. A second Ctrl-C ends the process at once. A SIGTERM — a
  // CI job cancelled or timed out — or a SIGHUP stops it the same way.
  const stop = new AbortController();
  let stoppedBy: StopSignal | undefined;
  /** Whether its last write is through: a stop has nothing left to keep from it. */
  let over = false;
  const interrupt = (signal: StopSignal): void => {
    stoppedBy = signal;
    if (over) return sayInterrupted(workOverWords('the run'), signal);
    sayInterrupted('the run stops after the call under way, and says what it wrote', signal);
    stop.abort();
  };
  hold(onStopSignal(interrupt));
  let result: ExecutionResult;
  /** What the run muted of the target's automation, once it ended. */
  let mutedAutomation: MutedAutomation | undefined;
  /** The checkpoint the run took before its first write, once taken. */
  let checkpointTaken: RunCheckpointTaken | undefined;
  /** What became of it once the run ended: kept, or deleted for a run that wrote nothing. */
  let checkpointInfo: RunCheckpointInfo | undefined;
  try {
    // The checkpoint asked first is taken once the gate let the run through,
    // the flag the answer a question would have had, and before the lease:
    // the bypass is held for the writes alone. Ctrl-C stops it between two
    // reads, keeping nothing.
    if (checkpoints && checkpointPlanned) {
      const planned = checkpointPlanned;
      const took = await takeCheckpointFirst(() =>
        checkpoints.take(planned.ask, planned.estimate, { signal: stop.signal }),
      );
      if ('stop' in took) {
        if (took.stop.code === CHECKPOINT_REFUSED) {
          refuse({ code: CHECKPOINT_REFUSED, message: checkpointStopWords(took.stop) });
        }
        process.stderr.write(`${saidLine(checkpointStopWords(took.stop))}\n`);
        endWith(stopExitCode(stoppedBy ?? 'SIGINT'));
        return;
      }
      checkpointTaken = took.checkpoint;
      kept.checkpoint(took.checkpoint);
      for (const line of checkpointTakenLines(took.checkpoint, args.target, args.muteAutomation)) {
        log(line);
      }
    }
    // The lease is taken before the first write and given back as the run
    // ends, written, failed, stopped or thrown alike.
    const held = mute?.prepared
      ? await mute.prepared.acquire(`sandforge autopilot ${t0}`).catch((err: unknown) => {
          if (!isMuteRefusedError(err)) throw err;
          return refuse(err.refusal);
        })
      : undefined;
    mutedAutomation = held?.outcome ?? mute?.muted;
    // What the plan described of the target was before the assignment, which
    // may open fields to the user the run writes as: described again.
    if (held) targetByObject.clear();
    // Read back against its plan: a set it does not hold leaves running a
    // sender of emails the gate was not told of. The run writes nothing, and
    // gives the lease back.
    const relit = held ? runEmails?.afterLease(held.outcome, args.acceptEmails) : undefined;
    if (held && relit) {
      mutedAutomation = await held.release();
      for (const line of muteLines(mutedAutomation, args.target)) log(line);
      refuse({ code: relit.code, message: relit.message });
    }
    // What its gate let it through to write, for a gate of the same target
    // to take off while it writes: two runs into one org at once did not see
    // each other. Its end, below, closes it.
    noteRunBegun(
      {
        action: 'autopilot_execute',
        orgId: typedTarget.id,
        operationId: `sandforge-autopilot-${t0}`,
      },
      { mb: check.estimateMB, rowBytes: rowBytesOf(writePlan) },
    );
    result = await orchestrator
      .executePlan(plan, graph, rules, recordCounts, undefined, stop.signal, scan.parentIds, {
        ...(args.keepContactPoints ? { keepContactPoints: true } : {}),
        // What tells the encrypted fields read masked, and the texts of one line
        // of a run that anonymizes everything.
        sourceDescribes: scan.objectDescribes,
        ...(rowsNotWritten(leftOut).size > 0 ? { leftOutOfThePlan: leftOut } : {}),
        // And of whom its records point at, of an object the plan leaves out.
        describeSource: async (objectApiName) =>
          (await (sourceConn as unknown as AutopilotConnection).describe(objectApiName)).fields,
        // Given back by the executor once its last write is through,
        // before it reads back the record types the target gave; given
        // back again here, it answers the same.
        ...(held
          ? { lease: { assigned: held.outcome.assigned.length, giveBack: () => held.release() } }
          : {}),
        // What a record read must not have come to name since the fit.
        ...(fit?.fitted ? { fit: fit.fitted.run } : {}),
        // The calls it may send again smaller, out of what the day leaves.
        ...splitAllowanceAnswerOf(api),
        kept,
      })
      .finally(async () => {
        if (held) mutedAutomation = await held.release();
      });
    over = true;
    ended = result;
  } finally {
    const unkept = await kept.end({
      status: ended ? autopilotRunStatus(ended) : 'failure',
      ...(ended?.stopped === true ? { cancelled: true } : {}),
    });
    if (unkept !== undefined) {
      log(
        `warning: what the run created could not be kept in ${kept.file} (${saidLine(unkept)}): ` +
          'the next run between these orgs will not be told of it; --json names every record',
      );
    }
    // What it created, however it ended, for the next storage gate of the
    // target to take off what `/limits` says until Salesforce counts it.
    noteRunWritten({
      action: 'autopilot_execute',
      orgId: typedTarget.id,
      operationId: `sandforge-autopilot-${t0}`,
      objects: [...created].map(([objectApiName, ids]) => ({
        ...emptyCounts(objectApiName),
        created: ids.length,
      })),
    });
    // Kept once the run wrote a record, whatever became of it after;
    // deleted when it wrote none — its lease refused, a stop before its
    // first write. Only the deletion can fail: then it is kept, and said.
    if (checkpoints && checkpointTaken) {
      const taken = checkpointTaken;
      checkpointInfo = await checkpoints.settle(taken, wroteToTarget).catch((err: unknown) => {
        log(
          `warning: the checkpoint '${taken.name}' taken before the run, which wrote nothing, ` +
            `could not be deleted (${extractErrorMessage(err)}): delete it with ` +
            `${commandOf('checkpoint')} delete --org ${args.target} --checkpoint ${taken.checkpointId}`,
        );
        return taken;
      });
      for (const line of checkpointSettledLines(checkpointInfo)) log(line);
    }
  }
  for (const line of mutedAutomation ? muteLines(mutedAutomation, args.target) : []) log(line);
  const elapsedMs = elapsedSince(t0);
  // A stop that came as its last write went in kept nothing from the run.
  const interrupted = stop.signal.aborted && result.stopped === true;
  const status = autopilotRunStatus(result);
  // Its entry in this machine's audit trail, which Reports and Home read.
  auditCliRun(
    {
      action: 'autopilot_execute',
      module: 'autopilot',
      orgId: typedTarget.id,
      operationId: `sandforge-autopilot-${t0}`,
      // Stopped by the user: stopped when it had written and been refused
      // nothing, as the panel records it.
      ...(interrupted || result.stopped === true
        ? stoppedRunOutcome(result.totalSuccess + result.totalFailure > 0)
        : { outcome: status }),
      objects: autopilotAuditObjects(created, result.objectOutcomes),
    },
    { target: targetSession },
  );
  // A run that died, or whose every record the target refused, exited 0 as
  // one that wrote them all: it only said so on a line of its summary.
  const exit = interrupted
    ? stopExitCode(stoppedBy ?? 'SIGINT')
    : runExitCode(status, args.failOnPartial);
  endWith(exit);

  // The rules the plan named, on the objects the run wrote records of.
  const rulesOnWritten = duplicateRulesOnWritten(duplicateRules, result.objectOutcomes);
  // What became of its emails and phones: neutralized, or kept but for those
  // the framework replaced, which the result alone does not say.
  const contactPoints = contactPointsOfRun(result, rules);
  // The calls no answer came for, on stderr with --json too, as a stop is.
  const lostCalls = lostCallLines(result.objectOutcomes, kept.file, args.target);
  for (const line of lostCalls) process.stderr.write(`${saidLine(line)}\n`);
  /** Say, last, what a stop kept from the run, or that it kept nothing. */
  const sayTheStop = (): void => {
    if (stoppedBy === undefined) return;
    const line = interrupted ? autopilotInterruptedLine(result) : stopCutNothingLine('the run');
    process.stderr.write(`${saidLine(line)}\n`);
    if (!interrupted) return;
    for (const said of autopilotWayOnLines(result)) process.stderr.write(`${saidLine(said)}\n`);
  };
  /**
   * Say, last, the line that deletes what a run that ended short created, and
   * what one that went to its end left out, and why: a stop is said above it.
   */
  const sayWhatIsMissing = (): void => {
    // Said as the run begins too, pages of a summary higher. An object whose
    // every record was refused is in the map, with no id.
    if (status !== 'success' && [...created.values()].some((ids) => ids.length > 0)) {
      const line = `to delete what the run created: ${takeBackLine('sync', kept.file, args.target)}`;
      process.stderr.write(`${saidLine(line)}\n`);
    }
    if (interrupted) return;
    sayPartialRun({ status, exit, leftOut: leftOutOfTheAutopilot(result, validationRules) });
  };
  if (args.json) {
    // A stopped run is `cancelled`, as Live Operations and the audit trail
    // name it, and as Sync's and a seed's summaries say it beside their
    // status: the summary said `stopped` alone, a word neither used.
    const ended = {
      status,
      ...result,
      ...(contactPoints ? { contactPoints } : {}),
      ...(result.stopped === true ? { cancelled: true } : {}),
    };
    process.stdout.write(
      `${JSON.stringify({ tool: 'sandforge-autopilot', source: args.source, target: args.target, anonymizationMode: modeOfCompliance(args.compliance), result: ended, created: Object.fromEntries(created), ...(created.size > 0 || lostCalls.length > 0 ? { runFile: kept.file } : {}), ...(earlierCopies ? { earlierCopies } : {}), ...(mutedAutomation ? { mutedAutomation } : {}), ...(checkpointInfo ? { checkpoint: checkpointInfo } : {}), ...(fit ? { fit: autopilotFitJson(fit) } : {}), ...(validationRules ? { validationRules } : {}), ...(requiredInTarget ? { requiredInTarget } : {}), ...(rulesOnWritten ? { duplicateRules: rulesOnWritten } : {}), ...(changeEvents ? { changeEvents } : {}), elapsedMs, ...(interrupted ? { interrupted: true } : {}) }, null, 2)}\n`,
    );
    sayTheStop();
    sayWhatIsMissing();
    return;
  }

  log(`\nstatus:  ${status}`);
  log(
    `written: ${result.totalSuccess}   linked: ${result.totalLinked ?? 0}   ` +
      `refused: ${result.totalFailure}   skipped: ${result.totalSkipped}` +
      (result.totalNotSent ? `   not sent: ${result.totalNotSent}` : ''),
  );
  if (result.skippedObjects.length > 0) log(`  skipped: ${result.skippedObjects.join(', ')}`);
  if (result.cutSinceFit !== undefined) {
    log(`  cut since the fit: ${result.cutSinceFit}, read naming a record the fit cut`);
  }
  if (result.fatalError) log(`  the run died with: ${result.fatalError}`);
  for (const line of contactPointLines(contactPoints)) log(line);
  // The texts of one line it read, and the names it read them for, as a clone says them.
  for (const line of shortTextsSummaryLines(result.shortTexts, false)) log(line);
  for (const line of heldInKeysLines(result.heldInKeys, false)) log(line);
  for (const line of textsCutLines(result.textsCut, false)) log(line);
  for (const line of encryptedLeftOutLines(result.encryptedFieldsLeftOut)) log(line);
  for (const line of namesInTextsLines(result.namesInTexts, false)) log(line);
  for (const line of outcomeLines(result, validationRules)) log(line);
  for (const line of duplicateRuleLines(rulesOnWritten, args.target, 'run')) log(`  ${line}`);
  sayTheStop();
  if (!interrupted) log(`\ndone in ${elapsedMs}ms`);
  sayWhatIsMissing();
}

/**
 * What a run Ctrl-C stopped says last: that it stopped, the objects it did
 * not write, and where the ids of what it created are. Exported so it can be
 * tested.
 */
export function autopilotInterruptedLine(
  result: Pick<ExecutionResult, 'stoppedObjects' | 'totalSuccess' | 'totalNotSent'>,
): string {
  const cut = result.stoppedObjects ?? [];
  return (
    `interrupted: the run stopped before it was through, ${result.totalSuccess} record(s) ` +
    `written${result.totalNotSent ? `, ${result.totalNotSent} never sent` : ''}` +
    `${cut.length > 0 ? `, ${cut.join(', ')} cut short or not written` : ''}; ` +
    '--json names every record it created'
  );
}

/**
 * What a plan says of the records a record type closed to the user the run
 * writes as holds back: per object, a line per record type, under the code a
 * real run counts them by, with how many and what to change in the target.
 * Nothing when none would be.
 */
function recordTypesHeldBackLines(
  heldBack: ReadonlyMap<string, readonly AutopilotRefusal[]>,
): string[] {
  if (heldBack.size === 0) return [];
  const lines = [
    'records on a record type closed to the user the run writes as, held back before their ' +
      `write with the records under them (${heldBack.size} object(s)):`,
  ];
  for (const [objectApiName, refusals] of heldBack) {
    for (const refusal of refusals) {
      const fields = refusal.fields.length > 0 ? ` [${refusal.fields.join(', ')}]` : '';
      lines.push(
        `  ${objectApiName}  ${refusal.statusCode}${fields} x${refusal.count}: ${refusal.message}`,
      );
    }
  }
  return lines;
}

/**
 * The lookups a plan says the run leaves empty, the record they name past the
 * first records by Id it copies of a table cut short: per object, one entry
 * per lookup, under the code and in the shape a real run gives them in its
 * `lookups`. Its `count` is of the records the run copies that name such a
 * record: at most what the run then says, which counts those it writes — a
 * record held back for its record type or its parent, or refused, keeps none.
 * On a matrix of five opportunities, two held back, the plan said 5 and the
 * run 3.
 */
export function lookupsOutsideRunOf(
  found: Pick<LookupsPastTheCut, 'lookups'> | undefined,
  scope: Pick<AutopilotPlanScope, 'cutShort'>,
): Map<string, AutopilotRefusal[]> {
  return pastTheCutByObject(found?.lookups, scope, outsideTheCutForeseen);
}

/**
 * The records a plan says the target refuses, a lookup they cannot be written
 * without at a record past the first records by Id the run copies of a table
 * cut short: per object, one entry per lookup, in the same shape. The run
 * says each under the target's own code, once it has written the others.
 */
export function requiredLookupsOutsideRunOf(
  found: Pick<LookupsPastTheCut, 'required'> | undefined,
  scope: Pick<AutopilotPlanScope, 'cutShort'>,
): Map<string, AutopilotRefusal[]> {
  return pastTheCutByObject(found?.required, scope, refusedPastTheCutForeseen);
}

function pastTheCutByObject(
  lookups: LookupsPastTheCut['lookups'] | undefined,
  scope: Pick<AutopilotPlanScope, 'cutShort'>,
  foreseen: typeof outsideTheCutForeseen,
): Map<string, AutopilotRefusal[]> {
  const byObject = new Map<string, AutopilotRefusal[]>();
  for (const lookup of lookups ?? []) {
    const copied = scope.cutShort?.find((c) => c.objectApiName === lookup.target)?.copied;
    if (copied === undefined) continue;
    const entries = byObject.get(lookup.objectApiName) ?? [];
    entries.push({
      statusCode: PARENT_OUTSIDE_RUN,
      fields: [lookup.field],
      count: lookup.records,
      message: foreseen(lookup.target, lookup.field, copied),
    });
    byObject.set(lookup.objectApiName, entries);
  }
  return byObject;
}

/**
 * What a plan says of {@link lookupsOutsideRunOf}: per object, a line per
 * lookup with up to how many records keep it empty, then a line per read that
 * failed, which tells nothing of the lookups it was for — the object's own,
 * those at its records, or both. Nothing when there is neither.
 */
export function lookupsOutsideRunLines(
  outsideRun: ReadonlyMap<string, readonly AutopilotRefusal[]>,
  unread: LookupsPastTheCut['unread'],
): string[] {
  if (outsideRun.size === 0 && unread.length === 0) return [];
  const lines = [
    'lookups the run leaves empty, the record they name past the first records by Id it ' +
      `copies of a table cut short (${outsideRun.size} object(s)):`,
  ];
  for (const [objectApiName, refusals] of outsideRun) {
    for (const refusal of refusals) {
      lines.push(
        `  ${objectApiName}  ${refusal.statusCode} [${refusal.fields.join(', ')}] ` +
          `up to ${refusal.count}: ${refusal.message}`,
      );
    }
  }
  const untoldWords: Record<
    LookupsPastTheCut['unread'][number]['untold'],
    (name: string) => string
  > = {
    ownLookups: (name) => `the lookups of ${name}`,
    lookupsAtIt: (name) => `the lookups at ${name} records`,
    both: (name) => `the lookups of ${name} and those at its records`,
  };
  for (const { objectApiName, why, untold } of unread) {
    lines.push(
      `  not told: ${untoldWords[untold](objectApiName)}, whose read did not finish (${why}); ` +
        'the run says those it leaves empty, and the records the target refuses for want of one',
    );
  }
  return lines;
}

/** What a plan says of {@link requiredLookupsOutsideRunOf}: a line per object and lookup. */
export function requiredLookupsOutsideRunLines(
  refused: ReadonlyMap<string, readonly AutopilotRefusal[]>,
): string[] {
  if (refused.size === 0) return [];
  const lines = [
    'records the target would refuse, a lookup they cannot be written without at a record past ' +
      `the first records by Id the run copies of a table cut short (${refused.size} object(s)):`,
  ];
  for (const [objectApiName, refusals] of refused) {
    for (const refusal of refusals) {
      lines.push(
        `  ${objectApiName}  ${refusal.statusCode} [${refusal.fields.join(', ')}] ` +
          `up to ${refusal.count}: ${refusal.message}`,
      );
    }
  }
  return lines;
}

/**
 * What the run did with the emails and phone numbers it wrote: how many it
 * neutralized, in which fields, or that it kept them as read, but for those
 * its framework replaced. Nothing of a run that kept them and wrote no record.
 * Exported so it can be tested.
 */
export function contactPointLines(report: ForgeContactPointsReport | undefined): string[] {
  if (!report) return [];
  if (!report.neutralized) {
    const replaced = (report.replacedByFramework ?? [])
      .map((f) => `${f.objectApiName}.${f.field}`)
      .join(', ');
    return [
      replaced === ''
        ? 'emails and phone numbers: written as read (--keep-contact-points)'
        : `emails and phone numbers: replaced by the framework in ${replaced}; those of any other ` +
          'field written as read (--keep-contact-points)',
    ];
  }
  const refused = refusedFormsLines(report).map((line) => `  ${line}`);
  if (report.values === 0) return ['emails and phone numbers: none to neutralize', ...refused];
  const fields = report.fields.map((f) => `${f.objectApiName}.${f.field} ${f.values}`).join(', ');
  return [
    `emails and phone numbers: ${report.values} neutralized (${fields}) -- addresses under ` +
      '.invalid, numbers fictional',
    ...refused,
  ];
}

/** A share, as a line says it: a percentage, rounded down to a tenth. */
function shareWords(share: number): string {
  return `${Math.floor(share * 1000) / 10} %`;
}

/** What a fit leaves out of the room it keeps, as a line names it. */
function notCountedWords(entry: StorageRoomNotCounted): string {
  switch (entry.kind) {
    case 'trigger':
      return `what Apex trigger ${entry.name} on ${entry.objectApiName} creates`;
    case 'notRead':
      return (
        `what "${entry.name}" on ${entry.objectApiName} creates: it ` +
        (entry.hiddenByPackage === undefined
          ? 'was not read'
          : `is hidden by the package ${entry.hiddenByPackage}`)
      );
    case 'share':
      return `the ${entry.name} rows the flows of ${entry.objectApiName} create`;
  }
}

/**
 * What the run says of a fit before it writes: the share and what held it,
 * the budget and its terms, what each selected object kept and why the rest
 * was cut, the parents read for them, the lookups left empty, what the room
 * leaves out, and what the plan fitted comes to. Exported so it can be tested.
 *
 * @param muted - Whether the run's mute keeps some of the target's automation quiet.
 */
export function autopilotFitLines(fit: AutopilotPlanFit, target: string, muted: boolean): string[] {
  const { heldBy, report } = fit;
  const { budget } = report;
  if (fit.cannotFit !== undefined) return [`fit: the plan cannot be fitted: ${fit.cannotFit}`];
  if (heldBy === 'whole') {
    return [
      `fit: the plan fits as it is, ${report.records} record(s), about ` +
        `${formatMB(report.estimateMB)} MB: nothing cut`,
    ];
  }
  const fits = formatMB(budget.budgetMB + budget.automationMB);
  const heldWords: Record<Exclude<typeof heldBy, 'whole' | 'caps'>, string> = {
    apiRequests: `the largest whose writes leave ${target} a tenth of its daily API requests`,
    maxTotal: 'the largest --max-total lets through',
    within: `the largest that fits the ${budget.withinMB ?? fits} MB asked (--fit-within)`,
    storage:
      `the largest that fits ${fits} MB: ${budget.share * 100} % of the ${budget.remainingMB} ` +
      `MB ${target} says it has left of ${budget.maxMB}, ${budget.roundingMB} MB kept first for ` +
      'the rounding of what it says' +
      uncountedFitWords(budget),
  };
  const room =
    fit.automationUnread !== undefined
      ? `no room kept for what its automation creates: it could not be read (${fit.automationUnread})`
      : budget.automationMB > 0
        ? `${formatMB(budget.automationMB)} MB of it kept for what its flows still running create ` +
          'under these records'
        : 'nothing kept for its flows: none still running creates records under these' +
          (muted ? ' (--mute-automation keeps the others quiet)' : '');
  const head =
    heldBy === 'caps'
      ? `fit: the caps asked, within the ${fits} MB that fit`
      : `fit: share ${shareWords(report.share ?? 1)}, ${heldWords[heldBy]}`;
  const width = Math.max(...report.objects.map((o) => o.objectApiName.length));
  const objectLine = (object: (typeof report.objects)[number]): string => {
    const withParent = object.cutWithParent.reduce((sum, cut) => sum + cut.count, 0);
    const cut = object.cutSpread + withParent;
    const parts = [
      ...object.cutWithParent.map(
        (entry) => `${entry.count} with their ${entry.parent} (${entry.field})`,
      ),
      ...(object.cutSpread > 0 ? [`${object.cutSpread} spread over the table`] : []),
    ];
    return (
      `  ${object.objectApiName.padEnd(width)}  ${object.kept} of ${object.inSource}` +
      (cut > 0 ? `  cut ${cut}: ${parts.join(', ')}` : '')
    );
  };
  const emptied = report.emptied.map(
    (entry) =>
      `${entry.objectApiName}.${entry.field} on ${entry.count} (` +
      (entry.why === 'selfReference'
        ? 'the record of its own object it names was cut'
        : 'the record it names, written after, was cut') +
      ')',
  );
  return [
    `${head}; ${room}`,
    ...report.objects.map(objectLine),
    ...report.parents.map(
      (parent) => `  ${parent.objectApiName}: ${parent.records}, those the kept records name`,
    ),
    ...(emptied.length > 0 ? [`  left empty: ${emptied.join(', ')}`] : []),
    ...(budget.notCounted ?? []).map((entry) => `  not counted: ${notCountedWords(entry)}`),
    `  fitted plan: ${report.records} record(s), about ${formatMB(report.estimateMB)} MB` +
      (budget.automationMB > 0
        ? ` and ${formatMB(budget.automationMB)} MB for what its flows create under them`
        : '') +
      `; ${report.requestsRead} requests read to fit it`,
    `  ${storageRecountWords(target)}`,
  ];
}

/**
 * What the summary's JSON says of a fit: its report, what held it, and when
 * the plan was fitted, the ids of the records kept, as it names the ids it
 * created. Exported so it can be tested.
 */
export function autopilotFitJson(fit: AutopilotPlanFit): Record<string, unknown> {
  return {
    applied: fit.fitted !== undefined,
    ...fit.report,
    heldBy: fit.heldBy,
    ...(fit.cannotFit !== undefined ? { cannotFit: fit.cannotFit } : {}),
    ...(fit.automationUnread !== undefined ? { automationUnread: fit.automationUnread } : {}),
    ...(fit.fitted ? { keptIds: Object.fromEntries(fit.keptIds) } : {}),
  };
}

/**
 * What the plan copies of each object and what it leaves out: the selected
 * objects whole, the others by the records the selection references, and
 * each lookup left empty with why. Exported so it can be tested.
 *
 * @param orgs - The run's orgs, which the clone of a sample it names is of.
 */
export function scopeLines(
  scope: AutopilotPlanScope,
  orgs: { source: string; target: string },
): string[] {
  // A selected table larger than a run copies of one is copied from its
  // first records by Id: said before the run on a line of its own, with what
  // the source holds, and not among those copied whole, as Step 4 lists them.
  const cutNames = new Set((scope.cutShort ?? []).map((cut) => cut.objectApiName));
  const whole = scope.selected.filter((name) => !cutNames.has(name));
  const lines = [`scope: depth ${scope.maxDepth}, at most ${scope.maxObjects} object(s)`];
  // A fitted plan copies no object whole: the fit's lines say what it keeps.
  if (scope.fitted) {
    const kept = scope.fitted.objects.map(
      (object) => `${object.objectApiName} ${object.kept} of ${object.inSource}`,
    );
    lines.push(`  fitted to the target's storage, read by id: ${kept.join(', ')}`);
  } else if (whole.length > 0 || scope.selected.length === 0) {
    lines.push(`  copied whole, as selected: ${whole.join(', ') || '(none)'}`);
  }
  // The clone of a sample, a line that runs as printed, as Sync's: without
  // its orgs it ended on "Missing --source <alias>; --target <alias>".
  const sample =
    `${commandOf('clone')} --depth all --source ${orgs.source} --target ${orgs.target} ` +
    '--fit share --dry-run';
  for (const cut of scope.cutShort ?? []) {
    const of = cut.total !== undefined ? ` of ${cut.total}` : '';
    lines.push(
      `  ${cut.objectApiName}: ${cut.copied}${of} record(s) copied, the first by Id -- ` +
        '--max-records-per-object copies more, up to 1000000; a sample of the whole org that ' +
        `fits the target: ${sample}`,
    );
  }
  if (scope.parents.length > 0) {
    lines.push('  read by id, only the records the selection references:');
    for (const parent of scope.parents) {
      lines.push(`    ${parent.objectApiName.padEnd(40)}${String(parent.records).padStart(8)}`);
    }
  }
  for (const needed of scope.standardNeeded) {
    lines.push(
      `  ${needed.objectApiName} taken though standard objects are off: ` +
        `${needed.neededBy} cannot be left empty`,
    );
  }
  // The account is followed with standard objects off, as it is by default:
  // left empty, the opportunities of a plan went in without theirs.
  for (const followed of scope.followedByDefault ?? []) {
    lines.push(
      `  ${followed.objectApiName} followed by default though standard objects are off: ` +
        `${followed.referencedBy.join(', ')} reference${followed.referencedBy.length === 1 ? 's' : ''} it`,
    );
  }
  const why: Record<AutopilotPlanScope['leftEmpty'][number]['reason'], string> = {
    depth: `further than ${scope.maxDepth} lookup(s)`,
    objects: `past ${scope.maxObjects} object(s)`,
    standard: 'a standard object (--standard-objects to take it)',
  };
  if (scope.leftEmpty.length > 0) {
    lines.push(`  left empty (${scope.leftEmpty.length} lookup(s)):`);
    for (const lookup of scope.leftEmpty) {
      lines.push(
        `    ${lookup.objectApiName}.${lookup.fieldApiName} -> ${lookup.target}: ` +
          `${why[lookup.reason]}` +
          (lookup.required ? ' — required: its records will be refused' : ''),
      );
    }
  }
  // A record in a currency the target does not hold active goes in its
  // corporate currency, its amounts converted: said before the run.
  const currencies = scope.currencies;
  if (currencies) {
    lines.push(
      `  currencies the target does not hold active: ${currencies.notInTarget.join(', ')} — a ` +
        `record in one is written in ${currencies.writtenIn}, its corporate currency, its ` +
        `amounts converted at the source's rates (${currencies.objects.join(', ')})`,
    );
  }
  return lines;
}

/**
 * How the write gate sized the person accounts it counted, as Salesforce
 * counts their storage: 4 KB an account, being an account and a contact, and
 * nothing of its own for the contact the platform writes with it. Nothing
 * when the plan copies none. Exported so it can be tested.
 */
export function personAccountLines(personAccounts: ReadonlyMap<string, number>): string[] {
  const accounts = personAccounts.get('Account') ?? 0;
  const contacts = personAccounts.get('Contact') ?? 0;
  if (accounts === 0 && contacts === 0) return [];
  const parts = [
    ...(accounts > 0 ? [`${accounts} person account(s) at 4 KB each`] : []),
    ...(contacts > 0 ? [`${contacts} contact(s) of person accounts at none of their own`] : []),
  ];
  return [`  sized as Salesforce counts them: ${parts.join(', ')}`];
}

/**
 * What the plan anonymizes, on which person objects it finds no rule for a
 * name, an email or a phone, the checkboxes that say something of a person it
 * copies as they are, and the objects whose `Name` it replaces as a person's.
 * Exported so it can be tested.
 */
export function anonymizationLines(plan: ExecutionPlan): string[] {
  if (plan.complianceFramework === 'none') return [];
  const summary = plan.anonymizationSummary;
  const lines = [
    `anonymization (${plan.complianceFramework}): ${summary.totalFieldsToAnonymize} field(s) ` +
      `on ${summary.objectsWithPii.join(', ') || 'no object'}`,
  ];
  for (const object of summary.notCovered ?? []) {
    lines.push(
      `  ${object.objectApiName}: no rule for its ${object.missing.join(', ')} — ` +
        'copied as the source holds them',
    );
  }
  const checkboxes = summary.copiedCheckboxes ?? [];
  const named = (listed: typeof checkboxes): string =>
    listed.map((c) => `${c.objectApiName}.${c.fieldApiName}`).join(', ');
  const personal = checkboxes.filter((c) => c.optOut !== true);
  const chosen = checkboxes.filter((c) => c.optOut === true);
  if (personal.length > 0) {
    lines.push(
      '  checkbox(es) that say something of a person, copied as the source holds them: ' +
        `${named(personal)} (${ANONYMIZE_EVERYTHING_FLAG} unticks them)`,
    );
  }
  if (chosen.length > 0) {
    lines.push(
      '  checkbox(es) that say what a person chose (an opt-out, a refusal or a consent), copied ' +
        `as the source holds them under every framework: ${named(chosen)}`,
    );
  }
  lines.push(...peopleByTheirFieldsLine(summary.personObjects ?? []).map((line) => `  ${line}`));
  return lines;
}

/**
 * What a plan says of the texts of one line its run reads for the personal
 * data they hold: the clone's line of the fields, then whose names are read
 * before the first write, in how many requests to the source, whether it
 * copies more than it keeps the names of, and the objects whose names the user
 * may not see. Exported so it can be tested.
 */
export function oneLineTextsLines(texts: AutopilotOneLineTexts): string[] {
  const lines = shortTextsSummaryLines([...texts.shortTexts], true);
  if (texts.namesFrom.length > 0) {
    const from = texts.namesFrom.map(({ objectApiName, records }) => `${objectApiName} ${records}`);
    lines.push(
      'names it would read them for: the people and the companies it copies and the people its ' +
        `records point at, read before the first write from ${from.join(', ')} record(s), in ` +
        `${texts.tiedNotCounted ? 'about ' : ''}${texts.requests} request(s) to the source` +
        `${texts.tiedNotCounted ? '' : ' at most'} besides those of the records ` +
        `(${NAME_ALONE_STAYS}, and so does the name of someone the run does not copy and none ` +
        'of its records points at)',
    );
    if (texts.tiedNotCounted) {
      lines.push(
        '  the source did not count how many people a relation ties to these records, the ' +
          'contacts of an account or the members of a campaign: past 2,000 of them, it takes more',
      );
    }
  }
  if (texts.past) {
    lines.push(
      `  more ${pastWords(texts.past)} than the ${texts.past.most} a run keeps the names of: a ` +
        'text may still name one of the others',
    );
  }
  if (texts.unread) {
    const unread = texts.unread.map(({ objectApiName, code }) => `${objectApiName} (${code})`);
    lines.push(
      `  names it could not read: ${unread.join(', ')}: a text may still name one of them, and the ` +
        'run would end partial: give the user it reads the source as access to the first and last ' +
        'name of these objects',
    );
  }
  return lines;
}

/**
 * What a plan's reads of its source come to against the daily API requests
 * the source has left, worded as the target's line words its own; and beside
 * them, what the scan and the fit read of the source to make the plan, spent
 * before any gate. The line said the run's reads alone.
 *
 * @param readBefore - The requests the scan sent the source, the fit's, and
 *   those of a dry run's read of the record types.
 */
export function sourceReadsLine(
  api: ApiBudgetCheck,
  source: string,
  readBefore: NonNullable<ReturnType<typeof sourceReadBeforeOf>> = {},
): string {
  const line = apiRequestsLine(api, source).replace(
    /^ {2}API requests:/,
    '  API requests read from the source:',
  );
  const {
    scan = 0,
    fit = 0,
    recordTypes = 0,
    lookups = 0,
    required = 0,
    picklists = 0,
    emailRelations = 0,
    leftToThePlatform = 0,
  } = readBefore;
  const parts = [
    ...(scan > 0 ? ['the scan'] : []),
    ...(fit > 0 ? ['the fit'] : []),
    ...(recordTypes > 0 ? ['the read of the record types'] : []),
    ...(lookups > 0 ? ['the read of the lookups past a cut'] : []),
    ...(required > 0 ? ['the read of the records a required field leaves out'] : []),
    ...(picklists > 0 ? ['the read of the picklist values'] : []),
    ...(emailRelations > 0 ? ['the read of the email relations'] : []),
    ...(leftToThePlatform > 0 ? ['the count of the records the run leaves to the platform'] : []),
  ];
  if (parts.length === 0) return line;
  const who = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
  const requests = Object.values(readBefore).reduce((sum, read) => sum + read, 0);
  return (
    `${line}; beside them, ${who} read ${requests} request(s) of ` + `${source} to make the plan`
  );
}

/**
 * One line per object — written, linked, refused — then one per reason the
 * target gave, by status code and fields, one per lookup left to the target's
 * default, and one per kind of record left to the platform; then the lookups
 * the second pass filled and the statuses applied once the children were in.
 * The code is printed rather than read from the message: the message is in
 * the language of the target's running user. Under a refusal by a validation
 * rule, the rule of the plan's list that says its words, and what lifts it.
 *
 * @param rules - The plan's list of the target's validation rules; absent
 *   when they were not read.
 */
export function outcomeLines(
  result: ExecutionResult,
  rules?: AutopilotPlanValidationRules,
): string[] {
  const lines: string[] = [];
  /** What came before the updates that follow the inserts: a stop, or what the run died with. */
  const cut = result.fatalError === undefined ? 'the stop came' : 'the run died';
  const reasons = (refusals: readonly AutopilotRefusal[], objectApiName?: string): void => {
    lines.push(...autopilotRefusalLines(refusals, rules, objectApiName));
  };
  for (const [name, outcome] of Object.entries(result.objectOutcomes ?? {})) {
    // What a stop, or its own error, kept from the target, as the audit counts
    // it: an object cut short or never reached read as one written whole, its
    // line counting what it wrote and nothing it did not send.
    const notSent = outcome.notSent ?? 0;
    lines.push(
      `  ${name.padEnd(28)} written ${outcome.written}  linked ${outcome.linked}  ` +
        `refused ${outcome.failed}${notSent > 0 ? `  not sent ${notSent}` : ''}`,
    );
    reasons(outcome.refusals, name);
    // Sent again after the target could not lock a record: those it still
    // refused are among the reasons above, which say how many times they went.
    const again = outcome.sentAgainForALock;
    const line =
      again &&
      lockedRowsLine('record(s)', {
        refused: again.rows,
        sentAgain: again.rows,
        written: again.written,
        stillLocked: again.stillLocked,
        notSentAgain: 0,
      });
    if (line) lines.push(`      ${line}`);
    // Written, short of an address the target takes for none.
    if (outcome.writtenWithoutFields) {
      lines.push(`      ${fieldsLeftOutNote(outcome.writtenWithoutFields)}`);
    }
    // Its read or write threw: failed, beside what went before it.
    lines.push(...cutShortLines(outcome));
    // Written, and left unfinished by a stop: the panel and the audit said
    // them, and a Ctrl-C's summary named neither.
    if (outcome.lookupsLeftEmpty !== undefined) {
      lines.push(
        `      ${outcome.lookupsLeftEmpty} record(s) keep a lookup empty: ${cut} before ` +
          'the second pass filled it',
      );
      const fields = (outcome.lookupsLeftByField ?? []).map((l) => `${l.field}: ${l.records}`);
      if (fields.length > 0) lines.push(`        left empty: ${fields.join(', ')}`);
    }
    if (outcome.statusesNotGivenBack !== undefined) {
      lines.push(
        `      ${outcome.statusesNotGivenBack} record(s) stay drafts: ${cut} before their ` +
          'status was given back',
      );
    }
    // Not sent: the target filled each in itself — the running user as owner.
    for (const lookup of outcome.leftToDefault ?? []) {
      lines.push(`      left to the target's default: ${lookup.field} x${lookup.count}`);
    }
    // Not sent either: rows the platform writes itself, and what hangs from them.
    for (const left of outcome.leftToThePlatform ?? []) {
      lines.push(`      ${leftToThePlatformNote(left.count, left.why)}`);
    }
    // Nor the contacts of person accounts: the platform wrote each with its account.
    if (outcome.withTheirPersonAccount !== undefined && outcome.withTheirPersonAccount > 0) {
      lines.push(
        `      ${outcome.withTheirPersonAccount} contact(s) of person accounts left to the ` +
          'platform, which wrote each with its account: linked to it, not sent',
      );
    }
    // Nor the tasks of its emails: the platform writes them again as it ties each.
    if (outcome.withTheirEmail !== undefined && outcome.withTheirEmail > 0) {
      lines.push(
        `      ${outcome.withTheirEmail} task(s) of emails left to the platform, which wrote each ` +
          "with its email: linked to it, and given the source's fields",
      );
    }
    // Nor the posts it adds to a feed for a record created and for an email.
    if (outcome.withWhatTheyTellOf !== undefined && outcome.withWhatTheyTellOf > 0) {
      lines.push(
        `      ${outcome.withWhatTheyTellOf} post(s) of a feed left to the platform, which wrote ` +
          'each with the record or the email it tells of: linked to it, not sent',
      );
    }
    if (outcome.postsNotLookedUp !== undefined) {
      const { records, why } = outcome.postsNotLookedUp;
      lines.push(`      ${feedPostsUnreadWords(records, why)}`);
    }
    if (outcome.postsNotTied !== undefined) {
      lines.push(`      ${feedPostsUntiedWords(outcome.postsNotTied)}`);
    }
    // Nor the relations the platform makes of contacts with their accounts:
    // linked to, and given what they lacked.
    for (const line of directRelationsLines(outcome.directRelations)) lines.push(`      ${line}`);
    // Nor the relations of events linked without an invitation, or its answer.
    const without = linkedWithoutNote(outcome.linkedWithout);
    if (without !== undefined) lines.push(`      ${without}`);
    // Nor what came to name a record the fit cut: it stays out with that record.
    if (outcome.cutSinceFit !== undefined) {
      lines.push(
        `      ${CUT_WITH_PARENT} x${outcome.cutSinceFit}: read naming a record the fit cut, ` +
          'and left out with it: neither written nor refused',
      );
    }
    // Sent in another currency than read: the target does not hold theirs active.
    for (const entry of outcome.currenciesReplaced ?? []) {
      lines.push(`      ${describeCurrencyReplaced(entry)}`);
    }
    // Sent without a picklist value as read: the target does not take it.
    for (const change of outcome.picklistValuesChanged ?? []) {
      lines.push(`      picklist values not written as read: ${describePicklistChange(change)}`);
    }
    // Prices read in a currency the target lacks: linked to the source's own.
    for (const sentence of describeSettledPrices(outcome.pricesSettled ?? [])) {
      lines.push(`      ${sentence}`);
    }
    for (const line of listPricesLeftOutLines(outcome.listPricesLeftOut)) {
      lines.push(`      ${line}`);
    }
    for (const line of pricesAtStandardLines(outcome.pricesAtStandard)) {
      lines.push(`      ${line}`);
    }
  }
  for (const name of result.failedObjects) {
    if (result.objectOutcomes?.[name]) continue;
    lines.push(`  ${name.padEnd(28)} FAILED: ${result.nodeErrors?.[name] ?? '(no message)'}`);
  }
  // The records left without a lookup, each once: a reason counts a record
  // under each it was left for, and summed, one order left for two read as
  // two. Not "refused": a lookup at a record the run never read is left empty
  // with nothing sent, and the line said the target refused it.
  for (const [name, lookups] of Object.entries(result.lookups ?? {})) {
    lines.push(
      `  ${name.padEnd(28)} lookups filled ${lookups.filled}  left empty ${lookups.leftEmpty ?? 0}`,
    );
    reasons(lookups.refusals);
  }
  for (const [name, statuses] of Object.entries(result.statuses ?? {})) {
    lines.push(
      `  ${name.padEnd(28)} statuses applied ${statuses.applied}  refused ${statuses.leftDraft ?? 0}`,
    );
    reasons(statuses.refusals);
    // Activated all the same: the refused product alone was named.
    const short = statuses.givenShort;
    if (short?.notCounted) {
      lines.push(
        `      ${short.notCounted} record(s) given their status, whose ${short.lacking} records ` +
          'this run read a part of and the source org would not count: compare them with the source.',
      );
    }
    if (short && short.records > 0) {
      const named = short.named.map(({ id, lacks }) => `${id} lacks ${lacks}`).join(', ');
      const more = short.records - short.named.length;
      lines.push(
        `      ${short.records} record(s) given their status without all of the ${short.lacking} ` +
          `records they have in the source, which did not go in: ${named}` +
          `${more > 0 ? `, and ${more} more` : ''}. Settle why first; then, in the target, set ` +
          'each back to a draft, add what it lacks and give it its status again.',
      );
    }
  }
  lines.push(...smallerCallsLines(result.smallerCalls ?? []));
  for (const line of valuesSetSinceLines(result.valuesSetSince)) lines.push(`  ${line}`);
  // The record types the target gave the records created without one, read
  // back once the last write was through, as a clone says them.
  lines.push(...recordTypeGivenOfObjectsLines(Object.values(result.objectOutcomes ?? {}), false));
  return lines;
}

/**
 * What a limit of the target's automation cost the run, per object and kind of
 * write, under a line naming it, as a Frozen load says it: nothing when no
 * limit refused a call. The line holds when nothing went smaller, the day's
 * requests spent or the records refused on their own too.
 */
function smallerCallsLines(entries: readonly FrozenSmallerCalls[]): string[] {
  if (entries.length === 0) return [];
  return [
    "  large calls refused for a Salesforce limit of the target's automation, tried again in " +
      "smaller calls within what the day's API requests allow:",
    ...entries.map(
      ({ objectApiName, write, notes }) => `    ${objectApiName}, ${write}s: ${notes.join(' ')}`,
    ),
  ];
}

// `tsx` runs this file directly; the check keeps it silent under test.
if (process.argv[1]?.includes('sandforge-autopilot')) {
  holdOutputWhole();
  main()
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((err: unknown) => {
      process.stderr.write(`${saidThrown(err)}\n`);
      process.exit(1);
    });
}

export type { Connection };

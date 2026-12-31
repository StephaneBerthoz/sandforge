#!/usr/bin/env tsx
/**
 * sandforge-frozen — headless Frozen Dataset runner: select, extract, load,
 * verify and remove, through the panel's own handler.
 *
 * The sixth of these. The five before it found twenty-five defects between
 * them, every one against a real org and none against any gate.
 *
 * It drives `FrozenDatasetHandler` rather than a copy of its wiring, and
 * stands up only what the extension host hands it: orgs known to the `sf`
 * CLI, typed from the org itself the way the panel types them; a config store
 * kept in a JSON file; the production guard; and a broker that prints what
 * the panel would have received.
 *
 * Each step is one message the panel sends:
 *   select   pick one root record per combination of the coverage matrix
 *   extract  read those roots' graphs, pseudonymize, check, freeze
 *   load     replay the frozen dataset into a sandbox or a Developer Edition —
 *            writes; with --dry-run, what it would do, read from the target,
 *            and nothing written
 *   verify   check the last load against the dataset, read-only
 *   remove   delete from the sandbox the records the last load created — what an
 *            earlier removal left of them, or, once they all went, those of the
 *            load before it — deletes, what the target runs as they go named
 *            first and accepted or muted; with --preview, what it would delete,
 *            read from the target, and nothing deleted
 *   status   what the store knows so far
 *   rules    the pseudonymization rules file by object; with --draft, draft it
 *            from the source's classification and the fields' types; with
 *            --approve, approve the keeps a draft proposed — no record read
 *
 * The configuration is the panel's own (`FrozenProjectConfig`, as JSON) and
 * goes in through the handler's schema. The pseudonymization salt comes from
 * `SANDFORGE_FROZEN_SALT`, or from the file `--salt-file` names, and is never
 * made up here: the editor keeps its own in VS Code's secret storage, and a
 * teammate copies it from there (`FrozenSalt`).
 *
 * Usage:
 *   pnpm exec tsx packages/extension/cli/sandforge-frozen.ts select  --config frozen.json --source SRC
 *   pnpm exec tsx packages/extension/cli/sandforge-frozen.ts extract --config frozen.json --source SRC
 *   pnpm exec tsx packages/extension/cli/sandforge-frozen.ts load    --config frozen.json --target TGT
 *   pnpm exec tsx packages/extension/cli/sandforge-frozen.ts load    --config frozen.json --target TGT --dry-run
 *   pnpm exec tsx packages/extension/cli/sandforge-frozen.ts remove  --config frozen.json --target TGT
 *   pnpm exec tsx packages/extension/cli/sandforge-frozen.ts remove  --config frozen.json --target TGT --preview
 *
 * Run from the repository root of a checkout, after pnpm install and
 * pnpm build:shared.
 */

import { leftOutEncrypted, REFUSED_IT } from './clone/fieldsLeftEmpty.js';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import type { Connection } from 'jsforce';
import type {
  ForgeAutomationWrite,
  ForgeFieldRefusal,
  ForgeLookupsOwed,
  ForgeRemovalSteps,
  ForgeSweepListing,
  ForgeRunObjectRecords,
  ForgeTargetAutomation,
  FrozenArchivedActivities,
  FrozenContactPointsKept,
  FrozenDiscoveryOrigin,
  FrozenLoadApiRequests,
  FrozenLoadAutomationInfo,
  FrozenLoadEmailsInfo,
  FrozenLoadPlanInfo,
  FrozenLoadReportInfo,
  FrozenLoadStorageInfo,
  FrozenObjectVerdict,
  FrozenOthersUnderKept,
  FrozenPostLoadCheck,
  FrozenRemovalPreview,
  FrozenLoadPlanObject,
  FrozenPeopleNotRead,
  FrozenRowsOfDrafts,
  FrozenPerObjectLoadResult,
  FrozenPicklistAdjustment,
  FrozenPicklistValuesRewritten,
  FrozenReloadSweep,
  FrozenReloadSweepListing,
  FrozenRemovalResult,
  ForgeRedatedByAutomation,
  ForgeUndoObjectResult,
  FrozenGraphCoverage,
  FrozenReplayInfo,
  FrozenRulesApproveResult,
  FrozenRulesDraftResult,
  FrozenStatusInfo,
  FrozenValuesNotKept,
  FrozenReplayRequest,
  FrozenSelectProgress,
  FrozenSelectionStop,
  FrozenSentAgainForALock,
  FrozenSmallerCalls,
  FrozenWrittenBeforeStop,
  FrozenVerifyVerdict,
  OrgType,
  ReadAs,
  RecordTypeGiven,
  RunCheckpointEstimate,
  RunCheckpointInfo,
  RunCheckpointRequest,
  RunCheckpointTaken,
  SentAgainForALock,
} from '@sandforge/shared';
import {
  DEFAULT_ROBUSTNESS_CONFIG,
  checksNotMade,
  orgDisplayName,
  orgTypeOf,
  picklistValuesRewritten,
  refusalAdviceLines,
  removalStepsBypassesOf,
  removalStepsWithSweep,
  removalStepsWrites,
  stillRunningOf,
  sweepTakenObjects,
} from '@sandforge/shared';
import { apiRequestsLine } from './clone/apiRequests.js';
import { elapsedSince } from './elapsedSince.js';
import {
  clearedWithoutARuleLines,
  contactPointsKeptLines,
  contactPointsUnreadLines,
  textsCutInADatasetLines,
  valuesNotKeptLines,
} from './frozenKeptValues.js';
import { limitMet } from './graphCutShort.js';
import { hiddenFromTheSourceLines, peopleNotReadByAnExtractionLines } from './hiddenNamesWords.js';
import { defaultsGivenLines, type DefaultGiven } from './defaultsGiven.js';
import { CHOOSE_VALUE, picklistsRewrittenLines } from './picklistsRewritten.js';
import { loadOrg, makeConn, type SfOrg } from './sfSession.js';
import { OrgUntypedError, readOrgRecord } from './targetKind.js';
import {
  SWEEP_CLASS_FLAGS,
  automationHeldLines,
  journalDirOf,
  otherRunsOf,
  platformCopiesWords,
  sweepClassArgsOf,
  sweepLines,
  sweepListingLines,
  sweepOptionWords,
  targetAutomationReader,
  tookAlongLines,
  type SweepClassArgs,
} from './sandforge-clone.js';
import { changedRuleLines, keptLines } from './removal/keptWords.js';
import { filesLeftLine, removalCounts, uncheckedLines } from './removal/removalCounts.js';
import {
  heldByAutomationNotes,
  PREVIEW_UNREAD,
  previewObjectLines,
} from './removal/previewWords.js';
import { givenBackHere } from './removal/givenBackHere.js';
import { reasonLines } from './removal/reasonLines.js';
import { namedIn } from './removal/redatedByAutomation.js';
import { lostSessionFirst } from './lostSession.js';
import { loadPastItsBound } from './loadBoundWords.js';
import {
  relayTakes,
  relayedBy,
  relayedByAnEnvironment,
  withEnvironmentWaysOut,
  relayHoldsToItsPlan,
} from './relayWords.js';
import { sayDryRunVerdict, type DryRunVerdict } from './dryRunVerdict.js';
import { frozenLoadVerdict } from './moduleVerdicts.js';
import {
  UNREAD_CALL_READABLE,
  acceptLoadCalls,
  anyCallOpen,
  anyCallRunning,
  callsAheadLines,
  callsLeftAheadLine,
  callsLeftOpenLine,
  earlierLoadOpenOf,
  earlierLoadWayOut,
  loadCallJson,
  loadCallLines,
  loadCallsOf,
  partialForItsCallsAlone,
  removalLineOf,
  sasStoreOf,
  markCall,
  settleLoadCall,
  type LoadCalls,
} from './frozenInFlight.js';
import {
  frozenPreviewEnd,
  frozenSweepListEnd,
  listedSweeps,
  previewLeavesCalls,
  type PreviewEnd,
} from './frozenPreviewEnd.js';
import { acceptLoadJobs, loadJobLines, type LoadJobWords } from './frozenJobs.js';
import { LOADED_AT, leavesACallAlone, loadedAtArgOf, loadPicked } from './frozenLoadAsked.js';
import { ACCEPT_UNREAD_JOB, jobsJson } from './jobLines.js';
import { orgClockNow } from './unreadJobs.js';
import { valuesSetSinceLines } from './valuesSetSince.js';
import { jsforceBulk } from '../src/core/engine/jsforceBulk.js';
import { mostOfCalls } from '../src/modules/forge/handWorkOfCalls.js';
import { JOB_UNDERWAY } from '../src/modules/forge/jobsUnderway.js';
import { loadDirectRelationsLines } from '../src/modules/frozendataset/loadDirectRelations.js';
import { readLoadJobs, type LoadJobRead } from '../src/modules/frozendataset/loadJobs.js';
import {
  ACCEPT_UNREAD_CALL,
  inFlightCallJson,
  orgClock,
  type InFlightCall,
} from './inFlightCall.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import type { OtherModuleRuns } from '../src/bridge/handlers/removalSweep.js';
import { PRODUCTION_GUARD_MISSING } from '../src/bridge/handlers/HandlerTypes.js';
import { recordTypeGivenOfObjectsLines } from './sandforge-sync.js';
import {
  muteLines,
  muteOrgOf,
  planMute,
  prepareMute,
  type RunMute,
} from '../src/modules/forge/AutomationMuteLease.js';
import type { ForgeFirstOf, MutedAutomation, MutePlan } from '@sandforge/shared';
import { theFirstValue } from '../src/core/common/refusedFields.js';
import { beforeRunFailedWords } from '../src/modules/checkpoint/beforeRunCheckpoint.js';
import {
  API_BUDGET_EXCEEDED,
  CHECKPOINT_REFUSED,
  CHECKPOINT_STOPPED_WORDS,
  bypassesToAssign,
  formatMB,
  removalStepsAutomationLines,
  removalStepsAutomationRefusal,
  storageCountedWords,
  takeCheckpointFirst,
  type RemovalStepsSubject,
} from '../src/modules/forge/ForgeRunGate.js';
import {
  CHECKPOINT_FIRST,
  CHECKPOINT_FIRST_FLAGS,
  checkpointEstimateLines,
  checkpointFirstArgs,
  checkpointFirstHelp,
  checkpointRefusedWords,
  checkpointSettledLines,
  checkpointStopWords,
  checkpointTakenLines,
  commandCheckpoints,
  type CommandCheckpointAsk,
  type CommandCheckpoints,
} from './beforeRunCheckpoint.js';
import type { RunningAtTheGate } from './rewindAsks.js';
import { fileConfigStore } from './fileConfigStore.js';
import {
  FrozenDatasetHandler,
  type FrozenRemovalQuestion,
  type FrozenReplayStores,
} from '../src/bridge/handlers/FrozenDatasetHandler.js';
import type { ReplayFolder } from '../src/modules/checkpoint/replay/replayStore.js';
import { loadCreatedRecords } from '../src/modules/frozendataset/loadRecords.js';
import { loadsShown } from '../src/modules/frozendataset/loadsOfStatus.js';
import { FROZEN_EARLIER_LOAD_OPEN } from '../src/modules/frozendataset/earlierLoadOpen.js';
import { BackgroundOperationRegistry } from '../src/core/engine/BackgroundOperationRegistry.js';
import { lockedRowsLine } from '../src/core/engine/lockedRows.js';
import { readAsLine } from '../src/core/metadata/readAs.js';
import { commandLineGuard } from './commandLineGuard.js';
import { refuseUnreadArguments, type CommandFlags } from './commandLine.js';
import { acceptedArgsOf } from './unreadCalls.js';
import { confirm, endQuestionLine, typed } from './prompt.js';
import {
  previewNextLine,
  refusedLine,
  wouldBeRefusedJson,
  wouldBeRefusedLine,
  type RunRefusal,
} from './runRefused.js';
import {
  datasetInRepositoryRefusal,
  loadProductionRefusal,
  loadStagingRefusal,
  newSasInRepositoryRefusal,
  sasInRepositoryRefusal,
} from './frozenRefusals.js';
import { ACCEPT_STAGING, REMOVAL_STAGING_HELP, type StagingArgs } from './stagingGate.js';
import { orgMarkedStaging } from '../src/modules/checkpoint/stagingMarks.js';
import { stagingRefusal, stagingWords } from '../src/modules/checkpoint/stagingQuestion.js';
import {
  onStopSignal,
  sayInterrupted,
  stopCutNothingLine,
  stopExitCode,
  type StopSignal,
} from './stopSignals.js';
import {
  DONE_EXIT,
  dryRunExit,
  endWith,
  FAILED_EXIT,
  PARTIAL_EXIT,
  UNSTABLE_EXIT,
  worstExit,
} from './exitCodes.js';
import { PIIDetector } from '../src/core/precheck/PIIDetector.js';
import { emailRelationUntied } from '../src/core/common/emailRelations.js';
import {
  TASK,
  leftToThePlatformNote,
  linkedWithoutNote,
  writtenWithWords,
} from '../src/core/common/platformRecords.js';
import { listPricesLeftOutLines } from '../src/core/common/orderLineListPrices.js';
import { pricesAtStandardLines } from '../src/core/common/standardPriceAmounts.js';
import { commandLineSaltKeeper } from '../src/modules/frozendataset/FrozenSalt.js';
import { frozenDatasetDigest } from '../src/modules/frozendataset/datasetDigest.js';
import {
  loadPlanRecords,
  loadRecordsRefusal,
} from '../src/modules/frozendataset/FrozenDatasetLoader.js';
import {
  referenceIdMappingFileName,
  type SasReferenceIdMappingStore,
  type StoppedCall,
} from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import {
  indexLoad,
  indexedLoadsOf,
  LOADS_OF_A_SAS,
  lastWriteOfLoad,
  otherSasRunsOf,
  sasMarkOf,
  LOADS_INDEX_FILE,
} from '../src/modules/frozendataset/otherSasLoads.js';
import { filesNotRead } from '../src/modules/forge/runsNotRead.js';
import { archivedActivityLines } from '../src/modules/frozendataset/archivedActivityReads.js';
import { othersUnderKeptLines } from '../src/modules/frozendataset/othersUnderKept.js';
import { loadEmailsLines } from '../src/modules/frozendataset/loadEmails.js';
import { loadAutomationLines } from '../src/modules/frozendataset/loadAutomation.js';
import { alreadyGoneNote } from '../src/modules/frozendataset/purgedRecords.js';
import { makeSasFolderSync } from '../src/modules/frozendataset/sasFolder.js';
import { sasFilesOf } from '../src/modules/frozendataset/sasOrgKey.js';
import { holdOutputWhole } from './wholeOutput.js';
import { commandOf } from './invocation.js';
import {
  approveLine,
  rulesApproveLines,
  rulesDraftLines,
  rulesReviewLines,
} from './frozenRules.js';
import { saidLine, saidList, saidThrown } from './saidLine.js';

const HELP = `sandforge frozen — build and replay a Frozen Dataset, without the editor.

Examples (DEV stands for the sf alias of your org):
  pnpm exec tsx packages/extension/cli/sandforge-frozen.ts load --config frozen.json --target DEV --dry-run
  pnpm exec tsx packages/extension/cli/sandforge-frozen.ts load --config frozen.json --target DEV
  pnpm exec tsx packages/extension/cli/sandforge-frozen.ts remove --config frozen.json --target DEV

Usage:
  pnpm exec tsx packages/extension/cli/sandforge-frozen.ts <step> --config <file> [options]

Steps:
  select     pick one root per combination of the coverage matrix   (needs --source)
  extract    read, pseudonymize, check and freeze those roots        (needs --source)
  load       replay the frozen dataset into a sandbox or a Developer Edition, never
             into a sandbox marked Staging — WRITES                   (needs --target);
             what the target runs as it inserts and updates is named first, and takes
             --accept-automation or --mute-automation
  verify     check the last load against the dataset                 (needs --target)
  remove     delete the records a load created, the last first — DELETES (needs --target);
             what the target runs as they go is named first, and takes --accept-automation
             or --mute-automation; a sandbox marked Staging takes --accept-staging; with
             --preview, say what it would delete, and delete nothing
  status     what the store knows so far
  rules      the pseudonymization rules file the extraction reads: each object, each
             rule, and the keeps a draft proposed that wait for approval, cleared
             until then; with --draft, draft a rule for each field of the objects
             the selection reaches (needs --source); with --approve, approve keeping
             what a draft proposed (needs --source)

Required:
  --config <file>        the project configuration, as the Frozen panel's Export
                         configuration… writes it (JSON)

Options:
  --source <alias>       sf CLI alias of the org the dataset is read from
  --target <alias>       sf CLI alias of the sandbox, or Developer Edition org, it is
                         loaded into
  --author <name>        who froze the dataset, for the manifest   (default: sandforge);
                         with rules --approve, who approves (default: the name you
                         signed in to this machine with)
  --salt-file <file>     the file holding the pseudonymization salt, when
                         SANDFORGE_FROZEN_SALT is not set
  --store <file>         where the run keeps its state   (default: <sasDir>/cli-store.json)
  --sas-dir <folder>     the sas: the folder that keeps the loads, the selection and the
                         rules file by default, over the configuration's sasDir
                         (default: ~/.sandforge-sas). The Frozen panel's line gives it
                         when the panel's is another: its exported file holds none
  --dataset <folder>     the dataset: where extract writes it and where load and verify
                         read it, over the configuration's datasetDir (default:
                         <sas>/dataset)
  --pilot                load one root folder only
  --reload               replace the loads before: delete what earlier loads created,
                         then load again. Refused before anything is written when a
                         removal of those loads would leave records in the org —
                         records changed since, kept for records that stay under them
                         (a contact made by hand since under one of their accounts,
                         which the org would delete along), of an object the user may
                         not delete, out of the user's sight or unread: delete the
                         load's records with remove, which leaves these, then load
                         without --reload, beside them (remove --include-changed
                         deletes them too, whoever changed or made them). Refused
                         as well when one of them was recorded before loads kept what they
                         created, which no removal deletes: refresh the sandbox, or find
                         what your user created that day with
                         ${commandOf('cleanup')}, its dry run
                         first, then delete it. Refused
                         the same way when the purge would have the org delete along a
                         record the reload finds again by its keys — a quote under the
                         opportunity an earlier load wrote: give that parent identity
                         keys too, or delete the load's records first. What the target's
                         automation likely made for a load holds nothing with --sweep,
                         which deletes it first. What the target runs as the purge
                         deletes is read and named first, and nothing is written
                         while something fires unless --accept-automation or
                         --mute-automation answers it. The purge deletes what
                         those loads created, not what the target's automation made
                         for them: --sweep deletes that too, but of an object
                         undeletableObjects deactivates, whose records it leaves and
                         counts. With --pilot, a reload deletes nothing, and is not
                         asked
  --gone-first <file>    with load --reload --dry-run: the records deleted before
                         the reload runs, a JSON array of their ids — hanging from the
                         loads' records, they hold nothing. sandforge env gives it what
                         its apply deletes first; a reload that runs reads what is
                         still there
  --max-total <n>       with load: the most records it may insert — the count its dry
                         run gave, 0 for a reload that only links. A load, or a
                         reload, that would insert more is refused before anything is
                         written, the purge included; a dry run says it would be, exit 1
  --dry-run              with load: say what the load would do — per object, what it
                         would insert, link, drop, rewrite and delete — and write nothing
  --write-encrypted      with load: write the fields the target encrypts as the dataset
                         holds them, though its manifest does not say its extraction
                         left out what it read masked — they may hold masks such as
                         ****1234 (left out otherwise, each named)
  --mute-automation      with load or remove: mute the target's automation for that
                         step through its own bypass — assign the user it writes as,
                         for the step alone, the permission sets holding the custom
                         permissions its flows, processes and workflow rules test to
                         stay quiet, those of what --sweep deletes included, and take
                         them back as it ends; what no bypass keeps quiet still runs,
                         and is named, and a load or a removal then needs
                         --accept-automation.
                         Refused on a production org and for a user who cannot assign
                         permission sets, exit 1; with --dry-run or --preview, says
                         what would be muted and assigns nothing
  --accept-automation    with load: write although the target runs flows, Apex
                         triggers, processes or workflow rules as the load inserts
                         its records and updates them — what --mute-automation
                         keeps quiet and a bypass the user holds aside — or could
                         not say what it runs; with remove, or load --reload:
                         delete although it runs them as it deletes, those
                         --sweep deletes included — before or after a delete, or
                         as an activated order is set back to Draft for its
                         delete. Each is named before anything is written or
                         deleted; without the flag the load or the reload writes
                         nothing (AUTOMATION_NOT_ACCEPTED), the removal deletes
                         nothing, exit 1; --dry-run says so
${REMOVAL_STAGING_HELP.replace('delete although', 'with remove: delete although')}  --accept-emails        with load: write although the target delivers every email
                         what still runs sends as the records go in, a reload's
                         purge and sweep included (Setup > Deliverability: All
                         email), or would not say whether it does: without it
                         such a load is refused, exit 1 (EMAILS_NOT_ACCEPTED),
                         nothing written. Read only when something that still
                         runs sends one, with one line of anonymous Apex that
                         sends nothing; on System email only or No access it is
                         not needed. The emails are counted too, on the records
                         of the dataset, at most, against what the target has
                         left today: past it, the load is refused whatever the
                         flag, exit 1 (FROZEN_EMAILS_EXCEEDED). --mute-automation
                         keeps quiet what tests the org's bypass; what an Apex
                         trigger sends is read nowhere. --dry-run says it all,
                         and what a load would be refused for
${checkpointFirstHelp({
  run: 'the load',
  simulation: '--dry-run',
  step: 'with load: ',
  note: [
    'Taken by this command once the load may write, before',
    "the load's lease; deleted when the load is refused before",
    'it writes or reports it wrote nothing, and kept when it',
    'stops or fails part way: what it wrote then is not told',
    'here.',
  ],
})}
  --include-changed      delete also the records changed since the load, or by
                         someone else while it was still writing or while the
                         removal goes, and what was added to them since (kept
                         otherwise); with load
                         --reload --sweep, the sweep of each load replaced deletes
                         too what it finds changed since that load, which it
                         keeps and names otherwise, the load kept recorded for
                         a later sweep, and the reload no partial for them.
                         Deleted without it, read as the target's automation:
                         what a user changed as the load wrote, or within 10 s
                         of being created once it had ended, who changed nearly
                         all it wrote, or nearly all of one object as it wrote
                         it. --preview names that user; to keep one of those
                         records, change any field of it before the removal.
  --sweep                with remove: before the load's records, delete too what
                         the target's automation made for the load, that the
                         load's mapping does not hold: what the load's user
                         created under the load's records, what they point at,
                         or what hangs from those, three links at most, at most
                         a minute after the record it is tied to — in the
                         objects the load wrote and their children, tasks,
                         events, feed, email messages, notes, case comments, and
                         the objects the target's flows create; the window is
                         the load's writes, from a second before the first to a
                         minute after the last. What a record of the load points
                         at by a lookup the org refuses the delete for is deleted
                         once that record is. Listed and kept: what is tied to
                         the load but came later, up to 15 minutes, or as the
                         org's Automated Process user; and what the load's user
                         created in the window tied to nothing of it. Such
                         records then keep none of the load's records as records
                         that stay. A sweep refused, or that did not delete all it
                         was asked to, exits 3, and ends partial a removal that deleted
                         every record of the load; one that left records of its own
                         keeps its own status. Once the load's records are deleted,
                         the sweep runs alone, the way to delete what such a sweep
                         left (off otherwise: a removal that deleted the load's records
                         then reads what a sweep would delete now, read only, and
                         names what stays and the option that deletes it, "notSwept"
                         with --json). It sweeps too, each in its own window, every
                         other load recorded whose records are deleted — a load a
                         reload replaced, kept for what its sweep left —, and forgets
                         it once that sweep deleted all it found. With load --reload: the
                         sweep of each load the reload replaces, as its removal
                         sweeps it, around the purge; what the target runs as it
                         deletes is named once it has read what it deletes, before the
                         first delete, and answered as the purge's; with --dry-run,
                         it lists what it would delete. One refused, or that did not
                         delete all it was asked to, exits 3
  --sweep-late           with --sweep: delete too what it lists as made late;
                         with --sweep-list, say what it would delete; refused
                         when a run whose records nothing names (Autopilot, a
                         restore, a rewind, a replay, a load from another sas,
                         any run of the extension) wrote by then
  --sweep-untied         with --sweep: delete too what it lists as tied to nothing
                         of the load; with --sweep-list, say what it would delete;
                         refused when another run wrote to the target in the
                         window — a load the same sweep covers is none, a load
                         this command ran from another sas into the org is one —,
                         or when that user created records in the window on
                         objects people fill by hand (hand work, likely)
  --sweep-list           with remove: list what --sweep would delete, per object
                         with a few names and how many it ties to the load, and
                         for each other load it sweeps with it, and delete nothing;
                         exit 3, as --sweep would, when refused or leaving any.
                         It, or --sweep, settles the call a load was killed during
                         once it looked through the call's window on its object
                         and nothing of it is left there: no step names it again,
                         and loads of the sas are no longer refused for it. So for a
                         call that broke once it was out, its answer never back,
                         while the load went on. Never within ten minutes of the
                         call, which the org may still be running: its line, and
                         "retryAt" under --json, say when to ask again, exit 3
  --loaded-at <date>     with remove: the load it is of, by the date its lines
                         name it by; without it, the one a removal is of next. For
                         a load killed during its very first call, or whose records
                         all went, beside one whose records are still in the target:
                         --sweep-list and --sweep then look for what its call wrote,
                         and the other load's records stay. Any other load is
                         refused (LOAD_CHANGED, exit 1): the newest goes first
  --accept-unread-call <Object>@<date>
                         with remove: settle at your word, deleting nothing, the
                         call a load of the sas was killed during, or one that broke
                         once it was out, named as its line names it, when nothing
                         dates the call's window, or when that window holds what the
                         call or a person made, which --sweep-list names: look first,
                         what stays is in no file. Refused (UNREAD_CALL_READABLE, exit 1)
                         for what a sweep deletes, or to a user without View All
                         Data; and within
                         ten minutes of the call (CALL_UNDERWAY, exit 1, "retryAt" the
                         time to give it again). The step ends there. Repeated for
                         each call
  --accept-unread-job <id>
                         with remove: settle at your word, deleting nothing, a Bulk
                         API job of a load of the sas the org can no longer be asked
                         about. Each job no answer came for is read back by its id
                         as a load into the target begins and as remove runs, not
                         with --preview: what it created is named with its load, and
                         deleted with it. Refused (UNREAD_JOB_NOT_ENDED, exit 1) before
                         the time the job is priced to end. The step ends there.
                         Repeated for each job
  --preview              with remove: say what the removal would do, per object — the
                         records it would delete, those it would keep as changed since
                         the load and who changed them, those gone already, those it
                         cannot see, and those it would leave because the user may not
                         delete them — what the target runs as it deletes, and what it
                         would be refused for, that automation without
                         --accept-automation included. It deletes nothing, writes
                         nothing to the sas and asks nothing; it exits 1 as soon as
                         the removal would be refused, 3 when it would leave
                         records, a call no answer came for or one the org may
                         still be running, its last line saying how many and why,
                         0 when none would stay. With --sweep, it says what that
                         sweep would leave of the call. It reads what hangs from
                         the records too, as the
                         removal does, and counts apart those it would keep for
                         records that stay; not what the target's automation does
                         then. With --sweep, it lists what the sweep would
                         delete, which holds none of them, and reads what fires on
                         it with the load's own. Not with --sweep-list
  --yes                  do not ask before a load writes or a removal deletes: a
                         removal asks last, once what it deletes and what the
                         target runs as it deletes are said. Without it, a step
                         with no terminal to answer the question — a CI step —
                         stops there, exit 2, and writes nothing
  --json                 emit what the panel would receive, every other line on
                         stderr; a step that ends before its request, refused or
                         with nothing to do, says "ended": true. Beside it, "step";
                         "dataset" — its folder, its digest (sha256 of the files a load
                         reads, the manifest less the verdict a verification writes
                         into it) and its version — for extract, load and verify;
                         "mapping", the file in the sas naming the records the loads
                         into the target created, for load, verify and remove; per
                         object, what the step counted ("objects"); how a load or a
                         removal ended ("status"); verify's verdict, and a load's, per
                         object ("verdict"); what a dry run or a
                         removal's preview would be refused for ("refusals"), with the
                         code of each ("refusalCodes"), as its line names it: a load
                         would be refused (CODE): ..., a removal would be refused
                         (CODE): ... — a load's dry run gives them under
                         "wouldBeRefused" and "wouldBeRefusedCodes" too, as a seed's
                         does —; and what refused a load before it wrote — a
                         production target, its count past --max-total, what its
                         configuration leaves undeclared, what a removal of the
                         loads it replaces would leave, what runs as it writes,
                         its purge, its checkpoint, its emails or its mute — or a
                         removal
                         before its first delete — what fires as it deletes, its mute
                         or Production Guard — ("refused": {"code", "message"}), as
                         its line names it: refused (CODE): ...; and, of a removal,
                         its preview and --sweep-list, the call a load was killed
                         during, whose records no file of the sas names
                         ("inFlightCall": {"objectApiName", "rows", "at"}), as its
                         line names it: the run stopped during a call of N <Object>
                         row(s) — with "settled": true and "by" once the step settled
                         it, and "broke": true of a call that broke once it was out,
                         the load going on —; the load's other calls no answer came
                         for ("otherCalls"); the calls of loads killed before they
                         named a record, which no removal reads ("unrecordedCalls");
                         the calls of the other loads of the sas the step does
                         not read, each with its load ("otherLoadCalls"); and the
                         loads' Bulk API jobs by their ids, those no answer came for
                         ("jobsUnanswered"), of these the ids of those the org
                         could not be asked about, which --accept-unread-job
                         settles ("unreadJobs"), and those the step settled
                         ("jobsSettled"). A load says them too of the calls it left
  --draft                with rules: draft the rules file from the source org — a rule
                         for each field a load writes of the objects the selection's
                         graph reaches, from how the org classifies it (Compliance
                         Categorization, Data Sensitivity Level), the personal data
                         detector and its type: a personal field masked by what it
                         holds, free text redacted, an amount, a number, a date, a
                         checkbox or a picklist proposed for keeping — cleared until
                         approved. Every rule the file holds is kept as declared, and a
                         keep of it the org now takes for personal is named. Nothing of
                         what the records hold is read
  --approve              with rules: approve keeping every field a draft proposed
                         keeping that the source, read again, still takes for nothing
                         personal — written "approved": true with who (--author) and
                         when; never one the org classifies or the detector names, nor
                         one of an object whose classification the org would not read,
                         each named. Review the proposals first, with rules alone
  --help                 this text

The salt that makes pseudonyms repeatable is read from SANDFORGE_FROZEN_SALT,
or else from --salt-file, and never made up here: an extraction without one is
refused. The editor keeps its own in VS Code's secret storage; copy it from there
with "SandForge: Copy Frozen Dataset Salt" to extract the same pseudonyms.

The graph a selection or an extraction discovers is kept in the sas
(discovery.json) and reused by the next one while the source's schema has not
changed and a day has not gone by: each says "graph reused from <step>" or
"rediscovered: <why>".

Ctrl-C stops a step after the call under way, a load recorded in the sas with
what it wrote, which remove deletes; a SIGTERM — a CI job cancelled or timed
out — or a SIGHUP stops it the same way. Ctrl-C again ends it at once. Stopped
at its question, a load or a removal ends there, nothing written or deleted;
stopped while it reads, before it is sent, a load goes no further, nothing
written; stopped once it is over, a load is recorded among the loads into the
target, its checkpoint settled, before the command ends.

Exit codes: 0 the step finished — a removal with nothing to delete included, and a
dry run whose load would go, a preview whose removal would leave nothing —, and verify's verdict is PASSED; 1 it failed or could not start — a sas, or a dataset, inside the repository
included, and for select, extract and load a sas inside any other (SAS_PATH_REFUSED),
nothing made there —, verify's verdict is FAILED, a dry run says
the load would be refused, or a preview the removal, a load was refused before it wrote for its production
target (PRODUCTION_TARGET), for a sandbox marked Staging in the extension on this
machine, which no flag lifts (STAGING_ORG), for more records than --max-total (MAX_RECORDS), for a
required field or a record type its configuration does not cover (LOAD_CONFIG), for
a dataset whose files hold fewer records than its manifest counts
(DATASET_INCOMPLETE: extract it again, or put its files back), for what the target
runs as it writes (AUTOMATION_NOT_ACCEPTED without --accept-automation), for its
emails (EMAILS_NOT_ACCEPTED without --accept-emails, FROZEN_EMAILS_EXCEEDED) or for
the data storage its records take past what the target has left
(FROZEN_STORAGE_EXCEEDED: --pilot, or a smaller dataset), or while an
earlier load of the sas into the target holds a call no answer came for that nothing
settled (FROZEN_EARLIER_LOAD_OPEN: remove --sweep-list, then --sweep; a Bulk API job
is read back by its id first, and refuses the load only while it runs on), or a removal
stopped before its first delete at what the target runs, without
--accept-automation, or in a sandbox marked Staging, with --yes and without
--accept-staging (STAGING_UNCONFIRMED); 2 a bad command line, or a question with
no terminal to answer it (give --yes); 3 verify's verdict is PARTIAL, a load
completed with errors, the verification it runs after it was FAILED or PARTIAL, or
the sweep of a reload did not delete all it was asked to, or a removal left records
of the load, its sweep did not delete all it was asked to, or it leaves open a call or
a Bulk API job no answer came for, which it names with what settles it — of the load,
or, with no load left to delete, of any load of the sas into the target —, or the org may
still be running a call of one of them, ten minutes at most, or its --preview, or
--sweep-list, says it would end so; 4 verify's
verdict is UNSTABLE: no two readings agreed; 130 Ctrl-C stopped the step, 143 a
SIGTERM, 129 a SIGHUP; one that comes once the step is through cuts nothing, and
it ends with the code of its work. A load is judged by its own report, which ends partial on a verification
FAILED or PARTIAL; one UNSTABLE is said, and the verify step gives it a code.
`;

const STEPS = ['select', 'extract', 'load', 'verify', 'remove', 'status', 'rules'] as const;
type Step = (typeof STEPS)[number];

/** What a step is run with, as its command line, or a replay's, settles it. */
export type FrozenCliArgs = CliArgs;

/** Everything the command line settled. */
interface CliArgs extends StagingArgs {
  step: Step;
  /** The project's configuration; none for a checkpoint replayed, which reads none. */
  configPath?: string;
  source?: string;
  target?: string;
  author?: string;
  storePath?: string;
  /** The file holding the salt, read when SANDFORGE_FROZEN_SALT is not set. */
  saltFile?: string;
  /** The sas (`--sas-dir`), from the root of the disk, over the configuration's. Absent unless given. */
  sasDir?: string;
  /** The dataset (`--dataset`), from the root of the disk, over the configuration's. Absent unless given. */
  datasetDir?: string;
  pilot: boolean;
  reload: boolean;
  /** With load: what the load would do, and nothing written. */
  dryRun: boolean;
  /** With load: write the fields the target encrypts though the dataset may hold their masks. */
  writeEncrypted: boolean;
  /** With load or remove: mute the target's automation for the step, through its own bypass. */
  muteAutomation: boolean;
  /** With remove: delete although the target runs automation as the records go. */
  acceptAutomation: boolean;
  /**
   * With load: take a checkpoint of what the load writes before its first
   * write (`--checkpoint-first`). undefined = none.
   */
  checkpointFirst?: RunCheckpointRequest;
  includeChanged: boolean;
  /**
   * With load: write although the target delivers every email what still
   * runs sends as the records go in, or would not say whether it does.
   */
  acceptEmails: boolean;
  /** With remove: sweep first what the target's automation created during the load. */
  sweep: boolean;
  /** With remove: list what a sweep would delete, and delete nothing. */
  sweepList: boolean;
  /** With the sweep: take too what it lists as made late (`--sweep-late`). Absent unless given. */
  sweepLate?: true;
  /**
   * With the sweep: take too what it lists as tied to nothing of the load
   * (`--sweep-untied`), unless that is refused. Absent unless given.
   */
  sweepUntied?: true;
  /** With remove: say what the removal would do, and delete nothing. */
  preview: boolean;
  /**
   * With remove: the calls the loads of the sas stopped during whose window no
   * sweep can check, settled at the person's word (`--accept-unread-call
   * <Object>@<date>`), each named as its line names it. Absent unless given.
   */
  acceptUnreadCalls?: string[];
  /**
   * With remove: the load it is of, by its date (`--loaded-at`); the one a
   * removal takes next when absent.
   */
  loadedAt?: string;
  /**
   * With remove: the Bulk API jobs of the loads of the sas the org can no
   * longer be asked about, settled at the person's word
   * (`--accept-unread-job <id>`). Absent unless given.
   */
  acceptUnreadJobs?: string[];
  /** With load: the most records it may insert. */
  maxTotal?: number;
  /**
   * With load --reload --dry-run: the file of the ids of records taken back
   * before the reload runs (`--gone-first`). Absent unless given.
   */
  goneFirst?: string;
  yes: boolean;
  json: boolean;
  /** With rules: draft the rules file from the source org. Absent from a replay's step. */
  draft?: boolean;
  /** With rules: approve the keeps a draft proposed, the source read again. Absent from a replay's step. */
  approve?: boolean;
}

/** What the line reads after its step. */
const FLAGS: CommandFlags = {
  words: 1,
  switches: [
    '--pilot',
    '--reload',
    '--dry-run',
    '--write-encrypted',
    '--mute-automation',
    '--accept-automation',
    ACCEPT_STAGING,
    '--include-changed',
    '--accept-emails',
    '--sweep',
    '--sweep-list',
    ...SWEEP_CLASS_FLAGS,
    '--preview',
    '--yes',
    '--json',
    '--draft',
    '--approve',
    ...CHECKPOINT_FIRST_FLAGS.switches,
  ],
  values: [
    '--config',
    '--source',
    '--target',
    '--author',
    '--salt-file',
    '--store',
    '--sas-dir',
    '--dataset',
    '--max-total',
    '--gone-first',
    LOADED_AT,
    ACCEPT_UNREAD_CALL,
    ACCEPT_UNREAD_JOB,
    ...CHECKPOINT_FIRST_FLAGS.values,
  ],
};

/** The most records `--max-total` takes: the bound of the load's request. */
const MAX_TOTAL = 1_000_000;

/**
 * The ids `--gone-first` names: a JSON array of record ids, in the file it
 * is given. A file that does not read as one is refused, exit 2.
 */
export function goneFirstIdsOf(file: string): string[] {
  let read: unknown;
  try {
    read = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err: unknown) {
    process.stderr.write(`--gone-first: ${file} does not read: ${saidLine(String(err))}\n`);
    process.exit(2);
  }
  if (
    !Array.isArray(read) ||
    !read.every((id) => typeof id === 'string' && /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/.test(id))
  ) {
    process.stderr.write(`--gone-first: ${file} holds no JSON array of record ids.\n`);
    process.exit(2);
  }
  return read as string[];
}

/** Read the command line, or explain why it cannot be read. */
export function parseArgs(argv: string[]): CliArgs {
  const args = argv.slice(2);
  if (args.includes('--help') || args.includes('-h') || args.length === 0) {
    process.stdout.write(HELP);
    process.exit(0);
  }
  const get = (flag: string): string | undefined => {
    const at = args.indexOf(flag);
    return at >= 0 && at + 1 < args.length ? args[at + 1] : undefined;
  };

  const step = args[0] as Step;
  if (!STEPS.includes(step)) {
    process.stderr.write(`The first word is the step: ${STEPS.join(', ')} — not "${args[0]}".\n`);
    process.exit(2);
  }
  // `--dry-run=true` or `--dryrun` dropped without a word loaded for real.
  refuseUnreadArguments(args, FLAGS);
  const configPath = get('--config');
  if (!configPath) {
    process.stderr.write('Missing --config. Run with --help.\n');
    process.exit(2);
  }
  const source = get('--source');
  const target = get('--target');
  if ((step === 'select' || step === 'extract') && !source) {
    process.stderr.write(`${step} reads the source org: give --source.\n`);
    process.exit(2);
  }
  if ((step === 'load' || step === 'verify' || step === 'remove') && !target) {
    process.stderr.write(`${step} works on the target org: give --target.\n`);
    process.exit(2);
  }
  for (const flag of ['--draft', '--approve']) {
    if (args.includes(flag) && step !== 'rules') {
      process.stderr.write(`${flag} goes with rules. Run with --help.\n`);
      process.exit(2);
    }
  }
  if (args.includes('--draft') && args.includes('--approve')) {
    process.stderr.write(
      '--draft writes the proposals and --approve approves them once reviewed: run one, ' +
        'review the rules file, then the other. Run with --help.\n',
    );
    process.exit(2);
  }
  if (args.includes('--draft') && !source) {
    process.stderr.write('rules --draft reads the source org: give --source.\n');
    process.exit(2);
  }
  if (args.includes('--approve') && !source) {
    process.stderr.write('rules --approve reads the source org again: give --source.\n');
    process.exit(2);
  }
  if (args.includes('--sweep') && args.includes('--sweep-list')) {
    process.stderr.write(
      '--sweep deletes and --sweep-list only lists: give one of them. Run with --help.\n',
    );
    process.exit(2);
  }
  if (args.includes('--sweep-list') && step !== 'remove') {
    process.stderr.write(
      `--sweep-list goes with remove${step === 'load' ? '; a reload lists what its sweep would delete with --dry-run --sweep' : ''}. Run with --help.\n`,
    );
    process.exit(2);
  }
  // A reload's purge takes the loads before it back, and its sweep what the
  // target's automation made for them: a pilot purges nothing.
  if (
    args.includes('--sweep') &&
    step !== 'remove' &&
    !(step === 'load' && args.includes('--reload') && !args.includes('--pilot'))
  ) {
    process.stderr.write(
      `--sweep goes with remove or load --reload${step === 'load' && args.includes('--pilot') ? ', and a pilot deletes nothing' : ''}. Run with --help.\n`,
    );
    process.exit(2);
  }
  // Taken by a removal, and by the sweep of a reload: given anywhere else, it
  // was dropped without a word.
  if (
    args.includes('--include-changed') &&
    step !== 'remove' &&
    !(step === 'load' && args.includes('--reload') && args.includes('--sweep'))
  ) {
    process.stderr.write(
      '--include-changed goes with remove, or with load --reload --sweep, whose sweep then ' +
        'deletes what changed since the loads it replaces. Run with --help.\n',
    );
    process.exit(2);
  }
  // Said of a dry run alone: a reload that runs reads what is still there.
  if (
    args.includes('--gone-first') &&
    !(step === 'load' && args.includes('--reload') && args.includes('--dry-run'))
  ) {
    process.stderr.write('--gone-first goes with load --reload --dry-run. Run with --help.\n');
    process.exit(2);
  }
  // The folders a configuration's file leaves out, this machine's: each wins
  // over the configuration's.
  const sasDir = get('--sas-dir');
  const datasetDir = get('--dataset');
  const goneFirst = get('--gone-first');
  if (args.includes('--gone-first') && goneFirst === undefined) {
    process.stderr.write('--gone-first takes the file of the ids deleted first.\n');
    process.exit(2);
  }
  if (args.includes('--write-encrypted') && step !== 'load') {
    process.stderr.write('--write-encrypted goes with load. Run with --help.\n');
    process.exit(2);
  }
  if (args.includes('--accept-emails') && step !== 'load') {
    process.stderr.write('--accept-emails goes with load. Run with --help.\n');
    process.exit(2);
  }
  if (args.includes('--mute-automation') && step !== 'load' && step !== 'remove') {
    process.stderr.write('--mute-automation goes with load or remove. Run with --help.\n');
    process.exit(2);
  }
  if (args.includes('--accept-automation') && step !== 'remove' && step !== 'load') {
    process.stderr.write('--accept-automation goes with load or remove. Run with --help.\n');
    process.exit(2);
  }
  if (args.includes(ACCEPT_STAGING) && step !== 'remove') {
    process.stderr.write(
      `${ACCEPT_STAGING} goes with remove: a load never goes into a sandbox marked Staging. ` +
        'Run with --help.\n',
    );
    process.exit(2);
  }
  if (args.includes(CHECKPOINT_FIRST) && step !== 'load') {
    process.stderr.write(`${CHECKPOINT_FIRST} goes with load. Run with --help.\n`);
    process.exit(2);
  }
  // A checkpoint of what a load writes, taken before its first write; with
  // --dry-run, what it would hold and cost.
  const checkpointFirst = checkpointFirstArgs(args);
  if (args.includes('--preview') && step !== 'remove') {
    // A load's is --dry-run; a removal's is --preview, as for the other removals.
    process.stderr.write(
      `--preview goes with remove${step === 'load' ? '; a load says what it would do with --dry-run' : ''}. Run with --help.\n`,
    );
    process.exit(2);
  }
  // With --sweep, a preview reads what the sweep would take, as the removal
  // reads it before asking, and deletes nothing.
  if (args.includes('--preview') && args.includes('--sweep-list')) {
    process.stderr.write(
      '--preview deletes nothing, and --sweep-list lists what a sweep would delete: give ' +
        '--preview without it, or with --sweep. Run with --help.\n',
    );
    process.exit(2);
  }
  // Read, and refused beside --preview and --sweep-list, as Seed and Sync read it.
  const acceptedCalls = acceptedArgsOf(args);
  for (const [flag, given] of [
    [ACCEPT_UNREAD_CALL, acceptedCalls.acceptUnreadCalls],
    [ACCEPT_UNREAD_JOB, acceptedCalls.acceptUnreadJobs],
  ] as const) {
    if (given === undefined || step === 'remove') continue;
    process.stderr.write(`${flag} goes with remove. Run with --help.\n`);
    process.exit(2);
  }
  const named = loadedAtArgOf(args);
  if ('refusal' in named || (named.loadedAt !== undefined && step !== 'remove')) {
    const why = 'refusal' in named ? named.refusal : `${LOADED_AT} goes with remove.`;
    process.stderr.write(`${why} Run with --help.\n`);
    process.exit(2);
  }
  const classes = sweepClassArgsOf(args);
  if ('refusal' in classes) {
    process.stderr.write(`${classes.refusal} Run with --help.\n`);
    process.exit(2);
  }
  let maxTotal: number | undefined;
  if (args.includes('--max-total')) {
    const raw = get('--max-total');
    maxTotal = Number(raw);
    if (step !== 'load') {
      process.stderr.write('--max-total goes with load. Run with --help.\n');
      process.exit(2);
    }
    if (raw === undefined || !/^\d+$/.test(raw) || maxTotal > MAX_TOTAL) {
      process.stderr.write(
        `--max-total takes a whole number from 0 to ${MAX_TOTAL}, not "${raw ?? ''}".\n`,
      );
      process.exit(2);
    }
  }

  return {
    step,
    configPath,
    source,
    target,
    author: get('--author'),
    storePath: get('--store'),
    saltFile: get('--salt-file'),
    ...(sasDir !== undefined ? { sasDir: resolve(sasDir) } : {}),
    ...(datasetDir !== undefined ? { datasetDir: resolve(datasetDir) } : {}),
    pilot: args.includes('--pilot'),
    reload: args.includes('--reload'),
    dryRun: args.includes('--dry-run'),
    writeEncrypted: args.includes('--write-encrypted'),
    muteAutomation: args.includes('--mute-automation'),
    acceptAutomation: args.includes('--accept-automation'),
    ...(checkpointFirst !== undefined ? { checkpointFirst } : {}),
    includeChanged: args.includes('--include-changed'),
    acceptEmails: args.includes('--accept-emails'),
    sweep: args.includes('--sweep'),
    sweepList: args.includes('--sweep-list'),
    ...classes,
    preview: args.includes('--preview'),
    ...named,
    ...acceptedCalls,
    ...(maxTotal !== undefined ? { maxTotal } : {}),
    ...(goneFirst !== undefined ? { goneFirst } : {}),
    yes: args.includes('--yes'),
    json: args.includes('--json'),
    draft: args.includes('--draft'),
    approve: args.includes('--approve'),
  };
}

/** An org as the extension's org manager and registry hold it. */
interface KnownOrg {
  org: {
    id: string;
    alias: string;
    orgType: string;
    metadata: { apiVersion: string; edition?: string };
    /**
     * The user the session is of, and its instance: what tells a sandbox
     * refreshed since for the one a checkpoint was taken of, which a replay
     * of real data goes back into unmasked.
     */
    username: string;
    instanceUrl: string;
    /** Marked Staging in the editor, as this machine keeps it: what the panel's guards read. */
    staging?: true;
  };
  credentials: { accessToken: string; instanceUrl: string };
}

/** An org typed from its `Organization` record, as the panel registers it (`orgTypeOf`). */
export interface TypedOrg {
  id: string;
  orgType: OrgType;
  /** `Organization.OrganizationType` of an org that is not a sandbox; absent when it said none. */
  edition?: string;
}

/**
 * Type an org from its `Organization` record, as the panel does when it
 * connects it (`OrgHandler`): `IsSandbox` for its type, and its edition with
 * it, which every guard of the load reads. A Developer Edition org says
 * IsSandbox false: typed without its edition, it was refused as a production
 * org, where the panel and the clone command take it for the development org
 * it is. Asked of an org that is not a sandbox alone; an answer that does not
 * say leaves it a production org. Exported so it can be tested.
 */
export async function typeOrg(conn: Pick<Connection, 'query'>): Promise<TypedOrg> {
  const result = await conn.query<{ Id: string; IsSandbox: boolean }>(
    'SELECT Id, IsSandbox FROM Organization LIMIT 1',
  );
  const row = result.records[0];
  if (!row) throw new Error('The org gave no Organization record.');
  if (row.IsSandbox) return { id: row.Id, orgType: 'Sandbox' };
  try {
    const typed = await conn.query<{ OrganizationType?: string }>(
      'SELECT OrganizationType FROM Organization LIMIT 1',
    );
    const edition = typed.records[0]?.OrganizationType;
    return typeof edition === 'string' && edition !== ''
      ? { id: row.Id, orgType: orgTypeOf({ isSandbox: false, edition }), edition }
      : { id: row.Id, orgType: 'Production' };
  } catch {
    return { id: row.Id, orgType: 'Production' };
  }
}

/**
 * Register an `sf` alias under its real org id, typed from the org.
 *
 * Every guard of the load reads the type, and the edition, the panel gives an
 * org it connects. A runner that guessed them would be testing its guess.
 */
async function registerOrg(
  alias: string,
  orgs: Map<string, KnownOrg>,
  conns?: Map<string, Connection>,
  sessions?: Map<string, { session: SfOrg; typed: TypedOrg }>,
): Promise<string> {
  const session = await loadOrg(alias);
  const conn = makeConn(session);
  let typed: TypedOrg;
  try {
    typed = await readOrgRecord(alias, () => typeOrg(conn));
  } catch (err: unknown) {
    if (err instanceof OrgUntypedError) throw err;
    const why = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not read the Organization record of '${alias}': ${why}`);
  }
  orgs.set(typed.id, {
    org: {
      id: typed.id,
      alias,
      orgType: typed.orgType,
      metadata: { apiVersion: '66.0', ...(typed.edition ? { edition: typed.edition } : {}) },
      username: session.username,
      instanceUrl: session.instanceUrl,
    },
    credentials: { accessToken: session.accessToken, instanceUrl: session.instanceUrl },
  });
  conns?.set(typed.id, conn);
  sessions?.set(typed.id, { session, typed });
  return typed.id;
}

type Posted = { type?: unknown; payload?: Record<string, unknown> } & Record<string, unknown>;

/**
 * What a step's lines call what it runs and what it sets up: a load of the
 * project's frozen dataset, or a replay of a checkpoint
 * (`sandforge checkpoint replay`), which runs the same steps through the same
 * handler and is never said as a load of a dataset its reader never made.
 */
export interface FrozenWords {
  /** What runs, as a line names it: `load`, `replay`. */
  run: string;
  /** Once run: `loaded`, `replayed`. */
  done: string;
  /** What a run sets up, as its question names it. */
  source: string;
  /** What a run writes, as a line says the whole of it: `dataset`, `checkpoint`. */
  whole: string;
  /** Where its runs are recorded, as a line says nothing is. */
  recordedIn: string;
  /** What takes a run back, as a line names it. */
  remove: string;
  /** The command that runs it again over the runs before, as a line names it. */
  runAgain: string;
  /** The word an error's line opens with in place of the request's `frozen`. */
  module: string;
  /**
   * A run made again over the runs before, which purges what they created, as
   * a dry run's line names its mode: `reload`, `again`.
   */
  again: string;
  /** What is said of what the target runs as that purge, and its sweep, delete. */
  againSubject: { purge: RemovalStepsSubject; sweep: RemovalStepsSubject };
  /**
   * Why a field the target encrypts is left out, or would be: the values
   * read may be the masks a user without View Encrypted Data reads.
   */
  maybeMasks: string;
  /** Where the value of a picklist the target requires is declared. */
  chooseValue: string;
}

/** A step's words for the project's frozen dataset. */
export const DATASET_WORDS: FrozenWords = {
  run: 'load',
  done: 'loaded',
  source: 'the frozen dataset',
  whole: 'dataset',
  recordedIn: 'in this sas',
  remove: '`remove`',
  runAgain: '`load --reload`',
  module: 'frozen',
  again: 'reload',
  againSubject: { purge: 'reload', sweep: 'reloadSweep' },
  maybeMasks:
    "the dataset's manifest does not say its extraction left out what it read masked, so they " +
    'may hold masks such as ****1234; --write-encrypted writes them as the dataset holds them',
  chooseValue: CHOOSE_VALUE.load,
};

/** The records of the load a removal takes next, as `frozen:status` counts them. */
interface LoadRecords {
  orgId: string;
  loadedAt: string;
  created: Array<{ objectApiName: string; count: number }>;
  linked: number;
  recorded: boolean;
  /** Set once a removal took records: `created` counts what it left, if any. */
  removed?: { removedAt: string };
  /** A load before the last one, whose records the loads after it left in the org. */
  earlier?: boolean;
  /** The call it stopped during that nothing settled, if any. */
  inFlightCall?: { objectApiName: string; rows: number; at: string; datable: boolean };
  /** Set of a load a call alone is left of, beside the one a removal takes next. */
  forItsCall?: true;
  /** Records the load created that no removal takes, the platform deleting none of them. */
  keptByThePlatform?: Array<{ objectApiName: string; count: number }>;
}

/** What a removal says of the records it keeps, the platform deleting none of them, if any. */
function keptByThePlatformLine(
  kept: ReadonlyArray<{ objectApiName: string; count: number }> | undefined,
): string[] {
  if (!kept || kept.length === 0) return [];
  const objects = kept.map(({ objectApiName, count }) => `${objectApiName} (${count})`).join(', ');
  return [`kept: the platform does not delete them — ${objects}`];
}

/** A field the schema alignment removed, as the load's report and its preview list it. */
interface FieldRemovalLine {
  objectApiName: string;
  field: string;
  reason: string;
  affectedRecords: number;
}

/**
 * What a load leaves out, or would, of the fields the target encrypts, the
 * dataset's manifest not saying its extraction left out what it read masked:
 * the masks a user without View Encrypted Data reads would go in as values.
 */
function maybeMasksLines(
  removals: readonly FieldRemovalLine[] | undefined,
  verb: 'left' | 'would leave',
  words: FrozenWords = DATASET_WORDS,
): string[] {
  const masked = (removals ?? []).filter((removal) => removal.reason === 'may-hold-masks');
  if (masked.length === 0) return [];
  const fields = masked
    .map(
      ({ objectApiName, field, affectedRecords }) =>
        `${objectApiName}.${field} (${affectedRecords})`,
    )
    .join(', ');
  return [`${verb} out, encrypted in the target: ${fields} — ${words.maybeMasks}`];
}

/** How many records a removal of the load would take. */
function recordsToTake(records: LoadRecords): number {
  return records.created.reduce((sum, object) => sum + object.count, 0);
}

/**
 * What the command line asks of the removal it sends: the records changed
 * since, the sweep, what the sweep takes beside what is tied to the load, and
 * the mute, as the panel's boxes ask them; the panel's handler tells it the
 * ties. Exported so it can be tested.
 */
export function removalAsked(
  args: Pick<CliArgs, 'includeChanged' | 'sweep' | 'sweepLate' | 'sweepUntied' | 'muteAutomation'>,
): Record<string, true> {
  return {
    ...(args.includeChanged ? { includeChanged: true } : {}),
    ...(args.sweep ? { sweep: true } : {}),
    ...(args.sweepLate ? { sweepLate: true } : {}),
    ...(args.sweepUntied ? { sweepUntied: true } : {}),
    ...(args.muteAutomation ? { muteAutomation: true } : {}),
  };
}

/** What a sweep is asked to take, for its list to say how it would end. */
function sweepTakeOf(
  args: Pick<CliArgs, 'includeChanged' | 'sweepLate' | 'sweepUntied'>,
): Record<string, true> {
  return removalAsked({ ...args, sweep: false, muteAutomation: false });
}

/** What a removal would run into, as `removalAutomation` is asked it. */
interface RemovalAutomationAsk {
  /** What the target runs on what the removal and its sweep delete, or why it could not be read. */
  read: FrozenRemovalQuestion['read'];
  steps: ForgeRemovalSteps;
  /** The mute asked for, planned from that read. */
  mute?: Pick<RunMute, 'automation' | 'muted'>;
}

/**
 * What the line and the refusal of what the target runs, read in vain, call
 * each writer: a removal, a reload's purge or its sweep, and the same two of
 * a checkpoint's replay run again, which a reload's words named "reload".
 */
const UNREAD_SUBJECT_WORDS: Readonly<
  Record<RemovalStepsSubject, { heading: string; writer: string; verb: string }>
> = {
  removal: { heading: 'removal', writer: 'this removal', verb: 'delete' },
  reload: { heading: 'reload', writer: "this reload's purge", verb: 'reload' },
  reloadSweep: { heading: 'reload', writer: "this reload's sweep", verb: 'reload' },
  replayAgain: { heading: 'replay', writer: "this replay's purge", verb: 'replay again' },
  replayAgainSweep: { heading: 'replay', writer: "this replay's sweep", verb: 'replay again' },
};

/**
 * What the command says of what the target runs as a removal goes, before its
 * first delete, as Forge's, Sync's and Seed's removals say it: what fires, step
 * by step, what a mute keeps quiet and what it leaves, and why a removal will
 * not go without `--accept-automation`, the bypasses to assign among it. The
 * Frozen removal read none of this, and its flows ran with no question.
 * Exported so it can be tested.
 *
 * A bypass a set holds is offered through `--mute-automation`, which assigns
 * that set for the step alone, under a lease: never as a command that
 * assigns it by hand, which a run on the trap org gave with the user's name,
 * and which leaves the set assigned past the step, outside any lease.
 *
 * @param subject - What deletes: a removal, the purge a reload runs before it
 *   loads, whose refusal said "this removal" and "remove all the same", or the
 *   sweep asked with that reload, whose deletes were said to be the purge's.
 * @param sweep - What the sweep asked with a reload deletes, said apart from
 *   its purge's `steps`: each flow named with what deletes it. Named alone,
 *   the purge's flow refused the reload, and the one on the tasks the sweep
 *   would take met whoever turned the first off.
 */
export function removalAutomation(
  { read, steps, mute }: RemovalAutomationAsk,
  target: string,
  subject: RemovalStepsSubject = 'removal',
  sweep?: ForgeRemovalSteps,
): { lines: string[]; refusal?: string } {
  const muted = mute ? muteLines(mute.muted, target).map((line) => `  ${line}`) : [];
  // Read whole or not at all: what could not be read of it is said below.
  if (!('objects' in read)) {
    const words = UNREAD_SUBJECT_WORDS[subject];
    const purges = subject === 'reload' || subject === 'replayAgain';
    const writer = `${words.writer}${purges && sweep ? ' and its sweep' : ''}`;
    return {
      lines: [
        `${words.heading} automation: what ${target} runs could not be read: ${read.unread}`,
        ...muted,
      ],
      refusal:
        `What ${target} runs as ${writer} writes could ` +
        `not be read (${read.unread}), so what fires as it deletes is not known. Nothing was ` +
        `written or deleted. Add --accept-automation to ${words.verb} all the ` +
        `same, or turn that automation off in ${target} first.`,
    };
  }
  const automation = mute?.automation ?? read;
  const written = sweep ? removalStepsWithSweep(steps, sweep.delete ?? []) : steps;
  const refusal = removalStepsAutomationRefusal(automation, target, {
    steps,
    ...(sweep ? { sweep } : {}),
    assign: bypassesToAssign(automation, removalStepsBypassesOf(automation, written)),
    // Relayed by an environment, which mutes nothing, the mute is not offered.
    mayMute: mute === undefined && relayTakes('--mute-automation'),
    subject,
  });
  return {
    lines: [...removalStepsAutomationLines(read, target, steps, subject, sweep), ...muted],
    ...(refusal !== undefined ? { refusal } : {}),
  };
}

/**
 * What a removal of the load would take, for the person asked to confirm it:
 * which load, the org, the records per object in the order they go — once a
 * removal left some in the org, those — and what stays. Exported so it can be
 * tested.
 */
export function removalPlanLines(
  records: LoadRecords,
  org: string,
  words: FrozenWords = DATASET_WORDS,
): string[] {
  const total = recordsToTake(records);
  const which = records.forItsCall
    ? `a ${words.run} of which a call alone is left`
    : records.earlier
      ? `a ${words.run} before the last one, whose records the ${words.run}s after it left in place,`
      : `the last ${words.run}`;
  let takes = `a removal deletes the ${total} record(s) it created, children first:`;
  if (leavesACallAlone(records)) {
    takes = 'it stopped before it named a record it created, and has none of its own to delete';
  } else if (records.removed && total === 0) {
    takes = `its records were deleted on ${records.removed.removedAt}, and none is left to delete`;
  } else if (total === 0 && (records.keptByThePlatform?.length ?? 0) > 0) {
    takes = 'it created nothing a removal deletes';
  } else if (records.removed) {
    takes = `the removal of ${records.removed.removedAt} left ${total} of the records it created, and a removal deletes those, children first:`;
  }
  return [
    `${which} wrote to ${org} at ${records.loadedAt}; ${takes}`,
    ...records.created.map((object) => `  ${object.objectApiName}: ${object.count}`),
    `${records.linked} record(s) it linked to or reused stay`,
    ...keptByThePlatformLine(records.keptByThePlatform),
  ];
}

/**
 * Whether the person is asked to type the org's name before the removal: when
 * it would delete something — records the load created, what an earlier
 * removal left of them, or what a sweep that goes alone takes, once it has
 * read. Exported so it can be tested.
 *
 * @param steps - What the removal and its sweep delete, step by step.
 */
export function removalAsks(records: LoadRecords, steps?: ForgeRemovalSteps): boolean {
  return records.recorded && (recordsToTake(records) > 0 || (steps?.delete ?? []).length > 0);
}

/**
 * How far discovery reached, and whether it stopped short. The objects can
 * outnumber the cap — each parent a record reached cannot be written without
 * raises it by one, to twice it — and "100 object(s) at a cap of 50" read as
 * the cap not holding: that is said.
 */
function graphLine(graph: FrozenGraphCoverage): string {
  return (
    `graph: ${graph.objects} object(s) at a cap of ${graph.maxNodes}` +
    (graph.objects > graph.maxNodes
      ? ' (raised for the parents their records cannot be written without)'
      : '') +
    (graph.truncated
      ? ' — TRUNCATED' +
        (graph.examined === undefined ? '' : ` ${limitMet(graph)}`) +
        ': objects further out were not read'
      : '')
  );
}

/**
 * Where a step's graph came from: the one an earlier step kept in the sas, or
 * a discovery of its own, and why. Exported so it can be tested.
 */
export function discoveryLine(origin: FrozenDiscoveryOrigin): string {
  return 'reusedFrom' in origin
    ? `graph reused from ${origin.reusedFrom} (discovered ${origin.discoveredAt}): the source's schema has not changed since`
    : `rediscovered: ${origin.rediscovered}`;
}

/**
 * One step of a selection as it starts: a selection of a large org runs for
 * minutes, and the command said nothing until it ended. Exported so it can be
 * tested.
 */
export function selectStepLine(step: FrozenSelectProgress): string {
  switch (step.phase) {
    case 'discovery':
      return `  discovery: ${step.objects ?? 0} object(s) reached`;
    case 'axis':
      return `  listing the values of axis ${step.axis ?? '?'}…`;
    case 'combination':
      return `  combination ${step.index ?? '?'}/${step.of ?? '?'}: ${step.combinationKey ?? '?'}`;
    case 'candidate':
      return `    candidate ${step.candidate ?? '?'}/${step.candidates ?? '?'} of ${step.combinationKey ?? '?'}: measuring its own records…`;
    case 'measure':
      return `  measuring the ${step.roots ?? 0} root(s) kept, together…`;
  }
}

/** Where a selection stopped short, what it kept and what it never reached. */
function stopLines(stop: FrozenSelectionStop): string[] {
  const why = stop.reason === 'timeout' ? 'its time ran out' : 'it was cancelled';
  const where =
    stop.during === 'axes'
      ? 'while it listed the axis values'
      : stop.during === 'measure'
        ? 'while it measured the roots it kept'
        : `while it probed ${stop.combinationKey ?? '?'}` +
          (stop.candidate !== undefined
            ? `, candidate ${stop.candidate} of ${stop.candidates ?? '?'}`
            : '');
  return [
    `STOPPED: ${why} ${where}; the combinations decided before are kept`,
    ...(stop.notProbed.length > 0 ? [`  never probed: ${stop.notProbed.join(', ')}`] : []),
  ];
}

/**
 * The refusals of a removal that say it has nothing to take: no load recorded
 * into the org, its records removed already, or none a removal takes.
 */
const NOTHING_TO_REMOVE_CODES: ReadonlySet<string> = new Set([
  'NO_LOAD',
  'ALREADY_REMOVED',
  'NOTHING_TO_REMOVE',
]);

/** The code of a removal the person declined at its question: nothing deleted, and no failure. */
const REMOVAL_DECLINED = 'REMOVAL_DECLINED';

/** Whether a message says a removal has nothing left to take but what a Bulk API job is still writing. */
const waitsForAJob = ({ type, payload }: Posted): boolean =>
  type === 'frozen:remove:error' && payload?.code === JOB_UNDERWAY;

/** The code of a load whose dataset holds fewer records than its manifest counts. */
const DATASET_INCOMPLETE = 'DATASET_INCOMPLETE';

/** What refuses a mute before anything is assigned, or takes back what it had. */
const MUTE_REFUSED_CODES = ['MUTE_PRODUCTION', 'MUTE_NO_RIGHT', 'MUTE_FAILED'] as const;

/**
 * The codes the handler refuses a step with before its first write, by each
 * step's error: a load for a dataset that is not whole, its emails, its API
 * requests, its mute, what fires as its sweep deletes or no Production Guard;
 * a removal for what fires as it deletes, its mute or Production Guard — its
 * refusal, or its question answered no, which
 * the removal's preview says under the same code. Any other code of the same
 * error may come after records were written, or deleted.
 */
const REFUSED_FIRST_CODES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    'frozen:load:error',
    new Set([
      FROZEN_EARLIER_LOAD_OPEN,
      DATASET_INCOMPLETE,
      'EMAILS_NOT_ACCEPTED',
      'FROZEN_EMAILS_EXCEEDED',
      API_BUDGET_EXCEEDED,
      'FROZEN_STORAGE_EXCEEDED',
      'AUTOMATION_NOT_ACCEPTED',
      PRODUCTION_GUARD_MISSING.code,
      ...MUTE_REFUSED_CODES,
    ]),
  ],
  [
    'frozen:remove:error',
    new Set([
      'AUTOMATION_NOT_ACCEPTED',
      'STAGING_UNCONFIRMED',
      'GUARD_BLOCKED',
      'GUARD_DECLINED',
      PRODUCTION_GUARD_MISSING.code,
      ...MUTE_REFUSED_CODES,
    ]),
  ],
]);

/**
 * The codes a step's error carries both before its first write and after it,
 * by each step's error: a refusal only when the error says nothing was
 * written (`written: 0`). A load's count gate refuses it before it writes,
 * and its configuration's gaps and what a reload would leave too; a
 * placeholder the target refused once the load had purged, or created a first
 * placeholder, is LOAD_CONFIG as well. Read as refused, that load's answer
 * said `refused` for a load that wrote, and `sandforge env` kept nothing of
 * what it wrote. Said as the panel's error alone, a refusal before the first
 * write gave a pipeline no `refused`.
 */
const REFUSED_WHEN_UNWRITTEN: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['frozen:load:error', new Set(['MAX_RECORDS', 'LOAD_CONFIG', 'REPLACE_LEAVES_RECORDS'])],
]);

/**
 * The refusal a message posts of a load or a removal stopped before its first
 * write, with its code; undefined for any other message. Said on
 * `! frozen:load:error: … [FROZEN_EMAILS_EXCEEDED]`, a refused load and a
 * refused removal ended on no "refused (CODE): …" line, and the removal's
 * --json had no "refused" for a pipeline to read. Exported so it can be tested.
 */
export function refusedFirstOf(message: Posted): RunRefusal | undefined {
  const code = message.payload?.code;
  if (typeof code !== 'string') return undefined;
  const type = String(message.type ?? '');
  const first =
    REFUSED_FIRST_CODES.get(type)?.has(code) === true ||
    (REFUSED_WHEN_UNWRITTEN.get(type)?.has(code) === true && message.payload?.written === 0);
  if (!first) return undefined;
  // An environment prints this line as its script says it.
  const said = String(message.payload?.message ?? '');
  return { code, message: relayedByAnEnvironment() ? withEnvironmentWaysOut(said) : said };
}

/**
 * Whether a message is the refusal of a load's preview that leaves no plan:
 * what its configuration leaves undeclared, or a dataset that is not whole.
 */
function refusedInPreview(message: Posted): boolean {
  const code = message.payload?.code;
  return (
    message.type === 'frozen:load:preview:error' &&
    (code === 'LOAD_CONFIG' || code === DATASET_INCOMPLETE)
  );
}

/**
 * Whether a message the handler posts fails the step: an error, but for a
 * removal's refusal that it has nothing to take. Run again after a removal,
 * the command ended on exit 1 for a removal there was no need of, and a
 * script took it for a failure. Nor does a person who answered no at the
 * question fail it, nor a job still writing, which leaves the removal partial.
 * Exported so it can be tested.
 */
export function failsTheStep(message: Posted): boolean {
  const type = String(message.type ?? '');
  if (!type.endsWith(':error')) return false;
  // A preview's: among what the removal would be refused for, which ends the step on 1.
  if (type === 'frozen:remove:automation:error' || waitsForAJob(message)) return false;
  const code = String(message.payload?.code);
  if (type === 'frozen:remove:error' && code === REMOVAL_DECLINED) return false;
  return !hasNothingToRemove(message);
}

/** Whether a message is the refusal of a removal, or of its preview, that has nothing to take. */
function hasNothingToRemove({ type, payload }: Posted): boolean {
  return (
    (type === 'frozen:remove:error' || type === 'frozen:remove:preview:error') &&
    NOTHING_TO_REMOVE_CODES.has(String(payload?.code))
  );
}

/** What the handler's preview of a removal says it would be refused for; nothing when none was posted. */
function previewedRefusals(posted: readonly Posted[]): readonly string[] {
  const answered = posted.filter((m) => m.type === 'frozen:remove:preview:response').at(-1);
  return (answered?.payload?.preview as FrozenRemovalPreview | undefined)?.refusals ?? [];
}

/** The exit code of each verdict of a verification, as `sandforge-clone --verify` gives it. */
const VERDICT_EXIT: Readonly<Record<string, number>> = {
  passed: DONE_EXIT,
  partial: PARTIAL_EXIT,
  unstable: UNSTABLE_EXIT,
  failed: FAILED_EXIT,
};

/**
 * The runs of this machine's other command lines on the target, clones and
 * Sync and Seed runs, as the panel tells the handler of its own modules'
 * (`ExtensionHandlers`): while one wrote in a load's window, a sweep takes
 * nothing tied to nothing of the load, whose it is cannot be told. Without
 * it, `--sweep-untied` took what a Sync run had just written. Each is dated
 * as it says, or by the load's window it was found in. So are the loads this command ran
 * from another sas into the org (`indexLoad`), each by its own span: those of
 * the sas it runs on its mapping names. Exported so it can be tested.
 *
 * @param sasMark - The mark of the sas this command runs on (`sasMarkOf`).
 */
export function commandLineOtherRuns(
  target: string,
  journalDir?: string,
  sasMark?: string,
): OtherModuleRuns {
  return async (organizationId, written) => {
    const from = Date.parse(written?.first ?? '');
    const to = Math.max(from, Date.parse(written?.last ?? ''));
    if (!Number.isFinite(from) || !Number.isFinite(to)) return [];
    const runs = await otherRunsOf({
      organizationId,
      alias: target,
      span: { from, to },
      own: { ids: [], actions: LOADS_OF_A_SAS },
      // The span runs to the end of the load's calls no answer came for.
      calls: [{ from, to }],
      ...(journalDir !== undefined ? { journalDir } : {}),
    });
    return [
      ...runs.map((run) => ({ from, to, ...run })),
      ...otherSasRunsOf(indexedLoadsOf(journalDir ?? journalDirOf(), organizationId), {
        sasMark,
        own: [],
      }),
      ...filesNotRead([join(journalDir ?? journalDirOf(), LOADS_INDEX_FILE)]),
    ];
  };
}

/**
 * The exit code of a step that ran through, from what it posted: `verify` by
 * its verdict — FAILED 1, PARTIAL 3, UNSTABLE 4 —, `load` 3 when it completed
 * with errors or partial, or replayed a checkpoint some of whose records it
 * refused before anything was written, `remove` 3 when it left records of the
 * load, its sweep did not take all it was asked to, or a call or a Bulk API job
 * of the load no answer came for stays open, which its status says. A load is
 * judged by its own report, which the verification it chains ends partial when
 * it is FAILED or PARTIAL; `verify` gives every verdict a code. Exported so it
 * can be tested.
 */
export function frozenStepExit(step: string, posted: readonly Posted[]): number {
  return worstExit(
    posted.map((message) => {
      const p = message.payload ?? {};
      if (step === 'verify' && message.type === 'frozen:verify:result') {
        const status = String((p.verdict as { status?: unknown } | undefined)?.status ?? '');
        return Object.prototype.hasOwnProperty.call(VERDICT_EXIT, status)
          ? VERDICT_EXIT[status]
          : FAILED_EXIT;
      }
      if (step === 'load' && message.type === 'frozen:load:response') {
        // A reload whose sweep was refused, or did not take all it was asked
        // to, left in the org what the automation made for a load it
        // replaced: partial, as the removal its sweep belongs to ends.
        const report = p.report as { status?: unknown; sweeps?: FrozenReloadSweep[] } | undefined;
        // A replay that refused records of its checkpoint before anything was
        // written loads the others whole: partial all the same. Live, one
        // refused 4 accounts in a currency the other org had not activated,
        // wrote the 113 others, and exited 0.
        const refused = (p.replay as FrozenReplayInfo | undefined)?.summary.records
          .refusedBeforeWrite;
        return report?.status === 'completed' &&
          (report.sweeps ?? []).every((swept) => swept.result.status === 'success') &&
          (refused ?? 0) === 0
          ? DONE_EXIT
          : PARTIAL_EXIT;
      }
      if (step === 'remove' && message.type === 'frozen:remove:response') {
        return (p.result as { status?: unknown } | undefined)?.status === 'success'
          ? DONE_EXIT
          : PARTIAL_EXIT;
      }
      return waitsForAJob(message) ? PARTIAL_EXIT : DONE_EXIT;
    }),
  );
}

/**
 * The data storage a load's records would take against what the target has
 * left, as its gate measures them and a replay's dry run says them: of it,
 * what the target's automation creates under them, as a clone's and a seed's
 * line say it; what its gate took off what the target says it has left, the
 * writes from this machine it has not counted yet, and the half MB of its
 * rounding when that alone refuses the load; and what a reload's purge frees
 * first. Exported so it can be tested.
 */
export function loadStorageLine(storage: FrozenLoadStorageInfo, target: string): string {
  return (
    `  data storage: about ${formatMB(storage.estimateMB)} MB` +
    (storage.automationMB !== undefined && storage.automationMB > 0
      ? `, about ${formatMB(storage.automationMB)} MB of it for what the target's automation ` +
        'creates under them,'
      : '') +
    ` of the ${formatMB(storage.remainingMB)} MB ${target} has left of ${formatMB(storage.maxMB)} MB` +
    storageCountedWords(storage, target) +
    (storage.freedMB !== undefined
      ? `, and the records the reload deletes first free about ${formatMB(storage.freedMB)} MB`
      : '')
  );
}

/**
 * The API requests a load's gate counted against what the target has left
 * today, as a clone's and an Autopilot run's line says them. Exported so it
 * can be tested.
 */
export function loadApiRequestsLine(api: FrozenLoadApiRequests, target: string): string {
  return apiRequestsLine(
    api.verdict === 'unread'
      ? { verdict: 'unread', estimate: api.estimate, unread: api.unread ?? 'not said' }
      : {
          verdict: api.verdict,
          estimate: api.estimate,
          remaining: api.remaining ?? 0,
          max: api.max ?? 0,
        },
    target,
  );
}

/** Whether a removal took records of the load: the org deleted some, or found them gone. */
export function removalTookRecords(posted: readonly Posted[]): boolean {
  const result = posted.filter((m) => m.type === 'frozen:remove:response').at(-1)?.payload
    ?.result as FrozenRemovalResult | undefined;
  return (result?.objects ?? []).some((object) => object.deleted + object.alreadyGone > 0);
}

/**
 * The removal that sweeps, or lists, what `option` names, as its reader gives
 * it: this command's `remove` (a replay's `--remove`), or the option as the
 * command relaying it takes it.
 */
function sweepTakenBy(option: string, words: FrozenWords): string {
  if (relayedBy() !== undefined) return sweepOptionWords(option);
  const remove = words.remove.replace(/`/g, '');
  return option === '--sweep' || option === '--sweep-list'
    ? `${remove} ${option}`
    : `${remove} --sweep ${option}`;
}

/**
 * What a removal without --sweep left of what the target's automation made
 * for the load, read as --sweep-list reads it once the load's records went:
 * what the load's user created in its window that no removal took, per
 * object, and per class what takes it. Nothing when it found none. Exported
 * so it can be tested.
 */
export function notSweptLines(
  listing: ForgeSweepListing | undefined,
  words: FrozenWords = DATASET_WORDS,
): string[] {
  if (!listing || listing.found.length === 0) return [];
  const all = listing.found.reduce((sum, object) => sum + object.count, 0);
  const atLeast = listing.found.some((object) => object.overBound) ? ' or more' : '';
  const sum = (
    pick: (classes: NonNullable<ForgeSweepListing['found'][number]['classes']>) => number,
  ) =>
    listing.found.reduce((total, object) => total + (object.classes ? pick(object.classes) : 0), 0);
  const tied = sum((classes) => classes.made + classes.madeOver);
  const late = sum((classes) => classes.late);
  const untied = sum((classes) => classes.untied);
  const over = listing.found.filter((object) => object.overBound).map((o) => o.objectApiName);
  // Those of a call of the load no answer came for hang from its records as
  // the automation's do: they are said apart.
  const ofCalls = listing.found.flatMap((o) =>
    mostOfCalls(o) > 0 ? [`${o.objectApiName}: ${mostOfCalls(o)}`] : [],
  );
  const ways = [
    ...(tied > 0
      ? [`${sweepTakenBy('--sweep', words)} deletes the ${tied} tied to the ${words.run}`]
      : []),
    ...(late > 0 && listing.lateRefusal !== undefined
      ? [`the ${late} made late stay: --sweep-late is refused (${listing.lateRefusal})`]
      : late > 0
        ? [`${sweepTakenBy('--sweep-late', words)} deletes the ${late} made late`]
        : []),
    ...(untied > 0
      ? [
          listing.untied?.refusal !== undefined
            ? `the ${untied} tied to nothing of the ${words.run} now stay: --sweep-untied is refused ` +
              `(${listing.untied.refusal})`
            : `${sweepTakenBy('--sweep-untied', words)} deletes the ${untied} tied to nothing of the ` +
              `${words.run} now`,
        ]
      : []),
    ...(over.length > 0 ? [`no sweep deletes those of ${over.join(', ')}, past its bound`] : []),
  ];
  return [
    `not deleted: ${all}${atLeast} record(s) the ${words.run}'s user created in its window stay, ` +
      `what the target's automation made for the ${words.run} likely` +
      (ofCalls.length > 0
        ? `, or what the ${words.run} wrote itself in a call no answer came for (at most ` +
          `${ofCalls.join(', ')})`
        : '') +
      `: ${listing.found.map((object) => `${object.objectApiName}: ${object.count}`).join(', ')}`,
    ...ways.map((way) => `  ${way}`),
    `  ${sweepTakenBy('--sweep-list', words)} names them first: a record made by hand as that user ` +
      `in the ${words.run}'s window reads as the automation's, so check the names before a sweep`,
  ];
}

/** What the lines of the records sent again for a lock call them, and what those the target took became, by write. */
const LOCK_RESENT_WORDS: Record<
  FrozenSentAgainForALock['write'],
  { what: string; done: string; of: string }
> = {
  insert: { what: 'record(s)', done: 'written', of: 'the inserts' },
  placeholder: { what: 'placeholder(s)', done: 'created', of: 'the placeholders' },
  update: { what: 'update(s)', done: 'written', of: 'the updates' },
  delete: { what: 'purge delete(s)', done: 'deleted', of: "the purge's deletes" },
};

/**
 * A load's records its writer sent again for a lock, per object and write,
 * under a line naming the writes they are: nothing when none met the lock.
 */
function lockResentLines(entries: readonly FrozenSentAgainForALock[]): string[] {
  const lines = entries.flatMap(({ objectApiName, write, rows, written, stillLocked }) => {
    const words = LOCK_RESENT_WORDS[write];
    const line = lockedRowsLine(
      words.what,
      { refused: rows, sentAgain: rows, written, stillLocked, notSentAgain: 0 },
      words.done,
    );
    return line ? [`  ${objectApiName}: ${line}`] : [];
  });
  if (lines.length === 0) return [];
  const kinds = (Object.keys(LOCK_RESENT_WORDS) as Array<FrozenSentAgainForALock['write']>)
    .filter((write) => entries.some((entry) => entry.write === write && entry.rows > 0))
    .map((write) => `of ${LOCK_RESENT_WORDS[write].of}`);
  const named =
    kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} and ${kinds[kinds.length - 1]}` : kinds[0];
  return [`sent again for a record lock, ${named}:`, ...lines];
}

/** What the lines of the calls sent again smaller call each kind of write. */
const SMALLER_CALLS_WORDS: Record<FrozenSmallerCalls['write'], string> = {
  insert: 'inserts',
  update: 'updates',
  delete: "purge's deletes",
};

/**
 * What a limit of the target's automation cost a load, per object and kind
 * of write, in the writer's sentences, under a line naming it: nothing when
 * no limit refused a call. Said in the output channel alone, a load that
 * wrote every record 50 a call read as one that sent them 200 a call. The
 * line holds when nothing went smaller, the day's requests spent or the
 * records refused on their own too, which "sent in smaller calls" did not.
 */
function smallerCallsLines(entries: readonly FrozenSmallerCalls[]): string[] {
  if (entries.length === 0) return [];
  return [
    "large calls refused for a Salesforce limit of the target's automation, tried again in smaller calls within what the day's API requests allow:",
    ...entries.map(
      ({ objectApiName, write, notes }) =>
        `  ${objectApiName}, ${SMALLER_CALLS_WORDS[write]}: ${notes.join(' ')}`,
    ),
  ];
}

/**
 * What a load a cancel or a failure stopped had written per object before it,
 * as its error carries it, under a line naming it: no report follows such a
 * load, and its message said what it created per object and what its purge
 * took as one count. What it still had to write of each, and the lookups and
 * the statuses its records were left without, beside it. Nothing when it wrote
 * nothing.
 */
function writtenBeforeStopLines(
  entries: readonly FrozenWrittenBeforeStop[],
  run: string,
): string[] {
  const lines = entries.flatMap(
    ({
      objectApiName,
      inserted,
      placeholders,
      failed,
      deleted,
      deactivated,
      notSent,
      lookupsLeft = [],
      statusesLeft = 0,
    }) => {
      const parts = [
        ...(inserted > 0 ? [`${inserted} inserted`] : []),
        ...(placeholders > 0 ? [`${placeholders} placeholder(s) created`] : []),
        ...(failed > 0 ? [`${failed} refused by the target`] : []),
        ...(deleted > 0 ? [`${deleted} deleted by the purge`] : []),
        ...(deactivated > 0 ? [`${deactivated} deactivated by the purge`] : []),
        ...(notSent ? [`${notSent} never sent`] : []),
        ...lookupsLeft.map(({ field, records }) => `${field} left to set on ${records}`),
        ...(statusesLeft > 0
          ? [`${statusesLeft} status(es) left to set, the records created still drafts`]
          : []),
      ];
      return parts.length > 0 ? [`  ${objectApiName}: ${parts.join(', ')}`] : [];
    },
  );
  return lines.length > 0 ? [`before the ${run} ended, it had written this:`, ...lines] : [];
}

/**
 * Whether a load ended on an error once it had created records: those are in
 * the target, named in the mapping, and a removal deletes them. One a stop
 * ended says so on its own line. Exported for `checkpointReplay.ts`.
 */
export function brokeAfterCreating(message: Posted): boolean {
  if (message.type !== 'frozen:load:error' || stoppedAnswer(message)) return false;
  const written = message.payload?.writtenPerObject as FrozenWrittenBeforeStop[] | undefined;
  return (written ?? []).some(({ inserted, placeholders }) => inserted + placeholders > 0);
}

/**
 * One line per thing the panel would have shown, for a person reading along.
 * Exported so it can be tested.
 *
 * @param take - What the sweep asked with a reload takes beside what it ties
 *   to the loads it replaces (`--sweep-late`, `--sweep-untied`): its dry run's
 *   list counted none of it as going, and named the option given as the one
 *   that would take it; whether a removal's preview was asked with its sweep;
 *   and the source by the name the line was given it under.
 */
export function messageLines(
  message: Posted,
  take: SweepClassArgs & { source?: string; sweep?: boolean } = {},
  words: FrozenWords = DATASET_WORDS,
): string[] {
  const type = String(message.type ?? '');
  const p = message.payload ?? {};
  /** The request's type as the line names it: `frozen:verify:error`, `replay:verify:error`. */
  const said = type.replace(/^frozen:/, `${words.module}:`);
  /** What went with what a removal took that its run never wrote, in the run's word. */
  const along = words === DATASET_WORDS ? 'load' : 'run';
  if (waitsForAJob(message)) return [String(p.message ?? '')];
  if (
    (type === 'frozen:remove:error' || type === 'frozen:remove:preview:error') &&
    !failsTheStep(message)
  ) {
    return [`nothing to delete: ${String(p.message ?? '')}`];
  }
  if (type === 'frozen:remove:error' && !failsTheStep(message)) {
    return [String(p.message ?? '')];
  }
  if (type === 'frozen:remove:automation:error') return [];
  if (type.endsWith(':error')) {
    // What the sweep asked with a reload deleted before a cancel or a failure
    // ended it, said beside the error: under a message that the load had
    // purged nothing, it was said in the audit trail alone.
    const swept = type === 'frozen:load:error' ? ((p.sweeps as FrozenReloadSweep[]) ?? []) : [];
    // What a load refused for its emails, or for what runs as it writes, was
    // judged on, beside the refusal.
    const emails = type === 'frozen:load:error' ? (p.emails as FrozenLoadEmailsInfo) : undefined;
    const runs =
      type === 'frozen:load:error' ? (p.automation as FrozenLoadAutomationInfo) : undefined;
    // What its mute assigned and took back, once its lease was taken.
    const muted =
      type === 'frozen:load:error' ? (p.mutedAutomation as MutedAutomation | undefined) : undefined;
    // Refused before its first write, the step ends on the line a refused
    // clone, seed or sync ends on, what it was judged on said above it.
    const refused = refusedFirstOf(message);
    return [
      ...(refused
        ? []
        : [`! ${said}: ${String(p.message ?? '')}${p.code ? ` [${String(p.code)}]` : ''}`]),
      ...(runs ? loadAutomationLines(runs, 'the target') : []),
      ...(emails ? loadEmailsLines(emails, 'the target') : []),
      ...(muted ? muteLines(muted, 'the target') : []),
      ...(swept.length > 0
        ? [`before the ${words.run} ended, its sweep had already done this:`]
        : []),
      ...swept.flatMap(({ loadedAt, result, userNames }) => [
        `sweep of the ${words.run} of ${loadedAt}:`,
        ...sweepLines(result, userNames),
      ]),
      // What a load a cancel or a failure stopped wrote per object before
      // it: no report follows it, and its message said what it created per
      // object and what its purge took as one count.
      ...(type === 'frozen:load:error'
        ? writtenBeforeStopLines(
            (p.writtenPerObject as FrozenWrittenBeforeStop[] | undefined) ?? [],
            words.run,
          )
        : []),
      // What a load a cancel or a failure stopped sent again for a lock
      // before it, its inserts' among them: no report follows it, and they
      // were in the writer's log alone.
      ...(type === 'frozen:load:error'
        ? [
            ...lockResentLines(
              (p.sentAgainForALock as FrozenSentAgainForALock[] | undefined) ?? [],
            ),
            // Nor is what a limit of the target's automation cost it.
            ...smallerCallsLines((p.smallerCalls as FrozenSmallerCalls[] | undefined) ?? []),
          ]
        : []),
      ...(refused ? [refusedLine(refused)] : []),
    ];
  }
  switch (type) {
    case 'frozen:select:progress':
      return [selectStepLine(p as unknown as FrozenSelectProgress)];
    case 'frozen:select:response': {
      const s = p.selection as {
        combinations: Array<{ combinationKey: string }>;
        uncovered: Array<{ combinationKey: string; reason: string }>;
        volumetry: {
          total: number;
          budgetMax: number;
          measured: Record<string, number>;
          summed?: true;
        };
        graph?: FrozenGraphCoverage;
        stopped?: FrozenSelectionStop;
        discovery?: FrozenDiscoveryOrigin;
      };
      return [
        `selected ${s.combinations.length} root(s): ${s.combinations.map((c) => c.combinationKey).join(', ')}`,
        ...s.uncovered.map((u) => `  uncovered ${u.combinationKey}: ${u.reason}`),
        ...(s.stopped ? stopLines(s.stopped) : []),
        ...(s.discovery ? [discoveryLine(s.discovery)] : []),
        ...(s.graph ? [graphLine(s.graph)] : []),
        `volumetry ${s.volumetry.total} / ${s.volumetry.budgetMax} record(s)` +
          (s.volumetry.summed
            ? " — each kept root's own records added up: they were not measured together"
            : ''),
        ...Object.entries(s.volumetry.measured)
          .filter(([, n]) => n > 0)
          .map(([name, n]) => `  ${name}: ${n}`),
      ];
    }
    case 'frozen:control:result': {
      const r = p.report as {
        passed: boolean;
        checks: Array<{ name: string; passed: boolean; violations: unknown[] }>;
      };
      return [
        `non-reidentification control: ${r.passed ? 'PASSED' : 'FAILED'}`,
        ...r.checks.map(
          (c) =>
            `  ${c.passed ? 'ok  ' : 'FAIL'} ${c.name}` +
            (c.violations.length > 0 ? ` (${c.violations.length} violation(s))` : ''),
        ),
      ];
    }
    case 'frozen:extract:response': {
      const m = p.manifest as {
        version: string;
        volumetry: { measured: Record<string, number> };
        coverage?: FrozenGraphCoverage & {
          rootsNotRead?: { missing: number; of: number };
          unboundedObjects: string[];
          filesLeftOut?: string[];
          leftToThePlatform?: Array<{ objectApiName: string; note: string }>;
          exclusionCosts?: Array<{ objectApiName: string; note: string }>;
          rowsOfDrafts?: FrozenRowsOfDrafts[];
          requiredLeftEmpty?: string[];
          keptWithoutARule?: string[];
          valuesNotKept?: FrozenValuesNotKept[];
          clearedWithoutARule?: FrozenValuesNotKept[];
          textsCut?: FrozenValuesNotKept[];
          proposedKeepsCleared?: string[];
          encryptedNotKept?: string[];
          encryptedUnread?: string;
          hiddenNames?: string[];
          peopleNotRead?: FrozenPeopleNotRead[];
          archivedActivities?: FrozenArchivedActivities[];
        };
      };
      const discovery = p.discovery as FrozenDiscoveryOrigin | undefined;
      const readAs = readAsLine(p.readAs as ReadAs | undefined, take.source ?? 'the source');
      return [
        `frozen ${String(p.recordCount)} record(s) as version ${m.version} in ${String(p.datasetDir)}`,
        // Read as a user without View All Data, the dataset holds what that user saw.
        ...(readAs !== undefined ? [readAs] : []),
        ...(discovery ? [discoveryLine(discovery)] : []),
        ...(m.coverage ? [graphLine(m.coverage)] : []),
        ...(m.coverage?.rootsNotRead
          ? [
              `${m.coverage.rootsNotRead.missing} of the ${m.coverage.rootsNotRead.of} root ` +
                'records selected could not be read — deleted since, or no longer seen by this ' +
                'user: the dataset goes without them. Run select again to replace them.',
            ]
          : []),
        ...(m.coverage && m.coverage.unboundedObjects.length > 0
          ? [`read without the time bound: ${m.coverage.unboundedObjects.join(', ')}`]
          : []),
        ...((m.coverage?.filesLeftOut ?? []).length > 0
          ? [
              'left out, holding files whose content an extraction does not read: ' +
                (m.coverage?.filesLeftOut ?? []).join(', '),
            ]
          : []),
        ...archivedActivityLines(m.coverage?.archivedActivities),
        // Not in the dataset: no load could write them.
        ...(m.coverage?.leftToThePlatform ?? []).map(
          (left) => `${left.objectApiName}: ${left.note}`,
        ),
        // In the dataset, and not loadable as they are: excludedObjects left
        // out what they need.
        ...(m.coverage?.exclusionCosts ?? []).map((cost) => `${cost.objectApiName}: ${cost.note}`),
        ...(m.coverage?.rowsOfDrafts ?? []).map(
          ({ objectApiName, parent, count }) =>
            `${objectApiName}: ${count} left out, of the ${parent} records in Draft. Discovery ` +
            `stopped before ${objectApiName}, and the extraction read only those of the ${parent} ` +
            'records past Draft, which need them for their status. Raise maxNodes in the ' +
            'configuration, then extract again, to take them all.',
        ),
        // Said now, not at the load that would give or ask a value for each.
        // And how to give each one: run for real, a dry run of the load after
        // it was the first to name requiredFieldDefaults.
        ...((m.coverage?.requiredLeftEmpty ?? []).length > 0
          ? [
              'required in the source and left empty by the rules, on some records or on all: ' +
                `${(m.coverage?.requiredLeftEmpty ?? []).join(', ')}. Where the target requires ` +
                'it too, a load gives a picklist the value declared for it, else the first of ' +
                "the target's list, and says so; for any other field it asks a value. To choose, " +
                'give each a rule that pseudonymizes it rather than clearing it and extract ' +
                'again, or declare its value in requiredFieldDefaults of the configuration, as ' +
                '"requiredFieldDefaults": ' +
                `{${JSON.stringify((m.coverage?.requiredLeftEmpty ?? [])[0])}: "…"}`,
            ]
          : []),
        ...((m.coverage?.keptWithoutARule ?? []).length > 0
          ? [
              `kept without a rule, the platform's own words: ` +
                (m.coverage?.keptWithoutARule ?? []).join(', '),
            ]
          : []),
        ...valuesNotKeptLines(m.coverage?.valuesNotKept),
        ...clearedWithoutARuleLines(m.coverage?.clearedWithoutARule),
        ...textsCutInADatasetLines(m.coverage?.textsCut),
        // Proposed by a draft, kept by no one yet: the dataset holds them empty.
        ...((m.coverage?.proposedKeepsCleared ?? []).length > 0
          ? [
              'cleared, a keep proposed and not approved: ' +
                `${(m.coverage?.proposedKeepsCleared ?? []).join(', ')} — approve them with ` +
                'rules --approve, then extract again',
            ]
          : []),
        // Read masked, the dataset would hold the masks.
        ...((m.coverage?.encryptedNotKept ?? []).length > 0
          ? [
              `not kept, ${leftOutEncrypted(m.coverage?.encryptedUnread)}: ` +
                (m.coverage?.encryptedNotKept ?? []).join(', '),
            ]
          : []),
        ...hiddenFromTheSourceLines(m.coverage?.hiddenNames),
        ...peopleNotReadByAnExtractionLines(m.coverage?.peopleNotRead),
        ...Object.entries(m.volumetry.measured)
          .filter(([, n]) => n > 0)
          .map(([name, n]) => `  ${name}: ${n}`),
      ];
    }
    case 'frozen:load:response': {
      const r = p.report as {
        status: string;
        contactPointsKept?: FrozenContactPointsKept[];
        durationMs: number;
        alignment: {
          excludedObjects: Array<{ objectApiName: string; reason: string }>;
          removals: FieldRemovalLine[];
          adjustments?: FrozenPicklistAdjustment[];
          recordTypeIssues: unknown[];
        };
        placeholders: unknown[];
        requiredDefaults?: DefaultGiven[];
        perObject: Array<{
          objectApiName: string;
          fromFiles: number;
          inserted: number;
          reused: number;
          writtenByThePlatform?: number;
          directRelations?: FrozenPerObjectLoadResult['directRelations'];
          linkedWithout?: FrozenPerObjectLoadResult['linkedWithout'];
          emailsTiedLate?: FrozenPerObjectLoadResult['emailsTiedLate'];
          listPricesLeftOut?: number;
          pricesAtStandard?: number;
          skippedDuplicates: unknown[];
          failed: Array<{ errors?: string[]; error?: string }>;
          sentAgainForALock?: SentAgainForALock;
          writtenWithoutFields?: {
            rows: number;
            fields: Array<{
              field: string;
              refusedBy?: ForgeFieldRefusal;
              reason: string;
              rows: number;
              replacedWith?: string;
              firstOf?: ForgeFirstOf;
              otherForm?: true;
            }>;
          };
        }>;
        sentAgainForALock?: FrozenSentAgainForALock[];
        valuesSetSince?: ForgeLookupsOwed[];
        smallerCalls?: FrozenSmallerCalls[];
        pass2: {
          resolved: number;
          unresolved: Array<{ objectApiName: string; field: string; detail: string }>;
        };
        personContact?: {
          restored: number;
          sent?: Array<{ contactReferenceId: string; detail: string }>;
          unresolved: Array<{ contactReferenceId: string; detail: string }>;
        };
        statuses?: {
          restored: number;
          refused: Array<{ objectApiName: string; status: string; detail: string }>;
        };
        purge: {
          deleted: Record<string, number>;
          alreadyGone?: Record<string, number>;
          deactivated?: Record<string, number>;
          failures: Array<{ objectApiName: string; errors: string[] }>;
          leftUnrecorded?: Record<string, number>;
          keptByThePlatform?: Record<string, number>;
          keptUnderDeactivated?: Record<string, number>;
          othersUnderKept?: FrozenOthersUnderKept;
          cameAlong?: Record<string, { count: number; objects: string[] }>;
        };
        leftToThePlatform?: Array<{ objectApiName: string; note: string }>;
        untypedFeedItems?: Array<{ objectApiName: string; note: string }>;
        heldForExcludedParents?: Array<{ objectApiName: string; note: string }>;
        quotesLeftUnsynced?: Array<{ objectApiName: string; note: string }>;
        keysLeftEmpty?: Array<{ objectApiName: string; note: string }>;
        keysShared?: Array<{ objectApiName: string; note: string }>;
        pricesStoodFor?: Array<{ objectApiName: string; note: string }>;
      };
      const lines = [
        `${words.run}: ${r.status} in ${r.durationMs}ms — ${r.alignment.excludedObjects.length} object(s) ` +
          `excluded, ${r.alignment.removals.length} field removal(s), ` +
          `${r.alignment.recordTypeIssues.length} record type issue(s), ` +
          `${r.placeholders.length} placeholder(s)`,
      ];
      lines.push(...contactPointsKeptLines(r.contactPointsKept));
      // Which, and why: counted only, an object the target takes no insert of
      // read like one the target lacks, and the load's errors named nothing.
      for (const excluded of r.alignment.excludedObjects) {
        lines.push(`  ${excluded.objectApiName}: not ${words.done} — ${excluded.reason}`);
      }
      lines.push(
        ...maybeMasksLines(r.alignment.removals, 'left', words),
        ...picklistsRewrittenLines(
          picklistValuesRewritten(r.alignment.adjustments ?? []),
          'did',
          words.chooseValue,
        ),
        ...defaultsGivenLines(r.requiredDefaults ?? []),
      );
      for (const o of r.perObject) {
        // Linked to what the platform wrote with a record the load inserted
        // — a contact's role, with its opportunity — rather than sent beside it.
        const platform = o.writtenByThePlatform ?? 0;
        lines.push(
          `  ${o.objectApiName}: ${o.inserted} inserted, ${o.reused} reused` +
            (platform > 0
              ? ` (${platform} written by the platform with ${writtenWithWords(o.objectApiName)})`
              : '') +
            `, ${o.skippedDuplicates.length} duplicate(s), ${o.failed.length} failed of ${o.fromFiles}`,
        );
        const first = o.failed[0];
        if (first) lines.push(`      first refusal: ${first.errors?.[0] ?? first.error ?? '?'}`);
        const refused = o.failed.flatMap(({ error, errors }) => errors ?? (error ? [error] : []));
        for (const line of refusalAdviceLines(refused)) lines.push(`      ${line}`);
        // Given the source's fields they lacked, kept as they were, or
        // refused a field: a load that ends with errors for them names them.
        for (const line of loadDirectRelationsLines(o.directRelations)) lines.push(`      ${line}`);
        const without = linkedWithoutNote(o.linkedWithout);
        if (without) lines.push(`      ${without}`);
        for (const note of o.emailsTiedLate?.notes ?? []) lines.push(`      ${note}`);
        for (const line of listPricesLeftOutLines(o.listPricesLeftOut)) lines.push(`      ${line}`);
        for (const line of pricesAtStandardLines(o.pricesAtStandard)) lines.push(`      ${line}`);
        // Sent again after the target could not lock a record, as an
        // Autopilot run's line says them: those it still refused are among
        // the failed, their refusal saying how many times they went.
        const again = o.sentAgainForALock;
        const locked =
          again &&
          lockedRowsLine('record(s)', {
            refused: again.rows,
            sentAgain: again.rows,
            written: again.written,
            stillLocked: again.stillLocked,
            notSentAgain: 0,
          });
        if (locked) lines.push(`      ${locked}`);
      }
      // Never sent: no load could write them, or this dataset cannot say
      // which of them the platform writes itself.
      // Nor sent either: what they cannot go in without is an object
      // excludedObjects leaves out.
      // And a synced quote left unset, which would have taken the products.
      // And what no identity key was looked up for, its key left empty.
      for (const left of [
        ...(r.leftToThePlatform ?? []),
        ...(r.untypedFeedItems ?? []),
        ...(r.heldForExcludedParents ?? []),
        ...(r.quotesLeftUnsynced ?? []),
        ...(r.keysLeftEmpty ?? []),
        ...(r.keysShared ?? []),
        ...(r.pricesStoodFor ?? []),
      ]) {
        lines.push(`  ${left.objectApiName}: ${left.note}`);
      }
      // Refused on the fields the target named, by a validation rule or a
      // restricted picklist of its own among others, and in the target once
      // written again: without them, short of a value the dataset held, or
      // with another one -- the declared picklist rule's, or another form of
      // an address or a number -- short of none. Under one title, a record
      // that holds its field was said to lack it. Each field says which
      // refused it.
      for (const [how, another] of [
        ['without', false],
        ['with another value of', true],
      ] as const) {
        const written = r.perObject.flatMap(({ objectApiName, writtenWithoutFields }) => {
          const fields = (writtenWithoutFields?.fields ?? []).filter(
            ({ otherForm, replacedWith }) =>
              (otherForm === true || replacedWith !== undefined) === another,
          );
          return fields.length > 0 ? [{ objectApiName, fields }] : [];
        });
        if (written.length === 0) continue;
        lines.push(
          `written again ${how} a field the target refused (${written.length} object(s)):`,
        );
        for (const { objectApiName, fields } of written) {
          for (const refused of fields) {
            const { field, refusedBy, reason, rows, replacedWith, otherForm } = refused;
            const instead = otherForm
              ? ' — written in another form that reaches no one'
              : replacedWith === undefined
                ? ''
                : ` — written with "${replacedWith}", ` +
                  (refused.firstOf
                    ? theFirstValue(refused.firstOf)
                    : 'as its picklist rule declares');
            lines.push(
              `  ${objectApiName}.${field}  ${rows} record(s) — ${REFUSED_IT[refusedBy ?? 'validation-rule']}${instead} — ${reason}`,
            );
          }
        }
      }
      lines.push(`pass 2: ${r.pass2.resolved} resolved, ${r.pass2.unresolved.length} unresolved`);
      for (const u of r.pass2.unresolved.slice(0, 5)) {
        lines.push(`  ${u.objectApiName}.${u.field}: ${u.detail}`);
      }
      // A person account's contact: linked to the one the platform wrote
      // with its account, sent as a contact of its own where it wrote none,
      // or neither, and why. The Load tab says all three, and the command
      // said none. A dataset with no person account has none.
      const personContact = r.personContact;
      const sent = personContact?.sent ?? [];
      if (
        personContact &&
        personContact.restored + sent.length + personContact.unresolved.length > 0
      ) {
        lines.push(
          `person contacts: ${personContact.restored} linked, ${sent.length} sent as contacts ` +
            `of their own, ${personContact.unresolved.length} not linked`,
        );
        for (const s of sent.slice(0, 5)) {
          lines.push(`  ${s.contactReferenceId} sent: ${s.detail}`);
        }
        for (const u of personContact.unresolved.slice(0, 5)) {
          lines.push(`  ${u.contactReferenceId}: ${u.detail}`);
        }
      }
      if (r.statuses && r.statuses.restored + r.statuses.refused.length > 0) {
        lines.push(
          `statuses applied after insert: ${r.statuses.restored}, refused ${r.statuses.refused.length}`,
        );
        for (const f of r.statuses.refused.slice(0, 5)) {
          lines.push(`  ${f.objectApiName} → ${f.status}: ${f.detail}`);
        }
      }
      // What the target lets no one delete, the purge deactivates: counted as
      // deleted only, a purge that took nothing else printed no line at all.
      const total = (counts: Record<string, number>): number =>
        Object.values(counts).reduce((a, b) => a + b, 0);
      const deleted = total(r.purge.deleted);
      const deactivated = total(r.purge.deactivated ?? {});
      const gone = alreadyGoneNote(r.purge);
      if (deleted + deactivated + r.purge.failures.length > 0 || gone !== '') {
        lines.push(
          `purge of earlier ${words.run}s: ${deleted} deleted, ${deactivated} deactivated, ` +
            `${r.purge.failures.length} failed${gone}`,
        );
        for (const f of r.purge.failures.slice(0, 5)) {
          lines.push(`  ${f.objectApiName}: ${f.errors[0] ?? '?'}`);
        }
      }
      // What the purge's deletes took along that the loads did not write:
      // a contact a trigger made with an account of a load went with it unsaid.
      for (const [objectApiName, came] of Object.entries(r.purge.cameAlong ?? {})) {
        lines.push(
          `  ${objectApiName}: also deleted ${came.count} record(s) the ${words.run}s did not write that ` +
            `came with their records, made as they wrote: ${came.objects.join(', ')}`,
        );
      }
      // A load recorded before loads kept what they created cannot say which
      // of its records it linked: what it may have linked stays, and is named.
      const left = Object.entries(r.purge.leftUnrecorded ?? {});
      if (left.length > 0) {
        lines.push(
          'left in place, of a load recorded before loads kept what they created — it may have linked them:',
        );
        for (const [objectApiName, count] of left) lines.push(`  ${objectApiName}: ${count}`);
      }
      // Never sent to be deleted: refused, they ended every reload with errors.
      const kept = Object.entries(r.purge.keptByThePlatform ?? {});
      if (kept.length > 0) {
        lines.push('kept by the purge, the platform does not delete them:');
        for (const [objectApiName, count] of kept) lines.push(`  ${objectApiName}: ${count}`);
      }
      // Each reload leaves one more copy of these: said on the purge's line alone, never here.
      const beside = Object.entries(r.purge.keptUnderDeactivated ?? {});
      if (beside.length > 0) {
        lines.push(
          'kept by the purge beside what the reload inserted, records of an object it deactivates hanging from them:',
        );
        for (const [objectApiName, count] of beside) lines.push(`  ${objectApiName}: ${count}`);
        lines.push(...othersUnderKeptLines(r.purge.othersUnderKept));
      }
      // The updates — pass 2, the statuses, the purge's — the purge's
      // deletes and the placeholders the writer sent again for a lock, per
      // object, as those of the inserts are said under their object's line:
      // in the writer's log alone, a load whose updates, purge or
      // placeholders met the lock read as one that never met it. Those still
      // refused are among their step's refusals.
      lines.push(...lockResentLines(r.sentAgainForALock ?? []));
      // The calls a limit of the target's automation refused, sent again smaller.
      lines.push(...smallerCallsLines(r.smallerCalls ?? []));
      lines.push(...valuesSetSinceLines(r.valuesSetSince));
      // What the target's automation made for each load replaced, swept
      // around the purge as a removal of that load sweeps it.
      for (const swept of (p.report as { sweeps?: FrozenReloadSweep[] }).sweeps ?? []) {
        lines.push(
          `sweep of the ${words.run} of ${swept.loadedAt}:`,
          ...sweepLines(swept.result, swept.userNames),
        );
        // Kept unasked, they end no reload partial: the load stays recorded
        // for the sweep that is asked to take them.
        const changed = swept.result.objects.reduce((sum, o) => sum + o.keptChanged, 0);
        const during = swept.result.objects.some((o) => (o.keptChangedDuring ?? 0) > 0);
        if (changed > 0) {
          lines.push(
            `  ${changed} record(s) kept, changed since that ${words.run}` +
              `${during ? ', or by someone else while it was still writing' : ''}: ` +
              (words === DATASET_WORDS
                ? 'load --reload --sweep --include-changed, or remove --sweep --include-changed, '
                : `${words.remove} --sweep --include-changed `) +
              'deletes them',
          );
        }
      }
      const muted = (p.report as { mutedAutomation?: MutedAutomation }).mutedAutomation;
      if (muted) lines.push(...muteLines(muted, 'the target'));
      // What the target ran as it wrote, which it was told to write through.
      const ran = (p.report as { automation?: FrozenLoadAutomationInfo }).automation;
      if (ran) lines.push(...loadAutomationLines(ran, 'the target'));
      // What its gate made of the emails of what still ran as it wrote.
      const emails = (p.report as { emails?: FrozenLoadEmailsInfo }).emails;
      if (emails) lines.push(...loadEmailsLines(emails, 'the target'));
      // And of the API requests it took of the target.
      const api = (p.report as { apiRequests?: FrozenLoadApiRequests }).apiRequests;
      if (api) lines.push(loadApiRequestsLine(api, 'the target'));
      lines.push(
        ...frozenRecordTypeLines(
          (p.report as { recordTypesGiven?: RecordTypeGiven[] }).recordTypesGiven,
          false,
        ),
      );
      return lines;
    }
    case 'frozen:load:preview:response': {
      const plan = p.plan as {
        contactPointsKept?: FrozenContactPointsKept[];
        mode: { pilot: boolean; reload: boolean };
        perObject: Array<{
          objectApiName: string;
          fromFiles: number;
          toInsert: number;
          reusedByKeys: number;
          reusedFromCatalog: number;
          writtenByThePlatform?: number;
          listPricesLeftOut?: number;
          pricesAtStandard?: number;
          relationsToGive?: FrozenLoadPlanObject['relationsToGive'];
          fieldsDropped: number;
          picklistsRewritten: number;
          notSent: number;
          emailRelationsWithoutAddress?: number;
          emailRelationsTiedToNobody?: number;
          toPurge: number;
          toDeactivate: number;
          validationRules?: Array<{ name: string; message: string; field?: string }>;
          validationRulesOnChange?: string[];
          lookupFilters?: Array<{ field: string; referenceTo: string[]; records: number }>;
        }>;
        excludedObjects: Array<{ objectApiName: string; reason: string }>;
        removals: FieldRemovalLine[];
        picklistValuesRewritten?: FrozenPicklistValuesRewritten[];
        placeholders: Array<{
          objectApiName: string;
          field: string;
          placeholderObjectApiName: string;
          affectedRecords: number;
          validationRules?: Array<{ name: string; message: string; field?: string }>;
        }>;
        requiredDefaults: DefaultGiven[];
        personContacts: number;
        earlierLoads: number;
        leftUnrecorded?: Record<string, number>;
        keptByThePlatform?: Record<string, number>;
        keptUnderDeactivated?: Record<string, number>;
        othersUnderKept?: FrozenOthersUnderKept;
        heldForExcludedParents?: Array<{ objectApiName: string; note: string }>;
        quotesLeftUnsynced?: Array<{ objectApiName: string; note: string }>;
        keysLeftEmpty?: Array<{ objectApiName: string; note: string }>;
        keysShared?: Array<{ objectApiName: string; note: string }>;
        pricesStoodFor?: Array<{ objectApiName: string; note: string }>;
        validationRulesUnread?: string;
      };
      const sum = (pick: (o: (typeof plan.perObject)[number]) => number): number =>
        plan.perObject.reduce((total, o) => total + pick(o), 0);
      const lines = [
        `dry run${plan.mode.pilot ? ' (pilot)' : ''}${plan.mode.reload ? ` (${words.again})` : ''}: ` +
          `${sum((o) => o.toInsert)} record(s) to insert, ` +
          `${sum((o) => o.reusedByKeys + o.reusedFromCatalog + (o.writtenByThePlatform ?? 0))} to link, ` +
          `${sum((o) => o.notSent)} not sent` +
          (plan.mode.reload
            ? `, ${sum((o) => o.toPurge)} to delete and ${sum((o) => o.toDeactivate)} to deactivate ` +
              `of ${plan.earlierLoads} earlier ${words.run}(s)`
            : '') +
          ' — nothing written',
        ...contactPointsKeptLines(plan.contactPointsKept),
      ];
      for (const o of plan.perObject) {
        const parts = [
          `${o.toInsert} to insert`,
          o.reusedByKeys > 0 ? `${o.reusedByKeys} found by identity keys` : '',
          o.reusedFromCatalog > 0 ? `${o.reusedFromCatalog} found in the catalog` : '',
          // Linked once their parent is in, as the load's own line says them.
          (o.writtenByThePlatform ?? 0) > 0
            ? `${o.writtenByThePlatform} to link (written by the platform with ${writtenWithWords(o.objectApiName)})`
            : '',
          o.fieldsDropped > 0 ? `${o.fieldsDropped} field(s) dropped` : '',
          o.picklistsRewritten > 0 ? `${o.picklistsRewritten} picklist value(s) rewritten` : '',
          o.notSent > 0 ? `${o.notSent} not sent` : '',
          o.toPurge > 0 ? `${o.toPurge} to delete` : '',
          o.toDeactivate > 0 ? `${o.toDeactivate} to deactivate` : '',
        ].filter(Boolean);
        lines.push(`  ${o.objectApiName}: ${parts.join(', ')} of ${o.fromFiles}`);
        if (o.relationsToGive) {
          const { records, fields } = o.relationsToGive;
          lines.push(
            `      an update would give ${records} of them the source's fields ` +
              `${records === 1 ? 'it lacks' : 'they lack'}: ${fields.join(', ')}`,
          );
        }
        if (o.objectApiName === TASK && (o.writtenByThePlatform ?? 0) > 0) {
          lines.push("      an update would give each of them the source's fields");
        }
        for (const line of listPricesLeftOutLines(o.listPricesLeftOut)) lines.push(`      ${line}`);
        for (const line of pricesAtStandardLines(o.pricesAtStandard)) lines.push(`      ${line}`);
        for (const [count, missing] of [
          [o.emailRelationsWithoutAddress, 'address'],
          [o.emailRelationsTiedToNobody, 'target'],
        ] as const) {
          if (count) {
            lines.push(`      ${leftToThePlatformNote(count, emailRelationUntied(missing))}`);
          }
        }
      }
      for (const excluded of plan.excludedObjects) {
        lines.push(`  ${excluded.objectApiName}: not ${words.done} — ${excluded.reason}`);
      }
      lines.push(
        ...maybeMasksLines(plan.removals, 'would leave', words),
        ...picklistsRewrittenLines(plan.picklistValuesRewritten ?? [], 'would', words.chooseValue),
      );
      for (const held of [
        ...(plan.heldForExcludedParents ?? []),
        ...(plan.quotesLeftUnsynced ?? []),
        ...(plan.keysLeftEmpty ?? []),
        ...(plan.keysShared ?? []),
        ...(plan.pricesStoodFor ?? []),
      ]) {
        lines.push(`  ${held.objectApiName}: ${held.note}`);
      }
      for (const placeholder of plan.placeholders) {
        lines.push(
          `placeholder for ${placeholder.objectApiName}.${placeholder.field}: ` +
            `${placeholder.affectedRecords} record(s)`,
        );
      }
      lines.push(...defaultsGivenLines(plan.requiredDefaults));
      if (plan.personContacts > 0) {
        lines.push(
          `${plan.personContacts} person account contact(s) go in with their account, not counted above`,
        );
      }
      const left = Object.entries(plan.leftUnrecorded ?? {});
      if (left.length > 0) {
        lines.push(
          'left in place, of a load recorded before loads kept what they created — it may have linked them:',
        );
        for (const [objectApiName, count] of left) lines.push(`  ${objectApiName}: ${count}`);
      }
      const kept = Object.entries(plan.keptByThePlatform ?? {});
      if (kept.length > 0) {
        lines.push('left in place by the purge, the platform does not delete them:');
        for (const [objectApiName, count] of kept) lines.push(`  ${objectApiName}: ${count}`);
      }
      const beside = Object.entries(plan.keptUnderDeactivated ?? {});
      if (beside.length > 0) {
        lines.push(
          'left in place by the purge beside what the reload inserts, records of an object it deactivates hanging from them:',
        );
        for (const [objectApiName, count] of beside) lines.push(`  ${objectApiName}: ${count}`);
        lines.push(...othersUnderKeptLines(plan.othersUnderKept));
      }
      // What a preview cannot evaluate, beside what it counts: run on a client
      // sandbox, three loads in a row were each refused by the next rule.
      const ruleLine = (rule: { name: string; message: string; field?: string }): string =>
        `  ${rule.name}${rule.field ? ` (${rule.field})` : ''}${rule.message ? ` — ${rule.message}` : ''}`;
      const ruled = plan.perObject.filter((o) => (o.validationRules?.length ?? 0) > 0);
      for (const o of ruled) {
        lines.push(
          `${o.objectApiName}: ${o.validationRules?.length ?? 0} active validation rule(s) of the ` +
            'target, which a preview cannot evaluate — a record one of them refuses is counted to insert:',
        );
        for (const rule of o.validationRules ?? []) lines.push(ruleLine(rule));
      }
      // The lookup filters of what it inserts, which only the write meets:
      // run on the trap org, one refused six contacts a dry run counted.
      for (const o of plan.perObject) {
        const filters = o.lookupFilters ?? [];
        if (filters.length === 0) continue;
        lines.push(
          `${o.objectApiName}: ${filters.length} lookup filter(s) of the target, which a preview ` +
            'cannot check — a record whose lookup it refuses is refused, and what hangs from it: ' +
            filters
              .map((f) => `${f.field} (${f.referenceTo.join(' or ')}, ${f.records} record(s))`)
              .join(', '),
        );
      }
      // Named, not listed: run on a large client sandbox, the preview listed
      // fourteen rules of one object, most of them guards no insert meets.
      for (const o of plan.perObject) {
        const onChange = o.validationRulesOnChange ?? [];
        if (onChange.length === 0) continue;
        lines.push(
          `${o.objectApiName}: ${onChange.length} rule(s) left out — their formula holds only on a ` +
            'change of a record (ISCHANGED, PRIORVALUE, NOT(ISNEW())), which an insert never is: ' +
            onChange.join(', '),
        );
      }
      // A placeholder goes in with its name alone, and one refused stops the load.
      const placeholderRules = new Map(
        plan.placeholders
          .filter((p) => (p.validationRules?.length ?? 0) > 0)
          .map((p) => [p.placeholderObjectApiName, p.validationRules ?? []]),
      );
      for (const [objectApiName, rules] of placeholderRules) {
        lines.push(
          `placeholder of ${objectApiName}: ${rules.length} active validation rule(s) of the target, ` +
            'which a preview cannot evaluate — a placeholder one of them refuses stops the load:',
        );
        for (const rule of rules) lines.push(ruleLine(rule));
      }
      if (plan.validationRulesUnread) {
        lines.push(
          `the target's validation rules could not be listed (${plan.validationRulesUnread}): ` +
            'any of them may refuse a record counted to insert',
        );
      }
      // What the target runs as the load would write, which it asks about.
      const runs = (p.plan as { automation?: FrozenLoadAutomationInfo }).automation;
      if (runs) lines.push(...loadAutomationLines(runs, 'the target'));
      // What the load's gate would make of the emails of what still runs.
      const emails = (p.plan as { emails?: FrozenLoadEmailsInfo }).emails;
      if (emails) lines.push(...loadEmailsLines(emails, 'the target'));
      // And of the API requests it would take of the target.
      const api = (p.plan as { apiRequests?: FrozenLoadApiRequests }).apiRequests;
      if (api) lines.push(loadApiRequestsLine(api, 'the target'));
      // And of the data storage its records would take, as its gate measures it.
      const storage = (p.plan as { storage?: FrozenLoadStorageInfo }).storage;
      if (storage) lines.push(loadStorageLine(storage, 'the target'));
      return lines;
    }
    case 'frozen:verify:result': {
      const v = p.verdict as {
        status: string;
        checks: FrozenPostLoadCheck[];
        manifestNotWritten?: string;
      };
      const notMade = checksNotMade(v.checks);
      return [
        // Passed is of the checks made: with one that was not, it is not said.
        v.status === 'passed' && notMade.length > 0
          ? 'verification: NOT FULLY CHECKED — nothing amiss in what was checked, ' +
            `${notMade.join(' and ')} ${notMade.length === 1 ? 'was' : 'were'} not`
          : `verification: ${v.status.toUpperCase()}`,
        ...v.checks.map((c) => {
          const said = checkInWords(c, words);
          const found = c.notChecked ? '--  ' : c.passed ? 'ok  ' : 'FAIL';
          return `  ${found} ${said.name}: ${said.detail}`;
        }),
        ...(v.manifestNotWritten !== undefined
          ? [`  the verdict could not be written into the manifest: ${v.manifestNotWritten}`]
          : []),
      ];
    }
    case 'frozen:remove:response': {
      const r = p.result as FrozenRemovalResult;
      const unchecked = [...new Set(r.objects.flatMap((o) => o.unchecked))];
      // A sweep alone took none of the load's records: only its own lines are said.
      const alone = r.sweep !== undefined && r.objects.length === 0;
      return [
        // The sweep ran first, before the load's records went.
        ...(r.sweep ? sweepLines(r.sweep, r.userNames) : []),
        // Then, around them, the sweep of each other load it swept with it.
        ...(r.otherLoadSweeps ?? []).flatMap(({ loadedAt, result, userNames }) => [
          `sweep of the ${words.run} of ${loadedAt}:`,
          ...sweepLines(result, userNames),
        ]),
        ...(alone
          ? []
          : [
              `removal: ${r.status.toUpperCase()}` +
                (r.leftBy ? ` — of what the removal of ${r.leftBy} left` : ''),
            ]),
        ...r.objects.flatMap((o) => [
          `  ${o.objectApiName}: ${removalCounts(o, words.run) || 'nothing'} of ${o.planned}${platformCopiesWords(o)}`,
          ...keptLines(o, namedIn(r.userNames), 'went', words.run),
          // What went with them that the load never wrote: made by hand since,
          // or with its records, by the target's automation as it wrote.
          ...tookAlongLines(o, along),
          ...reasonLines(o.reasons),
          ...(o.filesLeft && o.filesLeft.count > 0
            ? [`      ${filesLeftLine(o.filesLeft, words.run)}`]
            : []),
        ]),
        ...uncheckedLines(unchecked),
        // Never sent to be deleted, and never counted refused.
        ...keptByThePlatformLine(r.keptByThePlatform),
        // What kept records of the load for records that stay, or for some the
        // automation likely made under them, and what takes them.
        ...automationHeldLines(r.objects, {
          sweep: r.sweep !== undefined,
          includeChanged: r.includeChanged,
          of: words.run,
        }),
        ...(r.mutedAutomation ? muteLines(r.mutedAutomation, 'the target') : []),
      ];
    }
    case 'frozen:remove:sweep:response': {
      // A reload's: the sweep of each load it replaces, as its removal lists
      // it, read before the reload deletes anything, as a --sweep-list is.
      const loads = p.loads as FrozenReloadSweepListing[] | undefined;
      if (loads) {
        return loads.flatMap(({ loadedAt, listing }) => [
          `sweep of the ${words.run} of ${loadedAt}:`,
          ...sweepListingLines(listing, 'the target org', take, true),
        ]);
      }
      // A removal's: the load's, then each other load it sweeps with it.
      const others = (p.otherLoads as FrozenReloadSweepListing[] | undefined) ?? [];
      if (others.length > 0) {
        return [
          { loadedAt: String(p.loadedAt), listing: p.listing as ForgeSweepListing },
          ...others,
        ].flatMap(({ loadedAt, listing }) => [
          `sweep of the ${words.run} of ${loadedAt}:`,
          ...sweepListingLines(listing, 'the target org', take, true),
        ]);
      }
      return sweepListingLines(p.listing as ForgeSweepListing, 'the target org', take, true);
    }
    case 'frozen:remove:preview:response':
      return removalPreviewLines(p.preview as FrozenRemovalPreview, words, take.sweep);
    case 'frozen:status:response':
      return [JSON.stringify(p.status, null, 2)];
    case 'frozen:rules:draft:response':
      return rulesDraftLines(p as unknown as FrozenRulesDraftResult);
    case 'frozen:rules:approve:response':
      return rulesApproveLines(p as unknown as FrozenRulesApproveResult);
    // The panel's other notifications are of its page.
    case 'notification':
      return p.code === 'FROZEN_SAS_IN_HOME_REPOSITORY' ? [`warning: ${String(p.message)}`] : [];
    default:
      return [];
  }
}

/**
 * What `remove --preview` prints without --json. Exported so it can be tested.
 *
 * @param sweep - Whether the preview was asked with its sweep.
 */
export function removalPreviewLines(
  preview: FrozenRemovalPreview,
  words: FrozenWords = DATASET_WORDS,
  sweep = false,
): string[] {
  const lines = [
    'preview: what a removal would do; nothing was deleted' +
      (preview.leftBy ? ` — of what the removal of ${preview.leftBy} left` : ''),
  ];
  lines.push(
    ...previewObjectLines(preview.objects, {
      includeChanged: preview.includeChanged,
      userNames: preview.userNames,
      of: words.run,
    }),
  );
  lines.push(...keptByThePlatformLine(preview.keptByThePlatform));
  // Each under the code the removal is refused with, where the handler gave one for each.
  const codes = preview.refusalCodes;
  preview.refusals.forEach((message, at) => {
    lines.push(
      codes?.length === preview.refusals.length
        ? wouldBeRefusedLine({ code: codes[at], message }, 'a removal')
        : `a removal would be refused: ${message}`,
    );
  });
  lines.push(...heldByAutomationNotes(preview.objects, { sweep, of: words.run }), PREVIEW_UNREAD);
  const next = previewNextLine(
    (codes ?? []).map((code) => ({ code, message: '' })),
    words.run,
  );
  if (preview.objects.length > 0 && next) lines.push(next);
  return lines;
}

/** A dataset as an environment pins it: its folder, its digest and its version. */
export interface FrozenAnswerDataset {
  dir: string;
  /** `sha256:` and 64 hexadecimal digits: see `frozenDatasetDigest`. */
  digest: string;
  version?: string;
}

/** Verify's verdict, as an environment reads it: the whole, and per object. */
export interface FrozenAnswerVerdict {
  /** What the checks made found; `PASSED` with some under `notChecked` is not of them all. */
  status: 'PASSED' | 'PARTIAL' | 'FAILED' | 'UNSTABLE';
  /** The checks that were not made, by name, each neither passed nor failed. Absent when all were. */
  notChecked?: Array<FrozenPostLoadCheck['name']>;
  objects: Array<
    Omit<FrozenObjectVerdict, 'status'> & {
      verdict: 'PASSED' | 'FAILED';
    }
  >;
}

/**
 * What a step prints with --json: what the panel would have received
 * (`posted`), and beside it what an environment reads of the step, each
 * where the step has it.
 */
export interface FrozenAnswer {
  tool: 'sandforge-frozen';
  step: string;
  posted: readonly Posted[];
  /** The dataset a step froze, loaded or verified. */
  dataset?: FrozenAnswerDataset;
  /** The file in the sas naming the records the loads into the target created. */
  mapping?: string;
  /**
   * Per object, what the step counted; for a removal, with what it took
   * along that the load never wrote, where it took any: added or changed
   * since (`tookAlong`), or come with its records (`cameAlong`), and what it
   * keeps apart: see {@link keptApartJson}. Of a load stopped part way, what
   * it never sent (`notSent`), and left to set (`lookupsLeft`, `statusesLeft`).
   */
  objects?: Array<
    Record<
      string,
      | string
      | number
      | string[]
      | { count: number; objects: string[] }
      | ForgeRedatedByAutomation
      | NonNullable<FrozenWrittenBeforeStop['lookupsLeft']>
    >
  >;
  /**
   * Of a removal and its preview: whether the records changed since the load,
   * and what was added under them since, went too (`--include-changed`).
   */
  includeChanged?: boolean;
  /**
   * Of a removal and its preview: the names of the users their counts name —
   * read as the target's automation (`redatedByAutomation`), or, of a
   * preview, who changed the records since —, by Id. Absent when none is named.
   */
  userNames?: Record<string, string>;
  /** Verify's verdict, and the one a load chains after it. */
  verdict?: FrozenAnswerVerdict;
  /** How a load or a removal ended: a load's `partial` once the verification it chains did not pass. */
  status?: string;
  /** Set on a removal's preview: nothing was deleted. */
  preview?: true;
  /** What a dry run or a removal's preview says a real run would be refused for. */
  refusals?: string[];
  /**
   * Of a load's dry run, the code a real load is refused with for each of
   * `refusals`, in their order: the words alone, a pipeline could not tell
   * them apart.
   */
  refusalCodes?: string[];
  /**
   * Of a dry run or a preview asked to mute: what a real load or removal would
   * assign, silence, leave running and lift beside; of a removal that muted,
   * what it did.
   */
  mutedAutomation?: MutedAutomation;
  /** The plan that is made from. */
  mutePlan?: MutePlan;
  /**
   * Of a load, per object, the record type the target gave what it created
   * without one, as read back; of a dry run, what the describe says it gives.
   */
  recordTypesGiven?: RecordTypeGiven[];
  /**
   * Of a load and its dry run, the real addresses and phone numbers the
   * dataset holds, frozen by a version that kept them. Absent when it holds none.
   */
  contactPointsKept?: FrozenContactPointsKept[];
  /**
   * The checkpoint a load took of what it writes before its first write
   * (`--checkpoint-first`), kept or deleted once it wrote nothing; of a dry
   * run, what a real load's would hold and cost.
   */
  checkpoint?: RunCheckpointEstimate | RunCheckpointInfo;
}

/** What an answer is built from beside what was posted. */
export interface FrozenAnswerContext {
  /** The dataset the configuration points a load at; none for a checkpoint replayed. */
  datasetDir?: string;
  /** The sas of the configuration. */
  sasDir: string;
  /** The target, by the id it is registered under. */
  targetOrgId?: string;
  /** What the step itself says a real run would be refused for. */
  refusals?: readonly string[];
  /** The code of each of `refusals`, in their order, where the step knows them all. */
  refusalCodes?: readonly string[];
  /** Of a dry run or a preview asked to mute, what a real step's mute would do. */
  mute?: { mutedAutomation: MutedAutomation; mutePlan: MutePlan };
  /** The checkpoint the load took first, or of a dry run, the one a real load would take. */
  checkpoint?: RunCheckpointEstimate | RunCheckpointInfo;
}

/** A dataset's folder, digest and version, or undefined when no dataset is there. */
async function datasetOf(dir: string): Promise<FrozenAnswerDataset | undefined> {
  const manifest = join(dir, 'manifest.json');
  if (!existsSync(manifest)) return undefined;
  try {
    const digest = await frozenDatasetDigest(dir);
    const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown };
    return { dir, digest, ...(typeof version === 'string' ? { version } : {}) };
  } catch {
    return undefined;
  }
}

/**
 * The file of the sas naming what the loads into the target created: its
 * own, or the one file a sas kept before mappings were kept per org, which
 * the target's loads are read from while it has none of its own.
 */
function mappingFileOf(sasDir: string, targetOrgId: string): string {
  const { orgId } = sasFilesOf(sasDir, targetOrgId, targetOrgId);
  const own = join(sasDir, referenceIdMappingFileName(orgId));
  const single = join(sasDir, 'referenceid-mapping.json');
  return !existsSync(own) && existsSync(single) ? single : own;
}

/**
 * Of one object's records, what a removal says apart: those changed while the
 * load still wrote or only dated anew, of the ones it keeps as changed, those
 * it reads as the target's automation's, and what goes from under the kept
 * ones. Each only where there are some.
 */
function keptApartJson(
  object: Pick<
    ForgeUndoObjectResult,
    | 'keptChangedDuring'
    | 'keptRedated'
    | 'redatedByAutomation'
    | 'takenUnderKept'
    | 'heldUnread'
    | 'heldByRefused'
    | 'refusedHolders'
  >,
): Partial<typeof object> {
  const { keptChangedDuring, keptRedated, redatedByAutomation, takenUnderKept, heldUnread } =
    object;
  const { heldByRefused, refusedHolders } = object;
  return {
    ...(keptChangedDuring ? { keptChangedDuring } : {}),
    ...(keptRedated ? { keptRedated } : {}),
    ...(redatedByAutomation ? { redatedByAutomation } : {}),
    ...(takenUnderKept ? { takenUnderKept } : {}),
    ...(heldUnread ? { heldUnread } : {}),
    ...(heldByRefused ? { heldByRefused, refusedHolders: refusedHolders ?? [] } : {}),
  };
}

/** A verdict as an environment reads it. */
function verdictAnswer(verdict: FrozenVerifyVerdict): FrozenAnswerVerdict {
  const notMade = checksNotMade(verdict.checks);
  return {
    status: verdict.status.toUpperCase() as FrozenAnswerVerdict['status'],
    ...(notMade.length > 0 ? { notChecked: notMade } : {}),
    objects: (verdict.objects ?? []).map(({ status, ...counts }) => ({
      ...counts,
      verdict: status === 'passed' ? 'PASSED' : 'FAILED',
    })),
  };
}

/**
 * What a step prints with --json, from what it posted and where its
 * configuration points: the dataset with its digest for extract, load and
 * verify; the mapping for load, verify and remove; per object what the step
 * counted; the verdict per object; what a dry run or a preview says a run
 * would be refused for. Exported so it can be tested.
 */
export async function frozenAnswer(
  step: string,
  posted: readonly Posted[],
  context: FrozenAnswerContext,
): Promise<FrozenAnswer> {
  const last = (type: string): Record<string, unknown> | undefined =>
    posted.filter((message) => message.type === type).at(-1)?.payload;
  const mapping = context.targetOrgId
    ? mappingFileOf(context.sasDir, context.targetOrgId)
    : undefined;
  const answer: FrozenAnswer = { tool: 'sandforge-frozen', step, posted };
  const refusals: string[] = [];
  /** The code of each of `refusals`, while each has one. */
  const refusalCodes: string[] = [];
  const withDataset = async (dir: string | undefined): Promise<void> => {
    if (dir === undefined) return;
    const dataset = await datasetOf(dir);
    if (dataset) answer.dataset = dataset;
  };
  switch (step) {
    case 'extract': {
      const extracted = last('frozen:extract:response');
      if (!extracted) break;
      await withDataset(
        typeof extracted.datasetDir === 'string' ? extracted.datasetDir : context.datasetDir,
      );
      const measured =
        (extracted.manifest as { volumetry?: { measured?: Record<string, number> } } | undefined)
          ?.volumetry?.measured ?? {};
      answer.objects = Object.entries(measured)
        .filter(([, records]) => records > 0)
        .map(([objectApiName, records]) => ({ objectApiName, records }));
      break;
    }
    case 'load': {
      await withDataset(context.datasetDir);
      const report = last('frozen:load:response')?.report as FrozenLoadReportInfo | undefined;
      const plan = last('frozen:load:preview:response')?.plan as FrozenLoadPlanInfo | undefined;
      const recordTypesGiven = report ? report.recordTypesGiven : plan?.recordTypesGiven;
      if (recordTypesGiven) answer.recordTypesGiven = recordTypesGiven;
      const kept = (report ?? plan)?.contactPointsKept;
      if (kept) answer.contactPointsKept = kept;
      if (report) {
        answer.mapping = report.mappingPath;
        answer.objects = report.perObject.map((o) => ({
          objectApiName: o.objectApiName,
          fromFiles: o.fromFiles,
          inserted: o.inserted,
          reused: o.reused,
          duplicates: o.skippedDuplicates.length,
          failed: o.failed.length,
        }));
      } else if (plan) {
        if (mapping) answer.mapping = mapping;
        answer.objects = plan.perObject.map((o) => ({
          objectApiName: o.objectApiName,
          fromFiles: o.fromFiles,
          toInsert: o.toInsert,
          toLink: o.reusedByKeys + o.reusedFromCatalog + (o.writtenByThePlatform ?? 0),
          notSent: o.notSent,
          toPurge: o.toPurge,
          toDeactivate: o.toDeactivate,
        }));
      }
      if (report) answer.status = report.status;
      // What a load a cancel or a failure stopped wrote per object before
      // it: no report follows it, and its English message alone said it.
      const error = report ? undefined : last('frozen:load:error');
      const writtenBeforeStop = (error?.writtenPerObject ?? []) as FrozenWrittenBeforeStop[];
      if (writtenBeforeStop.length > 0) {
        answer.objects = writtenBeforeStop.map((object) => ({ ...object }));
      }
      // How it ended, and the mapping a removal reads: a load stopped — Ctrl-C,
      // a SIGTERM —, or one an error ended once it had written.
      if (error?.code === 'LOAD_CANCELLED' || writtenBeforeStop.length > 0) {
        answer.status = error?.code === 'LOAD_CANCELLED' ? 'cancelled' : 'failure';
        if (mapping) answer.mapping = mapping;
      }
      const verdict = last('frozen:verify:result')?.verdict as FrozenVerifyVerdict | undefined;
      if (verdict) answer.verdict = verdictAnswer(verdict);
      break;
    }
    case 'verify': {
      const verdict = last('frozen:verify:result')?.verdict as FrozenVerifyVerdict | undefined;
      // The dataset of the load verified: the one whose manifest the verdict went into.
      await withDataset(verdict?.manifestPath ? dirname(verdict.manifestPath) : context.datasetDir);
      if (mapping) answer.mapping = mapping;
      if (verdict) answer.verdict = verdictAnswer(verdict);
      break;
    }
    case 'remove': {
      if (mapping) answer.mapping = mapping;
      const result = last('frozen:remove:response')?.result as FrozenRemovalResult | undefined;
      const preview = last('frozen:remove:preview:response')?.preview as
        | FrozenRemovalPreview
        | undefined;
      if (posted.some(waitsForAJob)) answer.status = 'partial';
      if (result) {
        answer.status = result.status;
        if (result.mutedAutomation) answer.mutedAutomation = result.mutedAutomation;
        answer.objects = result.objects.map((o) => ({
          objectApiName: o.objectApiName,
          planned: o.planned,
          deleted: o.deleted,
          alreadyGone: o.alreadyGone,
          keptChanged: o.keptChanged,
          keptDependents: o.keptDependents,
          refused: o.refused,
          notReached: o.notReached ?? 0,
          notVisible: o.notVisible ?? 0,
          ...keptApartJson(o),
          // What went along that the load never wrote: said in the panel's
          // answer alone, a script reading these counts did not see it.
          ...(o.tookAlong ? { tookAlong: o.tookAlong } : {}),
          ...(o.cameAlong ? { cameAlong: o.cameAlong } : {}),
        }));
        // What the removal was asked, beside what it did: a script told
        // `tookAlong` per object could not tell from the root whether the
        // records changed since were asked for.
        answer.includeChanged = result.includeChanged;
        if (result.userNames) answer.userNames = result.userNames;
      } else if (preview) {
        answer.preview = true;
        answer.includeChanged = preview.includeChanged;
        answer.objects = preview.objects.map((o) => ({
          objectApiName: o.objectApiName,
          planned: o.planned,
          toDelete: o.toDelete,
          alreadyGone: o.alreadyGone,
          changedSince: o.changedSince,
          keptChanged: o.keptChanged,
          ...(o.keptDependents !== undefined ? { keptDependents: o.keptDependents } : {}),
          undeletable: o.undeletable,
          notVisible: o.notVisible,
          unread: o.unread,
          ...keptApartJson(o),
          ...(o.tookAlong ? { tookAlong: o.tookAlong } : {}),
          ...(o.cameAlong ? { cameAlong: o.cameAlong } : {}),
        }));
        if (Object.keys(preview.userNames).length > 0) answer.userNames = preview.userNames;
        refusals.push(...preview.refusals);
        if (preview.refusalCodes?.length === preview.refusals.length) {
          refusalCodes.push(...preview.refusalCodes);
        }
      }
      break;
    }
  }
  refusals.push(...(context.refusals ?? []));
  if (context.refusalCodes?.length === (context.refusals ?? []).length) {
    refusalCodes.push(...(context.refusalCodes ?? []));
  }
  if (refusals.length > 0) answer.refusals = refusals;
  // Given only when each refusal has its code.
  if (refusals.length > 0 && refusalCodes.length === refusals.length) {
    answer.refusalCodes = refusalCodes;
  }
  if (context.mute) Object.assign(answer, context.mute);
  if (context.checkpoint) answer.checkpoint = context.checkpoint;
  return answer;
}

/** A message the handler posted, as a step reads it. */
export type FrozenPosted = Posted;

/**
 * A step run on a checkpoint replayed into another org rather than on the
 * project's dataset (`sandforge checkpoint replay`, `checkpointReplay.ts`):
 * the same load, its dry run, its verification and its removal, through the
 * same handler and the same gates, each request naming the checkpoint
 * (`replay`). No configuration of the project is read or saved, and what its
 * loads wrote is kept in the folder of the checkpoint's replays.
 */
export interface FrozenReplayRun {
  /** The checkpoint, as the requests name it; for a load and its dry run, what it is asked. */
  request: FrozenReplayRequest;
  /** Where the checkpoint is looked for, and its replays kept. */
  stores: FrozenReplayStores;
  /** The store its checkpoint is read from: a mark of the other org is read there too. */
  storeRoot: string;
  /** The folder of the checkpoint's replays: its mapping, its counting contract. */
  folder: ReplayFolder;
  /** The file the audit trail of the replays is kept in. */
  auditStore: string;
  words: FrozenWords;
  /** The refusal a message says of a replay, with its code: said and answered as the step's. */
  refusalOf(message: FrozenPosted): RunRefusal | undefined;
  /**
   * A message's words, as a replay says them: what the handler words for a
   * load, told by its code and what its payload names beside it.
   */
  reword(code: string | undefined, message: string, payload?: Record<string, unknown>): string;
  /** What the replay says of a message, around the lines a load would say of it. */
  lines(message: FrozenPosted, lines: string[]): string[];
  /** The question asked before a replay writes, of what its dry run counted. */
  question(plan: FrozenLoadPlanInfo): string;
  /**
   * What a dry run says last, once every refusal it found is said: the line
   * that runs the replay, which a refused dry run does not give — typed as it
   * was given, it met the same refusal, or wrote what it was refused for.
   */
  dryRunEnd(refused: readonly RunRefusal[]): string[];
  /** What --json prints: the replay's own answer, made of the load's. */
  answer(
    answer: FrozenAnswer,
    ending: { exit: number; ended?: true; refused?: RunRefusal; targetOrgId?: string },
  ): Record<string, unknown>;
}

/**
 * A check of the verification in the words of what ran: the verifier names
 * what a load wrote, and a replay, which goes through the load, is none.
 * Exported so it can be tested.
 */
export function checkInWords(
  check: { name: string; detail: string },
  words: FrozenWords,
): { name: string; detail: string } {
  if (words === DATASET_WORDS) return check;
  return {
    name: check.name === 'load' ? words.run : check.name,
    detail: check.detail
      .replace(/\bThe load\b/g, `The ${words.run}`)
      .replace(/\bthe load\b/g, `the ${words.run}`)
      .replace(/\bnot loaded\b/g, `not ${words.done}`)
      .replace(/\bnot loadable\b/g, `not ${words.run}able`),
  };
}

/** Run one step; exported so its parsing can be tested. */
export async function main(argv: string[] = process.argv): Promise<void> {
  await runFrozen(parseArgs(argv), undefined, argv.slice(2));
}

/**
 * Run one step as the line settled it: of the project's dataset, or of the
 * checkpoint `replay` names. Exported for `sandforge checkpoint replay`.
 */
export async function runFrozen(
  args: CliArgs,
  replay?: FrozenReplayRun,
  lineTyped: readonly string[] = [],
): Promise<void> {
  const t0 = Date.now();
  // On stderr with --json, where stdout carries the JSON alone. Dropped there,
  // a configuration the schema refused, and the guard's refusal, exited 1
  // with nothing said on either.
  const log = (line: string): void => {
    process[args.json ? 'stderr' : 'stdout'].write(`${saidList(line)}\n`);
  };
  const words = replay?.words ?? DATASET_WORDS;

  // A replay reads no configuration of the project, and keeps what its loads
  // wrote in the folder of the checkpoint's replays, made by its first load.
  const config: Record<string, unknown> = replay
    ? {}
    : (JSON.parse(readFileSync(args.configPath ?? '', 'utf8')) as Record<string, unknown>);
  // The folders the line names win over the configuration's: the handler is
  // given them with it, and reads, writes and keeps there.
  if (!replay && args.sasDir !== undefined) config.sasDir = args.sasDir;
  if (!replay && args.datasetDir !== undefined) config.datasetDir = args.datasetDir;
  const sasDir = replay
    ? replay.folder.dir
    : typeof config.sasDir === 'string'
      ? config.sasDir
      : join(homedir(), '.sandforge-sas');
  // A sas inside the repository is refused before it is made: made first, it
  // and the store kept in it were written there before the handler's guard
  // refused them. Inside another one, only to a step that adds to it.
  const sasRefused = replay
    ? undefined
    : (sasInRepositoryRefusal(sasDir) ?? newSasInRepositoryRefusal(sasDir, args.step));
  if (sasRefused) {
    process.stderr.write(`${refusedLine(sasRefused)}\n`);
    process.exit(FAILED_EXIT);
  }
  // A dataset inside it too, under the same code, by the steps that read or
  // write it: refused by the handler alone, it ended as the panel's error,
  // with no `refused` and no line naming its code.
  const datasetRefused =
    !replay &&
    (args.step === 'extract' || args.step === 'load' || args.step === 'verify') &&
    typeof config.datasetDir === 'string'
      ? datasetInRepositoryRefusal(config.datasetDir)
      : undefined;
  if (datasetRefused) {
    process.stderr.write(`${refusedLine(datasetRefused)}\n`);
    process.exit(FAILED_EXIT);
  }
  // Its owner's alone when this run makes it (`sasFolder.ts`): a sas it is
  // given that is there keeps its mode, the default one is shut.
  if (!replay) makeSasFolderSync(sasDir);
  const configStore = fileConfigStore(
    replay ? replay.auditStore : (args.storePath ?? join(sasDir, 'cli-store.json')),
  );

  const orgs = new Map<string, KnownOrg>();
  const conns = new Map<string, Connection>();
  const sessions = new Map<string, { session: SfOrg; typed: TypedOrg }>();
  const sourceOrgId = args.source ? await registerOrg(args.source, orgs) : undefined;
  const targetOrgId = args.target
    ? await registerOrg(args.target, orgs, conns, sessions)
    : undefined;
  // The mark the editor keeps of the target, a sandbox: its handler then
  // judges the step as it does for the panel.
  const known = targetOrgId === undefined ? undefined : orgs.get(targetOrgId);
  const staged =
    known?.org.orgType === 'Sandbox' && (await orgMarkedStaging(known.org.id, replay?.storeRoot));
  if (staged) known.org.staging = true;

  // What the panel would have received, printed instead of posted — but for
  // what a step reads for itself.
  const posted: Posted[] = [];
  let failed = false;
  let quiet = false;
  // The records counted before the load now asked for: an environment holds it
  // to its plan's count, a replay to its own dry run's. A bound typed is none.
  let countedBefore = !replay && relayHoldsToItsPlan() ? args.maxTotal : undefined;
  const handler = new FrozenDatasetHandler({
    log: () => undefined,
    broker: {
      postToWebview: (message: Posted) => {
        if (message.type === 'frozen:load:progress') return;
        // A replay's refusals in its own words, wherever they are read after,
        // and a load's past a count taken before it.
        if (String(message.type).endsWith(':error') && message.payload) {
          const code = message.payload.code;
          const said = String(message.payload.message ?? '');
          if (replay) {
            message.payload.message = replay.reword(
              typeof code === 'string' ? code : undefined,
              said,
              { ...message.payload, countedBefore },
            );
          } else if (code === 'MAX_RECORDS') {
            message.payload.message = loadPastItsBound(said, countedBefore);
          }
        }
        posted.push(message);
        if (failsTheStep(message)) failed = true;
        // What refuses a replay before it reads or writes — its checkpoint,
        // the other org, the data it holds — is the step's refusal, said with
        // its code as a refused load says its own.
        const refused = replay?.refusalOf(message);
        if (refused) {
          stepRefused ??= refused;
          refusals.push(refused);
        }
        if (quiet) return;
        // What a load's dry run is refused for by its configuration, or by a
        // dataset that is not whole, is said once, on the line a load would be
        // refused on (`previewTheLoad`).
        if (!replay && refusedInPreview(message)) return;
        const lines = refused ? [refusedLine(refused)] : messageLines(message, args, words);
        // Once a stop came, the load's answer that it stopped is the stop's
        // own lines to say: run for real, a Ctrl-C just after "loading
        // into…" read three times, once as "! frozen:load:error: The load
        // was cancelled… [LOAD_CANCELLED]". What it wrote before it stopped
        // is still said; an error of another code is no echo of the stop,
        // and still reads as one.
        const said =
          interrupted !== undefined && stoppedAnswer(message)
            ? lines.filter((line) => !line.startsWith('! '))
            : lines;
        for (const line of replay ? replay.lines(message, said) : said) log(line);
      },
    },
    orgManager: {
      getOrg: (id: string) => orgs.get(id)?.org,
      getAllOrgs: () => [...orgs.values()].map(({ org }) => org),
    },
    orgRegistry: { getCredentials: async (id: string) => orgs.get(id)?.credentials },
    configStore,
    infraServices: {
      productionGuard: commandLineGuard(log, args.target ?? args.source ?? 'the org'),
      piiDetector: new PIIDetector(),
    },
    // Built rather than stubbed: every message the handler posts carries one.
    nextId: () => `cli-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  } as never);
  // Where a replay finds its checkpoint and keeps what it wrote.
  if (replay) handler.setReplayStores(replay.stores);

  // What the target's flows create, which a sweep looks at: read as the panel
  // reads it, through Forge's reader.
  const targetConn = targetOrgId ? conns.get(targetOrgId) : undefined;
  // The checkpoint a load takes of what it writes before its first write: by
  // this command, once the load may write and before the handler takes the
  // mute's lease, kept or deleted by what the load reports. A dry run says
  // what it would hold and cost. It reads the target through a connection of
  // its own. A replay's is named as a replay's.
  const target = targetOrgId ? sessions.get(targetOrgId) : undefined;
  const checkpoints: CommandCheckpoints | undefined =
    args.checkpointFirst && target
      ? commandCheckpoints({
          module: replay ? 'replay' : 'frozen',
          operationId: `sandforge-frozen-load-${t0}`,
          request: args.checkpointFirst,
          session: target.session,
          org: {
            id: target.typed.id,
            orgType: target.typed.orgType,
            ...(target.typed.edition !== undefined ? { edition: target.typed.edition } : {}),
          },
          connect: makeConn,
          journalDir: journalDirOf(),
          say: log,
        })
      : undefined;
  if (targetConn) handler.setTargetAutomation(targetAutomationReader(targetConn));
  // Relayed by an environment, which mutes nothing, a load's refusals offer no mute.
  handler.setMuteOffered(relayTakes('--mute-automation'));
  handler.setRemovalReads(givenBackHere);
  // The salt from the environment, or the file given; none is made up here.
  handler.setSaltKeeper(commandLineSaltKeeper(process.env, args.saltFile));
  // The other command lines' runs, and the loads of another sas into the org.
  if (args.target) {
    handler.setOtherModuleRuns(commandLineOtherRuns(args.target, undefined, sasMarkOf(sasDir)));
  }

  // The extraction, the load and the removal are listed while they run, as in
  // the extension: what Ctrl-C stops them through, as the panel's Cancel does.
  // A load stopped so is recorded in the sas with what it wrote, which
  // `remove` takes back; killed outright, it left the records it had written
  // and no record of them. A second Ctrl-C ends the process at once. A
  // SIGTERM — a CI job cancelled or timed out — or a SIGHUP stops it the same way.
  const registry = new BackgroundOperationRegistry();
  handler.setRegistry(registry);
  /** The request the handler has, which a Ctrl-C before its run started cancels. */
  let underWay: string | undefined;
  /** The take of the checkpoint asked first, while it reads: what a Ctrl-C stops then. */
  let taking: AbortController | undefined;
  /** Whether a Ctrl-C stopped that take: nothing of it kept, nothing written. */
  let stoppedTaking = false;
  /** Whether a load or a removal waits on its question: nothing is written yet, and no lease taken. */
  let asking = false;
  /**
   * Whether the load was sent: before, it reads — what a reload replaces,
   * what fires as its purge deletes, its checkpoint — and writes nothing. A
   * dry run is never sent.
   */
  let loadSent = false;
  /**
   * Whether the load is over and the command records it: among the loads
   * into the target (`frozen-loads.ndjson`), and its checkpoint settled.
   */
  let recording = false;
  /**
   * Whether the removal's question was answered, or needed no answer: from
   * there it deletes. Before, it reads — the load's records, what a sweep
   * takes, what fires as they go — and deletes nothing.
   */
  let removing = false;
  let interrupted: StopSignal | undefined;
  const interrupt = (signal: StopSignal): void => {
    interrupted = signal;
    // At its question, nothing was sent: said so on the question's line,
    // ended first, and the step ends there.
    if (asking) {
      const ended = endQuestionLine();
      process.stderr.write(
        `${ended ? '' : '\n'}${saidLine(stoppedAtItsQuestionLine(args.step, words))}\n`,
      );
      process.exit(stopExitCode(signal));
    }
    // Over, the load is recorded before the command ends. Ended at once, it
    // was missing from the index another sas's sweep reads, which `remove`
    // of that sas then refused to sweep past, and the checkpoint taken first
    // stayed open, neither kept nor deleted.
    if (recording) {
      sayInterrupted(
        `the ${words.run} is over, and the command ends once what it wrote is recorded`,
        signal,
      );
      return;
    }
    // Before it is sent, a load reads: it stops after the read under way and
    // goes no further, neither to its question nor to its first write. It
    // said "says what it wrote" there, nothing written.
    const reading = args.step === 'load' && !loadSent;
    // So does a removal before its question: it said "says what it wrote"
    // there, nothing deleted.
    const readingToRemove = args.step === 'remove' && !removing;
    sayInterrupted(
      reading
        ? `the ${args.dryRun ? 'dry run' : words.run} stops after the call under way, before it ` +
            'writes anything'
        : readingToRemove
          ? `the ${args.preview ? 'preview' : 'removal'} stops after the call under way, before ` +
            'it deletes anything'
          : args.step === 'remove'
            ? 'the removal stops after the call under way, and says what it deleted'
            : `the ${args.step === 'load' ? words.run : args.step} stops after the call under way, ` +
              'and says what it wrote',
      signal,
    );
    // The checkpoint taken first stops between two reads and keeps nothing.
    if (taking) {
      taking.abort();
      return;
    }
    for (const operation of registry.getRunning()) registry.abort(operation.operationId);
    if (underWay) registry.cancelBeforeStart(underWay);
    // Nothing under way — a question on the terminal, a read of the
    // target of its own: nothing was written.
    if (!underWay || asking) process.exit(stopExitCode(signal));
  };
  const releaseStop = onStopSignal(interrupt);
  /** The dataset the configuration points a load at; none of a replay, which converts its checkpoint. */
  const datasetDir = replay
    ? undefined
    : typeof config.datasetDir === 'string'
      ? config.datasetDir
      : join(sasDir, 'dataset');
  /** What a dry run says the load would be refused for, beside its plan, each with its code. */
  const refusals: RunRefusal[] = [];
  /** Say what a load's dry run would be refused for, under the code a real load is refused with. */
  const wouldRefuse = (said: RunRefusal): void => {
    const refused = replay
      ? { code: said.code, message: replay.reword(said.code, said.message) }
      : said;
    refusals.push(refused);
    log(wouldBeRefusedLine(refused, `a ${words.run}`));
  };
  /**
   * What the requests of a replay name beside the org: the checkpoint and
   * what it is asked, for a load and its dry run; the checkpoint, for a
   * verification, of the choices it was last replayed with; the checkpoint
   * alone, for a removal, which reads what the replay wrote and never the
   * checkpoint. Nothing for the project's dataset.
   */
  const sourceOf = (kind: 'load' | 'verify' | 'removal'): Record<string, unknown> => {
    if (!replay) return {};
    const { organizationId, checkpointId, config: given } = replay.request;
    if (kind === 'load') return { replay: replay.request };
    if (kind === 'verify') {
      return { replay: { organizationId, checkpointId, ...(given ? { config: given } : {}) } };
    }
    return { replay: { organizationId, checkpointId } };
  };
  /**
   * What a removal's preview says it would be refused for as its records go,
   * by code, and what refused a removal before its first delete.
   */
  const removalRefusals: RunRefusal[] = [];
  /** What a removal that deletes in a sandbox marked Staging is refused for until it is answered. */
  const stagedRemoval = (): RunRefusal | undefined =>
    staged && !args.acceptStaging ? stagingRefusal(args.target ?? '', 'removal') : undefined;
  /** The same of a replay, asked whatever it writes there, as the page has the org's name typed. */
  const stagedReplay = (plan: FrozenLoadPlanInfo | undefined): RunRefusal | undefined =>
    replay && staged && !args.acceptStaging && plan && loadPlanRecords(plan) > 0
      ? stagingRefusal(args.target ?? '', 'replay')
      : undefined;
  /** What refused the step itself before its first write, with its code. */
  let stepRefused: RunRefusal | undefined;
  /** How a removal's preview, or its --sweep-list, ends: as the removal, or the sweep, would. */
  let readEnd: PreviewEnd = { exit: DONE_EXIT };
  /** What a dry run or a preview asked to mute says a real step's mute would do. */
  let dryRunMute: FrozenAnswerContext['mute'];
  /** What the dry run of a load ends on. */
  let loadVerdict: DryRunVerdict | undefined;
  /** The checkpoint the load took first, or of a dry run, what a real load's would hold and cost. */
  let checkpointAnswer: FrozenAnswerContext['checkpoint'];
  /**
   * Of a removal without --sweep, what a sweep would take once the load's
   * records went, read as --sweep-list reads it, when it found any.
   */
  let notSwept: ForgeSweepListing | undefined;
  /** The calls the loads into the target had under way as they stopped, as `remove` said them. */
  let loadCalls: { calls: LoadCalls; readsALoad: boolean; now: number } | undefined;
  /** Whether the org may still be running one of them: what a removal read of it is not all yet. */
  let callRunning = false;
  /** The calls this step settled at the person's word, which no step names again. */
  const settledNow: InFlightCall[] = [];
  /** Whether a removal leaves a call or a job of the loads open with nothing else left, or a preview says it would. */
  let callsLeftOpen = false;
  /** The Bulk API jobs of the loads this step read back by their ids, each said on its line. */
  let jobsRead: LoadJobRead[] = [];
  const jobsSaid = (): Set<string> => new Set(jobsRead.map((job) => job.job));
  /**
   * The calls under `inFlightCall`, `otherCalls` and `unrecordedCalls`, as
   * `remove` said them; a call this step settled at your word, under
   * `inFlightCall` with `settled` and `by`, when it names no other; and the
   * Bulk API jobs still unanswered under `jobsUnanswered`, those the word
   * settles under `unreadJobs` too, and those settled under `jobsSettled`.
   */
  const callsJson = () => {
    const said = loadCalls
      ? loadCallJson(loadCalls.calls, loadCalls.readsALoad, jobsSaid(), loadCalls.now)
      : {};
    return {
      ...said,
      ...(said.inFlightCall === undefined && settledNow.length > 0
        ? inFlightCallJson(settledNow[0])
        : {}),
      ...(jobsRead.length > 0 ? jobsJson(jobsRead) : {}),
    };
  };
  /**
   * What a step prints on stdout with --json: what the panel would have
   * received, and beside it what an environment reads of the step.
   */
  const emit = async (
    ended?: true,
    exit: number = Number(process.exitCode ?? DONE_EXIT),
  ): Promise<void> => {
    if (!args.json) return;
    const refused = [...refusals, ...removalRefusals];
    const [firstRefused] = lostSessionFirst(stepRefused ? [stepRefused] : []);
    const answered = await frozenAnswer(args.step, posted, {
      ...(datasetDir !== undefined ? { datasetDir } : {}),
      sasDir,
      ...(targetOrgId ? { targetOrgId } : {}),
      ...(refused.length > 0
        ? {
            refusals: refused.map(({ message }) => message),
            refusalCodes: refused.map(({ code }) => code),
          }
        : {}),
      ...(dryRunMute ? { mute: dryRunMute } : {}),
      ...(checkpointAnswer ? { checkpoint: checkpointAnswer } : {}),
    });
    // A preview ended nothing: its exit code says it, and the calls it names.
    const answer = callsLeftOpen && !args.preview ? { ...answered, status: 'partial' } : answered;
    const shown = replay
      ? {
          ...replay.answer(answer, {
            exit,
            ...(ended ? { ended } : {}),
            ...(firstRefused ? { refused: firstRefused } : {}),
            ...(targetOrgId ? { targetOrgId } : {}),
          }),
          ...(notSwept ? { notSwept } : {}),
          ...callsJson(),
        }
      : {
          ...answer,
          // A load's dry run, beside `refusals` and `refusalCodes`: the keys
          // a dry run of a seed, a sync or a clone says them under.
          ...(args.step === 'load' && args.dryRun ? wouldBeRefusedJson(refusals) : {}),
          ...(notSwept ? { notSwept } : {}),
          ...callsJson(),
          ...(firstRefused ? { refused: firstRefused } : {}),
          ...(ended ? { ended } : {}),
        };
    process.stdout.write(`${JSON.stringify(shown, null, 2)}\n`);
  };

  const send = async (type: string, payload: Record<string, unknown>): Promise<boolean> => {
    const id = `cli-${type}-${Date.now()}`;
    underWay = id;
    try {
      return await handler.handle({ id, type, payload } as never);
    } finally {
      underWay = undefined;
    }
  };
  let ran: 'through' | 'ended';
  try {
    ran = await runStep();
  } finally {
    releaseStop();
  }
  if (ran === 'ended' && !interrupted) {
    // The configuration refused, a load or a removal declined, nothing to
    // remove: said already, and nothing more is — but on stdout with --json,
    // which printed nothing a parser could read.
    if (failed) process.exitCode = FAILED_EXIT;
    else if (callsLeftOpen || callRunning) process.exitCode = PARTIAL_EXIT;
    await emit(true);
    return;
  }
  // A step that had answered was through: a stop that came as the command
  // recorded what it wrote kept nothing from it, and it ends as it is.
  if (interrupted && !frozenWentThrough(args.step, posted)) {
    await emit(undefined, stopExitCode(interrupted));
    // A load said what it wrote by what it posted once sent.
    const step = args.preview
      ? 'preview'
      : args.step === 'load' && args.dryRun
        ? 'dry run'
        : args.step;
    const left = frozenLoadLeft(posted);
    const wrote =
      args.step === 'load'
        ? loadSent && (left === 'perhaps' ? left : left === 'records')
        : args.step === 'remove'
          ? removing
          : true;
    process.stderr.write(
      `${stoppedTaking ? CHECKPOINT_STOPPED_WORDS : saidLine(frozenInterruptedLine(step, wrote, words))}\n`,
    );
    process.exitCode = stopExitCode(interrupted);
    return;
  }
  // A verification FAILED, PARTIAL or UNSTABLE, and a load that completed
  // with errors, exited 0: only an error message failed the step. A dry run
  // a load would be refused after fails it too, and so does the preview of a
  // removal that would be: by what the handler read, or for what fires.
  if (args.step === 'remove' && args.preview) {
    readEnd = frozenPreviewEnd(posted, { running: callRunning, of: words.run });
  }
  // Nor is a removal, or its list, all of it while the org may still be running
  // a call, or with one it leaves open.
  const running =
    args.step === 'remove' && (callRunning || callsLeftOpen) ? PARTIAL_EXIT : DONE_EXIT;
  const ended = worstExit([readEnd.exit, running, frozenStepExit(args.step, posted)]);
  const wouldRefuseIt = [...refusals, ...previewedRefusals(posted), ...removalRefusals];
  endWith(dryRunExit(args.preview ? wouldRefuseIt : refusals, failed ? FAILED_EXIT : ended));
  if (args.json) await emit();
  else log(`done in ${elapsedSince(t0)}ms`);
  if (readEnd.line !== undefined && !failed && wouldRefuseIt.length === 0) log(readEnd.line);
  if (interrupted) {
    const what = { load: words.run, remove: 'removal', verify: 'verification' }[
      args.step as string
    ];
    process.stderr.write(`${saidLine(stopCutNothingLine(`the ${what ?? args.step}`))}\n`);
  }
  if (loadVerdict !== undefined) sayDryRunVerdict(loadVerdict, log);

  /**
   * What the target runs as records of a load go, read as `asked` and said as
   * a removal says it before its first delete: a mute asked for is planned, and
   * nothing assigned. Why the step goes no further without --accept-automation.
   */
  async function automationOfDeletes(asked: Record<string, unknown>): Promise<{
    steps?: ForgeRemovalSteps;
    planned?: Pick<ReturnType<typeof planMute>, 'plan' | 'automation' | 'planned'>;
    refusal?: string;
    /** The code of what refuses the step, beside its words. */
    code?: string;
  }> {
    await send('frozen:remove:automation', { ...asked, ...sourceOf('removal') });
    const payload = (type: string): Record<string, unknown> | undefined =>
      posted.find((m) => m.type === type)?.payload;
    const read = payload('frozen:remove:automation:response') as
      | { automation: ForgeTargetAutomation; steps: ForgeRemovalSteps; purge?: ForgeRemovalSteps }
      | undefined;
    // A reload's purge and its sweep, each named with what it deletes.
    const swept = Array.isArray(asked.sweptObjects) ? (asked.sweptObjects as string[]) : [];
    const own = read?.purge && swept.length > 0 ? read.purge : undefined;
    // A preview or a dry run plans it as the step does, asking the target:
    // refused on a production org, or for a user who cannot assign permission
    // sets, as the step is before anything else. Planned from the read alone,
    // a preview said the mute was planned and refused nothing, and the removal
    // then ended MUTE_NO_RIGHT. A real step's handler refuses it itself.
    const prepared =
      read && args.muteAutomation
        ? targetConn && (args.preview || args.dryRun)
          ? await prepareMute(muteOrgOf(targetConn), read.automation, {
              writes: removalStepsWrites(read.steps),
            })
          : planMute(read.automation, removalStepsWrites(read.steps))
        : undefined;
    const planned = prepared && !('refused' in prepared) ? prepared : undefined;
    const { lines, refusal } = removalAutomation(
      {
        read: read?.automation ?? {
          unread: String(payload('frozen:remove:automation:error')?.message),
        },
        steps: own ?? read?.steps ?? {},
        ...(planned ? { mute: { automation: planned.automation, muted: planned.planned } } : {}),
      },
      args.target ?? '',
      asked.reload === true ? words.againSubject.purge : 'removal',
      own ? { delete: swept } : undefined,
    );
    for (const line of lines) log(line);
    const refused =
      prepared && 'refused' in prepared
        ? prepared.refused
        : refusal !== undefined && !args.acceptAutomation
          ? { code: 'AUTOMATION_NOT_ACCEPTED', message: refusal }
          : undefined;
    return {
      ...(read ? { steps: read.steps } : {}),
      ...(planned ? { planned } : {}),
      ...(refused ? { refusal: refused.message, code: refused.code } : {}),
    };
  }

  /**
   * Refuse the load for the checkpoint it takes first, nothing written: its
   * line names the code, and with --json the answer carries it, as a load
   * refused for its purge says it. It said "Nothing was written." alone.
   */
  function refuseTheLoad(message: string): void {
    stepRefused = { code: CHECKPOINT_REFUSED, message };
    refusals.push(stepRefused);
    log(refusedLine(stepRefused));
    failed = true;
  }

  /**
   * The loads into the target a removal may be asked of, as the page reads
   * them: the one it takes next, then one a call alone is left of. Of a
   * replay, read from the mapping of the checkpoint's replays into the org,
   * which its folder keeps by the Organization Id the command line registers
   * the org under.
   */
  async function loadsOffered(): Promise<LoadRecords[]> {
    if (replay) {
      if (targetOrgId === undefined) return [];
      const orgId = targetOrgId;
      const loads = await replay.stores.replays
        .mappingStoreOf(replay.folder, orgId)
        .loadsToTakeBack();
      return loadsShown(loads, DEFAULT_ROBUSTNESS_CONFIG.bulk.threshold).map((load) => ({
        ...load,
        orgId,
      }));
    }
    quiet = true;
    await send('frozen:status', {});
    quiet = false;
    const status = posted.filter((m) => m.type === 'frozen:status:response').at(-1)?.payload
      ?.status as { loadRecords?: LoadRecords[] } | undefined;
    return (status?.loadRecords ?? []).filter((load) => load.orgId === targetOrgId);
  }

  /** The load into the target a removal takes next; undefined with none. */
  async function targetRecords(): Promise<LoadRecords | undefined> {
    return (await loadsOffered()).find((load) => !load.forItsCall);
  }

  /**
   * {@link automationOfDeletes} of a reload's purge: of what the loads before it
   * left in the target, none of which a pilot purges, and what a sweep asked
   * with it deletes. Undefined with nothing left to purge or sweep.
   *
   * @param sweptObjects - The objects the sweep's list says it deletes records of.
   */
  async function purgeAutomation(
    sweptObjects: readonly string[] = [],
  ): Promise<Awaited<ReturnType<typeof automationOfDeletes>> | undefined> {
    if (!args.reload || args.pilot) return undefined;
    const records = await targetRecords();
    if (!records || (records.created.length === 0 && sweptObjects.length === 0)) return undefined;
    return automationOfDeletes({
      targetOrgId,
      loadedAt: records.loadedAt,
      reload: true,
      ...(sweptObjects.length > 0 ? { sweptObjects } : {}),
    });
  }

  /**
   * What the sweep asked with a reload would take, listed and said per load
   * it replaces, read only: the objects it deletes records of, what fires on
   * which the dry run and the reload read with the purge's. Nothing without a
   * load into the target; undefined when the list could not be read, which
   * its error says and which fails the step.
   */
  async function reloadSweepObjects(): Promise<string[] | undefined> {
    const records = await targetRecords();
    if (!records) return [];
    log(`reading what a sweep of ${args.target} would delete for the loads a reload replaces…`);
    const before = posted.length;
    await send('frozen:remove:sweep', {
      targetOrgId,
      loadedAt: records.loadedAt,
      reload: true,
      ...sourceOf('removal'),
    });
    const answered = posted.slice(before);
    if (answered.some((m) => m.type === 'frozen:remove:sweep:error')) return undefined;
    const listed = answered.filter((m) => m.type === 'frozen:remove:sweep:response').at(-1)?.payload
      ?.loads as FrozenReloadSweepListing[] | undefined;
    return [...new Set((listed ?? []).flatMap(({ listing }) => sweepTakenObjects(listing, args)))];
  }

  /**
   * What the sweep asked with a removal would take, listed and said for the
   * load and each other load it sweeps with it, read only: the objects it
   * deletes records of, what fires on which a preview reads with the load's
   * own. Undefined when the list could not be read, which its error says.
   */
  async function removalSweepObjects(loadedAt: string): Promise<string[] | undefined> {
    log(`reading what a sweep of ${args.target} would delete…`);
    const before = posted.length;
    await send('frozen:remove:sweep', {
      targetOrgId,
      loadedAt,
      take: sweepTakeOf(args),
      ...sourceOf('removal'),
    });
    const answered = posted.slice(before);
    if (answered.some((m) => m.type === 'frozen:remove:sweep:error')) return undefined;
    const listings = listedSweeps(answered);
    return [...new Set(listings.flatMap((listing) => sweepTakenObjects(listing, args)))];
  }

  /**
   * What a load would do, read from the target and nothing written: its
   * plan, said, and each refusal a real load would meet, under its code —
   * its count, what runs as it writes, its emails, its requests, a reload's
   * purge and sweep, its mute. A dry run is this alone; a replay says it
   * before it asks, and is held to what it counted.
   *
   * @param estimateCheckpoint - Say what the checkpoint asked first would
   *   hold and cost: a dry run's, which a real load reads again before it takes it.
   * @returns The plan; undefined when the target was not read.
   */
  async function previewTheLoad(
    estimateCheckpoint: boolean,
  ): Promise<FrozenLoadPlanInfo | undefined> {
    // Nothing is written: nothing to confirm.
    log(
      `reading what ${replay ? `a replay of ${words.source}` : 'a load'} into ${args.target}` +
        `${args.pilot ? ' (pilot)' : ''} would do…`,
    );
    await send('frozen:load:preview', {
      targetOrgId,
      ...sourceOf('load'),
      ...(args.pilot ? { pilot: true } : {}),
      ...(args.reload ? { reload: true } : {}),
      // What is taken back before the reload runs holds none of its records then.
      ...(args.goneFirst !== undefined ? { goneFirst: goneFirstIdsOf(args.goneFirst) } : {}),
      ...(args.writeEncrypted ? { writeEncrypted: true } : {}),
      // What its gate on the emails judges as the load would: the mute
      // planned, nothing assigned, and the accord given or not.
      ...(args.muteAutomation ? { muteAutomation: true } : {}),
      ...(args.acceptEmails ? { acceptEmails: true } : {}),
      // And its question on what runs as it writes, accepted or not.
      ...(args.acceptAutomation ? { acceptAutomation: true } : {}),
    });
    // The load's own count gate, said of the plan it would be held to.
    const plan = posted.find((m) => m.type === 'frozen:load:preview:response')?.payload?.plan as
      | FrozenLoadPlanInfo
      | undefined;
    // Required fields the configuration leaves empty leave no plan: said on
    // the error's line, they are among the refusals, under LOAD_CONFIG, with
    // what else the preview found a load would be refused for, each said. So
    // does a dataset that is not whole, under its own code.
    const gaps = posted.find(refusedInPreview)?.payload;
    if (plan === undefined && gaps !== undefined) {
      const config = { code: String(gaps.code), message: String(gaps.message ?? '') };
      // On the line a load would be refused on, as the refusals beside it: a
      // replay's says it in its own words, its error's line kept.
      if (replay) refusals.push(config);
      else wouldRefuse(config);
      const beside = Array.isArray(gaps.refusedBeside) ? (gaps.refusedBeside as RunRefusal[]) : [];
      // Its code and words: what each names beside them is the panel's.
      for (const { code, message } of beside) wouldRefuse({ code, message });
    }
    const previewed = posted.find((m) => m.type === 'frozen:load:preview:response')?.payload
      ?.replay as FrozenReplayInfo | undefined;
    // What DataOps masked or erased of a replay's checkpoint since, the first
    // its load refuses.
    const predates = previewed?.changedSince?.refusal;
    if (predates) wouldRefuse({ code: predates.code, message: predates.message });
    // Then the objects it masks whose classification no org gave.
    const unread = previewed?.classificationRefused;
    if (unread) wouldRefuse({ code: unread.code, message: unread.message });
    const tooMany = plan ? loadRecordsRefusal(loadPlanRecords(plan), args.maxTotal) : undefined;
    // MAX_RECORDS, as the load refuses it.
    if (tooMany) wouldRefuse({ code: 'MAX_RECORDS', message: tooMany });
    // Its question on what the target runs as it inserts and updates,
    // asked before its emails: without --accept-automation, refused
    // under AUTOMATION_NOT_ACCEPTED, as the load is.
    const automationRefused = plan?.automation?.refused;
    if (automationRefused) wouldRefuse(automationRefused);
    // And its gate on the emails: past the target's daily limits, or
    // delivered without --accept-emails, under the load's own code.
    const emailsRefused = plan?.emails?.refused;
    if (emailsRefused) wouldRefuse(emailsRefused);
    // And its gate on the data storage its records take: past what the
    // target has left, under FROZEN_STORAGE_EXCEEDED, as the load is. A
    // replay's preview reads it; kept under its part of the answer alone, a
    // dry run of 13 MB into an org with 5 MB left said the figures, ended 0
    // once what the org runs was accepted, and gave the line that replayed it all.
    // A load's preview reads it too, under its plan: its dry run read none,
    // and only its run was refused.
    const preview = posted.find((m) => m.type === 'frozen:load:preview:response')?.payload;
    const storageRefused =
      (preview?.replay as FrozenReplayInfo | undefined)?.storage?.refusal ?? plan?.storage?.refusal;
    if (storageRefused) wouldRefuse(storageRefused);
    // And its gate on the API requests it takes of the target, its
    // checkpoint and its mute's lease among them: past what the target
    // has left today, under API_BUDGET_EXCEEDED, as the load is.
    const apiRefused = plan?.apiRequests?.refused;
    if (apiRefused) wouldRefuse(apiRefused);
    // What a reload's purge would fire, read and judged as the reload
    // reads it before it writes: a dry run that let by what its run then
    // refused would have a plan apply what it cannot. Asked with a
    // sweep, what it would take for each load replaced is listed first,
    // and what fires as it deletes that is read with the purge's.
    // A list that could not be read fails the dry run, as its error says.
    const sweptObjects = (plan && args.sweep ? await reloadSweepObjects() : []) ?? [];
    const purge = plan ? await purgeAutomation(sweptObjects) : undefined;
    if (purge?.refusal !== undefined) {
      wouldRefuse({ code: purge.code ?? 'AUTOMATION_NOT_ACCEPTED', message: purge.refusal });
    }
    // What a load with --mute-automation would assign, silence, leave
    // running and lift beside, read from the target as the load would
    // read it; nothing assigned, and said in the summary as in the lines.
    // Planned as the load plans it, asking the target: refused on a
    // production org, or for a user who cannot assign permission sets,
    // as the load is before it writes. Planned from the read alone, a dry
    // run said "mute planned", and the load then ended MUTE_NO_RIGHT.
    let automation: ForgeTargetAutomation | undefined;
    if (args.muteAutomation && plan && targetConn) {
      automation = await targetAutomationReader(targetConn).read(targetOrgId!, [
        ...new Set([
          ...plan.perObject.map((object) => object.objectApiName),
          ...(purge?.steps?.delete ?? []),
        ]),
      ]);
      const prepared = await prepareMute(muteOrgOf(targetConn), automation, {
        writes: loadWrites(purge?.steps),
      });
      if ('refused' in prepared) {
        // The purge's own read was refused the same, and said it already.
        if (!refusals.some(({ message }) => message === prepared.refused.message)) {
          wouldRefuse(prepared.refused);
        }
      } else {
        for (const line of muteLines(prepared.planned, args.target ?? 'the target')) {
          log(line);
        }
        dryRunMute = { mutedAutomation: prepared.planned, mutePlan: prepared.plan };
      }
    }
    // What the target would give the records that go in without a record
    // type, as the describe of the user the load writes as says: the
    // sets a real load's mute assigns may open others to that user.
    for (const line of frozenRecordTypeLines(
      plan?.recordTypesGiven,
      true,
      (dryRunMute?.mutePlan.assign.length ?? 0) > 0,
    )) {
      log(line);
    }
    // What the checkpoint a real load takes first would hold and cost:
    // the objects the plan writes, and what still runs as it writes
    // them, what the mute keeps quiet held quiet.
    const written = plan ? loadPlanWrites(plan) : [];
    if (estimateCheckpoint && checkpoints && plan && targetConn && written.length > 0) {
      automation ??= await targetAutomationReader(targetConn)
        .read(
          targetOrgId!,
          plan.perObject.map((object) => object.objectApiName),
        )
        .catch(() => undefined);
      const { estimate, refused } = await scopeCheckpoint(checkpoints, {
        written,
        running: runningFor(automation, dryRunMute?.mutePlan),
      });
      if (estimate) {
        checkpointAnswer = estimate;
        for (const line of checkpointEstimateLines(estimate)) log(line);
      }
      if (refused !== undefined) wouldRefuse({ code: CHECKPOINT_REFUSED, message: refused });
    }
    return plan;
  }

  /** How the lines of the loads' Bulk API jobs name the target, the load and its removal. */
  function jobWordsOf(): LoadJobWords {
    return {
      target: args.target ?? 'the target',
      run: words.run,
      removal: removalLine(),
      beside: args.step === 'load' && !args.reload,
    };
  }

  /**
   * Read back by their ids the Bulk API jobs among the calls open of the
   * loads of `store`, and say each: what one created joins its load in the
   * sas, before a removal or a reload counts what it takes.
   *
   * @param peek - Write nothing, and end no job left open: a dry run.
   */
  async function readTheJobs(
    store: SasReferenceIdMappingStore,
    open: readonly StoppedCall[],
    peek = false,
  ): Promise<LoadJobRead[]> {
    if (!targetConn || !open.some(({ call }) => call.job !== undefined)) return [];
    const org = removalOrg(targetConn, 'sandforge frozen');
    jobsRead = await readLoadJobs(store, open, jsforceBulk(targetConn), { peek });
    const clock = jobsRead.some((job) => job.read.state === 'unread')
      ? await orgClockNow(() => org.serverTime())
      : undefined;
    for (const line of loadJobLines(jobsRead, { ...jobWordsOf(), ...(clock ? { clock } : {}) })) {
      log(line);
    }
    return jobsRead;
  }

  /**
   * Say the calls of the loads into the target no answer came for, read from
   * the sas: those of the load `loadedAt` names, and those of loads that named
   * no record. Given the listing of `--sweep-list`, said too when it does not
   * cover a call of the load: the call's date set in its window by how far the
   * org's clock stands from this machine's, read now.
   */
  async function sayLoadCalls(
    loadedAt: string | undefined,
    listing?: ForgeSweepListing,
  ): Promise<void> {
    if (targetOrgId === undefined) return;
    const orgId = targetOrgId;
    // Made in the read: outside a checkout its guard throws, said as unread.
    // Made in the read, by a guard that finds no repository where none is:
    // made with the repository's alone, outside a checkout, the sas was said
    // unread and the call named nowhere.
    const calls = await loadCallsOf(() => storeOfTarget(orgId), loadedAt);
    const now = Date.now();
    loadCalls = { calls, readsALoad: loadedAt !== undefined, now };
    let ahead: number | undefined;
    /** What the listing made of the load's own calls: settled, or why each stays named. */
    const said: string[] = [];
    const rest = calls.own.filter((call) => call.stopped.call.job === undefined);
    if (listing && rest.length > 0 && targetConn) {
      const clock = orgClock();
      const removal = removalOrg(targetConn, 'sandforge frozen remove --sweep-list');
      await clock
        .of(() => removal.serverTime())()
        .catch(() => undefined);
      ahead = clock.ahead();
      const created = await createdOfLoad(orgId, loadedAt);
      for (const own of rest) {
        const settled = await settleLoadCall({
          store: storeOfTarget(orgId),
          stopped: own.stopped,
          created,
          removal,
          listing,
          by: 'sweep-list',
          removalLine: removalLine(),
        });
        said.push(settled.line);
        markCall(own, settled, 'sweep-list');
      }
    }
    const listed = listing ? { listing, ahead } : undefined;
    const target = args.target ?? 'the target';
    callRunning = anyCallRunning(calls, now);
    const how = { removal: removalLine(), now };
    for (const line of loadCallLines(calls, target, words.run, listed, jobsSaid(), how)) log(line);
    for (const line of said) log(line);
  }

  /** This command's removal of the sas's loads into the target, as a line the person types. */
  function removalLine(): string {
    return removalLineOf(
      replay
        ? undefined
        : {
            configPath: args.configPath ?? '',
            ...(args.sasDir !== undefined ? { sasDir: args.sasDir } : {}),
            target: args.target ?? '',
          },
      words.remove,
    );
  }

  /** The store of the sas into the target, as the command reads it itself. */
  function storeOfTarget(orgId: string): SasReferenceIdMappingStore {
    return replay
      ? replay.stores.replays.mappingStoreOf(replay.folder, orgId)
      : sasStoreOf(sasDir, orgId);
  }

  /** The load of the sas into the target recorded last, as a removal names it. */
  async function lastLoadInto(orgId: string | undefined): Promise<string | undefined> {
    if (orgId === undefined) return undefined;
    const load = await (async () => storeOfTarget(orgId).recorded())().catch(() => undefined);
    return load?.endedAt;
  }

  /** The records the load of `loadedAt` created, by object, as the mapping names them now. */
  async function createdOfLoad(
    orgId: string,
    loadedAt: string | undefined,
  ): Promise<ForgeRunObjectRecords[] | { unread: string }> {
    // A read that failed, or a load the sas no longer records, is no "none":
    // the call settles on none, its window's clock unchecked.
    if (loadedAt === undefined) return { unread: 'the call names no load' };
    let loads: Awaited<ReturnType<SasReferenceIdMappingStore['loadsToTakeBack']>>;
    try {
      loads = await storeOfTarget(orgId).loadsToTakeBack();
    } catch (err: unknown) {
      return { unread: err instanceof Error ? err.message : String(err) };
    }
    const load = loads.find((one) => one.endedAt === loadedAt);
    return load
      ? loadCreatedRecords(load)
      : { unread: `the load of ${loadedAt} is no longer recorded in it` };
  }

  /**
   * Settle, at the person's word, the calls `--accept-unread-call` names
   * (`acceptLoadCalls`) and the Bulk API jobs `--accept-unread-job` names
   * (`acceptLoadJobs`), before anything is deleted: refused, nothing written,
   * while a call's window, dated by the load's records, holds what a sweep
   * deletes, or before a job is priced to end. The step ends there, nothing deleted,
   * whatever it came to.
   *
   * @returns Whether the removal goes on: never once a word was given.
   */
  async function acceptTheCalls(
    accepted: readonly string[],
    acceptedJobs: readonly string[],
  ): Promise<boolean> {
    if (targetOrgId === undefined || !targetConn) return false;
    const orgId = targetOrgId;
    const store = storeOfTarget(orgId);
    const refuse = (refused: RunRefusal): false => {
      stepRefused = refused;
      removalRefusals.push(refused);
      log(refusedLine(refused));
      failed = true;
      return false;
    };
    let open: StoppedCall[];
    let loads: Awaited<ReturnType<SasReferenceIdMappingStore['recordedLoads']>>;
    try {
      open = await store.stoppedCalls();
      loads = await store.recordedLoads();
    } catch (err: unknown) {
      return refuse({
        code: UNREAD_CALL_READABLE,
        message:
          `${accepted.length > 0 ? ACCEPT_UNREAD_CALL : ACCEPT_UNREAD_JOB}: the calls the loads ` +
          'of the sas left open could not be ' +
          `read (${err instanceof Error ? err.message : String(err)}). Nothing was deleted.`,
      });
    }
    const badLine = (why: string): never => {
      process.stderr.write(`${why} Run with --help.\n`);
      return process.exit(2);
    };
    if (acceptedJobs.length > 0) {
      const org = removalOrg(targetConn, `sandforge frozen remove ${ACCEPT_UNREAD_JOB}`);
      const settled = await acceptLoadJobs({
        accepted: acceptedJobs,
        open,
        store,
        conn: jsforceBulk(targetConn),
        serverTime: () => org.serverTime(),
        words: jobWordsOf(),
        say: log,
        badLine,
      });
      jobsRead = settled.jobs;
      if (settled.refused) return refuse(settled.refused);
    }
    const result = await acceptLoadCalls({
      accepted,
      open,
      createdOf: (stopped) => {
        if (stopped.loadedAt === undefined) return [];
        const load = loads.find((one) => one.endedAt === stopped.loadedAt);
        return load ? loadCreatedRecords(load) : undefined;
      },
      store,
      removal: removalOrg(targetConn, `sandforge frozen remove ${ACCEPT_UNREAD_CALL}`),
      target: args.target ?? 'the target',
      removalLine: removalLine(),
      badLine,
      look: async ({ loadedAt, asLoad }) => {
        const of = loadedAt ?? asLoad;
        return of === undefined ? undefined : sweepListingOf(of);
      },
    });
    if (result.refused) return refuse(result.refused);
    for (const line of result.lines) log(line);
    settledNow.push(...result.settled);
    // Settled, and nothing more: the load a removal reads next may be another
    // one than the call's, which a removal run for a word would take.
    log(
      `nothing deleted: ${commandOf('frozen')} remove deletes what is left of the loads into ` +
        `${args.target ?? 'the target'}`,
    );
    return false;
  }

  /**
   * Why a load into the target is refused for the calls of the earlier loads
   * of the sas into it no answer came for, read from the sas
   * (`earlierLoadOpenOf`), their Bulk API jobs read back first: undefined when
   * none is open, or no target is named.
   */
  async function earlierLoadOpenOfTarget(): Promise<RunRefusal | undefined> {
    if (targetOrgId === undefined) return undefined;
    const orgId = targetOrgId;
    return earlierLoadOpenOf(
      () => storeOfTarget(orgId),
      args.target ?? 'the target',
      earlierLoadWayOut(
        replay
          ? undefined
          : {
              configPath: args.configPath ?? '',
              ...(args.sasDir !== undefined ? { sasDir: args.sasDir } : {}),
              target: args.target ?? '',
            },
        words.remove,
      ),
      (store) => (open) => readTheJobs(store, open, args.dryRun),
    );
  }

  /**
   * What a sweep of the load would take now, as --sweep-list reads it, read
   * quietly: its messages stay out of the step's own, and its failure fails
   * nothing. Undefined when it was not read.
   */
  async function sweepListingOf(loadedAt: string): Promise<ForgeSweepListing | undefined> {
    const before = posted.length;
    const failedBefore = failed;
    quiet = true;
    try {
      await send('frozen:remove:sweep', { targetOrgId, loadedAt, ...sourceOf('removal') });
    } finally {
      quiet = false;
    }
    const answered = posted.splice(before);
    failed = failedBefore;
    return answered.find((m) => m.type === 'frozen:remove:sweep:response')?.payload?.listing as
      | ForgeSweepListing
      | undefined;
  }

  /**
   * Settle the calls of the load no answer came for once the removal's sweep
   * ran (`settleLoadCall`): by what that sweep left, and by what it looked at as
   * the listing read just before the removal says it. A removal that did not
   * answer, or ran no sweep, settles nothing.
   */
  async function settleAfterTheSweep(
    orgId: string,
    calls: LoadCalls['own'],
    before: {
      listing: ForgeSweepListing | undefined;
      created: ForgeRunObjectRecords[] | { unread: string };
    },
  ): Promise<void> {
    const sweep = (
      posted.filter((m) => m.type === 'frozen:remove:response').at(-1)?.payload?.result as
        | FrozenRemovalResult
        | undefined
    )?.sweep;
    if (!sweep || !targetConn) return;
    for (const own of calls) {
      const settled = await settleLoadCall({
        store: storeOfTarget(orgId),
        stopped: own.stopped,
        created: before.created,
        removal: removalOrg(targetConn, 'sandforge frozen remove --sweep'),
        listing: before.listing,
        sweep,
        by: 'sweep',
        removalLine: removalLine(),
      });
      log(settled.line);
      markCall(own, settled, 'sweep');
    }
  }

  /**
   * Of a removal with nothing to remove: whether a call of the loads stays open,
   * and says so. Its preview, and the list of its sweep, end as it would.
   */
  function leavesItsCallsOpen(): void {
    const leaves = args.preview || args.sweepList ? previewLeavesCalls : anyCallOpen;
    callsLeftOpen = leaves(loadCalls?.calls);
    if (callsLeftOpen) log(args.preview ? callsLeftAheadLine() : callsLeftOpenLine());
  }

  /**
   * What a sweep of the load would take now, read once a removal without one
   * took its records, as --sweep-list reads it; nothing it found, or a
   * listing refused or failed, says nothing more. Read only and quietly: its
   * messages stay out of the step's own, and its failure fails no removal.
   */
  async function sweepAfterRemoval(loadedAt: string): Promise<ForgeSweepListing | undefined> {
    const before = posted.length;
    const failedBefore = failed;
    quiet = true;
    try {
      await send('frozen:remove:sweep', { targetOrgId, loadedAt, ...sourceOf('removal') });
    } finally {
      quiet = false;
    }
    const answered = posted.splice(before);
    failed = failedBefore;
    const listing = answered.find((m) => m.type === 'frozen:remove:sweep:response')?.payload
      ?.listing as ForgeSweepListing | undefined;
    return listing && listing.refusal === undefined && listing.found.length > 0
      ? listing
      : undefined;
  }

  /**
   * The step itself: the configuration saved, then the step's own request;
   * `ended` when it stopped short of its request, having said why.
   */
  async function runStep(): Promise<'through' | 'ended'> {
    // The configuration goes in the way the panel saves it: through the
    // schema. A replay saves none: the project's stays the project's.
    if (!replay) await send('frozen:config:save', { config });
    if (failed) return 'ended';

    switch (args.step) {
      case 'select':
        log(`selecting from ${args.source}…`);
        await send('frozen:select', { sourceOrgId });
        break;
      case 'extract':
        log(`extracting from ${args.source}…`);
        await send('frozen:extract', {
          sourceOrgId,
          ...(args.author ? { author: args.author } : {}),
        });
        break;
      case 'load': {
        // A production target, typed as it was registered, or a sandbox marked
        // Staging, before the handler is asked anything: refused by its guard, it went as the panel's
        // error, GUARD_REFUSED under `posted`, and its dry run named nothing
        // a load would be refused for. The dry run reads it all the same.
        const production =
          !replay && target
            ? (loadProductionRefusal(args.target ?? '', target.typed) ??
              (staged ? loadStagingRefusal(args.target ?? '') : undefined))
            : undefined;
        if (production && !args.dryRun) {
          stepRefused = production;
          refusals.push(production);
          log(refusedLine(production));
          failed = true;
          return 'ended';
        }
        if (production) wouldRefuse(production);
        // An earlier load of the sas into the target that stopped during a
        // call nothing settled: the org may hold that call's records, which
        // this load would write a second time. Refused before anything is
        // asked or written, as the load refuses it; its dry run lists it.
        const earlierOpen = await earlierLoadOpenOfTarget();
        if (earlierOpen && !args.dryRun) {
          stepRefused = earlierOpen;
          refusals.push(earlierOpen);
          log(refusedLine(earlierOpen));
          failed = true;
          return 'ended';
        }
        if (earlierOpen) wouldRefuse(earlierOpen);
        // A reload replaces the loads before it: refused before anything is
        // written when their removal would leave records.
        if (args.dryRun) {
          const plan = await previewTheLoad(true);
          // Said last, once the step is through; a replay says its own line.
          if (!replay) {
            loadVerdict = frozenLoadVerdict(
              lineTyped,
              args.target ?? 'the target',
              plan,
              refusals,
              failed,
            );
          }
          const unanswered = stagedReplay(plan);
          if (unanswered) wouldRefuse(unanswered);
          // A replay's line, once each refusal is said: none when one refused it.
          if (replay && !failed) for (const line of replay.dryRunEnd(refusals)) log(line);
          break;
        }
        // A replay says what it would do before it asks, and loads no more
        // than it counted: its dry run first, then its question, then the
        // load held to that count. Refused or unread, it writes nothing.
        let replayPlan: FrozenLoadPlanInfo | undefined;
        if (replay) {
          replayPlan = await previewTheLoad(false);
          // Stopped while it read: nothing written, and nothing more asked.
          if (interrupted) return 'ended';
          // What a mute would do was said; what it did is the load's to say.
          dryRunMute = undefined;
          if (replayPlan === undefined || failed || refusals.length > 0) {
            stepRefused ??= refusals[0];
            failed = true;
            log('Nothing written.');
            return 'ended';
          }
          countedBefore = loadPlanRecords(replayPlan);
          if (countedBefore === 0) {
            log(`Nothing to create in ${args.target ?? 'the target'}: nothing written.`);
            return 'ended';
          }
        }
        // A reload deletes before it loads: what fires as its purge goes is
        // said and answered before anything is asked or written, as a removal's
        // — and, asked with a sweep, what fires as the sweep deletes what it
        // lists, as its dry run reads them. Read on the purge alone, the
        // refusal named the flow on the contacts, and the one on the tasks the
        // sweep takes met whoever had turned the first off.
        const sweptObjects =
          args.reload && !args.pilot && args.sweep ? await reloadSweepObjects() : [];
        if (interrupted) return 'ended';
        // What the sweep would take could not be read: nothing is written
        // while what fires on it is not known, as its error says.
        if (sweptObjects === undefined) {
          log('Nothing written.');
          return 'ended';
        }
        const purge = args.reload && !args.pilot ? await purgeAutomation(sweptObjects) : undefined;
        if (interrupted) return 'ended';
        if (purge?.refusal !== undefined) {
          // With its code, as a refused clone, seed or sync gives it: the
          // sentence alone, a pipeline could not tell why.
          stepRefused = { code: purge.code ?? 'AUTOMATION_NOT_ACCEPTED', message: purge.refusal };
          refusals.push(stepRefused);
          log(refusedLine(stepRefused));
          failed = true;
          return 'ended';
        }
        // Asked with a reload, the sweep reads what it takes as the reload
        // begins, before the lease and before the first delete: what the
        // target runs as it deletes that is said then, and refused
        // unaccepted, as a removal's sweep is. A stop while it read asks nothing.
        if (args.sweep) {
          log(
            "around the purge, a sweep deletes what the target's automation made for each " +
              `${words.run} it replaces, as the ${words.run}'s user, tied to its records — run with ` +
              '--dry-run to see what',
          );
          handler.setRemovalAsker(async (question) => {
            // Asked of what the sweeps delete alone: the purge's own deletes
            // were asked of above.
            const { lines, refusal } = removalAutomation(
              question,
              args.target ?? '',
              words.againSubject.sweep,
            );
            for (const line of lines) log(line);
            if (refusal === undefined || args.acceptAutomation) return undefined;
            stepRefused = { code: 'AUTOMATION_NOT_ACCEPTED', message: refusal };
            refusals.push(stepRefused);
            return stepRefused;
          });
        }
        const unanswered = stagedReplay(replayPlan);
        if (unanswered && args.yes) {
          stepRefused = unanswered;
          refusals.push(unanswered);
          log(refusedLine(unanswered));
          failed = true;
          return 'ended';
        }
        if (!args.yes) {
          asking = true;
          // Typed for a sandbox marked Staging, as the page asks it: the name of the other org.
          const ok = await (unanswered && replay && replayPlan
            ? typed(
                `${stagingWords(args.target ?? '')} ${replay.question(replayPlan)} ` +
                  `Type ${args.target} to replay it:`,
              ).then((answer) => answer === args.target)
            : confirm(
                replay && replayPlan
                  ? replay.question(replayPlan)
                  : `Load the frozen dataset into ${args.target}${args.reload ? `, deleting first what earlier loads created${args.sweep ? " and what the target's automation made for them" : ''}` : ''}?`,
              ));
          asking = false;
          if (!ok) {
            log('Nothing written.');
            return 'ended';
          }
        }
        // Stopped while it read, before its question or in place of it: nothing written.
        if (interrupted) return 'ended';
        // The checkpoint asked first, once the load may write — the answer
        // or --yes given — and before the handler takes the mute's lease and
        // writes: of the objects the dataset holds, and of what still runs as
        // the load writes them. Refused, the load is not sent.
        let taken: RunCheckpointTaken | undefined;
        if (checkpoints && targetConn) {
          // A replay's are those its dry run writes: it has no dataset to count.
          const objects = replayPlan
            ? loadPlanWrites(replayPlan)
            : datasetObjectsOf(datasetDir ?? '');
          const automation = await targetAutomationReader(targetConn)
            .read(targetOrgId!, objects)
            .catch(() => undefined);
          const ask: CommandCheckpointAsk = {
            written: objects,
            running: runningFor(
              automation,
              args.muteAutomation && automation
                ? planMute(automation, LOAD_WRITES).plan
                : undefined,
            ),
          };
          const { estimate, refused } = await scopeCheckpoint(checkpoints, ask);
          if (estimate) {
            checkpointAnswer = estimate;
            for (const line of checkpointEstimateLines(estimate)) log(line);
          }
          if (refused !== undefined || estimate === undefined) {
            // Under the code its dry run names, as a refused purge says its own.
            refuseTheLoad(`${refused ?? ''} Nothing was written.`.trim());
            return 'ended';
          }
          taking = new AbortController();
          const signal = taking.signal;
          const took = await takeCheckpointFirst(() =>
            checkpoints.take(ask, estimate, { signal }),
          ).finally(() => {
            taking = undefined;
          });
          if ('stop' in took) {
            if (took.stop.code !== CHECKPOINT_REFUSED) {
              stoppedTaking = true;
              return 'ended';
            }
            refuseTheLoad(checkpointStopWords(took.stop));
            return 'ended';
          }
          taken = took.checkpoint;
          checkpointAnswer = taken;
          for (const line of checkpointTakenLines(
            taken,
            args.target ?? 'the target',
            args.muteAutomation,
          )) {
            log(line);
          }
          // Stopped as the take ended, the load is not sent, and what it
          // took is deleted, as a load that wrote nothing has it.
          if (interrupted) {
            const kept = took.checkpoint;
            checkpointAnswer = await checkpoints.settle(kept, false).catch(() => kept);
            for (const line of checkpointSettledLines(checkpointAnswer)) log(line);
            return 'ended';
          }
        }
        log(
          replay
            ? `replaying ${words.source} into ${args.target}…`
            : `loading into ${args.target}${args.pilot ? ' (pilot)' : ''}…`,
        );
        const loadStartedAt = new Date().toISOString();
        // A replay is held to the count its dry run gave, unless told less.
        const maxRecords = args.maxTotal ?? (replayPlan ? countedBefore : undefined);
        loadSent = true;
        await send('frozen:load', {
          targetOrgId,
          ...sourceOf('load'),
          // Answered above: the handler holds a replay there to the org's name.
          ...(replay && staged
            ? { replay: { ...replay.request, confirmStaging: orgDisplayName(known.org) } }
            : {}),
          ...(args.pilot ? { pilot: true } : {}),
          ...(args.reload ? { reload: true } : {}),
          ...(args.writeEncrypted ? { writeEncrypted: true } : {}),
          ...(maxRecords !== undefined ? { maxRecords } : {}),
          ...(args.muteAutomation ? { muteAutomation: true } : {}),
          ...(args.sweep ? { sweep: true } : {}),
          ...(args.sweepLate ? { sweepLate: true } : {}),
          ...(args.sweepUntied ? { sweepUntied: true } : {}),
          ...(args.sweep && args.includeChanged ? { includeChanged: true } : {}),
          ...(args.acceptEmails ? { acceptEmails: true } : {}),
          ...(args.acceptAutomation ? { acceptAutomation: true } : {}),
        });
        // Refused before its first write — for what runs as it writes, its
        // emails, its mute —, with
        // its code beside the refusals, as a seed or a sync refused for them
        // gives it; what its sweep deletes was refused above, by its question.
        const refusedFirst = posted
          .filter((m) => m.type === 'frozen:load:error')
          .map(refusedFirstOf)
          .find((refused) => refused !== undefined);
        if (refusedFirst && !stepRefused) {
          stepRefused = refusedFirst;
          refusals.push(stepRefused);
        }
        // Recorded before the command ends, a stop coming now included.
        recording = true;
        // Kept where every load of this command is, whichever sas: the sweep
        // of another sas's load into the org counts it a run of its window,
        // to its last write as its mapping keeps it.
        if (targetOrgId && frozenLoadWrote(posted)) {
          const lastWriteAt = lastWriteOfLoad(
            await sasStoreOf(sasDir, targetOrgId)
              .recorded()
              .catch(() => undefined),
            loadStartedAt,
          );
          try {
            indexLoad(journalDirOf(), {
              organizationId: targetOrgId,
              sas: sasMarkOf(sasDir),
              startedAt: loadStartedAt,
              endedAt: new Date().toISOString(),
              ...(lastWriteAt ? { lastWriteAt } : {}),
            });
          } catch (err: unknown) {
            log(
              `warning: this load could not be added to ${journalDirOf()}: another sas's sweep ` +
                `of ${args.target ?? ''} will not see it (${err instanceof Error ? err.message : String(err)})`,
            );
          }
        }
        // Kept once the load wrote a record; deleted when it reports it wrote
        // none, or was refused before it wrote.
        if (checkpoints && taken) {
          const kept = taken;
          checkpointAnswer = await checkpoints
            .settle(kept, frozenLoadWrote(posted))
            .catch((err: unknown) => {
              log(
                `warning: the checkpoint '${kept.name}' taken before the load could not be ` +
                  `deleted (${err instanceof Error ? err.message : String(err)}): delete it ` +
                  `with ${commandOf('checkpoint')} delete --org ${args.target ?? ''} --checkpoint ` +
                  kept.checkpointId,
              );
              return kept;
            });
          for (const line of checkpointSettledLines(checkpointAnswer)) log(line);
        }
        // The calls this load left without an answer: its report counts their
        // rows as refused, and the target may hold them.
        await sayLoadCalls(await lastLoadInto(targetOrgId));
        // A replay's own line is said with its error (`checkpointReplay.ts`).
        if (!replay && posted.some(brokeAfterCreating)) {
          log(`To delete what it created: ${removalLine()}`);
        }
        break;
      }
      case 'verify':
        log(
          replay
            ? `verifying the replay of ${words.source} into ${args.target}…`
            : `verifying ${args.target}…`,
        );
        await send('frozen:verify', { targetOrgId, ...sourceOf('verify') });
        break;
      case 'remove': {
        // The calls and the jobs settled at your word first, before anything is
        // read or deleted: refused for what a sweep of their load deletes.
        const { acceptUnreadCalls = [], acceptUnreadJobs = [] } = args;
        if (
          acceptUnreadCalls.length + acceptUnreadJobs.length > 0 &&
          !(await acceptTheCalls(acceptUnreadCalls, acceptUnreadJobs))
        ) {
          return 'ended';
        }
        // The Bulk API jobs of the loads no answer came for, read back by their
        // ids: what each created is named with its load, and taken with it. A
        // preview reads none, as Seed's and Sync's.
        if (!args.preview && targetOrgId !== undefined) {
          const store = storeOfTarget(targetOrgId);
          await readTheJobs(store, await store.stoppedCalls().catch(() => []));
        }
        // What the page reads before it offers the removal, read the same way:
        // the loads into the target, which a load into another org leaves named.
        const picked = loadPicked(await loadsOffered(), args.loadedAt, args.target ?? '');
        if ('refused' in picked) {
          stepRefused = picked.refused;
          removalRefusals.push(stepRefused);
          log(refusedLine(stepRefused));
          failed = true;
          return 'ended';
        }
        const records = picked.load;
        // Killed as its first call went, a load has no record of its own: only
        // its sweep takes anything, what that call wrote.
        const callAlone = records !== undefined && leavesACallAlone(records);
        const swept = records?.inFlightCall?.datable === true;
        if (!records || (callAlone && !(swept && (args.sweep || args.sweepList)))) {
          // Nothing to do is no failure.
          log(
            callAlone && swept
              ? `The ${words.run} into ${args.target} stopped before it named a record it created: ` +
                  'nothing to delete without its sweep.'
              : `No ${words.run} into ${args.target} is recorded ${words.recordedIn}: nothing to delete.`,
          );
          await sayLoadCalls(undefined);
          leavesItsCallsOpen();
          return 'ended';
        }
        if (args.preview) {
          // What a removal would do, read as it reads before its first
          // delete; nothing is deleted, nothing written to the sas, and
          // nothing asked.
          log(`reading what a removal from ${args.target} would do…`);
          await send('frozen:remove:preview', {
            targetOrgId,
            loadedAt: records.loadedAt,
            ...removalAsked({ ...args, muteAutomation: false }),
            ...sourceOf('removal'),
          });
          // The call the load stopped during, and what the removal would leave of it.
          await sayLoadCalls(records.loadedAt);
          if (posted.some(hasNothingToRemove)) leavesItsCallsOpen();
          const ahead = posted.filter((m) => m.type === 'frozen:remove:preview:response').at(-1)
            ?.payload?.preview as FrozenRemovalPreview | undefined;
          if (ahead) {
            for (const line of callsAheadLines(ahead, removalLine())) log(line);
            // With --sweep, what it would take, listed as the removal lists
            // it, and what fires on it read with the load's own: previewed
            // without it, an environment's destroy blocked nothing and its
            // removal then refused the sweep's automation, part way.
            const sweptObjects = args.sweep ? await removalSweepObjects(records.loadedAt) : [];
            if (sweptObjects === undefined) break;
            // The sweep alone, with nothing to take: nothing fires.
            if (recordsToTake(records) + sweptObjects.length === 0) break;
            const { planned, refusal, code } = await automationOfDeletes({
              targetOrgId,
              loadedAt: records.loadedAt,
              ...(sweptObjects.length > 0 ? { sweptObjects } : {}),
            });
            if (planned) dryRunMute = { mutedAutomation: planned.planned, mutePlan: planned.plan };
            if (refusal !== undefined) {
              // Under the code the removal is refused with, as a load's dry run says its own.
              const refused = { code: code ?? 'AUTOMATION_NOT_ACCEPTED', message: refusal };
              removalRefusals.push(refused);
              log(wouldBeRefusedLine(refused, 'a removal'));
            }
            const unanswered =
              recordsToTake(records) > 0 || sweptObjects.length > 0 ? stagedRemoval() : undefined;
            if (unanswered) {
              removalRefusals.push(unanswered);
              log(wouldBeRefusedLine(unanswered, 'a removal'));
            }
          }
          break;
        }
        if (args.sweepList) {
          // What a sweep would delete, read and said; nothing is deleted, the
          // load's own records included.
          log(`reading what a sweep of ${args.target} would delete…`);
          await send('frozen:remove:sweep', {
            targetOrgId,
            loadedAt: records.loadedAt,
            take: sweepTakeOf(args),
            ...sourceOf('removal'),
          });
          // A list a sweep would be refused for, or would leave some of, ends as
          // that sweep does, as the clone's: ending 0, it read as a list of what
          // would go.
          await sayLoadCalls(records.loadedAt, listedSweeps(posted)[0]);
          readEnd = frozenSweepListEnd(posted, { of: words.run, running: callRunning });
          break;
        }
        for (const line of removalPlanLines(records, args.target ?? '', words)) log(line);
        if (recordsToTake(records) > 0) {
          for (const line of changedRuleLines(args.includeChanged, { of: words.run })) log(line);
        }
        if (args.sweep) {
          log(
            `${recordsToTake(records) > 0 ? 'before them, a sweep deletes' : 'a sweep alone deletes'} ` +
              `what the target's automation made for the ${words.run}, as the ${words.run}'s user, tied to its ` +
              `records${records.inFlightCall ? ', and what its call wrote, known by the values it sent' : ''} — run ${sweepOptionWords('--sweep-list')} to see what`,
          );
        }
        // The call the load stopped during, said before anything is deleted:
        // said by the preview alone, a removal run without one ended SUCCESS
        // and named it nowhere.
        await sayLoadCalls(records.loadedAt);
        // Its sweep settles it once nothing of it is left in its window: what
        // that sweep looks at, and the load's records that date the window,
        // read before the removal takes them.
        const ownCalls = (args.sweep ? (loadCalls?.calls.own ?? []) : []).filter(
          (own) => own.stopped.call.job === undefined,
        );
        const beforeTheSweep =
          ownCalls.length > 0 && targetOrgId !== undefined
            ? {
                listing: await sweepListingOf(records.loadedAt),
                created: await createdOfLoad(targetOrgId, records.loadedAt),
              }
            : undefined;
        // Asked by the removal once its sweep has read what it takes, before
        // the lease and before the first delete: what the target runs is read
        // on what both delete, and said before the name of the org is typed,
        // as the panel lists it. A stop while the sweep read asks nothing.
        let declined = false;
        handler.setRemovalAsker(async (question) => {
          const { lines, refusal } = removalAutomation(question, args.target ?? '');
          for (const line of lines) log(line);
          if (refusal !== undefined && !args.acceptAutomation) {
            return { message: refusal, code: 'AUTOMATION_NOT_ACCEPTED' };
          }
          // Asked as Production Guard asks the panel: before any delete there.
          const unanswered = removalAsks(records, question.steps) ? stagedRemoval() : undefined;
          if (unanswered && args.yes) return unanswered;
          if (!args.yes && removalAsks(records, question.steps)) {
            // Typed, as the panel asks it: the name of the org the records leave.
            asking = true;
            const answer = await typed(
              `${unanswered ? `${stagingWords(args.target ?? '')} ` : ''}Type ${args.target} to delete them:`,
            );
            asking = false;
            if (answer !== args.target) {
              declined = true;
              return { message: 'Nothing deleted.', code: REMOVAL_DECLINED };
            }
          }
          removing = true;
          log(`deleting from ${args.target}…`);
          return undefined;
        });
        await send('frozen:remove', {
          targetOrgId,
          loadedAt: records.loadedAt,
          ...removalAsked(args),
          ...sourceOf('removal'),
        });
        if (declined) return 'ended';
        if (beforeTheSweep && targetConn && targetOrgId !== undefined) {
          await settleAfterTheSweep(targetOrgId, ownCalls, beforeTheSweep);
        }
        const removed = posted.filter((m) => m.type === 'frozen:remove:response').at(-1)?.payload
          ?.result as FrozenRemovalResult | undefined;
        // Partial for a call of the load alone, it says so: every record it
        // named went. One its sweep settled once the removal had answered
        // gives the success back; the call of another load, whose rows the org
        // may write after this, takes it away: the JSON said success beside
        // the line and the exit code that said partial.
        if (removed && partialForItsCallsAlone(removed)) {
          const own = loadCalls?.calls.own ?? [];
          if (own.length > 0 && own.every((call) => call.settled)) removed.status = 'success';
          else log(callsLeftOpenLine());
        }
        if (removed?.status === 'success' && callRunning) {
          removed.status = 'partial';
          callsLeftOpen = true;
          log(callsLeftOpenLine());
        }
        if (posted.some(hasNothingToRemove)) leavesItsCallsOpen();
        // Refused before its first delete, with its code, as a refused
        // clone, seed or sync removal gives it: --json said it under
        // `posted` alone.
        const refusedFirst = posted
          .filter((m) => m.type === 'frozen:remove:error')
          .map(refusedFirstOf)
          .find((refused) => refused !== undefined);
        if (refusedFirst) {
          stepRefused = refusedFirst;
          removalRefusals.push(refusedFirst);
        }
        // Without --sweep, what the target's automation made for the load
        // stays: read as --sweep-list reads it once the load's records went,
        // and named with what takes it. Run on the trap org, a removal said
        // SUCCESS and left, unnamed, the six tasks a flow had opened on the
        // load's contacts as it wrote them.
        if (!args.sweep && !stepRefused && removalTookRecords(posted)) {
          notSwept = await sweepAfterRemoval(records.loadedAt);
          for (const line of notSweptLines(notSwept, words)) log(line);
        }
        break;
      }
      case 'status':
        await send('frozen:status', {});
        break;
      case 'rules':
        await runRules();
        break;
    }
    return 'through';
  }

  /**
   * The rules step: the file read and listed; drafted from the source, the
   * line that approves its proposals said after; or its proposals approved.
   */
  async function runRules(): Promise<void> {
    if (args.draft) {
      log(
        `drafting the rules from ${args.source ?? ''}, its classification and its fields' types…`,
      );
      await send('frozen:rules:draft', { sourceOrgId });
      const drafted = posted.find((m) => m.type === 'frozen:rules:draft:response')?.payload as
        | FrozenRulesDraftResult
        | undefined;
      if ((drafted?.proposedKeep.length ?? 0) > 0) {
        log(approveLine(args.configPath ?? '', args.source ?? '', args.sasDir));
      }
      return;
    }
    if (args.approve) {
      log(`approving the proposed keeps, ${args.source ?? ''} read again…`);
      await send('frozen:rules:approve', {
        sourceOrgId,
        ...(args.author ? { approvedBy: args.author } : {}),
      });
      return;
    }
    // Read from the file alone: the status says it, printed as the review.
    quiet = true;
    try {
      await send('frozen:status', {});
    } finally {
      quiet = false;
    }
    const status = posted.find((m) => m.type === 'frozen:status:response')?.payload?.status as
      | Pick<FrozenStatusInfo, 'rules' | 'manifest'>
      | undefined;
    // What the dataset frozen by the rules holds of the source's, before them.
    for (const line of contactPointsKeptLines(status?.manifest?.contactPointsKept)) log(line);
    for (const line of contactPointsUnreadLines(status?.manifest?.contactPointsUnread)) log(line);
    for (const line of rulesReviewLines(status?.rules)) log(line);
  }
}

/** The writes of a load the target's automation fires on, as its mute plans for them. */
const LOAD_WRITES = (_objectApiName: string, write: string): boolean =>
  write === 'insert' || write === 'update';

/** The writes of a load, and of the purge a reload runs first, which deletes. */
function loadWrites(
  purge: ForgeRemovalSteps | undefined,
): (objectApiName: string, write: ForgeAutomationWrite) => boolean {
  const purged = purge ? removalStepsWrites(purge) : undefined;
  return (objectApiName, write) =>
    LOAD_WRITES(objectApiName, write) || purged?.(objectApiName, write) === true;
}

/**
 * What the command says of the records a load created — a dry run, would
 * create — without a record type, as Sync and Autopilot say it. Exported so it
 * can be tested.
 *
 * @param muteAssigns - Whether a real load's mute would assign permission sets.
 */
export function frozenRecordTypeLines(
  given: readonly RecordTypeGiven[] | undefined,
  dryRun: boolean,
  muteAssigns = false,
): string[] {
  return recordTypeGivenOfObjectsLines(
    (given ?? []).map((recordTypeGiven) => ({ recordTypeGiven })),
    dryRun,
    muteAssigns,
  );
}

/** What still runs as a load writes, the mute's plan held; nothing named when the read failed. */
function runningFor(
  automation: ForgeTargetAutomation | undefined,
  plan: MutePlan | undefined,
): RunningAtTheGate {
  return automation ? stillRunningOf(automation, plan, LOAD_WRITES) : { firing: [] };
}

/**
 * The objects a load's plan writes: those it inserts, purges or deactivates,
 * and those it makes placeholders of. Exported so it can be tested.
 */
export function loadPlanWrites(
  plan: Pick<FrozenLoadPlanInfo, 'perObject' | 'placeholders'>,
): string[] {
  const names = [
    ...plan.perObject
      .filter((object) => object.toInsert > 0 || object.toPurge > 0 || object.toDeactivate > 0)
      .map((object) => object.objectApiName),
    ...(plan.placeholders ?? []).map((placeholder) => placeholder.placeholderObjectApiName),
  ];
  return [...new Set(names)];
}

/**
 * The objects a frozen dataset holds records of, as its manifest counts
 * them, or by the files of its data folder when it counts none: those a
 * load writes. Exported so it can be tested.
 */
export function datasetObjectsOf(dir: string): string[] {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as {
      volumetry?: { measured?: Record<string, unknown> };
    };
    const measured = Object.entries(manifest.volumetry?.measured ?? {})
      .filter(([, records]) => typeof records === 'number' && records > 0)
      .map(([objectApiName]) => objectApiName);
    if (measured.length > 0) return measured;
  } catch {
    // Read from its files below.
  }
  try {
    return readdirSync(join(dir, 'data'))
      .filter((file) => file.endsWith('.json'))
      .map((file) => file.slice(0, -'.json'.length))
      .sort();
  } catch {
    return [];
  }
}

/**
 * The codes of a load refused before it wrote anything, whose error the
 * handler sends before it can say what the load wrote: its payload, its
 * configuration unsaved, a Production Guard missing, its replace, its mute.
 */
const LOAD_REFUSED_BEFORE_WRITING: ReadonlySet<string> = new Set([
  'INVALID_PAYLOAD',
  'CONFIG_MISSING',
  PRODUCTION_GUARD_MISSING.code,
  'REPLACE_LEAVES_RECORDS',
  'MUTE_PRODUCTION',
  'MUTE_NO_RIGHT',
  'MUTE_FAILED',
  // Its gate on the emails, which stops it before its first write.
  'EMAILS_NOT_ACCEPTED',
  'FROZEN_EMAILS_EXCEEDED',
  // Its question on what runs as it writes, asked before them.
  'AUTOMATION_NOT_ACCEPTED',
  // Its gate on the API requests, before anything is taken for it.
  API_BUDGET_EXCEEDED,
  // Its gate on the data storage, read from the same limits.
  'FROZEN_STORAGE_EXCEEDED',
]);

/**
 * Whether a load wrote to the target, as what it posted says: its report's
 * inserts, placeholders, purge and deactivations; refused before it wrote by
 * the code of its error, or by the error itself, which says `written: 0` of
 * a load refused or failed before its first write — its configuration, its
 * entry guards, a read of the target —; written, as far as can be told, when
 * it stopped or failed part way, whose error does not say. Taken for one
 * that wrote, a load its configuration refused, "Nothing was written", was
 * kept in the index, and another sas's sweep refused --sweep-untied for it.
 * One that names a call no answer came for (`mayHaveBeenWritten`) may have
 * written its rows: taken for one that wrote. Exported so it can be tested.
 */
export function frozenLoadWrote(posted: readonly Posted[]): boolean {
  return frozenLoadLeft(posted) !== 'nothing';
}

/** What each step that writes or judges answers once it is through. */
const ANSWERED_BY: Readonly<Record<string, string>> = {
  load: 'frozen:load:response',
  verify: 'frozen:verify:result',
  remove: 'frozen:remove:response',
};

/**
 * Whether a step answered that it was through, by what it posted: a load by
 * its report, which its verification is part of, a verification by its
 * verdict, a removal by its result, unless that says a stop cut it. Exported
 * so it can be tested.
 */
export function frozenWentThrough(step: string, posted: readonly Posted[]): boolean {
  const answer = posted.filter((message) => message.type === ANSWERED_BY[step]).at(-1);
  if (answer === undefined) return false;
  return (answer.payload?.result as { status?: unknown } | undefined)?.status !== 'cancelled';
}

/**
 * What a load left in its target, as {@link frozenLoadWrote} reads it:
 * records, `perhaps` those of a call no answer came for and no other, or
 * nothing.
 */
function frozenLoadLeft(posted: readonly Posted[]): 'records' | 'perhaps' | 'nothing' {
  const last = (type: string): Record<string, unknown> | undefined =>
    posted.filter((message) => message.type === type).at(-1)?.payload;
  const none = (said: Pick<FrozenLoadReportInfo, 'mayHaveBeenWritten'>) =>
    (said.mayHaveBeenWritten ?? []).length > 0 ? 'perhaps' : 'nothing';
  const report = last('frozen:load:response')?.report as FrozenLoadReportInfo | undefined;
  if (report) {
    const counted = (by: Record<string, number> | undefined): number =>
      Object.values(by ?? {}).reduce((sum, count) => sum + count, 0);
    return report.perObject.some((object) => object.inserted > 0) ||
      (report.placeholders ?? []).length > 0 ||
      counted(report.purge?.deleted) > 0 ||
      counted(report.purge?.deactivated) > 0
      ? 'records'
      : none(report);
  }
  const error = last('frozen:load:error');
  const code = error?.code;
  if (typeof code === 'string' && LOAD_REFUSED_BEFORE_WRITING.has(code)) return 'nothing';
  return error?.written === 0 ? none(error) : 'records';
}

/**
 * The checkpoint a load takes first, as its scope said it: what it would
 * hold and cost, and the refusal a real load would meet in the command's
 * words — the scope's own, or why it could not be read.
 */
async function scopeCheckpoint(
  checkpoints: CommandCheckpoints,
  ask: CommandCheckpointAsk,
): Promise<{ estimate?: RunCheckpointEstimate; refused?: string }> {
  try {
    const estimate = await checkpoints.scope(ask);
    return {
      estimate,
      ...(estimate.refusal !== undefined
        ? { refused: checkpointRefusedWords(estimate.refusal) }
        : {}),
    };
  } catch (err: unknown) {
    return { refused: beforeRunFailedWords(err).replace(/ Nothing was written\.$/, '') };
  }
}

/**
 * Whether a message is the handler's answer to a stop: a load that ended
 * cancelled, before its first write or part way (`LOAD_CANCELLED`). Said
 * once the stop came, it is no error of the run.
 */
function stoppedAnswer(message: Posted): boolean {
  return message.type === 'frozen:load:error' && message.payload?.code === 'LOAD_CANCELLED';
}

/**
 * What a load or a removal stopped at its question says, the step ending
 * there: nothing was sent, so nothing was written or deleted. It said it
 * "stops after the call under way, and says what it wrote", and ended with
 * nothing under way and nothing more said. Exported so it can be tested.
 */
export function stoppedAtItsQuestionLine(step: string, words: FrozenWords = DATASET_WORDS): string {
  return step === 'remove'
    ? 'interrupted at its question: the removal stopped before it deleted anything'
    : `interrupted at its question: the ${step === 'load' ? words.run : step} stopped before ` +
        'it wrote anything';
}

/**
 * What a step Ctrl-C stopped says last: what was kept of it, and what takes
 * it back. Exported so it can be tested.
 *
 * @param wrote - Of a load, whether it created or purged a record before it
 *   stopped: run on the trap org, a reload stopped in its sweep said "what it
 *   wrote is recorded … and `remove` takes it back" of a load that wrote
 *   nothing, its sas as it was; `perhaps` when no answer came for a call of
 *   its own, and no other record of it is known. Of a removal, whether its
 *   question was answered, from where it deletes.
 */
export function frozenInterruptedLine(
  step: string,
  wrote: boolean | 'perhaps' = true,
  words: FrozenWords = DATASET_WORDS,
): string {
  // The sas of a load; the folder of the checkpoint's replays, of a replay.
  const kept = words === DATASET_WORDS ? 'the sas' : 'the folder of its replays';
  if (step === 'load' && wrote === 'perhaps') {
    return (
      `interrupted: no record of this ${words.run} is known to be in the target, which may hold ` +
      `those of a call no answer came back for: the next ${words.run} is refused until that call ` +
      'is settled, and says how'
    );
  }
  // A dry run only reads: it said what a load's stop says, the sas and `remove` among it.
  if (step === 'dry run') {
    return 'interrupted: the dry run stopped before it was through, and wrote nothing';
  }
  if (step === 'load' && !wrote) {
    return (
      `interrupted: the ${words.run} stopped before it created or deleted a record: ${kept} is ` +
      `as it was, and ${words.remove} has nothing of this ${words.run} to delete`
    );
  }
  if (step === 'load') {
    return (
      `interrupted: the ${words.run} stopped before it was through; what it wrote is recorded ` +
      `in ${kept} and the audit trail, and ${words.remove} deletes it; ${words.runAgain} ` +
      `deletes it, or finds it again, then writes the whole ${words.whole}`
    );
  }
  // Stopped before its question was answered, a removal deleted nothing.
  if (step === 'remove' && !wrote) {
    return (
      'interrupted: the removal stopped before it deleted anything, and ' +
      `${words.remove} again deletes the records of the ${words.run}`
    );
  }
  if (step === 'remove') {
    return (
      'interrupted: the removal stopped before it was through; what it deleted is recorded, and ' +
      `${words.remove} again deletes what it left`
    );
  }
  if (step === 'preview') {
    return 'interrupted: the preview stopped before it was through, and deleted nothing';
  }
  return `interrupted: the ${step} stopped before it was through`;
}

// `tsx` runs this file directly; the check keeps it silent under test.
if (process.argv[1]?.includes('sandforge-frozen')) {
  holdOutputWhole();
  main()
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((err: unknown) => {
      process.stderr.write(`${saidThrown(err)}\n`);
      process.exit(1);
    });
}

#!/usr/bin/env tsx
/**
 * sandforge-env — apply a `sandforge.yaml` to an org: the data an
 * environment needs, declared in a project's repository, created, kept and
 * taken back, without the editor.
 *
 * It writes nothing to an org itself. Each resource is planned, applied,
 * previewed and taken back by the script that already does it —
 * `sandforge-clone` for a forge resource, `sandforge-frozen` for a frozen
 * resource, `sandforge-dataops` for a mask resource, `sandforge-users` for a
 * users resource, `sandforge-checkpoint replay` for a replay resource, and
 * `sandforge-seed` for a seed resource — spawned with `--json` as the MCP
 * server spawns its tools, so every guard, gate and run file of the script
 * holds unchanged. What it adds is what no script has: the declared file, a
 * state of what was applied to which org, a plan, an order, and refusals of
 * its own (`env/envGuards.ts`). The checkpoints a file asks are taken,
 * previewed, rewound to and deleted by `sandforge-checkpoint`, the same way
 * (`env/envCheckpoints.ts`, `env/envRewind.ts`).
 *
 * What it reads in its own process: the file, the state, the plan's
 * arithmetic, the org's kind and its `/limits` — the guard needs them before
 * anything runs —; for a forge resource, its source's Organization Id and
 * the one row its record's query answers, which its fingerprint is of; for a
 * frozen resource, its dataset's digest, held to the file's pin; and the ids
 * of the records a resource created, read from its run's own files, that a
 * seed relation draws its parents from. Every record is written by a spawned
 * script. What it deletes in its own process is on this machine: a mask
 * resource's DataOps store, its snapshots with it, which its destroy takes.
 *
 * A plan may be kept (`plan --out`) and applied as it was made, or refused
 * (`apply --plan`, `env/envSavedPlan.ts`); and what an apply created is read
 * back from this machine alone, by its ids (`output`, `env/envOutput.ts`).
 * A state lost or damaged is rebuilt from the run files the journal
 * directory keeps (`state recover`, `env/envRecover.ts`), the org read for
 * its kind alone. The audits a file asks — the scheduled jobs, the endpoints
 * that still name production, the deliverability — are read without any
 * write, once an apply wrote and by `audit` at any hour, and the handoff note
 * an apply writes is kept on this machine (`env/audit/`).
 *
 * Usage:
 *   pnpm exec tsx packages/extension/cli/sandforge-env.ts validate --file sandforge.yaml
 *   pnpm exec tsx packages/extension/cli/sandforge-env.ts plan --file sandforge.yaml --org pool-1
 *   pnpm exec tsx packages/extension/cli/sandforge-env.ts apply --file sandforge.yaml --org pool-1 --yes
 *   pnpm exec tsx packages/extension/cli/sandforge-env.ts plan --file sandforge.yaml --org pool-1 --out /tmp/pool-1.plan.json
 *   pnpm exec tsx packages/extension/cli/sandforge-env.ts apply --file sandforge.yaml --org pool-1 --plan /tmp/pool-1.plan.json --yes
 *   pnpm exec tsx packages/extension/cli/sandforge-env.ts output --file sandforge.yaml --org pool-1 --json
 *   pnpm exec tsx packages/extension/cli/sandforge-env.ts destroy --file sandforge.yaml --org pool-1 --yes
 *   pnpm exec tsx packages/extension/cli/sandforge-env.ts reset --file sandforge.yaml --org pool-1 --yes
 *   pnpm exec tsx packages/extension/cli/sandforge-env.ts state recover --file sandforge.yaml --org pool-1
 *   pnpm exec tsx packages/extension/cli/sandforge-env.ts audit --file sandforge.yaml --org uat --save
 *
 * Run from the repository root of a checkout, after pnpm install and
 * pnpm build:shared.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile as readFileAsync } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Connection } from 'jsforce';
import type {
  EnvInitResult,
  EnvIssue,
  EnvOutput,
  EnvPlan,
  EnvPlanDrift,
  EnvPlanRefreshed,
  EnvRecoverResult,
  EnvRefusalAnswer,
  EnvResourceState,
  EnvRun,
  EnvRunResult,
  EnvSavedPlan,
  EnvState,
  EnvStateList,
  EnvValidation,
} from '@sandforge/shared';
import { filterInWords } from '@sandforge/shared';
import { typeTarget, type TypedTarget } from '../src/core/precheck/orgKindLive.js';
import { withComeBack } from '../src/core/common/callStillRunning.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import {
  limitsOfOrg,
  readApiBudget,
  readDataStorage,
  readEmailLimits,
  type LimitsTransport,
} from '../src/modules/forge/ForgeRunGate.js';
import { refuseUnreadArguments, type CommandFlags } from './commandLine.js';
import { DONE_EXIT, FAILED_EXIT, PARTIAL_EXIT, endWith } from './exitCodes.js';
import { typed } from './prompt.js';
import {
  REAL_DATA_NOT_ALLOWED,
  serverRelayOf,
  serverReplayRefusal,
  type EnvServerRelay,
} from './env/envServerGuard.js';
import { bothRelays, withoutRecordIds } from './relayedLines.js';
import { previewEndHeldBack } from './removal/previewStays.js';
import {
  RELAYED_BY_VARIABLE,
  spawnRunner,
  type CommandRunner,
  type SpawnOptions,
} from './scriptRunner.js';
import {
  stagingAccepted,
  stagingAnswered,
  stagingHeard,
  stagingHeldBack,
  stagingQuestion,
  type StagingAnswer,
} from './env/envStaging.js';
import { onStopSignal, stopExitCode, type StopSignal } from './stopSignals.js';
import { loadOrg, makeConn, type SfOrg } from './sfSession.js';
import { SfSessionError, doctorSentence, withoutDoctor } from './sfFailure.js';
import {
  applyPlan,
  removalSubjectOf,
  replacesInOneRunOf,
  replayOfRun,
  runResultLines,
  usersReplacesOf,
  usersRunOf,
  withEmailsAccepted,
  withOtherMaskingAccepted,
  type EnvStepDeps,
} from './env/envApply.js';
import {
  AUDIT_FLAGS,
  auditLines,
  auditPlanLine,
  auditVerb,
  auditsAskedOf,
  readAudits,
  type AuditOrgInput,
} from './env/audit/auditVerb.js';
import {
  handoffNoteOf,
  handoffPathOf,
  writeHandoffAttestations,
  writeHandoffNote,
} from './env/audit/handoffNote.js';
import { auditTransportOf } from '../src/modules/audit/auditOrg.js';
import { destroyEnvironment } from './env/envDestroy.js';
import { envSettingRefusal } from './env/envEverything.js';
import { withWhatResetsGaveBack } from './env/envGivenBack.js';
import {
  checkEnvFile,
  dependenciesOf,
  documentOf,
  pathText,
  readEnvFile,
  refusalLine,
  resolveEnvFile,
  unsetVariablesOf,
  type EnvFileRefusal,
  type EnvFileResolved,
} from './env/envFile.js';
import {
  dryRunLineOf,
  objectsOfRun,
  payloadOf,
  previewedRunsOf,
  previewLineOf,
  readDryRunOf,
  readPreviewOf,
  readRefreshOf,
  refreshLineOf,
  replacesInOneRun,
  type EnvKindRun,
} from './env/envKinds.js';
import { createdByResource, createdByRun, drawnOf, type EnvDrawn } from './env/envReferences.js';
import { StepAnswerError } from './env/kinds/common.js';
import { refusalOfDryRun, refusedLine, refusedLines } from './runRefused.js';
import { refusalOfFailure } from './jsonFailureRead.js';
import {
  forgeRecordsQueryOf,
  forgeRootsPlanFileOf,
  readForgeSource,
  type EnvSourceRead,
} from './env/kinds/forge.js';
import { sweepRootPlans } from '../src/modules/forge/roots/rootPlanStore.js';
import { frozenSasOf, readFrozenDataset, type EnvDatasetRead } from './env/kinds/frozen.js';
import {
  createdAfterMaskingCounted,
  maskStoreOf,
  type MaskCreatedAfter,
} from './env/kinds/mask.js';
import {
  readReplayCheckpoint,
  type EnvReplayCheckpointRead,
  type ReplayOfRun,
} from './env/kinds/replay.js';
import {
  envTargetOf,
  myDomainListingWords,
  noStateGuard,
  noStateQuestion,
  sameOrganization,
  sandboxListing,
  stateRefusal,
  stateTargetRefusal,
  storeRefusal,
  targetRefusal,
  type EnvRefusal,
  type EnvTarget,
} from './env/envGuards.js';
import {
  INIT_TEMPLATE,
  initFileRefusal,
  initFileText,
  initLines,
  initResultOf,
  initTemplateRefusal,
  noFileWords,
  writeInitFile,
} from './env/envInit.js';
import { defaultEnvLocksDir, envLockHolder, envLockLine } from './env/envLock.js';
import {
  CHECKPOINT_SCRIPT,
  checkpointEstimateLine,
  checkpointPreviewLine,
  checkpointStepsOf,
  driftOf,
  envCheckpointStoreOf,
  estimateReadOf,
  rewindPreviewLines,
  takeSettingsOf,
  type CheckpointEstimateRead,
} from './env/envCheckpoints.js';
import {
  RESOURCE_BLOCKED,
  classifyResources,
  destructionPlan,
  envPlan,
  liveResources,
  planAnswer,
  planChanges,
  planDrifts,
  planLines,
  planRefusals,
  refusalsOfAnswer,
  refusalsOfRun,
  refusedJson,
  removalOrder,
  writes,
  type EnvActionDraft,
  type EnvBudget,
  type EnvDryRun,
  type EnvRunPreview,
} from './env/envPlan.js';
import { fieldsCopiedByRuns, fieldsEmptyOf, type FieldsCopied } from './env/envFieldsCopied.js';
import { modesOfState } from './env/envModeLeft.js';
import { envPlanVerdict } from './env/envPlanVerdict.js';
import { sayDryRunVerdict } from './dryRunVerdict.js';
import { planSummaryMarkdown, writePlanSummary } from './env/envPlanSummary.js';
import { outputLines, outputOf, outputSetAsideLine, outputStateOf } from './env/envOutput.js';
import { envRunsKept, recoverEnvState, recoverLines } from './env/envRecover.js';
import {
  previewEnvRewind,
  type AskedRewind,
  rewindEnvironment,
  rewindQuestionOf,
  rewindRefusalOf,
  rewindResultLines,
  type EnvRewindInput,
} from './env/envRewind.js';
import {
  outRefusal,
  planDifferences,
  planDiffersRefusal,
  readSavedPlan,
  savedPlanHeldLine,
  savedPlanLine,
  savedPlanMoved,
  savedPlanOf,
  savedPlanRefusal,
  variableModeOf,
  writeSavedPlan,
} from './env/envSavedPlan.js';
import {
  EnvStateError,
  envJournalDirOf,
  envRunIdOf,
  journalInsideRepository,
  nextRunNumber,
  openEnvStore,
  repositoryHolding,
  stateExpiresAt,
  type EnvStateExpired,
  type EnvStore,
} from './env/envState.js';
import { lostSessionRefusal } from './lostSession.js';
import { holdOutputWhole } from './wholeOutput.js';
import { sayCommittedWithHome } from './homeInGit.js';
import { commandOf, typedWord } from './invocation.js';
import { saidLine, saidThrown } from './saidLine.js';

const HELP = `sandforge env — apply a sandforge.yaml to an org: the data an environment needs, declared in
your repository, created, kept and deleted, without the editor.

Examples (DEV stands for the sf alias of your org):
  pnpm exec tsx packages/extension/cli/sandforge-env.ts plan --org DEV
  pnpm exec tsx packages/extension/cli/sandforge-env.ts apply --org DEV
  pnpm exec tsx packages/extension/cli/sandforge-env.ts destroy --org DEV

Usage:
  pnpm exec tsx packages/extension/cli/sandforge-env.ts <command> [--file <sandforge.yaml>] --org <alias> [options]

Commands:
  init      write a first sandforge.yaml, filled from a built-in Seed template, never over a file;
            with --org, typed first, a sandbox is listed in it, and a production org refused;
            writes nothing to an org, and without --org reaches none
  validate  check the file, offline: its schema, each resource against its module's own rules,
            the order of the resources, the variables it names; reaches no org
  plan      say what apply would do to the org: per resource, create, keep, replace, delete, or why
            it is blocked; what an earlier apply left there and what changed since; per object the
            records it would write; the API requests, storage and emails it takes; writes nothing
  apply     do what plan says, after asking you to type the org's alias exactly as --org gives
            it; applied again, it writes nothing; stopped, run it again and it takes up
  destroy   delete what apply created, the last resource first, into the recycle bin, and put its
            users back as they were; name what it cannot delete
  reset     rewind the org to the checkpoint taken after the last apply: what anyone created,
            changed or deleted since is undone, the environment's records back as applied;
            between two test suites, after asking you to type the org's alias exactly as --org
            gives it
  state     list the environments kept on this machine, or those of one org (--org, an alias or
            an Organization Id); reaches no org
  state recover
            rebuild the state of the file's environment on --org, lost or damaged, from the run
            files the journal directory keeps, every resource marked for the next plan to
            replace; a damaged state is set aside, kept; reads the org's kind, writes nothing to it
  output    print what an apply created in the org: per resource, the ids of its records by
            object, as its runs' files on this machine name them, and the users a users
            resource set up; --org, the alias it was applied by or the Organization Id; reaches
            no org
  audit     read the org, writing nothing to it: whether it delivers email, its scheduled jobs
            against the inventory kept before its refresh, and the endpoints that still name
            production; each part the file's audits do not turn off

Required:
  --org <alias>              sf CLI alias of the org to fill (init, validate and state: not
                             needed; state recover: the org the state was of)

Options:
  --file <path>              the file (default: sandforge.yaml in this folder)
  --alias <role>=<alias>     the alias of a role the file's orgs name; wins over its variable
  --json                     the answer alone on stdout, every other line on stderr
init:
  --template <id>            the built-in Seed template the file names (default:
                             prebuilt-crm-starter); one Seed does not ship is refused, with
                             those it does
plan:
  --fail-on-change           exit 3 when apply would write or delete anything
  --fail-on-drift            exit 3 when the org no longer holds the environment as applied:
                             records deleted or changed since, or those of a resource
                             applied that could not be read; refused with --quick, which reads
                             none of them
  --quick                    skip the dry runs and the removal previews: no counts, and no word
                             on what the org holds, so --fail-on-drift does not go with it
  --replace <resource>, --replace-drifted, --accept-automation, --accept-emails,
  --accept-user-emails, --accept-no-state, --accept-staging
                             plan what apply would do with them; --out keeps them with the plan
  --accept-other-masking     plan what apply would do with it; --out does not keep it
  --out <file>               keep the plan in <file>, for apply --plan: outside the repository
                             that holds the file, unless --out-in-repository
  --out-in-repository        keep it inside that repository all the same, in a folder of it
                             that is never committed
  --summary <file.md>        write the plan in Markdown there too, for a pull request: names
                             and counts, never an Id, a username or a word the org said; under
                             GitHub Actions, appended to the job's step summary as well
apply:
  --plan <file>              apply the plan plan --out kept there, with the switches it was made
                             with, or refuse it, writing nothing
  --replace <resource>       replace a resource kept or drifted; repeat for more
  --replace-drifted          replace every drifted resource
  --accept-automation        delete the records a replace or a delete deletes although the org
                             runs automation as it does, and let a frozen resource load
                             although it runs some as the load's records go in
  --accept-emails            let the seed, clone and frozen resources write although the org
                             delivers every email its automation sends (Setup > Deliverability:
                             All email), or would not say whether it does, and what still runs
                             sends some; without it their dry runs block the plan, and
                             --accept-automation and accept: { automation: true } never stand
                             for it
  --accept-user-emails       let Salesforce email the people whose address a users resource asks
                             back: the confirmation link of each, a system email, which leaves
                             under System email only too; without it the plan refuses the
                             apply (USERS_EMAILS_NOT_ACCEPTED), and no file accepts it
  --accept-other-masking     let a mask resource run although another masking of the org is under
                             way on this machine, in a VS Code window or on a command line;
                             without it the plan names that run and refuses the apply
                             (MASKING_UNDER_WAY). With --plan too
  --accept-no-state          apply to a Developer Edition or a sandbox this machine has no state
                             of: records an earlier apply left there would be created twice; on a
                             terminal, without --yes, the alias typed at the question accepts it,
                             unless the journal directory keeps runs of the environment
  --accept-staging           apply to a sandbox marked Staging on the extension's Organizations
                             page, which may hold real data, what SandForge asks about there: a
                             delete, a replay, accesses withdrawn, more than 10,000 records
                             written. On a terminal the question says the mark, and the alias
                             typed answers it; without it the plan refuses an apply --yes
                             (STAGING_UNCONFIRMED). A frozen resource is refused there, and no
                             flag lifts it (STAGING_ORG)
  --handoff <file.md>        write the handoff note there once the apply ended, outside the
                             repository that holds the file unless --out-in-repository; without
                             it, a file whose audits ask handoff: true keeps it in handoff/ of
                             the journal directory, its owner's alone
  --yes                      do not ask; without it and with no terminal, stop at the question,
                             exit 2, having written nothing
destroy:
  --include-changed          delete also the records changed since apply, or by someone else while
                             it was still writing, and what was created under them since: on a
                             shared sandbox, a colleague's work
  --sweep                    delete also what the org's automation made for each run: what a
                             removal can tie to the run's records; the plan reads what it would
                             delete, and what fires as it does
  --accept-automation        delete although the org runs automation as it deletes records
  --accept-emails            with --rewind, rewind although the org delivers the emails what still
                             runs sends, or would not say whether it does
  --rewind                   rewind the org to the checkpoint taken before the first apply
                             instead: everyone's changes since are undone, not only the
                             environment's records, and its checkpoints are then deleted
  --accept-no-undo           with --rewind, rewind although undo could not bring back some of
                             the records it deletes
  --accept-unseen            with --rewind, for a user without View All Data and Modify All
                             Data, rewind although the org deletes along with its records some
                             of objects the user is not proven to see, tasks and events among them
  --accept-people-at-work    with --rewind, rewind although people other than its user changed
                             records of the checkpoint's objects in the hour before: on a
                             sandbox or a Developer Edition, refused without it (exit 1),
                             unless the file says checkpoint.reset.refuseWhenActive: false
  --accept-staging           with --yes, delete the environment from a sandbox marked Staging
                             on the extension's Organizations page, which may hold real data, or
                             rewind it: refused without it (STAGING_UNCONFIRMED); on a terminal
                             the question says the mark, and the alias typed answers it
  --yes                      as for apply
reset:
  --accept-automation        rewind although the org runs automation as records are written back
  --accept-emails            rewind although the org delivers the emails what still runs sends, or
                             would not say whether it does
  --accept-no-undo           rewind although undo could not bring back some of the records it
                             deletes
  --accept-unseen            as for destroy --rewind
  --accept-people-at-work    as for destroy --rewind
  --accept-staging           as for destroy
  --yes                      as for apply
audit:
  --save                     keep the scheduled jobs read, in audits/ of the journal directory by
                             the org's host, to compare with after its next refresh
  --fail-on-findings         exit 3 on a job gone or run as a user who can no longer, an endpoint
                             that names production, or a deliverability open to all email

The file holds no secret: org credentials stay with the sf CLI. A value comes from the environment
only where the file writes { env: NAME }. The org to fill is never in the file. A resource's
accept: { automation: true } is the file's --accept-automation for that resource.

A forge resource clones from the org its source names: a role of the file's orgs, its alias
given there, in a { env: NAME } variable or with --alias. A record named by a query is the one
row its source answers, read at each plan. Each forge run is held to the count its dry run gave
the plan: a source that grew since is refused, not written. Once it ended, the clone verifies
what it created. An object not read, a record not there or a lookup that does not hold leaves it
partial: the next apply deletes it and clones it again. The rest is said and leaves it applied:
a part that could not be checked, such as its lookups, or more records created by the run's user
during the run than the run wrote, as a flow of the org to fill makes them. A source that is a
production org is refused unless the resource anonymizes what it clones (anonymize) or the file
accepts real data (accept: { realData: true }); emails and phone numbers are neutralized either
way, unless keepContactPoints.

anonymize: { everything: true } at the top of the file has every forge and replay resource go in
the mode everything, which replaces most account names, addresses and texts too, never all. A
forge resource takes the same key for itself alone, a replay mask: { everything: true }.
SANDFORGE_ANONYMIZATION=everything does what the key at the top does, for plan and apply, and no
file lowers it. The plan says the mode of each and what stays; a change of mode is a replace. A
value other than everything and standard is refused, exit 2, before any org is reached.

The file's checkpoint.before takes a checkpoint of the org before the first write of its first
apply, which destroy --rewind returns to; checkpoint.after takes one once an apply ended 0, and
again after each apply that writes, which reset returns to and plan compares the whole org with.
sandforge checkpoint takes, rewinds to and deletes them, in checkpoints/ of the journal
directory: they hold the org's values in clear. plan says what each take costs and what refuses
it, which refuses the apply before its first write. A destroy that left nothing deletes
them; reset keeps them, and sandforge checkpoint undo undoes a reset.

A frozen resource loads a Frozen Dataset frozen beforehand, through sandforge frozen: its
configuration committed beside the file, its dataset named by its path from the root or in a
{ env: NAME } variable, and pinned by its version and its digest — a dataset whose digest is not
the file's is refused, both named. Each load is held to the count its dry run gave and judged by
the verification it chains; a replace is a reload, refused when it would leave records. A load,
the first one too, is blocked while the org runs automation as it inserts or updates its records,
and a reload while it runs any as its purge deletes, unless --accept-automation or the
resource's accept: { automation: true } takes it.

A mask resource masks records the org already holds, a sandbox copied from production, with
DataOps rules, through sandforge dataops: a set of the file's masking, or a template that ships.
Each run first takes a snapshot of the values it writes over, and masks only the records it
holds: one created since is left as it is and counted, partial, exit 3, for the next apply.
A masking applied is kept while its condition selects the records it masked. destroy never unmasks: it deletes the resource's store, its snapshots with it, the
only copy of the values masked: putting them back from a snapshot, with sandforge dataops, is
your own act, before a destroy, and plan and destroy give the line. A file with a mask resource
takes no checkpoint.before, and destroy --rewind is refused while the state names one.

A users resource hands a sandbox back to its testers, through sandforge users: per user, by
its production username or the sandbox's, its address the copy put under .invalid asked back,
an activation, a freeze, a profile, permission sets, their groups, groups and queues. It is
applied before every other resource, whatever the file's order, and undone after them all;
its replace converges from its last run, never everything undone then set up again. An
address asked back awaits its owner's click on the link Salesforce mails to it; the plan sums
those emails, which the line alone accepts (--accept-user-emails). A destroy deletes the
assignments and memberships the environment added and puts each user back as it was, never an
address, never a user deleted.

A replay resource replays a checkpoint through sandforge checkpoint replay: by its id, the
newest of a name — of this sandbox before its refresh, or of the org its role from: names —,
or an exported file whose key the variable keyEnv names. The plan resolves it to one checkpoint
of this machine, which the replay writes from; one it does not find blocks the apply.
A checkpoint DataOps masked or erased its org after blocks it too, as does a person it erased from
the org the replay goes into, the fields and objects named, unless the resource's
accept: { unmask: true } or accept: { erased: true } takes it, reviewed. So does an object it masks
although neither the checkpoint nor the org it goes into says how its fields are classified in
Setup, unless accept: { unreadClassification: [Contact] } names it.

A seed relation may draw its parents from the records another resource created:
parents: { from: <resource>.<Object> }. They are read from that resource's own run, handed to
the seed by their ids, at most 2,000 or the relation's limit, and counted exactly once that
resource has run; the resource drawn from runs first, and is deleted last.

plan --out keeps the plan in a file, JSON: its actions and their counts, the org's Organization
Id, the state's serial and lineage, the file's digest, the switches of its line and the seeds
its dry runs drew; ids, counts and words, never a record's value or a credential. apply --plan
applies that plan and nothing else: it reads the org again with the same previews and dry
runs, the same seeds, and refuses, exit 1, writing nothing, when the org, the state, the file,
an action or a count is not the plan's, or the plan is a day old: plan again. In a pipeline,
plan in the pull request, apply on merge.

output names, of each resource the state holds, the records its last run created, by object:
those a test suite runs against. A resource a destroy deleted names none, nor does a mask
resource, which creates none and says what it masked; nor one not applied whole, and output
then exits 3. It names what the runs kept: a record deleted since is still named, which plan
reads.

A production org is refused before anything is read, exit 1. No flag lifts it. A sandbox is
written to only when the file lists it under targets.sandboxes, by its Organization Id or by its
My Domain ({ myDomain: acme--uat }, which a refresh keeps), and allows the sandbox kind; scratch
orgs and Developer Edition orgs need no listing. A scratch org is told apart by the Dev Hub the
sf CLI names for it; one it names none for is taken for a sandbox. A sandbox whose state this
machine kept under its Organization Id before a refresh, on the same host, is applied anew
without --accept-no-state: the plan says the state it sets aside, kept.

audits: in the file asks what an apply reads once it wrote, after checkpoint.after: never a
write, and never what the apply ends with — an audit not read is said not read, with why.
handoff: true has the apply write a note of what it did and what is left to do.

What apply keeps of the org is the state: ids, counts and dates, never a record's values, in
env/<Organization Id>/<name>/ of the folder SANDFORGE_JOURNAL_DIR names (default: ~/.sandforge),
beside the run files of the seeds and clones it ran; each frozen resource's loads are kept
there, in a sas of its own, and each mask resource's snapshots, in a DataOps store of its own,
which hold the values it wrote over in clear until destroy deletes them. That folder must be
outside the repository that holds the file.
Keep it between the jobs that apply and destroy, in a cache keyed by the org. A scratch org's
state is deleted 30 days after its last write. Two machines applying to one org at once are not
kept apart: give the jobs one concurrency group.

Exit codes: 0 done (validate: the file is valid; plan: answered; apply: every resource applied
whole, or nothing to do; destroy: every record deleted; reset and destroy --rewind: read again,
the org matches the checkpoint; output: every resource's records named, or deleted); 1 refused
before it read or wrote — a production org, a kind of org or a sandbox the file does not allow, a
protected org, a state of another org, no state without --accept-no-state, another apply of the
org under way, a removal or a frozen load refused for automation without --accept-automation,
more API requests, storage or emails than the org has left, summed over the resources each of
which fits (ENV_API_REQUESTS_EXCEEDED, ENV_STORAGE_EXCEEDED, ENV_EMAILS_EXCEEDED), a resource
blocked for what its script gave no code of (RESOURCE_BLOCKED), emails the org delivers or would not
say it withholds without --accept-emails (a clone's, a seed's or a load's EMAILS_NOT_ACCEPTED, a
rewind's EMAILS_DELIVERED), emails to people without --accept-user-emails
(USERS_EMAILS_NOT_ACCEPTED), a refusal of sandforge users (USERS_*), a checkpoint a replay
names that this machine does not keep (REPLAY_CHECKPOINT_NOT_FOUND) or whose org DataOps masked
or erased since, not accepted in the file (REWIND_PREDATES_ERASURE), a
checkpoint the file asks that its script refuses, a
production source without anonymize or accept: { realData: true }, no checkpoint to reset or
rewind to, a rewind refused for want of --accept-automation, --accept-no-undo or
--accept-unseen, a rewind refused for people at work without --accept-people-at-work
(PEOPLE_ACTIVE), a rewind of a sandbox marked Staging, or an apply or a destroy that deletes,
replays, withdraws accesses or writes more than 10,000 records there, with --yes and without
--accept-staging (STAGING_UNCONFIRMED), a frozen resource there (STAGING_ORG), a rewind past
checkpoint.reset.maxRecords (TOO_MANY_TO_REWIND) or to a checkpoint from before DataOps erased a
person (REWIND_PREDATES_ERASURE), a plan --plan names that no longer holds, is a day old or was
refused when it was made, no state for output to read, a state recover of a state that reads, of
another org or of a later SandForge, of a summary
of another org or that does not read, of two runs of one rank, or of no run at all —, or nothing
written; 2 a bad command line, a file that does not validate, or for init one that is there
already, a variable not set, the journal directory or a dataset inside the file's repository, --out
or --handoff inside it, a file --plan
names that is no plan, a question with no terminal (give --yes); 3 partial (apply: a resource
partial, or
failed after others wrote, or records of it left with what a lower anonymization mode wrote;
destroy: records left, each with why; reset and destroy --rewind:
records still differ; plan with --fail-on-change or --fail-on-drift: changes or drift found;
output: a resource not applied whole, or whose records cannot be read; audit with
--fail-on-findings: findings); 4 unstable (a seed run's, a forge run's
or a frozen load's verification found records still changing; reset and destroy --rewind: someone
changed records during it: look at those it names, then run it again — when all it said is that
some were maybe written over, it finds nothing left to rewind, and a destroy ends there); 130, 143,
129 Ctrl-C, SIGTERM or SIGHUP stopped it — run it again: it takes up from the state. One that
comes once the verb has nothing left to do cuts nothing: it ends with the code of its work.
`;

// ─── The command line ────────────────────────────────────────────────────────

const COMMANDS = [
  'init',
  'validate',
  'plan',
  'apply',
  'destroy',
  'reset',
  'state',
  'output',
  'audit',
] as const;
type Command = (typeof COMMANDS)[number];

const isCommand = (word: string): word is Command => (COMMANDS as readonly string[]).includes(word);

/** What each command reads of its line, after its own word. */
const FLAGS: Readonly<Record<Command, CommandFlags>> = {
  init: { words: 1, switches: ['--json'], values: ['--file', '--org', '--template'] },
  validate: { words: 1, switches: ['--json'], values: ['--file'] },
  plan: {
    words: 1,
    switches: [
      '--json',
      '--fail-on-change',
      '--fail-on-drift',
      '--quick',
      '--replace-drifted',
      '--accept-automation',
      '--accept-emails',
      '--accept-user-emails',
      '--accept-other-masking',
      '--accept-no-state',
      '--accept-staging',
      '--out-in-repository',
    ],
    values: ['--file', '--org', '--alias', '--replace', '--out', '--summary'],
  },
  apply: {
    words: 1,
    switches: [
      '--json',
      '--replace-drifted',
      '--accept-automation',
      '--accept-emails',
      '--accept-user-emails',
      '--accept-other-masking',
      '--accept-no-state',
      '--accept-staging',
      '--out-in-repository',
      '--yes',
    ],
    values: ['--file', '--org', '--alias', '--replace', '--plan', '--handoff'],
  },
  destroy: {
    words: 1,
    switches: [
      '--json',
      '--include-changed',
      '--sweep',
      '--accept-automation',
      '--accept-emails',
      '--rewind',
      '--accept-no-undo',
      '--accept-unseen',
      '--accept-people-at-work',
      '--accept-staging',
      '--yes',
    ],
    values: ['--file', '--org', '--alias'],
  },
  reset: {
    words: 1,
    switches: [
      '--json',
      '--accept-automation',
      '--accept-emails',
      '--accept-no-undo',
      '--accept-unseen',
      '--accept-people-at-work',
      '--accept-staging',
      '--yes',
    ],
    values: ['--file', '--org', '--alias'],
  },
  state: { words: 1, switches: ['--json'], values: ['--org', '--file'] },
  output: { words: 1, switches: ['--json'], values: ['--org', '--file'] },
  // As the audits read their line (`AUDIT_FLAGS`), each flag named here for the page to list.
  audit: {
    words: AUDIT_FLAGS.words,
    switches: ['--json', '--save', '--fail-on-findings'],
    values: ['--file', '--org', '--alias'],
  },
};

/**
 * What `state recover` reads of its line, after its two words: the file, the
 * org, and the aliases of the file's org roles, which the digest the state
 * keeps of the file is taken with.
 */
const RECOVER_FLAGS: CommandFlags = {
  words: 2,
  switches: ['--json'],
  values: ['--file', '--org', '--alias'],
};

/** Everything the command line settled. */
export interface CliArgs {
  command: Command;
  /** `state recover`: the state rebuilt from the run files. */
  recover: boolean;
  /** The file, absolute. */
  file: string;
  /** Given with --file, or left to the default. */
  fileGiven: boolean;
  org?: string;
  /** init: the built-in Seed template the file names. */
  template?: string;
  aliases: Record<string, string>;
  json: boolean;
  failOnChange: boolean;
  failOnDrift: boolean;
  quick: boolean;
  replace: string[];
  replaceDrifted: boolean;
  acceptAutomation: boolean;
  /** The emails what still runs sends, for an org that delivers them all: never `acceptAutomation`. */
  acceptEmails: boolean;
  /** The emails Salesforce sends to the people whose address a users resource asks back. */
  acceptUserEmails: boolean;
  /** Mask although another masking of the org is under way on this machine; no plan keeps it. */
  acceptOtherMasking: boolean;
  acceptNoState: boolean;
  includeChanged: boolean;
  sweep: boolean;
  /** destroy: rewind the org to the checkpoint taken before the first apply. */
  rewind: boolean;
  acceptNoUndo: boolean;
  acceptUnseen: boolean;
  /** reset and destroy --rewind: rewind although people changed records in the hour before. */
  acceptPeopleAtWork: boolean;
  /** What is asked first in a sandbox marked Staging, answered: a delete there, a replay, a rewind. */
  acceptStaging: boolean;
  yes: boolean;
  /** plan: where to keep the plan for `apply --plan`, absolute. */
  out?: string;
  /** plan: keep it inside the file's repository all the same. */
  outInRepository: boolean;
  /** plan: where to write the plan in Markdown, absolute. */
  summary?: string;
  /** apply: the plan `plan --out` kept, absolute. */
  plan?: string;
  /** apply: where the handoff note is written, absolute. */
  handoff?: string;
  /** audit: keep the scheduled jobs read, to compare with after the next refresh. */
  save: boolean;
  /** audit: exit 3 on findings. */
  failOnFindings: boolean;
}

/**
 * The command a script an environment runs is told relays its lines: what of
 * a script's advice that reader can give. A destroy takes `--sweep` and hands
 * it on (`sandforge-env`); an apply and a plan take no sweep, and told the
 * same, a removal an apply's replace runs said "--sweep takes them first".
 * Relayed itself, by the MCP server, it names both: the server's env tools
 * hand this command no sweep, and no mute, which the server's own seed_run
 * and run_remove take. Told the server alone relayed it, a removal under
 * env_destroy said "With --mute-automation, …". Exported so it can be tested.
 *
 * @param outer - The command that relays this one, when one does.
 */
export function envRelayOf(command: Command, outer: string | undefined): string {
  const self = command === 'destroy' ? 'sandforge env' : `sandforge env ${command}`;
  return outer !== undefined && outer !== '' ? `${self}, relayed by ${outer}` : self;
}

/**
 * How an environment runs its steps: each script in a process of its own,
 * told that its lines are relayed by this command ({@link envRelayOf}),
 * whose reader cannot give it the options a script's own advice names.
 * Their lines are relayed with a count in place of each record Id
 * (`withoutRecordIds`): what this command says ends in the log of a CI job,
 * which others read, and holds no record Id, as its note and its attestation
 * hold none. Exported so it can be tested.
 */
export function envStepRunner(
  options: Omit<SpawnOptions, 'relayedBy' | 'relayLine'> = {},
  command: Command = 'destroy',
): CommandRunner {
  const outer = process.env[RELAYED_BY_VARIABLE]?.trim();
  return spawnRunner({
    ...options,
    relayedBy: envRelayOf(command, outer),
    relayLine: withoutRecordIds,
  });
}

/**
 * A runner given in place of the spawned one — a test's, which runs each
 * script's `main` in this process — told what a spawned script is told: the
 * command that relays its lines ({@link envRelayOf}), set in this process's
 * environment while the script runs and put back after. Steps run one at a
 * time. Told nothing, the scripts an environment's tests run said what they
 * say unrelayed, and those tests read words its reader never reads.
 * Exported so it can be tested.
 */
export function relayedRunner(runner: CommandRunner, relayedBy: string): CommandRunner {
  return async (script, args, signal, options) => {
    const before = process.env[RELAYED_BY_VARIABLE];
    process.env[RELAYED_BY_VARIABLE] = relayedBy;
    try {
      return await runner(script, args, signal, options);
    } finally {
      if (before === undefined) delete process.env[RELAYED_BY_VARIABLE];
      else process.env[RELAYED_BY_VARIABLE] = before;
    }
  };
}

/** Stop the command, exit 2, on a line it cannot read: said on stderr, nothing on stdout. */
function refuseLine(line: string): never {
  process.stderr.write(`${line} Run with --help.\n`);
  process.exit(2);
}

/** Read the command line, or stop, exit 2, on one that cannot be read. */
export function parseArgs(argv: readonly string[], cwd: string = process.cwd()): CliArgs {
  const args = argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(HELP);
    process.exit(0);
  }
  const command = args[0];
  if (command === undefined || command.startsWith('-')) {
    return refuseLine(
      'Name the command first: init, validate, plan, apply, destroy, reset, state, output or audit.',
    );
  }
  if (!isCommand(command)) {
    return refuseLine(
      `"${command}" is not a command of sandforge env: init, validate, plan, apply, destroy, ` +
        'reset, state, output or audit. Nothing was run.',
    );
  }
  const recover = command === 'state' && args[1] === 'recover';
  // `--yes=true`, a misspelt `--dryrun`, would be dropped without a word.
  refuseUnreadArguments(args, recover ? RECOVER_FLAGS : FLAGS[command]);
  const values = (flag: string): string[] => {
    const out: string[] = [];
    for (let at = 1; at < args.length; at++) {
      if (args[at] !== flag) continue;
      out.push(args[at + 1] ?? '');
      at++;
    }
    return out;
  };
  const single = (flag: string): string | undefined => {
    const given = values(flag);
    if (given.length > 1) refuseLine(`${flag} is given ${given.length} times: give it once.`);
    return given[0];
  };
  const aliases: Record<string, string> = {};
  for (const pair of values('--alias')) {
    const at = pair.indexOf('=');
    const role = at > 0 ? pair.slice(0, at) : '';
    const alias = at > 0 ? pair.slice(at + 1) : '';
    if (role === '' || alias === '') {
      refuseLine(`--alias wants <role>=<alias>, as --alias uat=UAT-ORG, not "${pair}".`);
    }
    if (role in aliases) refuseLine(`--alias gives the role ${role} twice: give it once.`);
    aliases[role] = alias;
  }
  const org = single('--org');
  if (
    (command === 'plan' ||
      command === 'apply' ||
      command === 'destroy' ||
      command === 'reset' ||
      command === 'output' ||
      command === 'audit' ||
      recover) &&
    org === undefined
  ) {
    refuseLine(`${recover ? 'state recover' : command} needs --org, the sf CLI alias of the org.`);
  }
  const template = single('--template');
  const unknown = template !== undefined ? initTemplateRefusal(template) : undefined;
  if (unknown !== undefined) refuseLine(unknown);
  const out = single('--out');
  if (out !== undefined && args.includes('--quick')) {
    refuseLine(
      '--out keeps a plan for apply --plan, which a quick plan cannot be: it counts nothing an ' +
        'apply is held to.',
    );
  }
  // It exited 0 with nothing read of the org: a job read there that nothing had drifted.
  if (args.includes('--fail-on-drift') && args.includes('--quick')) {
    refuseLine(
      '--fail-on-drift compares with the org, which a quick plan does not read: leave --quick out.',
    );
  }
  const handoff = single('--handoff');
  const summary = single('--summary');
  if (out === undefined && handoff === undefined && args.includes('--out-in-repository')) {
    refuseLine(
      command === 'apply'
        ? '--out-in-repository goes with --handoff: it says where the note may be kept.'
        : '--out-in-repository goes with --out: it says where the plan may be kept.',
    );
  }
  const plan = single('--plan');
  if (plan !== undefined) {
    // What the plan replaces and accepts is the line it was made with.
    const own = [
      '--replace',
      '--replace-drifted',
      '--accept-automation',
      '--accept-emails',
      '--accept-user-emails',
      '--accept-no-state',
      '--accept-staging',
    ];
    const given = own.filter((flag) => args.includes(flag));
    if (given.length > 0) {
      refuseLine(
        `${given.join(' and ')}: --plan applies the plan with the switches plan --out was given, ` +
          'kept in it. Give them to plan --out, then apply that plan.',
      );
    }
  }
  // A destroy by rewind takes the whole org back: a removal's switches would be read as kept.
  const rewind = args.includes('--rewind');
  if (rewind) {
    const removal = ['--include-changed', '--sweep'].filter((flag) => args.includes(flag));
    if (removal.length > 0) {
      refuseLine(
        `${removal.join(' and ')} are for a removal of the environment's records: --rewind rewinds ` +
          'the whole org to the checkpoint before the first apply. Give one or the other.',
      );
    }
  } else if (command === 'destroy') {
    for (const flag of [
      '--accept-emails',
      '--accept-no-undo',
      '--accept-unseen',
      '--accept-people-at-work',
    ]) {
      if (args.includes(flag)) {
        refuseLine(`${flag} goes with --rewind: a destroy by removal is no rewind.`);
      }
    }
  }
  const fileGiven = single('--file');
  const replace = values('--replace');
  return {
    command,
    recover,
    file: resolve(cwd, fileGiven ?? 'sandforge.yaml'),
    fileGiven: fileGiven !== undefined,
    ...(org !== undefined ? { org } : {}),
    ...(template !== undefined ? { template } : {}),
    aliases,
    json: args.includes('--json'),
    failOnChange: args.includes('--fail-on-change'),
    failOnDrift: args.includes('--fail-on-drift'),
    quick: args.includes('--quick'),
    replace: [...new Set(replace)],
    replaceDrifted: args.includes('--replace-drifted'),
    acceptAutomation: args.includes('--accept-automation'),
    acceptEmails: args.includes('--accept-emails'),
    acceptUserEmails: args.includes('--accept-user-emails'),
    acceptOtherMasking: args.includes('--accept-other-masking'),
    acceptNoState: args.includes('--accept-no-state'),
    includeChanged: args.includes('--include-changed'),
    sweep: args.includes('--sweep'),
    rewind,
    acceptNoUndo: args.includes('--accept-no-undo'),
    acceptUnseen: args.includes('--accept-unseen'),
    acceptPeopleAtWork: args.includes('--accept-people-at-work'),
    acceptStaging: args.includes('--accept-staging'),
    yes: args.includes('--yes'),
    ...(out !== undefined ? { out: resolve(cwd, out) } : {}),
    outInRepository: args.includes('--out-in-repository'),
    ...(plan !== undefined ? { plan: resolve(cwd, plan) } : {}),
    ...(handoff !== undefined ? { handoff: resolve(cwd, handoff) } : {}),
    ...(summary !== undefined ? { summary: resolve(cwd, summary) } : {}),
    save: args.includes('--save'),
    failOnFindings: args.includes('--fail-on-findings'),
  };
}

// ─── What the command runs with ──────────────────────────────────────────────

/** An org reached: its session and a connection to it. */
export interface Reached {
  session: SfOrg;
  conn: Connection;
}

/** What the command runs with, beside its line; tests give their own. */
export interface EnvCliDeps {
  /** Runs a script of this folder: spawned in a process of its own unless a test gives another. */
  runner?: CommandRunner;
  /** Reaches an org by its alias, through the sf CLI's session. */
  reach?: (alias: string) => Promise<Reached>;
  /** The journal directory: `SANDFORGE_JOURNAL_DIR`, else `~/.sandforge`. */
  journalDir?: string;
  /** Where the locks are: `~/.sandforge/locks`. */
  locksDir?: string;
  /** Asks for the alias to be typed: on the terminal unless a test gives another. */
  ask?: (question: string) => Promise<string>;
  /** Hears the stop signals; the process's own unless a test gives another. */
  onStop?: EnvStepDeps['onStop'];
  /** The checks a lock makes of its holder. */
  lockOptions?: EnvStepDeps['lockOptions'];
  /** The folder the file is read from by default. */
  cwd?: string;
}

/** This SandForge's version, which a new state records. */
function sandforgeVersion(): string {
  try {
    const read = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as {
      version?: unknown;
    };
    return typeof read.version === 'string' ? read.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** A verb stopped by a refusal: said on stderr, and with `--json` as the answer on stdout. */
class Stop extends Error {
  constructor(
    readonly answer: EnvRefusalAnswer,
    readonly code: number,
  ) {
    super(answer.refusal.message);
    this.name = 'Stop';
  }
}

function stopWith(refusal: EnvRefusal): Stop {
  return new Stop({ refusal: { code: refusal.code, message: refusal.message } }, refusal.exit);
}

function issueOf(refusal: EnvFileRefusal): EnvIssue {
  return {
    path: pathText(refusal.path),
    ...(refusal.resource !== undefined ? { resource: refusal.resource } : {}),
    message: refusal.message,
  };
}

/**
 * Refuses a value `SANDFORGE_ANONYMIZATION` does not take, before any org is
 * reached: of the verbs that copy an org's records, a plan and an apply.
 */
function refuseUnknownSetting(): void {
  const message = envSettingRefusal(process.env);
  if (message !== undefined) throw stopWith({ code: 'BAD_LINE', message, exit: 2 });
}

/** The line that runs a command of `sandforge env` on this one's file and org, as it is typed here. */
function envLine(command: Command, args: Pick<CliArgs, 'file' | 'fileGiven' | 'org'>): string {
  const file = args.fileGiven ? ` --file ${typedWord(args.file)}` : '';
  const org = args.org !== undefined ? ` --org ${typedWord(args.org)}` : '';
  return `${commandOf('env')} ${command}${file}${org}`;
}

/** The file read and checked offline, or the stop it ends the command with. */
function readDocument(args: Pick<CliArgs, 'command' | 'file' | 'fileGiven' | 'org'>): unknown {
  const { command, file } = args;
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err: unknown) {
    // A first file is of use to the commands that start from one. Its line
    // names their org: written without it, the file refused their sandbox.
    const starts = command === 'validate' || command === 'plan' || command === 'apply';
    const message =
      (err as NodeJS.ErrnoException).code === 'ENOENT'
        ? noFileWords(file, args.fileGiven, starts ? envLine('init', args) : undefined)
        : `${file} cannot be read: ${err instanceof Error ? err.message : String(err)}`;
    throw new Stop({ refusal: { code: 'FILE_UNREAD', message } }, 2);
  }
  const read = documentOf(text);
  if ('refusal' in read) {
    throw new Stop({ refusal: { code: 'INVALID_FILE', message: `${file}: ${read.refusal}` } }, 2);
  }
  return read.document;
}

/** The file's refusals as the command stops on them. */
function fileStop(file: string, refusals: readonly EnvFileRefusal[]): Stop {
  return new Stop(
    {
      refusal: {
        code: 'INVALID_FILE',
        message: `${file} does not validate:\n${refusals.map((r) => `  ${refusalLine(r)}`).join('\n')}`,
        issues: refusals.map(issueOf),
      },
    },
    2,
  );
}

/**
 * The org's `/limits`, read once, as the plan's gates hold the day's writes to
 * them: with what runs from this machine wrote to `organizationId` that they
 * have not counted yet, as each script's own gate reads them.
 */
export async function readBudget(
  conn: Pick<Connection, 'request'>,
  organizationId: string,
): Promise<EnvBudget> {
  let answer: Promise<unknown> | undefined;
  const transport: LimitsTransport = {
    request: (request) => (answer ??= conn.request(request)),
  };
  const unread = (err: unknown): { unread: string } => ({
    unread: err instanceof Error ? err.message : String(err),
  });
  const storage = await readDataStorage(limitsOfOrg(transport, organizationId)).catch(unread);
  const apiRequests =
    'unread' in storage || storage.dailyApiRequests === undefined
      ? await readApiBudget(transport).catch(unread)
      : storage.dailyApiRequests;
  const emails = await readEmailLimits(transport).catch(unread);
  return {
    apiRequests,
    storage,
    emails,
  };
}

/**
 * The refusal a dry run's `--json` answer names, when its script refused it;
 * nothing otherwise. A failure the script printed no JSON for is answered as
 * it exits (`jsonFailure.ts`): one refused under its code (`ORG_UNTYPED` of a
 * target the clone could not type) is read so too; a fault (`FAILED`) or a
 * stop is no refusal a real run would meet.
 */
function refusalOfAnswer(
  stdout: string,
  script: string,
): { code: string; message: string } | undefined {
  try {
    const raw: unknown = JSON.parse(stdout);
    const failed = refusalOfFailure(raw);
    return (
      refusalOfDryRun(raw, script) ??
      (failed !== undefined && !NO_REFUSAL_OF_A_FAILURE.has(failed.code) ? failed : undefined)
    );
  } catch {
    return undefined;
  }
}

/** The codes a failure's answer gives what is no refusal: a fault, a stop. */
const NO_REFUSAL_OF_A_FAILURE: ReadonlySet<string> = new Set(['FAILED', 'STOPPED']);

/**
 * What a verb that stops says on stderr: a refusal as every command says its
 * own, its code named, which without `--json` was in the answer alone. A
 * fault, a stop and a word not given refuse nothing, and are said as they are.
 */
function stopLine(refusal: EnvRefusalAnswer['refusal']): string {
  return refusal.code === 'DECLINED' || NO_REFUSAL_OF_A_FAILURE.has(refusal.code)
    ? saidLine(refusal.message)
    : ON_SEVERAL_LINES.has(refusal.code)
      ? refusedLines(refusal)
      : refusedLine(refusal);
}

/** The refusals written on several lines: the faults of a file, and what to paste in it. */
const ON_SEVERAL_LINES: ReadonlySet<string> = new Set(['INVALID_FILE', 'KIND']);

/**
 * Why a dry run that did not answer failed: the reason the answer of its
 * failure gives — never a frame of its stack nor a path of this machine —,
 * else the last line it said on stderr.
 */
function failedWords(ran: { code: number; stdout: string; stderr: string }): string {
  let reason: string | undefined;
  try {
    reason = refusalOfFailure(JSON.parse(ran.stdout))?.message;
  } catch {
    reason = undefined;
  }
  return `exit ${ran.code}: ${reason ?? lastLine(ran.stderr)}`;
}

/**
 * The last line a script said on stderr: what a refusal before its first
 * write is. Each record Id in it is said as a count, as the lines relayed
 * live say it: the plan reaches a pipeline's log, and `--out` keeps it.
 */
function lastLine(stderr: string): string {
  return withoutRecordIds(
    stderr
      .trim()
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1) ?? 'it said nothing',
  );
}

/** What a verb says of a state it deleted on its date. */
function expiredLine(expired: EnvStateExpired): string {
  return (
    `the state of ${expired.env} on ${expired.alias ?? expired.organizationId} expired on ` +
    `${expired.expiresAt}, a month after its last write, as a scratch org does: deleted`
  );
}

/** What the plan, the apply and the destroy share once the org is typed and the state read. */
interface Prepared {
  /** The environment's file, as the line names it. */
  file: string;
  resolved: EnvFileResolved;
  store: EnvStore;
  journalDir: string;
  locksDir: string;
  target: EnvTarget;
  reached: Reached;
  state: EnvState | undefined;
  warnings: string[];
  /** What a real apply would meet: no state without --accept-no-state. */
  noState?: EnvRefusal;
  /**
   * No state and no run kept, on a terminal: the apply's question says it, and
   * the alias typed accepts it. Of a plan, the apply it leads to asks it.
   */
  noStateAsked?: true;
  /** The state this machine kept of the sandbox before its refresh, set aside: the plan says it. */
  refreshed?: EnvPlanRefreshed;
  /** The file lets the sandbox through by its My Domain. */
  listedByMyDomain: boolean;
  runner: CommandRunner;
}

/** The org an alias names, reached and typed live, or the stop: not connected, or no org an environment is applied to. */
async function typedOrgOf(
  alias: string,
  deps: EnvCliDeps,
): Promise<{ reached: Reached; target: EnvTarget }> {
  let reached: Reached;
  try {
    reached = await (deps.reach ?? reachOrg)(alias);
  } catch (err: unknown) {
    throw new Stop(
      {
        refusal: {
          code: 'NOT_CONNECTED',
          // What sf said of the alias says what to do; "could not be reached"
          // sent the reader to the network.
          message:
            err instanceof SfSessionError
              ? err.message
              : `${alias} could not be reached: ${err instanceof Error ? err.message : String(err)}`,
        },
      },
      FAILED_EXIT,
    );
  }
  let typedTarget: TypedTarget | { unread: string; error: unknown };
  try {
    typedTarget = await typeTarget(reached.conn);
  } catch (err: unknown) {
    typedTarget = { unread: err instanceof Error ? err.message : String(err), error: err };
  }
  const typedOrg = envTargetOf(alias, typedTarget, reached.session);
  if ('refusal' in typedOrg) throw stopWith(typedOrg.refusal);
  return { reached, target: typedOrg.target };
}

/**
 * Read the file and its variables, open the states, reach and type the org,
 * and read its state: every refusal a guard makes before any record is read.
 */
async function prepare(
  args: CliArgs,
  deps: EnvCliDeps,
  say: (line: string) => void,
): Promise<Prepared> {
  const document = readDocument(args);
  const read = readEnvFile(document, dirname(args.file), process.env, { aliases: args.aliases });
  if ('refusals' in read) throw fileStop(args.file, read.refusals);
  let resolved = read.resolved;
  const names = resolved.resources.map((resource) => resource.name);
  for (const name of args.replace) {
    if (!names.includes(name)) {
      throw new Stop(
        {
          refusal: {
            code: 'BAD_LINE',
            message: `--replace ${name} names no resource of the file: it has ${names.join(', ')}.`,
          },
        },
        2,
      );
    }
  }

  const journalDir = deps.journalDir ?? envJournalDirOf();
  const locksDir = deps.locksDir ?? defaultEnvLocksDir();
  const inside = journalInsideRepository(dirname(args.file), journalDir);
  const opened = openEnvStore({ journalDir, fileFolder: dirname(args.file) });
  if ('refusal' in opened) throw stopWith(storeRefusal(opened.refusal, inside !== undefined));
  const store = opened.store;
  for (const expired of await store.sweep()) {
    say(expiredLine(expired));
  }

  const { reached, target } = await typedOrgOf(args.org ?? '', deps);
  const targets = resolved.checked.file.targets;
  const plans = args.command === 'plan' || args.command === 'apply';
  // A sandbox the file neither allows nor lists: what its first apply then
  // asks is said with it, from this machine alone, as it is what comes next.
  const firstApply =
    plans &&
    target.kind === 'sandbox' &&
    !targets.kinds.includes('sandbox') &&
    (await store.read(target.organizationId, resolved.checked.file.name).catch(() => null)) ===
      undefined &&
    (await envRunsKept({ store, journalDir }, { resolved, target })) === 'none' &&
    (await store.refreshedOf(target, resolved.checked.file.name)) === undefined;
  const refused = targetRefusal(targets, target, { env: resolved.checked.file.name, firstApply });
  if (refused !== undefined) throw stopWith(refused);

  // A recover reads the state its own way: one that does not read is what it
  // sets aside.
  let state: EnvState | undefined;
  try {
    state = args.recover
      ? undefined
      : await store.read(target.organizationId, resolved.checked.file.name);
  } catch (err: unknown) {
    if (err instanceof EnvStateError) throw stopWith(stateRefusal(err));
    throw err;
  }
  if (state !== undefined) {
    const other = stateTargetRefusal(state, resolved.checked.file.name, target);
    if (other !== undefined) throw stopWith(other);
  }
  const warnings: string[] = [];
  let noState: EnvRefusal | undefined;
  let noStateAsked = false;
  let refreshed: EnvPlanRefreshed | undefined;
  if (state === undefined && plans) {
    const runsKept = await envRunsKept({ store, journalDir }, { resolved, target });
    // A state of this sandbox kept under its former Id, on the same host:
    // the refresh took what it held, and it is set aside, never deleted.
    const before = await store.refreshedOf(target, resolved.checked.file.name);
    // A first apply on a terminal asks the alias, which accepts it, and its
    // plan says so: a job with --yes, --json or no terminal, its cache lost,
    // stays refused.
    const first = !args.acceptNoState && runsKept === 'none' && target.kind !== 'scratch';
    const asked = first && asksOnTerminal(args, deps);
    const guarded = noStateGuard(
      target,
      resolved.checked.file.name,
      args.acceptNoState || asked,
      runsKept,
      before,
    );
    if ('refusal' in guarded) noState = guarded.refusal;
    else if (guarded.refreshed !== undefined) refreshed = guarded.refreshed;
    // The question, or the plan's last lines, carry it.
    else if (asked) noStateAsked = true;
    else warnings.push(guarded.warning);
  }
  // Let through by its My Domain, which a refresh keeps: said, and that its
  // Id changed since the last apply, as a sandbox deleted and made again
  // under its name would be let through too.
  const listedByMyDomain = sandboxListing(resolved.checked.file.targets, target)?.by === 'myDomain';
  if (plans && listedByMyDomain) {
    warnings.push(`${target.alias}: ${myDomainListingWords(refreshed !== undefined)}`);
  }
  const holder = envLockHolder(locksDir, target.organizationId, deps.lockOptions);
  if (holder !== undefined) {
    warnings.push(`${envLockLine(holder)}: this plan may be out of date when it ends`);
  }
  // The source of each forge resource, read for a plan and an apply: the org
  // its alias reaches and the record its query names, which its fingerprint
  // is of; the dataset of each frozen resource, held to the file's pin. A
  // destroy takes back what the state names, and a reset rewinds to a
  // checkpoint of it: neither reads a source or a dataset.
  if (plans) {
    const relay = serverRelayOf(process.env, args.file, target.alias);
    const sources = await readSources(resolved, target, deps, say, relay);
    const datasets = await readDatasets(resolved, say);
    const checkpoints = await readCheckpoints(resolved, target, reached, {
      journalDir,
      locksDir,
    });
    for (const resource of resolved.resources) {
      const refused =
        relay !== undefined && resource.kind === 'replay'
          ? serverReplayRefusal(resource.run, relay)
          : undefined;
      if (refused !== undefined) {
        checkpoints[resource.name] = { refusal: refused, code: REAL_DATA_NOT_ALLOWED };
      }
    }
    const read =
      Object.keys(sources).length + Object.keys(datasets).length + Object.keys(checkpoints).length;
    if (read > 0) {
      const again = resolveEnvFile(resolved.checked, process.env, {
        aliases: args.aliases,
        sources,
        datasets,
        checkpoints,
      });
      if ('refusals' in again) throw fileStop(args.file, again.refusals);
      resolved = again.resolved;
    }
  }
  return {
    file: args.file,
    resolved,
    store,
    journalDir,
    locksDir,
    target,
    reached,
    state,
    warnings,
    ...(noState !== undefined ? { noState } : {}),
    ...(noStateAsked ? { noStateAsked: true as const } : {}),
    ...(refreshed !== undefined ? { refreshed } : {}),
    listedByMyDomain,
    runner:
      deps.runner !== undefined
        ? relayedRunner(
            deps.runner,
            envRelayOf(args.command, process.env[RELAYED_BY_VARIABLE]?.trim()),
          )
        : envStepRunner({}, args.command),
  };
}

/**
 * What each forge resource's source answers: the org its role's alias
 * reaches, and the one row its record's query names. Each alias is reached
 * once. A source that cannot be reached, a query that answers no row or
 * more than one, and a source that is the org to fill are said, and the plan
 * blocks the resource: a clone reads one org and writes another.
 */
async function readSources(
  resolved: EnvFileResolved,
  target: EnvTarget,
  deps: EnvCliDeps,
  say: (line: string) => void,
  relay?: EnvServerRelay,
): Promise<Record<string, EnvSourceRead>> {
  const reached = new Map<string, Promise<Reached>>();
  const sources: Record<string, EnvSourceRead> = {};
  // The command that checks the machine is named once, not under each resource.
  let doctorSaid = false;
  for (const resource of resolved.resources) {
    if (resource.kind !== 'forge') continue;
    const { role, alias } = resource.source;
    say(`${resource.name}: reading its source, the ${role} org (${alias})`);
    let conn: Connection;
    try {
      let reaching = reached.get(alias);
      if (reaching === undefined) {
        reaching = (deps.reach ?? reachOrg)(alias);
        reached.set(alias, reaching);
      }
      conn = (await reaching).conn;
    } catch (err: unknown) {
      sources[resource.name] = {
        refusal:
          err instanceof SfSessionError
            ? `the ${role} org: ${doctorSaid ? withoutDoctor(err.reason) : err.reason}`
            : `the ${role} org (${alias}) could not be reached: ${err instanceof Error ? err.message : String(err)}`,
      };
      doctorSaid ||= err instanceof SfSessionError && err.reason.includes(doctorSentence());
      continue;
    }
    const read = await readForgeSource(conn, resource.run, role, alias, relay);
    sources[resource.name] =
      'organizationId' in read && sameOrganization(read.organizationId, target.organizationId)
        ? {
            refusal:
              `its source, the ${role} org (${alias}), is the org to fill: a clone reads one ` +
              'org and writes another',
          }
        : read;
  }
  return sources;
}

/**
 * What each frozen resource's dataset holds: its digest and version, held to
 * what the file pins. A dataset that is not the one pinned is said, and the
 * plan blocks the resource.
 */
async function readDatasets(
  resolved: EnvFileResolved,
  say: (line: string) => void,
): Promise<Record<string, EnvDatasetRead>> {
  const datasets: Record<string, EnvDatasetRead> = {};
  for (const resource of resolved.resources) {
    if (resource.kind !== 'frozen') continue;
    say(`${resource.name}: reading its dataset at ${resource.dataset.dir}`);
    datasets[resource.name] = await readFrozenDataset(resource.dataset.dir, resource.run.dataset);
  }
  return datasets;
}

/**
 * The checkpoint each replay resource replays, resolved from this machine's
 * files alone: a file's from its header, before any key; the others' among
 * the checkpoints of the environment's store. One not found blocks the
 * resource, in its refusal's words, before its dry run: its line names the
 * checkpoint by the id resolved here.
 */
async function readCheckpoints(
  resolved: EnvFileResolved,
  target: EnvTarget,
  reached: Reached,
  where: { journalDir: string; locksDir: string },
): Promise<Record<string, EnvReplayCheckpointRead>> {
  const checkpoints: Record<string, EnvReplayCheckpointRead> = {};
  for (const resource of resolved.resources) {
    if (resource.kind !== 'replay') continue;
    checkpoints[resource.name] = await readReplayCheckpoint(
      resource.run,
      resource.checkpoint,
      {
        alias: target.alias,
        organizationId: target.organizationId,
        username: reached.session.username,
        instanceUrl: reached.session.instanceUrl,
      },
      { storeRoot: envCheckpointStoreOf(where.journalDir), locksDir: where.locksDir },
    ).catch((err: unknown) => ({
      code: 'STORE_REFUSED',
      refusal: `its checkpoint could not be read: ${err instanceof Error ? err.message : String(err)}`,
    }));
  }
  return checkpoints;
}

/** The production way to reach an org: the sf CLI's session. */
async function reachOrg(alias: string): Promise<Reached> {
  const session = await loadOrg(alias);
  return { session, conn: makeConn(session) };
}

/**
 * Preview the removal of every run of the resources the state holds, through
 * its script's own `--remove … --preview`: what the org holds of each, what is
 * gone and what changed since, and what a removal would be refused for now.
 * A frozen resource's removal takes the next load of its sas whichever run
 * asks: its last run is previewed alone. With `refresh`, a frozen resource
 * applied from the file is verified too, as its script verifies a load. With
 * `sweep`, each preview reads what the sweep a destroy asks would take, and
 * what fires as its records go: read without it, the plan of a destroy
 * `--sweep` blocked nothing, and a removal then refused the sweep's automation
 * part way, the resources before it gone. A users resource's last run known
 * is previewed when it is taken back — gone from the file, or `whole`, a
 * destroy —: what the org runs as its users are put back refused it once
 * the resources before it were deleted. With `only`, the resources of that
 * kind alone are read. With `asked` false, no one asked for a removal: how one
 * would end is not relayed, the plan saying what a replace would leave.
 */
async function previewRuns(
  prepared: Prepared,
  options: {
    includeChanged: boolean;
    acceptAutomation: boolean;
    refresh: boolean;
    sweep?: boolean;
    whole?: boolean;
    only?: EnvResourceState['kind'];
    asked?: false;
  },
  say: (line: string) => void,
  signal: AbortSignal,
): Promise<Record<string, EnvRunPreview[]>> {
  const { state, resolved, target } = prepared;
  const previews: Record<string, EnvRunPreview[]> = {};
  if (state === undefined) return previews;
  const where = { organizationId: target.organizationId, env: resolved.checked.file.name };
  const names = removalOrder(
    state,
    liveResources(state).map(([name]) => name),
  );
  for (const name of names) {
    const resource = state.resources[name];
    if (resource === undefined) continue;
    if (options.only !== undefined && resource.kind !== options.only) continue;
    const accept =
      options.acceptAutomation ||
      resolved.checked.file.resources[name]?.accept?.automation === true;
    const runs: EnvRunPreview[] = [];
    // A run a removal took back whole holds nothing of the org's, and the
    // removal passes it over: read again, it cost a script and the org's
    // reads on every plan, one more at each replace.
    const replayedOf = (run: EnvRun): string | undefined =>
      replayOfRun(run, name, where, prepared)?.checkpointId;
    const users =
      resource.kind === 'users' &&
      (options.whole === true || resolved.checked.file.resources[name]?.kind !== 'users')
        ? usersRunToTakeBack(resource, where, prepared)
        : undefined;
    const previewed =
      resource.kind === 'users'
        ? users !== undefined
          ? [users.run]
          : []
        : previewedRunsOf(resource.kind, resource.runs, replayedOf);
    for (const run of previewed) {
      if (signal.aborted) break;
      const subject =
        users !== undefined ? users.file : removalSubjectOf(run, where, prepared, name);
      if (subject === undefined) {
        runs.push({ n: run.n, nothing: true });
        continue;
      }
      say(`${name}: reading what the org holds of run ${run.n}`);
      const line = previewLineOf(resource.kind, {
        target: target.alias,
        subject,
        includeChanged: options.includeChanged,
        acceptAutomation: accept,
        checkpointStore: envCheckpointStoreOf(prepared.journalDir),
        ...(options.sweep === true ? { sweep: true } : {}),
      });
      const given = {
        ...withWhatResetsGaveBack(prepared.store, where),
        relayLine:
          options.asked === false
            ? bothRelays(stagingHeldBack, previewEndHeldBack)
            : stagingHeldBack,
      };
      const ran = await prepared.runner(line.script, line.args, signal, given);
      let preview: EnvRunPreview;
      try {
        const { stdout, ...staged } = stagingHeard(ran.stdout);
        preview = { n: run.n, preview: readPreviewOf(resource.kind, stdout), ...staged };
      } catch (err: unknown) {
        if (!(err instanceof StepAnswerError)) throw err;
        runs.push({ n: run.n, failed: `exit ${ran.code}: ${lastLine(ran.stderr)}` });
        continue;
      }
      const refresh =
        options.refresh &&
        resource.status === 'applied' &&
        resolved.checked.file.resources[name] !== undefined
          ? refreshLineOf(resource.kind, { target: target.alias, subject })
          : undefined;
      if (refresh !== undefined && !signal.aborted) {
        say(`${name}: verifying run ${run.n}`);
        const checked = await prepared.runner(refresh.script, refresh.args, signal);
        try {
          preview = { ...preview, refreshed: readRefreshOf(checked.stdout) };
        } catch (err: unknown) {
          if (!(err instanceof StepAnswerError)) throw err;
          preview = {
            ...preview,
            refreshed: { unread: `exit ${checked.code}: ${lastLine(checked.stderr)}` },
          };
        }
      }
      runs.push(preview);
    }
    previews[name] = runs;
  }
  return previews;
}

/** A users resource's last live run whose run of the script is known, with that run's file. */
function usersRunToTakeBack(
  resource: EnvResourceState,
  where: { organizationId: string; env: string },
  prepared: Prepared,
): { run: EnvRun; file: string } | undefined {
  for (const run of [...resource.runs].reverse()) {
    if (run.takenBack === true) continue;
    const of = usersRunOf(run, resource.runs, where, prepared);
    if ('run' in of) return { run, file: of.file };
  }
  return undefined;
}

/**
 * What each seed resource drawing its parents from another resource's
 * records is handed: the ids of the records that resource's last run
 * created, read from its run's own files — or nothing yet, for one that runs
 * in the same apply (`running`).
 */
async function drawsOf(
  prepared: Prepared,
  running: ReadonlySet<string>,
): Promise<Record<string, EnvDrawn>> {
  const { resolved, state, target, store, journalDir } = prepared;
  const out: Record<string, EnvDrawn> = {};
  for (const resource of resolved.resources) {
    if (!running.has(resource.name)) continue;
    if (resource.kind !== 'seed' || (resource.run.draws ?? []).length === 0) continue;
    out[resource.name] = await drawnOf(
      resource,
      state,
      running,
      {
        organizationId: target.organizationId,
        env: resolved.checked.file.name,
        target: target.alias,
      },
      { store, journalDir },
    );
  }
  return out;
}

/** Whether a resource the plan replaces converges in one run of its script, from what the state holds of it. */
function inOneRunOf(prepared: Prepared, draft: Pick<EnvActionDraft, 'resource' | 'kind'>): boolean {
  const { resolved, state, target } = prepared;
  const resource = resolved.resources.find((each) => each.name === draft.resource);
  if (resource === undefined) return replacesInOneRun(draft.kind);
  return replacesInOneRunOf(
    resource,
    state?.resources[draft.resource],
    { organizationId: target.organizationId, env: resolved.checked.file.name },
    prepared,
  );
}

/**
 * The ids of what the apply of `drafts` takes back before any run: the
 * records the last run of each live resource it deletes, or replaces in two
 * steps, created. One whose records cannot be told gives none, and what hangs
 * of it from a reload's records holds them in that reload's dry run.
 */
async function takenBackFirst(
  prepared: Prepared,
  drafts: readonly EnvActionDraft[],
): Promise<string[]> {
  const { resolved, state, target, store, journalDir } = prepared;
  const live = new Set(liveResources(state).map(([name]) => name));
  const ids: string[] = [];
  for (const draft of drafts) {
    const removed =
      draft.action === 'delete' || (draft.action === 'replace' && !inOneRunOf(prepared, draft));
    if (!removed || !live.has(draft.resource)) continue;
    const created = await createdByResource(
      state,
      draft.resource,
      {
        organizationId: target.organizationId,
        env: resolved.checked.file.name,
        target: target.alias,
      },
      { store, journalDir },
    );
    if ('refusal' in created) continue;
    for (const objectIds of created.created.values()) ids.push(...objectIds);
  }
  return ids;
}

/**
 * Dry-run each resource to create or replace, through its script's own
 * `--dry-run --json`. A forge resource whose source was not read is not, nor
 * a frozen resource whose dataset is not the one pinned, nor a seed resource
 * whose draws cannot be handed their parents: the plan blocks each for that.
 * A seed is given the parents its draws are handed; a draw from a resource
 * that runs first in the same apply stands in with what the org holds. A
 * frozen resource is dry-run in its own sas when loads keep one, the
 * script's store apart: a dry run writes nothing there. A seed that the file
 * pins no draws of is given those of `seeds`, a saved plan's, when it names
 * them: its dry run draws again what the plan counted.
 */
async function dryRun(
  prepared: Prepared,
  drafts: readonly EnvActionDraft[],
  draws: Readonly<Record<string, EnvDrawn>>,
  say: (line: string) => void,
  signal: AbortSignal,
  seeds: Readonly<Record<string, number>> = {},
  acceptEmails = false,
  acceptAutomation = false,
  acceptUserEmails = false,
  acceptOtherMasking = false,
): Promise<Record<string, EnvDryRun>> {
  const { resolved, target, state, store } = prepared;
  const maskStores = maskStoresOf(prepared);
  const dryRuns: Record<string, EnvDryRun> = {};
  // A mask resource kept is dry-run too: its dry run is what reads the
  // records its condition selects now, against those it masked. So is a
  // users resource, its plan converging from its last run: a user held as
  // that run left it has nothing to change.
  const runs = new Map(
    drafts
      .filter(
        (d) =>
          d.action === 'create' ||
          d.action === 'replace' ||
          ((d.kind === 'mask' || d.kind === 'users') && d.action === 'keep'),
      )
      .map((d) => [d.resource, d.action] as const),
  );
  if (runs.size === 0) return dryRuns;
  const env = resolved.checked.file.name;
  // The plans of roots a dry run kept a day ago or more, which no run takes
  // up any longer: a production's ids, gone first.
  await sweepRootPlans(prepared.journalDir, new Date()).catch(() => 0);
  const folder = mkdtempSync(join(tmpdir(), 'sandforge-env-plan-'));
  try {
    for (const resource of resolved.resources) {
      const action = runs.get(resource.name);
      if (action === undefined || signal.aborted) continue;
      if (resource.kind === 'forge') {
        const read = resource.source.read;
        if (read === undefined || 'refusal' in read) continue;
      }
      if (resource.kind === 'frozen') {
        const read = resource.dataset.read;
        if (read === undefined || 'refusal' in read) continue;
      }
      if (resource.kind === 'replay') {
        const read = resource.checkpoint.read;
        if (read === undefined || 'refusal' in read) continue;
      }
      const drawn = draws[resource.name];
      if (drawn !== undefined && drawn.refusals.length > 0) continue;
      const templateFile = join(folder, `${resource.name}.json`);
      // The records a query chooses, kept by the dry run for the run that
      // follows it to write those, and none the query chooses after.
      const rootsPlanFile =
        resource.kind === 'forge' && resource.run.records !== undefined
          ? forgeRootsPlanFileOf(prepared.journalDir, target.organizationId, env, resource.name)
          : undefined;
      let storeFile: string | undefined;
      let sasDir: string | undefined;
      let goneFirstFile: string | undefined;
      if (resource.kind === 'frozen') {
        const kept = store.sasOf(target.organizationId, env, frozenSasOf(resource.name));
        sasDir = existsSync(kept) ? kept : join(folder, `${resource.name}.sas`);
        if (sasDir === kept) storeFile = join(folder, `${resource.name}.cli-store.json`);
        // What the apply takes back before any run holds nothing of a
        // reload's by then: a seed drawn under the loaded accounts, taken
        // back first, refused the dry run of the reload that replaced them.
        if (
          action === 'replace' &&
          inOneRunOf(prepared, { resource: resource.name, kind: resource.kind })
        ) {
          const goneFirst = await takenBackFirst(prepared, drafts);
          if (goneFirst.length > 0) {
            goneFirstFile = join(folder, `${resource.name}.gone-first.json`);
            writeFileSync(goneFirstFile, `${JSON.stringify(goneFirst)}\n`, { mode: 0o600 });
          }
        }
      }
      const payload = payloadOf(resource, {
        ...(drawn !== undefined ? { drawn: drawn.ids } : {}),
        standIns: true,
        ...(sasDir !== undefined ? { sasDir } : {}),
      });
      writeFileSync(templateFile, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
      say(`${resource.name}: dry run`);
      const seed = seeds[resource.name];
      // A users resource applied converges from its last run known: its plan
      // reads what the org holds against it.
      const replacesRun =
        resource.kind === 'users' &&
        (action === 'keep' ||
          (action === 'replace' &&
            inOneRunOf(prepared, { resource: resource.name, kind: resource.kind })))
          ? usersReplacesOf(
              state?.resources[resource.name],
              { organizationId: target.organizationId, env },
              prepared,
            ).run
          : undefined;
      // Dry-run with the accord of the line: without it, its emails would
      // block a plan the apply is told it may write.
      const emailsAccepted = withEmailsAccepted(
        dryRunLineOf(resource, {
          target: target.alias,
          templateFile,
          runId: envRunIdOf(env, resource.name, nextRunNumber(state?.resources[resource.name])),
          replace:
            action === 'replace' &&
            inOneRunOf(prepared, { resource: resource.name, kind: resource.kind }),
          // A reload's purge is held to it, as the apply's run will be.
          acceptAutomation:
            acceptAutomation ||
            resolved.checked.file.resources[resource.name]?.accept?.automation === true,
          ...(seed !== undefined ? { seed } : {}),
          ...(storeFile !== undefined ? { storeFile } : {}),
          ...(goneFirstFile !== undefined ? { goneFirstFile } : {}),
          ...(rootsPlanFile !== undefined ? { rootsPlanFile } : {}),
          // A store of the plan's own: a dry run saves the rules as a template,
          // and the resource's store keeps what its runs did alone. What it
          // says names the file and that store, not a folder gone by then.
          ...(resource.kind === 'mask'
            ? {
                store: join(folder, `${resource.name}.dataops`),
                environment: prepared.file,
                runStore: maskStores[resource.name],
              }
            : {}),
          ...(replacesRun !== undefined ? { replacesRun } : {}),
          ...(acceptUserEmails ? { acceptUserEmails: true } : {}),
          checkpointStore: envCheckpointStoreOf(prepared.journalDir),
        }),
        acceptEmails,
      );
      const line = withOtherMaskingAccepted(emailsAccepted, acceptOtherMasking);
      const given = {
        ...withWhatResetsGaveBack(prepared.store, {
          organizationId: target.organizationId,
          env: resolved.checked.file.name,
        }),
        relayLine: stagingHeldBack,
      };
      const ran = await prepared.runner(line.script, line.args, signal, given);
      try {
        const { stdout, ...staged } = stagingHeard(ran.stdout);
        dryRuns[resource.name] = { answer: readDryRunOf(resource.kind, stdout), ...staged };
      } catch (err: unknown) {
        if (!(err instanceof StepAnswerError)) throw err;
        // Refused by its script before it counted anything, as the real run
        // would be: read under its code, never taken for no answer.
        const refused = refusalOfAnswer(ran.stdout, line.script);
        dryRuns[resource.name] = {
          failed: failedWords(ran),
          ...(refused ? { refused } : {}),
        };
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  return dryRuns;
}

/**
 * Run `work` hearing the stop signals: a Ctrl-C, a SIGTERM or a SIGHUP stops
 * the script under way as it stops on a terminal, and the command stops with
 * that signal's exit code once it has, having written nothing.
 */
async function stoppable<T>(
  deps: EnvCliDeps,
  what: string,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const stop = new AbortController();
  let stoppedBy: StopSignal | undefined;
  const release = (deps.onStop ?? onStopSignal)((signal) => {
    stoppedBy = signal;
    stop.abort();
  });
  try {
    const done = await work(stop.signal);
    if (stoppedBy !== undefined) {
      throw new Stop(
        {
          refusal: {
            code: 'STOPPED',
            message: `stopped by ${stoppedBy} while ${what}: nothing was written`,
          },
        },
        stopExitCode(stoppedBy),
      );
    }
    return done;
  } finally {
    release();
  }
}

/**
 * Each mask resource's DataOps store, from the root, of the file and of the
 * state alike: where the plan says its snapshots are kept, and the line
 * that puts their values back names.
 */
function maskStoresOf(prepared: Prepared): Record<string, string> {
  const { resolved, state, store, target } = prepared;
  const names = new Set([
    ...resolved.resources.filter((resource) => resource.kind === 'mask').map((r) => r.name),
    ...Object.entries(state?.resources ?? {})
      .filter(([, resource]) => resource.kind === 'mask')
      .map(([name]) => name),
  ]);
  return Object.fromEntries(
    [...names].map((name) => [
      name,
      store.sasOf(target.organizationId, resolved.checked.file.name, maskStoreOf(name)),
    ]),
  );
}

/**
 * The plan of an apply, read through the scripts: previews, dry runs and the
 * day's budget; each seed's dry run given the draws of `seeds`, a saved
 * plan's, where the file pins none.
 */
async function planOf(
  prepared: Prepared,
  args: CliArgs,
  say: (line: string) => void,
  signal: AbortSignal,
  staging: StagingAnswer | undefined,
  seeds: Readonly<Record<string, number>> = {},
): Promise<{ plan: EnvPlan; dryRuns: Record<string, EnvDryRun> }> {
  const org = {
    organizationId: prepared.target.organizationId,
    kind: prepared.target.kind,
    alias: prepared.target.alias,
    ...(prepared.target.host !== undefined ? { host: prepared.target.host } : {}),
  };
  const usersUnknown = usersUnknownOf(prepared);
  const replayed = lastReplaysOf(prepared);
  const fileOf = (path: string): string =>
    prepared.store.fileOf(
      prepared.target.organizationId,
      prepared.resolved.checked.file.name,
      path,
    );
  const common = {
    resolved: prepared.resolved,
    org,
    state: prepared.state,
    replace: args.replace,
    replaceDrifted: args.replaceDrifted,
    warnings: prepared.warnings,
    maskStores: maskStoresOf(prepared),
    acceptUserEmails: args.acceptUserEmails,
    ...(staging !== undefined ? { staging } : {}),
    ...(Object.keys(usersUnknown).length > 0 ? { usersUnknown } : {}),
    ...(Object.keys(replayed).length > 0 ? { replayed } : {}),
    runModes: modesOfState(prepared.state, fileOf),
    fieldsCopied: fieldsCopiedByRuns(prepared.resolved.resources, prepared.state, fileOf),
    destroyLine: `${envLine('destroy', args)} --include-changed`,
    ...(prepared.refreshed !== undefined ? { refreshed: prepared.refreshed } : {}),
    ...(prepared.noState !== undefined
      ? { refusal: prepared.noState.message, refusalCodes: [prepared.noState.code] }
      : {}),
  };
  if (args.quick) return { plan: envPlan(common), dryRuns: {} };
  const previews = await previewRuns(
    prepared,
    {
      includeChanged: false,
      acceptAutomation: args.acceptAutomation,
      refresh: true,
      asked: false,
    },
    say,
    signal,
  );
  const drift = await wholeOrgDrift(prepared, say, signal);
  const drafts = classifyResources({ ...common, previews, ...(drift ? { drift } : {}) });
  const running = new Set(
    drafts.filter((d) => d.action === 'create' || d.action === 'replace').map((d) => d.resource),
  );
  const draws = await drawsOf(prepared, running);
  const dryRuns = await dryRun(
    prepared,
    drafts,
    draws,
    say,
    signal,
    seeds,
    args.acceptEmails,
    args.acceptAutomation,
    args.acceptUserEmails,
    args.acceptOtherMasking,
  );
  const maskCreatedAfter = await maskCreatedAfterOf(prepared, drafts, dryRuns);
  const fieldsEmpty = await fieldsEmptyNow(prepared, common.fieldsCopied, running);
  const budget = await readBudget(prepared.reached.conn, prepared.target.organizationId);
  const checkpointEstimate = await estimateCheckpoints(prepared, drafts.some(writes), say, signal);
  return {
    plan: envPlan({
      ...common,
      previews,
      dryRuns,
      budget,
      fieldsEmpty,
      ...(Object.keys(maskCreatedAfter).length > 0 ? { maskCreatedAfter } : {}),
      ...(drift ? { drift } : {}),
      ...(checkpointEstimate ? { checkpointEstimate } : {}),
      draws: Object.fromEntries(
        Object.entries(draws).map(([name, drawn]) => [
          name,
          { draws: drawn.draws, refusals: drawn.refusals },
        ]),
      ),
    }),
    dryRuns,
  };
}

/**
 * Of each resource the plan keeps with personal fields copied as the source
 * holds them, those the org holds nothing in, by object: named last.
 */
async function fieldsEmptyNow(
  { state, target, resolved, store, journalDir, reached }: Prepared,
  fieldsCopied: Readonly<Record<string, FieldsCopied>>,
  running: ReadonlySet<string>,
): Promise<Record<string, FieldsCopied>> {
  const where = {
    organizationId: target.organizationId,
    env: resolved.checked.file.name,
    target: target.alias,
  };
  const out: Record<string, FieldsCopied> = {};
  for (const [name, copied] of Object.entries(fieldsCopied)) {
    const kept = state?.resources[name];
    if (kept === undefined || running.has(name)) continue;
    out[name] = await fieldsEmptyOf(copied, kept, {
      createdBy: (run) => createdByRun(run, where, { store, journalDir }),
      query: async (soql) => reached.conn.query(soql),
    });
  }
  return out;
}

/**
 * Of each mask resource kept whose condition selects its records, and whose
 * dry run read the org: what the resources applied after it created since,
 * told apart by their ids — read back from their runs as `output` reads them,
 * and counted under its condition in the org. A replay after the masking is
 * no drift of it, and a record copied in since still is.
 */
async function maskCreatedAfterOf(
  prepared: Prepared,
  drafts: readonly EnvActionDraft[],
  dryRuns: Readonly<Record<string, EnvDryRun>>,
): Promise<Record<string, MaskCreatedAfter>> {
  const { resolved, state, target, store, journalDir, reached } = prepared;
  const order = resolved.resources.map((resource) => resource.name);
  const where = {
    organizationId: target.organizationId,
    env: resolved.checked.file.name,
    target: target.alias,
  };
  const out: Record<string, MaskCreatedAfter> = {};
  for (const resource of resolved.resources) {
    if (resource.kind !== 'mask') continue;
    const { object, where: condition } = resource.run;
    if (object === undefined || condition === undefined) continue;
    const kept = drafts.find((draft) => draft.resource === resource.name)?.action === 'keep';
    const dry = dryRuns[resource.name];
    if (!kept || dry === undefined || 'failed' in dry) continue;
    out[resource.name] = await createdAfterMaskingCounted(
      resource.name,
      state,
      order,
      { object, where: condition },
      {
        createdBy: (run) => createdByRun(run, where, { store, journalDir }),
        count: async (soql) => (await reached.conn.query(soql)).totalSize,
      },
    );
  }
  return out;
}

/**
 * Of each users resource the state holds, why which run of `sandforge users`
 * its last run was is not known, where nobody can say: the plan says it.
 */
function usersUnknownOf(prepared: Prepared): Record<string, string> {
  const { state, target, resolved } = prepared;
  const where = { organizationId: target.organizationId, env: resolved.checked.file.name };
  const out: Record<string, string> = {};
  for (const [name, resource] of liveResources(state)) {
    if (resource.kind !== 'users') continue;
    const unknown = usersReplacesOf(resource, where, prepared).unknown;
    if (unknown !== undefined) out[name] = unknown;
  }
  return out;
}

/** Of each replay resource the state holds, the checkpoint its last live run replayed, where that run says it. */
function lastReplaysOf(prepared: Prepared): Record<string, ReplayOfRun> {
  const { state, target, resolved } = prepared;
  const where = { organizationId: target.organizationId, env: resolved.checked.file.name };
  const out: Record<string, ReplayOfRun> = {};
  for (const [name, resource] of liveResources(state)) {
    const last = resource.runs.at(-1);
    if (resource.kind !== 'replay' || last === undefined) continue;
    const replayed = replayOfRun(last, name, where, prepared);
    if (replayed !== undefined) out[name] = replayed;
  }
  return out;
}

/**
 * The whole org against the checkpoint taken after the last apply, through
 * the checkpoint script's own preview; nothing when the state names none.
 */
async function wholeOrgDrift(
  prepared: Prepared,
  say: (line: string) => void,
  signal: AbortSignal,
): Promise<EnvPlanDrift | undefined> {
  const after = prepared.state?.checkpoints?.after;
  if (after === undefined || signal.aborted) return undefined;
  say(`checkpoint ${after}: comparing the whole org with it`);
  const ran = await prepared.runner(
    CHECKPOINT_SCRIPT,
    checkpointPreviewLine({
      org: prepared.target.alias,
      store: envCheckpointStoreOf(prepared.journalDir),
      checkpoint: after,
    }),
    signal,
  );
  return driftOf(after, ran);
}

/**
 * What the checkpoint script estimates a take of the org costs, when the
 * apply takes one: one estimate for both, which read the same objects.
 */
async function estimateCheckpoints(
  prepared: Prepared,
  writesAny: boolean,
  say: (line: string) => void,
  signal: AbortSignal,
): Promise<CheckpointEstimateRead | undefined> {
  const file = prepared.resolved.checked.file;
  if (checkpointStepsOf(file, prepared.state, writesAny).length === 0 || signal.aborted) {
    return undefined;
  }
  say('checkpoint: estimating what a take of the org costs');
  const ran = await prepared.runner(
    CHECKPOINT_SCRIPT,
    checkpointEstimateLine({
      org: prepared.target.alias,
      store: envCheckpointStoreOf(prepared.journalDir),
      ...takeSettingsOf(file),
    }),
    signal,
  );
  return estimateReadOf(ran);
}

/** The org's clock, or this machine's, said once, when the org does not answer. */
function orgClock(conn: Connection, say: (line: string) => void): () => Promise<string> {
  const org = removalOrg(conn, 'sandforge-env');
  let said = false;
  return async () => {
    try {
      return await org.serverTime();
    } catch (err: unknown) {
      if (!said) {
        said = true;
        say(
          `the org did not say its time (${err instanceof Error ? err.message : String(err)}): ` +
            "the state's spans are on this machine's clock",
        );
      }
      return new Date().toISOString();
    }
  };
}

// ─── The verbs ───────────────────────────────────────────────────────────────

/**
 * What `validate` says a resource writes: a seed's objects with their counts,
 * and the resources its relations draw their parents from; a forge
 * resource's source and what it clones, which its dry run alone counts; a
 * frozen resource's dataset, pinned.
 */
function validatedLine(run: EnvKindRun): string {
  if (run.kind === 'seed') {
    const objects = objectsOfRun(run)
      .map((o) => `${o.object} ${o.count ?? ''}`)
      .join(', ');
    const drawn = (run.draws ?? []).map(
      (draw) =>
        `${draw.relation.childObject}.${draw.relation.lookupField} under the ` +
        `${draw.relation.parentObject} records ${draw.from} created`,
    );
    return drawn.length > 0 ? `${objects}; ${drawn.join(', ')}` : objects;
  }
  if (run.kind === 'frozen') {
    const { path, version, digest } = run.dataset;
    const where = typeof path === 'string' ? path : `$${path.env}`;
    return `the Frozen dataset ${version} at ${where} (${digest.slice(0, 19)}…), as ${run.configFile} configures its load`;
  }
  if (run.kind === 'mask') {
    const rules =
      'set' in run.source
        ? `the rule set ${run.source.set}`
        : `the template ${run.source.template}`;
    const what =
      run.object !== undefined
        ? `${run.object}${run.where !== undefined ? ` WHERE ${filterInWords(run.where)}` : ''}`
        : `every object its rules mask (${objectsOfRun(run)
            .map((o) => o.object)
            .join(', ')})`;
    return `masks ${what} with ${rules}, ${run.rules.rules.length} rule(s)`;
  }
  if (run.kind === 'users') return `User ${run.users.length}, applied first`;
  if (run.kind === 'replay') {
    const { checkpoint } = run;
    const file = checkpoint.file;
    return checkpoint.id !== undefined
      ? `a replay of checkpoint ${checkpoint.id}`
      : checkpoint.name !== undefined
        ? `a replay of the checkpoint named ${checkpoint.name}` +
          (run.from !== undefined ? ` of the ${run.from} org` : '')
        : `a replay of the checkpoint file ${typeof file === 'string' ? file : `$${file?.env ?? ''}`}`;
  }
  const where = (object: string, condition: string | undefined): string =>
    condition !== undefined ? `${object} WHERE ${filterInWords(condition)}` : object;
  const fit = run.wholeOrg?.fit;
  const what = run.wholeOrg
    ? fit !== undefined
      ? `a sample of the whole org that fits the org to fill${fit.withinMB !== undefined ? `, within ${fit.withinMB} MB` : ''}`
      : 'the whole org'
    : run.tables !== undefined
      ? `tables ${run.tables.map((table) => where(table.object, table.where)).join(', ')}`
      : run.records !== undefined
        ? // The records its query chooses, read at each plan: said as the one
          // record of a record resource, it named no object at all.
          `the ${run.records.object} records ` +
          `${filterInWords(forgeRecordsQueryOf(run.records))} chooses, ` +
          'with what each reaches'
        : run.record?.id !== undefined
          ? `record ${run.record.id}`
          : `the one record of ${where(run.record?.object ?? '', run.record?.where)}`;
  return `cloned from the ${run.source} org: ${what}`;
}

/**
 * `init`: a first file, one resource filled from a built-in Seed template.
 * With `--org`, the org is typed before anything is written, so a production
 * org is refused with no file left behind, and a sandbox is listed in it.
 */
async function init(
  args: CliArgs,
  deps: EnvCliDeps,
  say: (line: string) => void,
): Promise<EnvInitResult> {
  const there = initFileRefusal(args.file);
  if (there !== undefined) throw new Stop({ refusal: there }, 2);
  const target = args.org !== undefined ? (await typedOrgOf(args.org, deps)).target : undefined;
  const template = args.template ?? INIT_TEMPLATE;
  const unwritten = writeInitFile(args.file, initFileText(template, target));
  if (unwritten !== undefined) throw new Stop({ refusal: unwritten }, 2);
  const plan = `${envLine('plan', args)}${target === undefined ? ' --org <alias>' : ''}`;
  const result = initResultOf(args.file, template, plan, target);
  for (const line of initLines(result)) say(line);
  return result;
}

/** `validate`: the file checked offline, its variables named. */
function validate(
  args: CliArgs,
  say: (line: string) => void,
): { answer: EnvValidation; code: number } {
  const document = readDocument(args);
  const checked = checkEnvFile(document, dirname(args.file));
  if ('refusals' in checked) {
    say(`${args.file} does not validate:`);
    for (const refusal of checked.refusals) say(`  ${refusalLine(refusal)}`);
    return {
      answer: {
        file: args.file,
        valid: false,
        issues: checked.refusals.map(issueOf),
        warnings: [],
      },
      code: 2,
    };
  }
  const { file, order, runs, variables } = checked.checked;
  const unset = new Set(unsetVariablesOf(checked.checked, process.env).map((v) => v.name));
  const resources = order.flatMap((name) => {
    const run = runs[name];
    const resource = file.resources[name];
    if (run === undefined) return [];
    return [
      {
        name,
        kind: run.kind,
        dependsOn: resource !== undefined ? dependenciesOf(name, resource) : [],
        ...(run.kind === 'forge' ? { source: run.source } : {}),
        objects: objectsOfRun(run),
      },
    ];
  });
  const warnings = checked.checked.warnings.map(issueOf);
  say(`${args.file}: valid, the environment ${file.name}`);
  for (const resource of resources) {
    const run = runs[resource.name];
    say(
      `  ${resource.name}: ${run !== undefined ? validatedLine(run) : ''}` +
        (resource.dependsOn.length > 0 ? `, after ${resource.dependsOn.join(', ')}` : ''),
    );
  }
  for (const variable of variables) {
    const holds =
      variable.role !== undefined
        ? `the ${variable.role} org`
        : variable.path[2] === 'checkpoint'
          ? `the checkpoint file of ${variable.resource ?? ''}`
          : `the dataset of ${variable.resource ?? ''}`;
    say(
      `  variable ${variable.name} (${holds}): ` +
        (unset.has(variable.name) ? 'not set in this shell' : 'set'),
    );
  }
  for (const warning of warnings) say(`warning: ${warning.path}: ${warning.message}`);
  return {
    answer: {
      file: args.file,
      valid: true,
      env: file.name,
      resources,
      variables: variables.map((v) => ({
        name: v.name,
        ...(v.role !== undefined ? { role: v.role } : {}),
        ...(v.resource !== undefined ? { resource: v.resource } : {}),
        set: !unset.has(v.name),
      })),
      issues: [],
      warnings,
    },
    code: DONE_EXIT,
  };
}

/**
 * What `state` says when it lists none: of the environment or the org asked,
 * the states the folder keeps of others, which `state` alone lists. "no state
 * kept in" was said of a folder that kept those of another org.
 */
function noStateWords(
  root: string,
  kept: number,
  envName: string | undefined,
  org: string | undefined,
): string {
  if (envName === undefined && org === undefined) return `no state kept in ${root}`;
  const of =
    envName !== undefined && org !== undefined ? `${envName} on ${org}` : (envName ?? org ?? '');
  const others =
    kept === 0
      ? ''
      : `, which keeps ${kept === 1 ? '1 other state' : `${kept} other states`}: ` +
        `"${commandOf('env')} state" lists ${kept === 1 ? 'it' : 'them'}`;
  return (
    `no state of ${of} is kept in ${root}${others}. A state kept in another folder is read ` +
    'with SANDFORGE_JOURNAL_DIR set as when it was written — in a CI job, a folder its cache ' +
    'restores.'
  );
}

/** `state`: the states kept on this machine, those of one org, or of one file. */
async function listStates(
  args: CliArgs,
  deps: EnvCliDeps,
  say: (line: string) => void,
): Promise<EnvStateList> {
  const journalDir = deps.journalDir ?? envJournalDirOf();
  const opened = openEnvStore({ journalDir, fileFolder: null });
  if ('refusal' in opened) throw stopWith(storeRefusal(opened.refusal, false));
  const expired = await opened.store.sweep();
  let envName: string | undefined;
  if (args.fileGiven) {
    const read = checkEnvFile(readDocument(args), dirname(args.file));
    if ('refusals' in read) throw fileStop(args.file, read.refusals);
    envName = read.checked.file.name;
  }
  const org = args.org;
  const kept = await opened.store.list();
  const states = kept.filter(
    (listing) =>
      (envName === undefined || listing.env === envName) &&
      (org === undefined ||
        listing.state?.org.alias === org ||
        listing.organizationId.slice(0, 15) === org.slice(0, 15)),
  );
  for (const gone of expired) {
    say(`expired and deleted: ${gone.env} on ${gone.alias ?? gone.organizationId}`);
  }
  if (states.length === 0) say(noStateWords(opened.store.root, kept.length, envName, org));
  for (const listing of states) {
    const state = listing.state;
    if (state === undefined) {
      say(`${listing.env} on ${listing.organizationId}: not used — ${listing.damaged ?? ''}`);
      continue;
    }
    const resources = Object.entries(state.resources)
      .map(([name, resource]) => `${name} ${resource.status}`)
      .join(', ');
    say(
      `${state.env} on ${state.org.alias ?? state.org.organizationId} (${state.org.kind}, ` +
        `${state.org.organizationId}): serial ${state.serial}, written ${state.updatedAt}` +
        (listing.expiresAt !== undefined ? `, expires ${listing.expiresAt}` : '') +
        (resources ? `; ${resources}` : ''),
    );
  }
  return {
    journalDir,
    states: states.map((listing) => {
      const state = listing.state;
      if (state === undefined) {
        return {
          env: listing.env,
          organizationId: listing.organizationId,
          damaged: listing.damaged ?? 'not used',
        };
      }
      const expiresAt = stateExpiresAt(state);
      return {
        env: state.env,
        organizationId: state.org.organizationId,
        ...(state.org.alias !== undefined ? { alias: state.org.alias } : {}),
        kind: state.org.kind,
        serial: state.serial,
        resources: Object.fromEntries(
          Object.entries(state.resources).map(([name, resource]) => [name, resource.status]),
        ),
        updatedAt: state.updatedAt,
        ...(expiresAt !== undefined ? { expiresAt } : {}),
      };
    }),
    expired: expired.map((gone) => ({
      env: gone.env,
      organizationId: gone.organizationId,
      ...(gone.alias !== undefined ? { alias: gone.alias } : {}),
      expiresAt: gone.expiresAt,
    })),
  };
}

/**
 * `output`: what an apply created in the org `--org` names, per resource,
 * read from the state and its runs' files on this machine; reaches no org.
 * Exits 3 when a resource is not applied whole, or its records cannot be
 * read back.
 */
async function output(
  args: CliArgs,
  deps: EnvCliDeps,
  say: (line: string) => void,
): Promise<{ answer: EnvOutput; code: number }> {
  const read = checkEnvFile(readDocument(args), dirname(args.file));
  if ('refusals' in read) throw fileStop(args.file, read.refusals);
  const journalDir = deps.journalDir ?? envJournalDirOf();
  const inside = journalInsideRepository(dirname(args.file), journalDir);
  const opened = openEnvStore({ journalDir, fileFolder: dirname(args.file) });
  if ('refusal' in opened) throw stopWith(storeRefusal(opened.refusal, inside !== undefined));
  for (const expired of await opened.store.sweep()) say(expiredLine(expired));
  const found = outputStateOf(await opened.store.list(), read.checked.file.name, args.org ?? '');
  if ('refusal' in found) throw stopWith(found.refusal);
  for (const before of found.setAside ?? []) {
    say(outputSetAsideLine(args.org ?? '', before, found.state));
  }
  const { output: answer, whole } = await outputOf(found.state, {
    store: opened.store,
    journalDir,
  });
  return { answer, code: whole ? DONE_EXIT : PARTIAL_EXIT };
}

/**
 * `state recover`: the state of the file's environment on the org, lost or
 * damaged, rebuilt from the run files the journal directory keeps. The org is
 * reached to be typed, and held to the guards a plan holds it to; nothing is
 * written to it, and nothing asked: the destroy that may follow asks.
 */
async function recover(
  args: CliArgs,
  deps: EnvCliDeps,
  say: (line: string) => void,
): Promise<EnvRecoverResult> {
  const prepared = await prepare(args, deps, say);
  const outcome = await recoverEnvState(
    {
      store: prepared.store,
      journalDir: prepared.journalDir,
      locksDir: prepared.locksDir,
      sandforgeVersion: sandforgeVersion(),
      ...(deps.lockOptions !== undefined ? { lockOptions: deps.lockOptions } : {}),
    },
    { resolved: prepared.resolved, target: prepared.target },
  );
  if ('refusal' in outcome) throw stopWith(outcome.refusal);
  for (const line of recoverLines(outcome.result)) say(line);
  return outcome.result;
}

/** The org the audits and the note name, as the guards typed it. */
function auditOrgOf(prepared: Prepared): AuditOrgInput {
  const { target } = prepared;
  return {
    organizationId: target.organizationId,
    kind: target.kind,
    alias: target.alias,
    ...(target.host !== undefined ? { host: target.host } : {}),
  };
}

/**
 * What a plan says of what the apply reads and writes on this machine once
 * it wrote, beside its plan: the audits the file asks, and their cost; the
 * handoff note.
 */
function auditsPlanLineOf(resolved: EnvFileResolved): string | undefined {
  const audits = resolved.checked.file.audits;
  const asked = auditsAskedOf(audits, 'apply');
  const note = audits?.handoff === true;
  if (asked !== undefined) return `${auditPlanLine(asked)}${note ? '; then the handoff note' : ''}`;
  return note ? 'after the apply: the handoff note, written on this machine' : undefined;
}

/**
 * Why the handoff note may not be written where `--handoff` names, or
 * undefined: a folder that is not there, or one inside the repository that
 * holds the file, unless `--out-in-repository`. Said before any org is reached.
 */
function handoffRefusal(args: CliArgs): Stop | undefined {
  if (args.handoff === undefined) return undefined;
  const folder = dirname(args.handoff);
  if (!existsSync(folder) || !statSync(folder).isDirectory()) {
    return new Stop(
      {
        refusal: {
          code: 'BAD_LINE',
          message: `--handoff ${args.handoff}: its folder ${folder} is not there. Nothing was read.`,
        },
      },
      2,
    );
  }
  if (args.outInRepository) return undefined;
  const repoRoot = repositoryHolding(dirname(args.file), args.handoff);
  if (repoRoot === undefined) return undefined;
  return new Stop(
    {
      refusal: {
        code: 'HANDOFF_IN_REPOSITORY',
        message:
          `--handoff ${args.handoff} is inside the repository ${repoRoot} that holds the file: ` +
          'the note names the org, its users by their usernames and what is left to do, and ' +
          'committed with the project it would publish them. Keep it outside — in CI, in ' +
          '$RUNNER_TEMP, kept as an artifact a short time — or give --out-in-repository for a ' +
          'folder of it that is never committed. Nothing was read.',
      },
    },
    2,
  );
}

/** The audits an apply read, in one line: what they found, or that they found nothing. */
function auditsFoundLine(result: NonNullable<EnvRunResult['audits']>): string {
  const jobs = (result.schedules?.jobs ?? []).filter((job) => job.status !== 'new').length;
  const endpoints = result.endpoints?.found.length ?? 0;
  const unread = [
    result.deliverability?.unread !== undefined ? 'the deliverability' : '',
    result.schedules?.unread !== undefined ? 'the scheduled jobs' : '',
    result.endpoints?.unread !== undefined ? 'the endpoints' : '',
  ].filter(Boolean);
  const found = [
    jobs > 0 ? `${jobs} scheduled job(s) no longer run` : '',
    endpoints > 0 ? `${endpoints} endpoint(s) still name production` : '',
    result.deliverability?.read === 'open' ? 'the org delivers all email' : '',
  ].filter(Boolean);
  return (
    `audits: ${found.length > 0 ? `${found.join(', ')} (below)` : 'nothing found'}` +
    (unread.length > 0 ? `; not read: ${unread.join(', ')} (below)` : '')
  );
}

/**
 * Once an apply ended 0 or 3: the audits the file asks, read from the org
 * and never written to it, then the handoff note, on this machine. An audit
 * not read is said not read; a note not written is said; neither changes
 * how the apply ended.
 */
async function afterApply(
  prepared: Prepared,
  args: CliArgs,
  result: EnvRunResult,
  say: (line: string) => void,
): Promise<{ result: EnvRunResult; before: string[]; after: string[] }> {
  const file = prepared.resolved.checked.file;
  const org = auditOrgOf(prepared);
  const before: string[] = [];
  const after: string[] = [];
  let answered = result;
  const asked = auditsAskedOf(file.audits, 'apply');
  if (asked !== undefined) {
    say('audits: reading the org, nothing written');
    try {
      const read = await readAudits(
        { transport: auditTransportOf(prepared.reached.conn), journalDir: prepared.journalDir },
        { org, asked },
      );
      answered = { ...answered, audits: read.result };
      before.push(auditsFoundLine(read.result));
      after.push(...auditLines(read.result, { file: args.file, notes: read.notes }));
    } catch (err: unknown) {
      before.push(`audits: not read — ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const at = new Date().toISOString();
  const path =
    args.handoff ??
    (file.audits?.handoff === true
      ? handoffPathOf(prepared.journalDir, {
          env: file.name,
          organizationId: prepared.target.organizationId,
          at,
        })
      : undefined);
  if (path !== undefined) {
    try {
      const state = await prepared.store.read(prepared.target.organizationId, file.name);
      const output =
        state !== undefined
          ? (await outputOf(state, { store: prepared.store, journalDir: prepared.journalDir }))
              .output
          : undefined;
      // The attestation of each masking it verified, beside the note that cites it.
      const attestations = await writeHandoffAttestations(path, answered, (summary) =>
        readFileAsync(
          prepared.store.fileOf(prepared.target.organizationId, file.name, summary),
          'utf8',
        ),
      );
      const note = handoffNoteOf({
        run: answered,
        org,
        file: args.file,
        at,
        sandforgeVersion: sandforgeVersion(),
        ...(output !== undefined ? { output } : {}),
        resources: file.resources,
        ...(file.masking !== undefined ? { masking: file.masking } : {}),
        attestations,
      });
      await writeHandoffNote(path, note);
      answered = {
        ...answered,
        handoff: { path, ...(attestations.length > 0 ? { attestations } : {}) },
      };
      for (const one of attestations)
        before.push(`attestation of ${one.resource}: ${one.markdown}`);
      before.push(`handoff note: ${path}`);
    } catch (err: unknown) {
      before.push(
        `handoff note: not written — ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return { result: answered, before, after };
}

/**
 * Whether this apply, or the one this plan leads to, asks for the alias on a
 * terminal before it writes: not with `--yes`, `--json` or a plan kept, and
 * not with no terminal, where it stops at the question. A test's `ask` stands
 * for the terminal.
 */
function asksOnTerminal(args: CliArgs, deps: EnvCliDeps): boolean {
  return (
    !args.yes &&
    !args.json &&
    args.plan === undefined &&
    args.out === undefined &&
    (deps.ask !== undefined || process.stdin.isTTY === true)
  );
}

/** Ask for the org's alias to be typed, or go on when `--yes` said so. */
async function confirmed(
  args: CliArgs,
  deps: EnvCliDeps,
  question: string,
  say: (line: string) => void,
): Promise<boolean> {
  if (args.yes) return true;
  const answer = await (deps.ask ?? ((q: string) => typed(q)))(question);
  if (answer === args.org) return true;
  say('Nothing was written: the alias typed is not the org’s.');
  return false;
}

/**
 * What answers for what a sandbox marked Staging is asked first: the line, or
 * the question of a line that asks one.
 */
function stagingAnswerOf(args: CliArgs, asks: boolean): StagingAnswer | undefined {
  return args.acceptStaging ? 'line' : asks ? 'question' : undefined;
}

/**
 * The deps of an apply's or a destroy's steps.
 *
 * @param staging - Whether what a sandbox marked Staging is asked first was
 *   accepted: each run that takes the flag is then handed it.
 */
function stepDeps(
  prepared: Prepared,
  deps: EnvCliDeps,
  say: (line: string) => void,
  staging = false,
): EnvStepDeps {
  return {
    runner: stagingAccepted(prepared.runner, staging),
    store: prepared.store,
    locksDir: prepared.locksDir,
    journalDir: prepared.journalDir,
    orgNow: orgClock(prepared.reached.conn, say),
    say,
    sandforgeVersion: sandforgeVersion(),
    ...(deps.onStop !== undefined ? { onStop: deps.onStop } : {}),
    ...(deps.lockOptions !== undefined ? { lockOptions: deps.lockOptions } : {}),
  };
}

/**
 * `reset`, and `destroy --rewind`: the org rewound to a checkpoint of the
 * environment by the checkpoint script, in one run of it. On a terminal, what
 * it read of the org first — what it deletes, gives back and brings back, who
 * last changed it — then the alias typed, as an apply asks it, and it goes on
 * from what it read; with `--yes`, it asks nothing.
 */
async function rewindVerb(
  args: CliArgs,
  deps: EnvCliDeps,
  verb: EnvRewindInput['verb'],
  say: (line: string) => void,
  answerJson: (value: unknown) => void,
): Promise<void> {
  const prepared = await prepare(args, deps, say);
  const input: EnvRewindInput = {
    verb,
    resolved: prepared.resolved,
    target: prepared.target,
    state: prepared.state,
    acceptAutomation: args.acceptAutomation,
    acceptEmails: args.acceptEmails,
    acceptNoUndo: args.acceptNoUndo,
    acceptUnseen: args.acceptUnseen,
    acceptPeopleAtWork: args.acceptPeopleAtWork,
    acceptStaging: args.acceptStaging,
  };
  const refused = rewindRefusalOf(input);
  if (refused !== undefined) throw stopWith(refused);
  for (const warning of prepared.warnings) say(`warning: ${warning}`);
  const users = verb === 'destroy' && (await usersTakenBackAfterRewind(prepared, args, deps, say));
  let asked: AskedRewind | undefined;
  try {
    if (!args.yes) asked = await askedRewind(prepared, input, args, deps, say, users);
    // The mark was in the question answered: it answers for the users taken back after it too.
    const staging = args.acceptStaging || asked?.preview.staging === true;
    const outcome = await rewindEnvironment(stepDeps(prepared, deps, say, staging), input, asked);
    for (const line of rewindResultLines(outcome.result)) say(line);
    answerJson({ ...outcome.result, ...refusedJson(refusalsOfAnswer(outcome.result)) });
    endWith(outcome.exitCode);
  } finally {
    // Refused before it was answered, the rewind is told no: left waiting, it held the command.
    await asked?.held.drop();
  }
}

/**
 * The rewind held at its question, once its alias was typed. Refused — by the
 * org, by its bounds, by an answer that is not the alias —, it is told no,
 * and ends having written nothing.
 *
 * @param users - Whether a sandbox marked Staging is asked about the users
 *   taken back after it: the question says the mark, though the rewind itself
 *   deletes nothing.
 */
async function askedRewind(
  prepared: Prepared,
  input: EnvRewindInput,
  args: CliArgs,
  deps: EnvCliDeps,
  say: (line: string) => void,
  users: boolean,
): Promise<AskedRewind> {
  const read = await stoppable(deps, 'reading what a rewind would do', (signal) =>
    previewEnvRewind(stepDeps(prepared, deps, say), input, signal),
  );
  if (!('held' in read)) {
    throw new Stop(
      { refusal: { code: 'REWIND_REFUSED', message: `${read.refusal} Nothing was written.` } },
      FAILED_EXIT,
    );
  }
  const preview = users ? { ...read.preview, staging: true as const } : read.preview;
  let going = false;
  try {
    for (const line of rewindPreviewLines(input.verb, prepared.target.alias, preview)) say(line);
    // Its own refusal first, then its bounds': people at work, more than the file lets it write.
    const first = preview.refusal ?? preview.bounded;
    if (first !== undefined) {
      throw new Stop({ refusal: { code: first.code, message: first.message } }, FAILED_EXIT);
    }
    // Nothing to ask of a rewind with nothing to write, nor of one its flags
    // have refused, which says why as it ends.
    const asks = (preview.differs || users) && !preview.wouldBeRefused;
    if (asks && !(await confirmed(args, deps, rewindQuestionOf(input, preview), say))) {
      throw new Stop(
        { refusal: { code: 'DECLINED', message: 'Nothing was written.' } },
        FAILED_EXIT,
      );
    }
    going = true;
    return { ...read, preview };
  } finally {
    if (!going) await read.held.drop();
  }
}

/**
 * Of `destroy --rewind`, what each users resource's removal would be refused
 * for, read before the rewind: no checkpoint holds a user's activation, so
 * each is taken back by its own removal once the org is rewound. Refused
 * then, everyone's work since the first apply was already taken back and
 * the users were left as the environment set them up.
 *
 * @returns Whether the question of the rewind says the mark of a sandbox
 *   marked Staging for them: accesses are taken back there.
 */
async function usersTakenBackAfterRewind(
  prepared: Prepared,
  args: CliArgs,
  deps: EnvCliDeps,
  say: (line: string) => void,
): Promise<boolean> {
  const previews = await stoppable(
    deps,
    'reading what the org runs as users are put back',
    (signal) =>
      previewRuns(
        prepared,
        {
          includeChanged: false,
          acceptAutomation: args.acceptAutomation,
          refresh: false,
          whole: true,
          only: 'users',
        },
        say,
        signal,
      ),
  );
  const plan = destructionPlan({
    resolved: prepared.resolved,
    org: {
      organizationId: prepared.target.organizationId,
      kind: prepared.target.kind,
      alias: prepared.target.alias,
    },
    state: prepared.state,
    previews,
    staging: stagingAnswerOf(args, !args.yes),
  });
  const blocked = plan.actions.filter((action) => action.action === 'blocked');
  if (blocked.length === 0) {
    const [refusal] = planRefusals(plan);
    if (refusal !== undefined) throw new Stop({ refusal }, FAILED_EXIT);
    return plan.gates.staging?.accepted === false;
  }
  throw new Stop(
    {
      refusal: {
        code: plan.refusalCodes?.[0] ?? RESOURCE_BLOCKED,
        message:
          `${blocked.map((action) => `${action.resource}: ${action.refusal ?? ''}`).join(' ')} ` +
          'Nothing was rewound: the users are put back once the org is rewound, so their ' +
          'removal is read first.',
      },
    },
    FAILED_EXIT,
  );
}

/** Run the command; exported so it can be run on the memory org. */
export async function main(argv: string[] = process.argv, deps: EnvCliDeps = {}): Promise<void> {
  const args = parseArgs(argv, deps.cwd);
  // On stderr with --json, where stdout carries the answer alone.
  const say = (line: string): void => {
    process[args.json ? 'stderr' : 'stdout'].write(`${saidLine(line)}\n`);
  };
  const answerJson = (value: unknown): void => {
    if (args.json) process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  };
  try {
    switch (args.command) {
      case 'init': {
        answerJson(await init(args, deps, say));
        return;
      }
      case 'validate': {
        const { answer, code } = validate(args, say);
        answerJson(answer);
        endWith(code);
        return;
      }
      case 'state': {
        answerJson(
          args.recover ? await recover(args, deps, say) : await listStates(args, deps, say),
        );
        return;
      }
      case 'output': {
        const { answer, code } = await output(args, deps, say);
        for (const line of outputLines(answer)) say(line);
        answerJson(answer);
        endWith(code);
        return;
      }
      case 'plan': {
        refuseUnknownSetting();
        // Where it is kept is settled before any org is reached.
        if (args.out !== undefined) {
          const refused = outRefusal(dirname(args.file), args.out, args.outInRepository);
          if (refused !== undefined) throw stopWith(refused);
        }
        const prepared = await prepare(args, deps, say);
        const { plan, dryRuns } = await stoppable(deps, 'planning', (signal) =>
          planOf(prepared, args, say, signal, stagingAnswerOf(args, asksOnTerminal(args, deps))),
        );
        const audits = auditsPlanLineOf(prepared.resolved);
        for (const line of planLines(plan, 'apply', audits !== undefined ? { audits } : {})) {
          say(line);
        }
        if (args.out !== undefined) {
          const saved = savedPlanOf({
            plan,
            state: prepared.state,
            digest: prepared.resolved.digest,
            ...variableModeOf(prepared.resolved.resources),
            line: {
              replace: args.replace,
              replaceDrifted: args.replaceDrifted,
              acceptAutomation: args.acceptAutomation,
              ...(args.acceptEmails ? { acceptEmails: true } : {}),
              acceptNoState: args.acceptNoState,
              ...(args.acceptUserEmails ? { acceptUserEmails: true } : {}),
              ...(args.acceptStaging ? { acceptStaging: true } : {}),
            },
            dryRuns,
            sandforgeVersion: sandforgeVersion(),
            madeAt: new Date().toISOString(),
            listedByMyDomain: prepared.listedByMyDomain,
          });
          await writeSavedPlan(args.out, saved);
          say(savedPlanLine(args.out, saved));
        }
        if (args.summary !== undefined) {
          const [file, step] = await writePlanSummary(args.summary, planSummaryMarkdown(plan));
          say(
            `summary of the plan written to ${file}` +
              (step !== undefined ? `, and to the job's step summary, ${step}` : ''),
          );
        }
        // What it ends on, last on stderr under --json: whether an apply
        // would go, and its line, or what would refuse it.
        const firstApply = prepared.noStateAsked === true;
        sayDryRunVerdict(envPlanVerdict(plan, argv.slice(2), firstApply), say);
        answerJson(planAnswer(plan));
        const changed = args.failOnChange && planChanges(plan);
        const drifted = args.failOnDrift && planDrifts(plan);
        endWith(changed || drifted ? PARTIAL_EXIT : DONE_EXIT);
        return;
      }
      case 'apply': {
        refuseUnknownSetting();
        if (args.quick) refuseLine('apply makes a whole plan: --quick is for plan alone.');
        // Where the note is kept is settled before any org is reached.
        const notHere = handoffRefusal(args);
        if (notHere !== undefined) throw notHere;
        // A plan kept by plan --out: read, and held to what it was made
        // against, then made again with its own switches and seeds.
        let saved: EnvSavedPlan | undefined;
        let applied: CliArgs = args;
        if (args.plan !== undefined) {
          const read = readSavedPlan(args.plan);
          if ('refusal' in read) throw stopWith(read.refusal);
          saved = read.saved;
          const refused = savedPlanRefusal(saved, args.plan, {
            now: Date.now(),
            sandforgeVersion: sandforgeVersion(),
          });
          if (refused !== undefined) throw stopWith(refused);
          applied = {
            ...args,
            ...saved.line,
            acceptEmails: saved.line.acceptEmails === true,
            acceptUserEmails: saved.line.acceptUserEmails === true,
            acceptStaging: saved.line.acceptStaging === true,
          };
        }
        const prepared = await prepare(applied, deps, say);
        if (saved !== undefined && args.plan !== undefined) {
          const moved = savedPlanMoved(saved, args.plan, {
            target: prepared.target,
            digest: prepared.resolved.digest,
            ...variableModeOf(prepared.resolved.resources),
            state: prepared.state,
          });
          if (moved !== undefined) throw stopWith(moved);
        }
        const { plan, dryRuns } = await stoppable(deps, 'planning', (signal) =>
          planOf(prepared, applied, say, signal, stagingAnswerOf(applied, !args.yes), saved?.seeds),
        );
        if (saved !== undefined && args.plan !== undefined) {
          const differences = planDifferences(saved.plan, plan);
          if (differences.length > 0) throw stopWith(planDiffersRefusal(args.plan, differences));
        }
        const audits = auditsPlanLineOf(prepared.resolved);
        for (const line of planLines(plan, 'apply', audits !== undefined ? { audits } : {})) {
          say(line);
        }
        if (saved !== undefined && args.plan !== undefined) {
          say(savedPlanHeldLine(args.plan, saved));
        }
        const writes = plan.refusal === undefined && planChanges(plan);
        const question = `Type ${prepared.target.alias} to apply ${plan.env} to it as planned:`;
        if (
          writes &&
          !(await confirmed(
            args,
            deps,
            stagingQuestion(
              plan.gates,
              prepared.target.alias,
              prepared.noStateAsked === true
                ? `${noStateQuestion(plan.env, prepared.target.alias)} ${question}`
                : question,
            ),
            say,
          ))
        ) {
          throw new Stop(
            { refusal: { code: 'DECLINED', message: 'Nothing was written.' } },
            FAILED_EXIT,
          );
        }
        const kept = writes ? sayCommittedWithHome(prepared.journalDir) : undefined;
        const answered = writes ? stagingAnswered(plan) : plan;
        const accepted = applied.acceptStaging || answered.gates.staging?.accepted === true;
        const outcome = await applyPlan(stepDeps(prepared, deps, say, accepted), {
          plan: answered,
          resolved: prepared.resolved,
          target: prepared.target,
          state: prepared.state,
          dryRuns,
          acceptAutomation: applied.acceptAutomation,
          acceptEmails: applied.acceptEmails,
          acceptUserEmails: applied.acceptUserEmails,
          acceptOtherMasking: args.acceptOtherMasking,
          destroyLine: `${envLine('destroy', args)} --include-changed`,
        });
        // The audits and the note once the apply ended 0 or 3, after the
        // checkpoint once applied: a slow audit never holds the starting
        // point back, and neither changes the exit code.
        const ended =
          (outcome.exitCode === DONE_EXIT || outcome.exitCode === PARTIAL_EXIT) &&
          outcome.result.refusal === undefined;
        const after = ended
          ? await afterApply(prepared, args, outcome.result, say)
          : { result: outcome.result, before: [], after: [] };
        const { result: ran, before } = after;
        for (const line of runResultLines(ran, 'apply', before, envLine('destroy', args)))
          say(line);
        for (const line of after.after) say(line);
        answerJson({
          ...after.result,
          ...(kept !== undefined ? { notes: [kept] } : {}),
          ...refusedJson(refusalsOfRun(after.result)),
        });
        endWith(outcome.exitCode);
        return;
      }
      case 'audit': {
        const prepared = await prepare(args, deps, say);
        const outcome = await auditVerb(
          { transport: auditTransportOf(prepared.reached.conn), journalDir: prepared.journalDir },
          {
            org: auditOrgOf(prepared),
            audits: prepared.resolved.checked.file.audits,
            file: args.file,
            save: args.save,
            failOnFindings: args.failOnFindings,
          },
        );
        if ('refusal' in outcome) {
          throw new Stop({ refusal: outcome.refusal }, outcome.exitCode);
        }
        for (const line of outcome.lines) say(line);
        answerJson(outcome.result);
        endWith(outcome.exitCode);
        return;
      }
      case 'reset': {
        await rewindVerb(args, deps, 'reset', say, answerJson);
        return;
      }
      case 'destroy': {
        if (args.rewind) {
          await rewindVerb(args, deps, 'destroy', say, answerJson);
          return;
        }
        const prepared = await prepare(args, deps, say);
        // Its host too: the plan of a destruction names a sandbox by its My
        // Domain, as the plan of an apply does.
        const org = {
          organizationId: prepared.target.organizationId,
          kind: prepared.target.kind,
          alias: prepared.target.alias,
          ...(prepared.target.host !== undefined ? { host: prepared.target.host } : {}),
        };
        const previews = await stoppable(deps, 'reading what the org holds', (signal) =>
          previewRuns(
            prepared,
            {
              includeChanged: args.includeChanged,
              acceptAutomation: args.acceptAutomation,
              refresh: false,
              sweep: args.sweep,
              whole: true,
            },
            say,
            signal,
          ),
        );
        const plan = destructionPlan({
          resolved: prepared.resolved,
          org,
          state: prepared.state,
          previews,
          warnings: prepared.warnings,
          maskStores: maskStoresOf(prepared),
          staging: stagingAnswerOf(args, !args.yes),
        });
        for (const line of planLines(plan, 'destroy')) say(line);
        if (
          plan.refusal === undefined &&
          plan.actions.length > 0 &&
          !(await confirmed(
            args,
            deps,
            stagingQuestion(
              plan.gates,
              prepared.target.alias,
              `Type ${prepared.target.alias} to delete ${plan.env} from it` +
                (args.includeChanged
                  ? ', the records changed since included — on a shared org, others’ work:'
                  : ':'),
            ),
            say,
          ))
        ) {
          throw new Stop(
            { refusal: { code: 'DECLINED', message: 'Nothing was deleted.' } },
            FAILED_EXIT,
          );
        }
        const answered = plan.refusal === undefined ? stagingAnswered(plan) : plan;
        const accepted = args.acceptStaging || answered.gates.staging?.accepted === true;
        const outcome = await destroyEnvironment(stepDeps(prepared, deps, say, accepted), {
          plan: answered,
          resolved: prepared.resolved,
          target: prepared.target,
          state: prepared.state,
          includeChanged: args.includeChanged,
          sweep: args.sweep,
          acceptAutomation: args.acceptAutomation,
        });
        for (const line of runResultLines(outcome.result, 'destroy')) say(line);
        answerJson({ ...outcome.result, ...refusedJson(refusalsOfRun(outcome.result)) });
        endWith(outcome.exitCode);
        return;
      }
    }
  } catch (err: unknown) {
    const stop =
      err instanceof Stop
        ? err
        : new Stop(
            {
              refusal: lostSessionRefusal(err) ?? {
                code: 'FAILED',
                message: err instanceof Error ? err.message : String(err),
              },
            },
            FAILED_EXIT,
          );
    process.stderr.write(`${stopLine(stop.answer.refusal)}\n`);
    // The same refusal under `refused` too, the key every other script answers under.
    answerJson({ ...stop.answer, refused: withComeBack(stop.answer.refusal) });
    endWith(stop.code);
  }
}

// `tsx` runs this file directly; the check keeps it silent under test.
if (process.argv[1]?.includes('sandforge-env')) {
  holdOutputWhole();
  main()
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((err: unknown) => {
      process.stderr.write(`${saidThrown(err)}\n`);
      process.exit(1);
    });
}

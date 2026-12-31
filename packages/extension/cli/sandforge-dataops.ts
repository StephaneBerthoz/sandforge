#!/usr/bin/env tsx
/**
 * sandforge-dataops — headless DataOps masking: mask the records of an object,
 * and put their values back.
 *
 * `sandforge-backup` takes and restores snapshots through the real
 * `DataOpsHandler`; masking had no command line, so it could not be run
 * against a real org outside the editor, and a test over a large org went
 * without it. This one drives the same handler the same way: the handler holds
 * the whole flow — the count, Production Guard, the snapshot, the pages, the
 * checkpoint a stopped run leaves, the restore — and the runner stands up only
 * what it needs around it: an org typed as the extension types one it
 * connects, a config store in a JSON file, the backup files under the same
 * directory, and a broker that prints what the panel would have received.
 *
 * A run takes a snapshot of the records it masks, their masked fields as they
 * are, once the guard let it go and before its first write; `--restore` puts
 * those values back, by Id. A masking of a production org is refused before
 * the handler is asked anything, as every command that writes refuses one
 * (`targetKind.ts`); a restore into one is refused by the guard, which asks
 * before every write to one, and nobody here may answer for it. A sandbox, a
 * scratch org and a Developer Edition org are what the handler takes them for.
 *
 * Usage:
 *   pnpm exec tsx packages/extension/cli/sandforge-dataops.ts anonymize \
 *     --org TGT --object Contact --template tpl-gdpr-standard --dry-run
 *   pnpm exec tsx packages/extension/cli/sandforge-dataops.ts anonymize --org TGT --restore <id>
 *
 * Run from the repository root of a checkout, after pnpm install and
 * pnpm build:shared.
 */

import { readFileSync } from 'node:fs';
import {
  defaultBackupStoreOf,
  maxAgeDaysOf,
  openBackupStore,
  restoredSliceLines,
  restoreRefusedLines,
  maskingStore,
  restoreErasedSince,
  restoreGoneRefusal,
  restoreTargetOf,
  settingsOf,
  slicesNamed,
  valuesOf,
} from './backupStore.js';
import { restoreErasureRefusal } from '../src/modules/dataops/restoreErasure.js';
import { withComeBack } from '../src/core/common/callStillRunning.js';
import { basename } from 'node:path';
import { loadOrg } from './sfSession.js';
import { SF_ALIAS_RE, refuseUnreadArguments, type CommandFlags } from './commandLine.js';
import { anonymizationSettingRefusal, lineRunMode } from './anonymizationSetting.js';
import { confirm } from './prompt.js';
import {
  onStopSignal,
  sayInterrupted,
  stopExitCode,
  type StopSignal,
  heardUntilOver,
  stopCutNothingLine,
} from './stopSignals.js';
import {
  DONE_EXIT,
  dryRunExit,
  endWith,
  FAILED_EXIT,
  PARTIAL_EXIT,
  restoreExitCode,
} from './exitCodes.js';
import { lostSessionFirst } from './lostSession.js';
import {
  BACKUP_CAP_MAX,
  BACKUP_CAP_MIN,
  COUNT_FAILED,
  DataOpsHandler,
  SNAPSHOT_NOT_TAKEN,
  backupCapOf,
} from '../src/bridge/handlers/DataOpsHandler.js';
import { PIPELINE_MASKING_REFUSAL } from '../src/bridge/handlers/anonymizePipeline.js';
import { CRUD_FLS_DENIED } from '../src/core/metadata/CrudFlsGuard.js';
import { DataOpsTemplateHandler } from '../src/bridge/handlers/DataOpsTemplateHandler.js';
import { anonymizationTemplateSavePayloadSchema } from '../src/bridge/validatePayload.js';
import { otherObjectsWords } from '../src/modules/dataops/otherObjectsWords.js';
import { neverChangedLine, neverChangedWays } from '../src/modules/dataops/neverChangedWords.js';
import { tiedLines } from '../src/modules/dataops/tiedWords.js';
import { withdrawnSentence } from '../src/modules/dataops/withdrawnMaskings.js';
import { apartWords } from '../src/modules/dataops/invitedCopies.js';
import { valuesAheadLines } from '../src/modules/dataops/maskedValueWords.js';
import { nameTakenUnder } from '../src/modules/dataops/orgNamesKept.js';
import { keptFieldsWords } from '../src/modules/dataops/maskedInPart.js';
import { choicesLeftLine } from '../src/modules/dataops/personalCheckboxes.js';
import { peopleByTheirFieldsLine } from '../src/modules/dataops/personObjects.js';
import { BackupSetStore } from '../src/modules/dataops/slices/backupSet.js';
import {
  slicesReachedOf,
  slicesReachedWords,
  sliceStateWords,
} from '../src/modules/dataops/slices/slicesReached.js';
import { bytesWords, diskNeeded } from '../src/modules/dataops/slices/slicePlan.js';
import { ACCEPT_UNREAD_JOB } from '../src/modules/sync/settledJobs.js';
import { snapshotElsewhereWords, syncRunsOfStore } from './snapshotElsewhere.js';
import { ProductionGuard } from '../src/core/precheck/ProductionGuard.js';
import { BackgroundOperationRegistry } from '../src/core/engine/BackgroundOperationRegistry.js';
import { AuthProvider } from '../src/core/connection/AuthProvider.js';
import { isSafeSoqlWhere, SOQL_WHERE_RULE } from '../src/core/common/soqlValidator.js';
import { personAccountRules } from '../src/modules/dataops/personAccountMasking.js';
import { ACCOUNT } from '../src/core/common/platformRecords.js';
import type { ReplacedOrgRestoreQuestion } from '../src/bridge/handlers/HandlerTypes.js';
import type {
  AnonymizationTemplateRule,
  ChangeNotAllowed,
  AutomaticMaskingPlan,
  DataOpsAutomationAnswer,
  DataOpsAutomationObject,
  DataOpsWriteAccord,
  ListedAnonymizationTemplate,
  MaskedInPart,
  MaskedValueAhead,
  MaskingHistoryObject,
  MaskingHistoryRun,
  MaskingTemplateGaps,
  MaskingTiedObject,
  MaskingWaiting,
  RunAndVerification,
  SlicePlan,
  SlicePlanObject,
  SliceSetOpen,
  SliceSetResult,
} from '@sandforge/shared';
import {
  ANONYMIZATION_ENV,
  ANONYMIZE_EVERYTHING_FLAG,
  AUTO_PERSONAL_TEMPLATE_ID,
  formatDurationSec,
  heldKeyIssues,
  MAX_SLICES_PER_SET,
  neverMaskedRefusal,
  OBJECT_NEVER_MASKED,
  objectsOfRules,
  orgTypeOf,
  SLICE_REFUSAL,
  filterInWords,
  filtersInJson,
} from '@sandforge/shared';
import {
  ACCEPT_STAGING,
  stagedQuestion,
  stagingArgsOf,
  writeOverStagingHelp,
  writeOverUnconfirmed,
  type StagingArgs,
} from './stagingGate.js';
import { holdOutputWhole } from './wholeOutput.js';
import {
  ACCEPT_OTHER_MASKING_FLAG,
  accordOf,
  dataOpsAutomationHelp,
  DATAOPS_AUTOMATION_SWITCHES,
  wouldBeRefusedLines,
} from './dataOpsAutomationCli.js';
import {
  refusedLine,
  wouldBeRefusedJson,
  wouldBeRefusedLine,
  type RunRefusal,
} from './runRefused.js';
import {
  realRunLine,
  realRunWords,
  sayDryRunVerdict,
  type DryRunVerdict,
} from './dryRunVerdict.js';
import { askedHelp, missingWords, shortHelp } from './shortHelp.js';
import { productionTargetRefusal, readOrgRecord, type TypedTarget } from './targetKind.js';
import {
  MASKING_OF_A_RESTORE,
  MASKING_STORE,
  maskingHelp,
  maskingStoreArgsOf,
  MaskingStores,
  type MaskingStoresArgs,
} from './maskingStores.js';
import { relayTakes } from './relayWords.js';
import { commandOf, typedWord } from './invocation.js';
import {
  giveUpQuestion,
  namedToGiveUp,
  othersWaitingLines,
  recognizedSinceLines,
  resumedEndedWhen,
  resumeRefusal,
  type CoveredLastRun,
  type WaitingOf,
} from './stoppedMasking.js';
import { HISTORY_NOT_DELETABLE } from '../src/modules/dataops/maskingHistory.js';
import {
  historyLines,
  historyQuestionWords,
  historyRefusedLine,
  historyResultLines,
  historyToDelete,
  POSTS_COUNT_CUT,
  postsCountCut,
  PURGE_COMMENTED_POSTS,
} from './maskingHistoryWords.js';
import { refusalsAnswered } from './dataopsRefused.js';
import { acceptedJobArgsOf } from './unreadJobs.js';
import { ACCEPT_UNREAD_CLASSIFICATION } from '../src/core/precheck/unreadClassification.js';
import {
  ACCEPT_UNREAD_OF_A_MASKING_HELP,
  acceptUnreadClassificationOf,
  maskingUnreadRefusals,
  type AcceptUnreadClassificationArgs,
} from './acceptUnreadClassification.js';
import { outOf, verifyAndSay, verifyMain } from './dataopsVerify.js';
import { commandRequests, countedCommandReadingOnce } from './commandRequests.js';
import {
  boundRefusal,
  LEAST_REQUESTS,
  planWithTheRest,
  verificationMayNotFit,
  verificationPastBoundLine,
  verifyBound,
} from './maskingRequests.js';
import { VERIFY_MAX_REQUESTS } from '../src/modules/dataops/maskingVerification.js';
import { namesElsewhereSaid } from '../src/modules/dataops/namesElsewhere.js';
import { getQueryLimits, resolveOrgTier } from '../src/core/common/queryLimits.js';
import { DataOpsVerifyHandler } from '../src/bridge/handlers/DataOpsVerifyHandler.js';
import { gapLines, gapsWhole, parseTemplatesArgs, runTemplates } from './dataopsTemplates.js';
import {
  OF_AN_ENVIRONMENT,
  bytesFreeUnder,
  ofAnEnvironment,
  type OfAnEnvironment,
} from './dataopsOfAnEnvironment.js';
import { parseCopiesArgs, runCopies } from './dataopsCopies.js';
import { sayExpired } from './backupsLeft.js';
import { saidLine, saidLines, saidThrown } from './saidLine.js';

const HELP = `sandforge dataops — mask an org's records and put them back, verify a masking, list
templates and the copies this machine keeps, without the editor.

Examples (DEV stands for the sf alias of your org):
  pnpm exec tsx packages/extension/cli/sandforge-dataops.ts anonymize --org DEV --template tpl-auto-personal --dry-run
  pnpm exec tsx packages/extension/cli/sandforge-dataops.ts anonymize --org DEV --template tpl-auto-personal --verify --out masking.md
  pnpm exec tsx packages/extension/cli/sandforge-dataops.ts anonymize --org DEV --restore SNAPSHOT_ID

Usage:
  pnpm exec tsx packages/extension/cli/sandforge-dataops.ts anonymize \\
    --org <alias> [--object <ApiName>] (--template <id> | --rules <file>
    | --anonymize-everything) [options]
  pnpm exec tsx packages/extension/cli/sandforge-dataops.ts anonymize \\
    --org <alias> --restore <snapshot or set> [--slice <k[,k]>] [--rewrite-all]
    [--include-changed] [--accept-erased] [--store <dir>] [--yes]
  pnpm exec tsx packages/extension/cli/sandforge-dataops.ts anonymize \\
    --org <alias> (--template <id> | --rules <file>) [--object <ApiName>
    [--where <clause>]] --abandon [--store <dir>] [--yes]
  pnpm exec tsx packages/extension/cli/sandforge-dataops.ts anonymize \\
    --org <alias> --abandon <run or set> [--store <dir>] [--yes]
  pnpm exec tsx packages/extension/cli/sandforge-dataops.ts verify \\
    --org <alias> --backup <snapshot or set> [--out <file.md|file.json>]
    [--max-requests <n>] [--store <dir>] [--json]
  A run and a restore take [--accept-automation] [--accept-emails] [--mute-automation]
  [--accept-staging], and a run [--accept-other-masking] and
  [--accept-unread-classification <Object>[,<Object>...]].
  pnpm exec tsx packages/extension/cli/sandforge-dataops.ts templates \\
    [--export <id> [--out <file>]] [--store <dir>] [--json]
  pnpm exec tsx packages/extension/cli/sandforge-dataops.ts copies \\
    --org <alias|username|00D…> [--before <instant>] [--store <dir>] [--json]

Required:
  anonymize              the command; or verify, which reads a masking again, or
                         templates, which lists the templates, or copies, which
                         names what this machine keeps of an org (all three below)
  --org <alias>          sf CLI alias of the org
  --template <id>        a template that ships (tpl-gdpr-standard, tpl-ccpa-california,
                         tpl-hipaa-health, tpl-sandbox-scrub, tpl-gdpr-complete,
                         tpl-auto-personal) or one saved in the store.
                         tpl-auto-personal, Recognized personal fields, masks
                         those SandForge recognizes, its rules read from the
                         org at the run: names of people and companies, every
                         part of an address, emails, phones, birthdates,
                         websites, the fields the org classifies, long texts
                         and the subjects of tasks, events, cases and emails
                         (redact). Another text of one line, an opportunity's
                         name, loses only what proves to be personal data; an
                         External ID, a unique field and a field it does not
                         recognize keep their values. Without --object, the objects the
                         other templates mask, Task, Event and those the org
                         classifies a field of; the org's other objects that
                         hold personal fields are named, and left. No template
                         masks the users, nor what sets up the org
  --anonymize-everything the same as --template tpl-auto-personal: what the
                         sandforge.anonymization.mode setting calls everything.
                         ${ANONYMIZATION_ENV}=everything does the same when
                         neither --template nor --rules is given: one of them
                         goes first, and the command says so; a value other
                         than everything and standard is refused, exit 2
  --rules <file>         or a JSON file of rules, saved in the store as a template:
                         {"name": "...", "rules": [{"fieldPattern": "Contact.Email",
                         "ruleType": "hash"}]} — a rule as the panel's editor saves it,
                         its ruleType fake, mask, hash, nullify, shuffle,
                         preserve_format, constant, truncate or redact: redact
                         replaces the personal data a text holds and keeps the rest.
                         No other key, and no salt: the run draws its key. A dry
                         run saves nothing, and says the name a run saves it under

Options:
  --object <ApiName>     the object to mask, one per run; without it, every object
                         the template masks, as the panel's Apply masks them —
                         Account's person accounts among them, in an org that has
                         person accounts, when the template masks contacts
  --where <clause>       with --object: mask only the records this SOQL condition
                         selects, written without WHERE
  --dry-run              say what a run would mask — the fields, the records, the
                         first records masked as a run masks them — and write
                         nothing; and the personal fields of those objects no
                         rule masks, from an inventory of their last records,
                         each with the rule a copy of the template would add
  --slices              mask in slices of --max-records records each, consecutive
                         by Id, each backed up just before it is masked and masked
                         from that backup: an object past what one snapshot holds
                         is masked with a way back. With --dry-run, their plan: the
                         slices, the requests against what the org has left today,
                         the disk and the time. A slice that cannot be backed up
                         whole stops the run there, and the slices before it stay
                         masked with their backups
  --max-requests <n>     with --slices: the most requests the run sends the org,
                         counted from its connection on. Below what its reads and
                         its first slice take, it is refused before anything is
                         written (MAX_REQUESTS_TOO_LOW, exit 1), with the number
                         they do, which a dry run says too. Past that, it stops
                         between two slices before the next would send more, exit
                         3, and --resume masks the rest. It holds a --verify too:
                         a dry run says about how many more that takes
  --purge-history        delete, for good, the lines of field history of the fields
                         a run masks, for the records it masks, after each page it
                         writes: a masking of a tracked field writes its original
                         value into the history. The posts of their feed that hold
                         a value of those fields are deleted with them; those a
                         person wrote never are. Refused before anything is written
                         (HISTORY_NOT_DELETABLE, exit 1) where the user may not
                         delete them; a dry run says it. A --resume of a run given
                         it deletes what that run did not reach
  --purge-commented-posts
                         with --purge-history: delete the posts people commented
                         on too, their comments with them. Without it those posts
                         are kept, and counted
  --resume               mask only what the last run of the same template, object
                         and filter left, from where it stopped; of a run in
                         slices, the rest of its set, with the key it was masked
                         with. Several maskings of an org may wait, one for each
                         template, object and filter: a run of another ends none of
                         them, and the end of a run, a dry run, a --resume that finds
                         nothing and verify list those that wait, each with the line
                         that carries it on. Only a run without --where that masked
                         every record of the same objects by the same rules ends
                         those it covers, and says so. A run killed outright is
                         resumed too: it wrote where it got ahead of each call.
                         Where what it wrote does not read, the resume starts from
                         the last place the machine still proves, said before
                         anything is masked, and masks again the records past
                         there. With --dry-run, what the resume would do, by
                         object: the records of the call it stopped during read
                         back by Id, the refused ones tried again, those past
                         where it stopped masked. With --anonymize-everything, it
                         masks with the rules that run started with, and names
                         the personal fields the org has gained since, which only
                         a new run masks
  --abandon [<id>]       give up the run of the template that stopped short on the
                         org — its set of slices left open, or its run of whole
                         objects —: the one of the --object and --where given, or
                         the only one there is. Where several stopped and the line
                         tells none, nothing is given up, and each is listed with
                         its id. Or give up the run or the set named, with no
                         --template nor --rules: nothing more is masked, and no
                         resume carries it on. What it masked stays masked, with its
                         snapshots, which --restore puts back until the retention
                         deletes them; the records it did not reach keep their
                         values. Those of a call it was killed or cut off during,
                         which the org may still mask, are counted, with the time
                         a --restore gives them back from. It writes nothing to
                         the org
  --restore <id>         put back the values a snapshot holds, by Id: the id a run
                         printed, a snapshot's or a set of slices'. Of a set, every
                         slice not put back yet, in their order: stopped part way,
                         the same line puts back the rest. It reads the org's
                         values first and writes only the rows where one of them
                         differs from the snapshot, and says how many it found
                         unchanged. Of a record someone changed after the snapshot
                         read it and before it was masked, it puts back the values
                         typed last, and says of how many
  --slice <k[,k]>        with --restore of a set of slices: only these slices, by
                         their number, put back again if they were already
  --rewrite-all          with --restore: write every row of the snapshot back,
                         the ones the org already holds as the snapshot does
                         included; of a set, every slice, those put back already
                         too
  --include-changed      with --restore of the snapshot a Sync run kept of what
                         it wrote over: put back the records changed or deleted
                         since the run too, which a restore of it otherwise
                         leaves as they are and counts, as removing the run
                         does; of a masking's, those someone changed as it was
                         writing
  --accept-erased        with --restore of a snapshot or a set kept before a
                         subject erasure DataOps made on this machine, of an
                         object the restore writes: restore it all the same, the
                         person brought back from the recycle bin with the values
                         it holds. Without it, such a restore is refused before
                         anything is written (RESTORE_PREDATES_ERASURE)
  --accept-unread-job <id>
                         with --restore: say that a Bulk API job another run
                         left without an answer has ended, one the org cannot be
                         asked about (RESTORE_CALL_UNDERWAY names it), once Bulk
                         Data Load Jobs in the org's Setup shows it ended. It is
                         kept on this machine, for every rewind, undo and
                         restore, which still wait until the job is priced to
                         have ended. Repeat for more
  --max-age-days <n>     the retention, as sandforge.backup.maxAgeDays sets it:
                         snapshots taken more than <n> days ago are deleted as
                         the command starts, each named on stderr — the one a
                         Sync run kept of what it wrote over too, which removing
                         that run then no longer puts back; 0 keeps them all
                         (default: 30). A --dry-run deletes none, and names those
                         a run would first delete. One a masking that stopped
                         reads to go on stays until it ends or is given up
  --store <dir>          where snapshots, saved templates and checkpoints live, a
                         folder of your own, and the key of each run in slices
                         until its set ends, in keys/, read by its owner alone;
                         the one sandforge backup reads and lists (default:
                         ~/.sandforge/backups, under the folder
                         SANDFORGE_JOURNAL_DIR names when it is set)
${maskingHelp('the restore', MASKING_OF_A_RESTORE)}  --environment <file>   with --dry-run: the environment file the rules come from,
                         which the lines that say how to add one name in place of
                         --rules' own; sandforge env gives it, with
  --run-store <dir>      the store the runs of its resource keep, named and its
                         disk measured in place of --store's
  --max-records <n>      most records of the object a snapshot holds, as
                         sandforge.backup.maxRecordsPerObject sets it; a run with
                         more writes nothing, and a dry run says so — past it,
                         --slices masks in slices of this size (default: 50000;
                         100 to 1000000, any other refused, exit 2)
${dataOpsAutomationHelp('written over', '--dry-run')}${writeOverStagingHelp('a run or a restore', '; a\n                         --dry-run says so')}  --accept-other-masking
                         mask although another masking of the org is under way,
                         in a VS Code window or on another command line of this
                         machine: named, by its run and its process, and
                         MASKING_UNDER_WAY, exit 1, nothing written, without it.
                         Two at once mask the same records twice, and the
                         snapshot of one may keep what the other wrote
${ACCEPT_UNREAD_OF_A_MASKING_HELP}  --yes                  do not ask before writing. Without it, a command with no
                         terminal to answer the question — a CI step — stops
                         there, exit 2, and writes nothing. It answers no to a
                         restore into a sandbox refreshed since its snapshot,
                         which only a yes typed in a terminal writes
  --verify               with a run: once it ended, verify it as verify does, against
                         the snapshot it took or its set of slices; a resume of a
                         run of no slice verifies the snapshot of the run it resumes.
                         It sends at most 1000 requests, or what the run left of
                         --max-requests
  --out <file>           with --verify, or verify: write the attestation there,
                         Markdown for a .md file, JSON for a .json one
  --json                 emit what the panel would receive, every other line on
                         stderr; a preview's original values are left out
  --help                 this text

verify reads again, by Id, the records whose values a masking kept before it
wrote — the snapshot a run printed, or the set of a run in slices — and says,
per object and field, the records still holding a value they held (values
left), and the text fields of a record holding an address, a phone number by
its last 8 digits, the full name of someone the masking anonymized or their
last name after a title such as Mrs, or the first or last name alone of
someone the record is about (found elsewhere); records the org no longer
gives back, or not read, are counted apart. It reads only, at
most --max-requests requests, its connection among them (default: 1000; 8 at
least, exit 2 below), and the attestation --out writes
holds counts and names, never a value nor a record Id: the SHA-256 of its JSON
is in its Markdown. It then reads the records of other objects tied to those
masked, which the masking was not asked for — the tasks and the events of the
people and of the records masked, their cases, their emails — and says how many
still hold a name, an address or a number it took away, by object and by field.
That changes no exit code: the code says whether the masking did what it was
asked, and those records are said beside it, with the line that masks them. An
object it did not read to the end is named. After its verdict it lists the
maskings of the org that stopped before their end, those that went to it and
left what the org refused, or would not let them read of the field history, and
those another process still writes (waiting under --json, wentToEnd and goesOn
on the last two): what they left, or have not masked yet, keeps its values,
whatever was found, unless another masking has gone over it since, and changes
no exit code. Exit codes of verify, and of a --verify that ran: 0 no value left
and every record read; 1 values left, records not read or not kept, a run that
did not say all it left, or the verification refused (a backup no masking kept:
only a run's own snapshot, or its slices, can be verified).

copies names what this machine keeps in clear of the org's records, from its
folders alone, no org reached: the snapshots of sandforge dataops and sandforge
backup (the default store, or the one --store names), those of an environment's
mask resource, the checkpoints and the journals of their rewinds — each with when
it was taken, its records and objects, its folder, and the line that deletes it.
The org is --org as the stores recorded it: the copies taken under that alias or
username, and every other one of the Organization Id they were taken of; given an
Organization Id, the copies of that org under any alias. --before <instant>
keeps those taken up to it, which hold the values of before an erasure or a
masking. The editor's own backups are kept in its storage, which copies does not
read: the DataOps panel lists them. It writes and deletes nothing. Exit codes of
copies: 0 named, whatever it found; 3 a folder that could not be read, whose
copies are not counted.

A record the org refuses for its phone or its email as the template writes it, by
a format rule most often, is sent again: a phone as a number kept for fiction, in
the layout of the one it replaces then in others, an email as an address that
reaches nobody. Every form refused, the field is emptied, when it may be empty,
so that the rest of the record is masked. The run says of how many records, field
by field, and names them under --json (contactPoints, contactPointIds). A dry run
cannot tell: only the org's answer does.

A run takes a snapshot of the records it masks, their masked fields as they are,
before its first write, writes nothing unless it was read whole, and masks only
the records it holds. A record created between the snapshot and the end of the
run keeps its values, as no restore could give them back: it is counted, named
by its Id under --json (notInSnapshotIds), the run exits 3, and says the line
that masks it. So does a --resume for those the runs before it left, but for one
deleted since, or that holds only what a masking writes. As the run ends, it
reads each object once more, by the date its records were created, for those
that came too late for it to mask them, but for one whose masked fields are all
empty, or hold only what a masking writes; when the org refuses that read, or dates
no record of the object, the run says it could not check, names the object under
--json (lateNotCounted) and exits 3. Records loaded meanwhile with a creation
date set in the past are not found that way, nor those of a transaction open for
more than an hour as the run began: stop such a load first. A record someone
changed once the snapshot had read it, between a run that stopped and its
--resume above all, is masked with the rest: the values it holds then are kept
with the snapshot first, and --restore puts those back (changedSince under
--json). In a field where nothing tells what someone typed from what a masking
put there, itself or through the org's automation, that value is kept too, for
an export of the backup to show, and --restore puts the first one back
(changedUnsure). Of the records left so, the run says how many the user it
writes as created (createdByRunUser under --json): most likely a flow or a
trigger its updates start made those, and another run would leave new ones. --mute-automation keeps quiet what the org has
a bypass for; turn off the rest while the masking runs. An object that held
no record when the run counted it is read again as the run ends: what came
meanwhile is left and said the same way, and when the org refuses that read the
run exits 1 (COUNT_FAILED), every record it had counted masked. A snapshot whose
file was lost or cut short since stops the run before it writes that object
(SNAPSHOT_DAMAGED, exit 1), and a --resume that has it left to mask before it
writes at all: the same line without --resume masks every record again. When the
org refuses to say whom a text it redacts is about, the contact of a case, that
person's name may stay in the text; so may the name of a company, in the texts
of its contacts, when a --resume goes on once the accounts are masked and no
snapshot kept the names they had. The run names the object under --json
(namesNotRead) and exits 3. A production org is refused before anything is read
(PRODUCTION_TARGET); a dry run reads it, and says a run would be refused there.
A --restore into a production org is refused too (PRODUCTION_TARGET), before any
snapshot is read or written back.

A run masks the objects it names, and no other. The records of other objects tied
to them — the tasks and the events of the people and of the records masked, their
cases, their emails — keep what they hold, a name or an address of these people
among it: a dry run and the end of a run count them (tied under --json), with the
line that masks those Salesforce lets anyone change. A masking of everything
recognized that names no object takes the tasks and the events, and names the
org's other objects that hold records and a personal field, the largest first
(otherObjects of automatic under --json), which it leaves: 25 describes and one read
of the org's figures, sent by no command given --max-requests.

No masking writes the users (User): a made-up Username or Email would keep every one
of them out, the one who runs it included. Asked for them, by --object or by a rule, it
is refused before the org is read (OBJECT_NEVER_MASKED), and so it is for what sets up
the org: Organization, Profile, PermissionSet, Group, OrgWideEmailAddress, EmailTemplate
and their like. A masking of everything recognized counts the users it leaves (users of
automatic under --json).

Salesforce lets no one change an email sent or received, whatever its describe
says of its fields: a masking of EmailMessage takes the drafts alone. The dry run
and the end of the run count the others (neverChanged under --json), and say what
can be done: delete the emails of the org, or make the copy again, anonymized. The
run exits 3 for them, and one asked for nothing else is refused before it writes
(RECORDS_NEVER_CHANGED, exit 1). A record of another object the org refuses the
same way (INVALID_OPERATION) is said so too, and no resume is kept for it.

With --slices, each slice is backed up just before it is masked, and masked from
that backup, so a record created since is never masked without one: a run says
at its end the records created during it in a range a slice masked, those a load
had inserted within the hour before the slice was read among them, which
--resume masks with a slice of their own. The key the run hashes and draws its
people with is kept in the store's keys/ until its set is done or given up, so a
resume, in another process too, masks the same values the same way. While the
set is open, a new run of the template is refused: --resume masks the rest, and
--abandon gives the set up. A --resume is refused, and its dry run says so, once
the backup file of a slice it has left to write was lost or cut short
(SNAPSHOT_DAMAGED, exit 1), or the set's key is not in the store
(SLICE_KEY_LOST, exit 1): --abandon, then the same line without --resume, masks
every record again. The run writes over REST, 200 records a call, and sends no
Bulk API batch.

Before it writes, a run says what field history keeps of the fields it masks:
the fields the history tracks, and the lines that already hold their values for
its records; a dry run says it too. Each record it masks adds a line per tracked
field, the original value with it, unless --purge-history deletes them. It says
too the posts of the feed that already hold one: Salesforce makes a post, with
the value before and the one after, of each change of a field it follows, the
name of a contact among them. A run asks it to make none of what it writes, and
says at its end the posts of before that are left; --purge-history deletes them.
What --purge-history could not delete as the org would not read it, or as the
run stopped first, is said, exits 3, and --resume deletes it.

Before it writes, a run and a --restore say what the org runs as the records are
written over — its record-triggered flows, Apex triggers, processes and workflow
rules on update, and on undelete for what a restore brings back from the recycle
bin —, the emails that sends against what the org has left today, and whether
the org delivers them; a dry run says it too, and what a real run would be
refused for (with --json, under wouldBeRefused and wouldBeRefusedCodes, beside
the dataops:automation:response it carries), which ends it on 1; a run refused for it, or for a
production org, says its code under refused.

Ctrl-C stops a run as the panel's Cancel does: before its next page, what it
masked recorded in the audit trail of the store, and --resume masks only what it
left — of a run in slices, from where the slice it was in stopped. It stops a
--restore before its next batch, what it put back recorded the same way, and the
same --restore puts back the rest. Ctrl-C again ends the process at once. A
SIGTERM — a CI job cancelled or timed out — or a SIGHUP stops it the same way.

Exit codes: 0 the run masked every record it counted, or the restore put back
every value; 1 it could not start, was refused or failed — what the org runs as
it writes, without --accept-automation (AUTOMATION_NOT_ACCEPTED), a production
org (PRODUCTION_TARGET), emails it
delivers, without --accept-emails (EMAILS_NOT_ACCEPTED), more emails than it
has left today (EMAILS_EXCEEDED), a mute refused, field history it may not
delete with --purge-history (HISTORY_NOT_DELETABLE), another masking of the org
under way on this machine, without --accept-other-masking (MASKING_UNDER_WAY),
an object whose classification the org does not give, without
--accept-unread-classification (CLASSIFICATION_UNREAD),
more than 10,000 records of a sandbox marked Staging, with --yes and without
--accept-staging (STAGING_UNCONFIRMED), a --max-requests that does not reach its
first slice (MAX_REQUESTS_TOO_LOW), or a restore of a copy
kept before an erasure, without --accept-erased (RESTORE_PREDATES_ERASURE),
among the reasons —, or a
--dry-run saw that a run would be refused; 2 a bad command line,
or a question with no terminal to answer it (give --yes); 3 the run left
records unmasked, their personal data still in the org (--resume masks what
it left, but the records its snapshot holds no copy of, created since it was
read: a new run masks those) — of a run in slices, slices it did not reach, stopped by
--max-requests or the org's day, or records created during it in a range a
slice masked —, or could not tell whether any were created during it, or keep
with its snapshot what it left, or the
restore left values as they are (rows the org refused, a value of them it no
longer takes or a field the user may not write that holds another value, each
record named by its Id, a snapshot that holds part of the records, or records of
a Sync run's snapshot changed since the run, or of a masking's changed as it was
writing, held back without --include-changed), or a --dry-run could not list
whole the personal fields its rules leave, the org not saying how it classifies
them; 130 Ctrl-C
stopped the run, 143 a SIGTERM, 129 a SIGHUP; one that comes once every record
was looked at cuts nothing, and the run ends with the code of its work, unless
--verify was still to make: the line that makes it is then said.

templates lists what --template names: the templates that ship, then those
saved in the store, with their rules and objects. --export <id> writes one to
--out <file>, or on stdout without it: {"name": "...", "rules": [...]}, each
rule its field, its method and that method's setting, and no salt. --rules
takes the file as it is, its rules go under a masking: set of sandforge.yaml as
they are, and the panel's Import reads it. It reads no org. Exit codes: 0; 1 a
template the store does not hold, or a file it could not write; 2 a bad line.
`;

/** The id a dry run holds the rules of a rules file under, the store left as it is. */
const DRY_RUN_TEMPLATE_ID = 'tpl-rules-file';

/** What the run does. */
type Mode = 'run' | 'dry-run' | 'resume' | 'restore' | 'abandon';

/** A rule as a rules file gives it, checked by the schema the panel's save goes through. */
interface FileRules {
  name: string;
  rules: Array<{ fieldPattern: string; ruleType: string; config?: Record<string, unknown> }>;
}

/** Everything the command line settled. */
interface CliArgs
  extends StagingArgs, OfAnEnvironment, AcceptUnreadClassificationArgs, MaskingStoresArgs {
  org: string;
  mode: Mode;
  /** With `--dry-run`: what a resume would do, not a run. */
  resume?: true;
  /** Verify the run once it ended. */
  verify: boolean;
  /** Where the verification's attestation goes. */
  out?: string;
  object?: string;
  templateId?: string;
  rules?: FileRules;
  /** The file `--rules` read them from, which a dry run sends the rules it leaves back to. */
  rulesFile?: string;
  where?: string;
  restoreId?: string;
  /** The set `--abandon` names, when it names one: its template is then not asked for. */
  abandonId?: string;
  /** With a restore: every row of the snapshot written back, the unchanged ones too. */
  rewriteAll: boolean;
  /** With a restore of a Sync run's snapshot: the records changed since the run put back too. */
  includeChanged: boolean;
  /** With a restore of a copy kept before a subject erasure: restored all the same, the person back. */
  acceptErased: boolean;
  /** Bulk API jobs the org cannot be asked about, said to have ended. */
  acceptUnreadJobs?: string[];
  /** The retention, in days, when the line sets one; 0 keeps every snapshot. */
  maxAgeDays?: number;
  storeDir: string;
  /** The cap of records per object a snapshot reads, when the line sets one. */
  maxRecords?: number;
  /** Mask in slices of `maxRecords` records, each backed up just before it is masked. */
  slices: boolean;
  /** Of a run in slices, the most requests it sends. */
  maxRequests?: number;
  /** Of a restore of a set of slices, the slices to put back, by their number. */
  restoreSlices?: number[];
  /** Delete the field history and the feed posts of what the run masks, as it goes. */
  purgeHistory: boolean;
  /** With them, the posts people commented on, their comments with them. */
  purgeCommentedPosts: boolean;
  yes: boolean;
  json: boolean;
  /** What the line accepts of what the org runs as it writes, and the mute it asks for. */
  accord: DataOpsWriteAccord;
}

/** The most requests `--max-requests` takes: what the run's payload holds it to. */
const MAX_REQUESTS_MOST = 1_000_000_000;

/** SObject API name — letter-prefixed, alphanumeric and underscore. */
const API_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** What the line reads after its command. */
const FLAGS: CommandFlags = {
  words: 1,
  switches: [
    '--dry-run',
    '--resume',
    '--slices',
    '--abandon',
    '--rewrite-all',
    '--include-changed',
    '--accept-erased',
    '--purge-history',
    PURGE_COMMENTED_POSTS,
    '--yes',
    '--json',
    '--verify',
    ANONYMIZE_EVERYTHING_FLAG,
    ACCEPT_OTHER_MASKING_FLAG,
    ACCEPT_STAGING,
    ...DATAOPS_AUTOMATION_SWITCHES,
  ],
  values: [
    '--org',
    '--object',
    '--template',
    '--rules',
    '--where',
    '--restore',
    '--slice',
    '--store',
    MASKING_STORE,
    '--max-records',
    '--max-requests',
    '--max-age-days',
    '--out',
    ACCEPT_UNREAD_JOB,
    ACCEPT_UNREAD_CLASSIFICATION,
    OF_AN_ENVIRONMENT.file,
    OF_AN_ENVIRONMENT.store,
  ],
};

/** Say why the line cannot be read, and stop. */
function refuseLine(message: string): never {
  process.stderr.write(`${saidLines(message)}\n`);
  process.exit(2);
}

/**
 * The rules a file gives, as the panel's editor saves them: `{name, rules}`,
 * or the rules alone, named after the file. Held to the schema of a save, so a
 * rule the panel would refuse is refused here before any org is reached.
 */
function readRulesFile(file: string): FileRules {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err: unknown) {
    refuseLine(
      `Cannot read the rules in ${file}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const given = Array.isArray(parsed) ? { rules: parsed } : parsed;
  const named =
    typeof given === 'object' && given !== null && !('name' in given)
      ? { ...given, name: `Rules from ${basename(file)}` }
      : given;
  const checked = anonymizationTemplateSavePayloadSchema.safeParse(named);
  const unread = heldKeyIssues('maskingTemplates', named);
  if (!checked.success || unread.length > 0) {
    const issues = [...unread, ...(checked.error?.issues ?? [])]
      .map((issue) => `${issue.path.join('.') || '(file)'}: ${issue.message}`)
      .join('; ');
    refuseLine(`The rules in ${file} are not rules the panel saves: ${issues}`);
  }
  return checked.data as FileRules;
}

/**
 * What a run says when its line names its rules and the environment asks for
 * everything. A resume masks with the rules of the run it carries on: it is
 * not told to change them.
 */
function rulesBeforeTheVariable(rules: string, resume: boolean): string {
  return (
    `${ANONYMIZATION_ENV}=everything is set, and ${rules} on the line goes first: only the ` +
    'fields its rules name are masked.' +
    (resume
      ? ''
      : ` Give ${ANONYMIZE_EVERYTHING_FLAG} in its place to mask the personal fields SandForge ` +
        'recognizes.')
  );
}

/** Read the command line, or explain why it cannot be read. */
/**
 * @param env - The environment, for {@link ANONYMIZATION_ENV}: what a run
 *   masks with when the line names no template.
 */
export function parseArgs(
  argv: string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): CliArgs {
  const args = argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(askedHelp(args, HELP, 'dataops'));
    process.exit(0);
  }
  if (args[0] !== 'anonymize') {
    refuseLine(
      `The commands are anonymize, verify and templates: ${commandOf('dataops')} anonymize ` +
        '--org … Run with --help.',
    );
  }
  // The set after --abandon, which takes one or none: taken out of the line
  // before the rest is read.
  const setAt = args.indexOf('--abandon') + 1;
  const abandonId =
    setAt > 0 && args[setAt] !== undefined && !args[setAt].startsWith('--')
      ? args.splice(setAt, 1)[0]
      : undefined;
  // `--dry-run=true` or `--dryrun` dropped without a word masked for real.
  refuseUnreadArguments(args, FLAGS);
  const get = (flag: string): string | undefined => {
    const at = args.indexOf(flag);
    const value = at >= 0 ? args[at + 1] : undefined;
    // A flag's value is never the next flag: `--where --dry-run` filters nothing.
    if (at >= 0 && (value === undefined || value.startsWith('--'))) {
      refuseLine(`${flag} needs a value.`);
    }
    return value;
  };
  const count = (flag: string): number => args.filter((arg) => arg === flag).length;

  const org = get('--org');
  if (!org) {
    const short = (): string => shortHelp(HELP, 'dataops');
    process.stderr.write(missingWords('Missing --org.', short, args.includes('--json')));
    process.exit(2);
  }
  if (!SF_ALIAS_RE.test(org)) refuseLine(`Not an sf alias: "${org}"`);

  const restoreId = get('--restore');
  const dryRun = args.includes('--dry-run');
  const resume = args.includes('--resume');
  const slices = args.includes('--slices');
  const abandon = args.includes('--abandon');
  const maxRecords = get('--max-records');
  if (maxRecords !== undefined && !/^[1-9]\d*$/.test(maxRecords)) {
    refuseLine(`Not a number of records: "${maxRecords}"`);
  }
  // A cap the snapshot cannot hold is refused, never read as its bound: run
  // on the trap org, --max-records 50 was taken, and its dry run said "more
  // than the 100 a snapshot holds of one object".
  if (
    maxRecords !== undefined &&
    (Number(maxRecords) < BACKUP_CAP_MIN || Number(maxRecords) > BACKUP_CAP_MAX)
  ) {
    refuseLine(
      `--max-records takes ${BACKUP_CAP_MIN} to ${BACKUP_CAP_MAX} records, not ${maxRecords}: a ` +
        `snapshot holds at least ${BACKUP_CAP_MIN} records of one object and at most ` +
        `${BACKUP_CAP_MAX}; past that, --slices masks the object in slices of --max-records ` +
        'records, each backed up just before it is masked, or narrow the run with --where.',
    );
  }
  const maxRequests = get('--max-requests');
  if (
    maxRequests !== undefined &&
    (!/^[1-9]\d{0,9}$/.test(maxRequests) || Number(maxRequests) > MAX_REQUESTS_MOST)
  ) {
    refuseLine(`Not a number of requests, 1 to ${MAX_REQUESTS_MOST}: "${maxRequests}"`);
  }
  // A bound on requests stops a run between two slices: a run of the whole
  // object has none to stop between.
  if (maxRequests !== undefined && !slices && restoreId === undefined && !abandon) {
    refuseLine('--max-requests bounds a run in slices: give it with --slices.');
  }
  const sliceValues = valuesOf(args, '--slice');
  if (sliceValues.length > 0 && restoreId === undefined) {
    refuseLine(
      '--slice goes with --restore: it names the slices of a set to put back. A run in slices ' +
        'is --slices.',
    );
  }
  const rewriteAll = args.includes('--rewrite-all');
  if (rewriteAll && restoreId === undefined) refuseLine('--rewrite-all goes with --restore.');
  const includeChanged = args.includes('--include-changed');
  if (includeChanged && restoreId === undefined) {
    refuseLine('--include-changed goes with --restore.');
  }
  const acceptErased = args.includes('--accept-erased');
  if (acceptErased && restoreId === undefined) refuseLine('--accept-erased goes with --restore.');
  if (args.includes(MASKING_STORE) && restoreId === undefined) {
    refuseLine(`${MASKING_STORE} goes with --restore, which alone gives values back.`);
  }
  const acceptedJobs = acceptedJobArgsOf(args);
  if (acceptedJobs.acceptUnreadJobs && restoreId === undefined) {
    refuseLine(`${ACCEPT_UNREAD_JOB} goes with --restore.`);
  }
  const maxAgeDays = maxAgeDaysOf(get('--max-age-days'));
  const verify = args.includes('--verify');
  const out = outOf(get('--out'));
  if (out !== undefined && !verify) {
    refuseLine('--out writes the attestation of a verification: give it with --verify.');
  }
  if (verify && (restoreId !== undefined || abandon || dryRun)) {
    refuseLine(
      '--verify verifies what a run masked: a --restore, an --abandon or a --dry-run masks ' +
        'nothing. The verify command reads a snapshot or a set on its own.',
    );
  }
  if (args.includes(PURGE_COMMENTED_POSTS) && !args.includes('--purge-history')) {
    refuseLine(
      `${PURGE_COMMENTED_POSTS} deletes the posts people commented on with the others: add ` +
        '--purge-history.',
    );
  }
  const environment = ofAnEnvironment(get, dryRun);
  if ('refusal' in environment) refuseLine(environment.refusal);
  const common = {
    ...environment,
    org,
    verify,
    ...(out !== undefined ? { out } : {}),
    rewriteAll,
    includeChanged,
    acceptErased,
    ...acceptedJobs,
    ...maskingStoreArgsOf(args),
    ...(maxAgeDays !== undefined ? { maxAgeDays } : {}),
    storeDir: get('--store') ?? defaultBackupStoreOf(),
    ...(maxRecords !== undefined ? { maxRecords: Number(maxRecords) } : {}),
    slices,
    ...(maxRequests !== undefined ? { maxRequests: Number(maxRequests) } : {}),
    purgeHistory: args.includes('--purge-history'),
    purgeCommentedPosts: args.includes(PURGE_COMMENTED_POSTS),
    yes: args.includes('--yes'),
    json: args.includes('--json'),
    accord: accordOf(args),
    ...stagingArgsOf(args),
    ...acceptUnreadClassificationOf(args),
  };

  if (restoreId !== undefined) {
    // A restore puts back what a snapshot holds, whatever the run it came from.
    const extra = [
      '--object',
      '--template',
      '--rules',
      '--where',
      '--dry-run',
      '--resume',
      '--slices',
      '--max-requests',
      '--abandon',
      '--purge-history',
      PURGE_COMMENTED_POSTS,
      ANONYMIZE_EVERYTHING_FLAG,
      ACCEPT_OTHER_MASKING_FLAG,
      ACCEPT_UNREAD_CLASSIFICATION,
    ].filter((flag) => args.includes(flag));
    if (extra.length > 0) {
      refuseLine(`--restore puts a snapshot back as it is: drop ${extra.join(', ')}.`);
    }
    return {
      ...common,
      mode: 'restore',
      restoreId,
      ...(sliceValues.length > 0 ? { restoreSlices: slicesNamed(sliceValues) } : {}),
    };
  }
  if (abandon) {
    // Giving a set up masks nothing: what a run would be bounded or rehearsed
    // by means nothing to it. `--slices` is the line's that left it open.
    const extra = [
      '--dry-run',
      '--resume',
      '--max-requests',
      '--purge-history',
      PURGE_COMMENTED_POSTS,
      ACCEPT_OTHER_MASKING_FLAG,
      ACCEPT_UNREAD_CLASSIFICATION,
      ACCEPT_STAGING,
    ].filter((flag) => args.includes(flag));
    if (extra.length > 0) {
      refuseLine(`--abandon gives a run up and masks nothing: drop ${extra.join(', ')}.`);
    }
    if (abandonId !== undefined) {
      const ofRun = [
        '--template',
        '--rules',
        '--object',
        '--where',
        ANONYMIZE_EVERYTHING_FLAG,
      ].filter((flag) => args.includes(flag));
      if (ofRun.length > 0) {
        refuseLine(
          `--abandon ${abandonId} names the run or the set itself: drop ${ofRun.join(', ')}.`,
        );
      }
      return { ...common, mode: 'abandon', abandonId };
    }
  }

  if (count('--object') > 1) {
    refuseLine(
      'Give one --object at most: a run masks one object, or every object its template masks.',
    );
  }
  const object = get('--object');
  if (object !== undefined && !API_NAME_RE.test(object)) {
    refuseLine(`Not an SObject API name: "${object}"`);
  }

  const named = get('--template');
  const rulesFile = get('--rules');
  const everythingAsked = args.includes(ANONYMIZE_EVERYTHING_FLAG);
  if (
    everythingAsked &&
    ((named !== undefined && named !== AUTO_PERSONAL_TEMPLATE_ID) || rulesFile !== undefined)
  ) {
    refuseLine(
      `${ANONYMIZE_EVERYTHING_FLAG} masks with ${AUTO_PERSONAL_TEMPLATE_ID}, every personal ` +
        `field: drop ${rulesFile !== undefined ? '--rules' : '--template'}, or the flag.`,
    );
  }
  // The flag, or the variable, when the line names no rules of its own:
  // nothing changes silently, a line that names a template masks with it.
  // Giving a set up masks nothing: a value the variable does not take only
  // finds it no template, and stops nothing.
  const unread = abandon && anonymizationSettingRefusal(env) !== undefined;
  const mode = lineRunMode(everythingAsked, unread ? {} : env);
  const templateId =
    named ??
    (rulesFile === undefined && mode === 'everything' ? AUTO_PERSONAL_TEMPLATE_ID : undefined);
  if ((templateId === undefined) === (rulesFile === undefined)) {
    refuseLine(
      'Give one of --template or --rules: the rules a run masks with ' +
        `(or ${ANONYMIZE_EVERYTHING_FLAG}, the personal fields SandForge recognizes).`,
    );
  }

  // Set for a whole job to mask everything, the variable gives way to a line
  // that names its rules: said, or the job is thought to mask everything.
  if (mode === 'everything' && templateId !== AUTO_PERSONAL_TEMPLATE_ID && !abandon) {
    const rules = named !== undefined ? `--template ${named}` : `--rules ${rulesFile}`;
    process.stderr.write(`${saidLine(rulesBeforeTheVariable(rules, resume))}\n`);
  }

  const where = get('--where')?.trim();
  if (where !== undefined && (where === '' || !isSafeSoqlWhere(where))) {
    refuseLine(`Not a filter --where can take: "${filterInWords(where)}". ${SOQL_WHERE_RULE}`);
  }
  // A filter is written for one object's fields, as the panel takes it.
  if (where !== undefined && object === undefined) {
    refuseLine('--where filters the records of one object: give it with --object.');
  }

  return {
    ...common,
    mode: abandon ? 'abandon' : dryRun ? 'dry-run' : resume ? 'resume' : 'run',
    ...(dryRun && resume ? { resume: true as const } : {}),
    ...(object !== undefined ? { object } : {}),
    ...(templateId !== undefined ? { templateId } : {}),
    ...(rulesFile !== undefined ? { rules: readRulesFile(rulesFile), rulesFile } : {}),
    ...(where !== undefined ? { where } : {}),
  };
}

/** A message as the handler posts it to the panel. */
interface Posted {
  type: string;
  correlationId?: string;
  payload?: Record<string, unknown>;
}

/** A template as the handler lists it. */
interface Listed {
  id: string;
  name: string;
  saved?: boolean;
  /** The template whose rules a run draws from the org. */
  automatic?: true;
  rules: Array<{ fieldPattern: string; ruleType: string; config?: unknown }>;
}

/** One object of a run's answer, as the panel's result reads it. */
interface ResultObject {
  objectApiName: string;
  total: number;
  processed: number;
  failed: number;
  notMasked: number;
  /** Of those done with (`processed`), those that held nothing to mask. */
  nothingToMask?: number;
  /** Of an event, those of them that are copies in invitees' calendars, written with the event. */
  copies?: number;
  /** Of those not masked, the copies whose event was not: they hold, or may hold, what they held. */
  copiesLeft?: number;
  /** Of a resume that read rows back by Id, those that already held what the call had sent. */
  alreadyMasked?: number;
  /** Those left because the snapshot of the run holds no copy of them, and their Ids. */
  notInSnapshot?: number;
  notInSnapshotIds?: string[];
  /** Those its snapshot holds that had left the org, or its filter, when it read what to mask. */
  leftSince?: number;
  /** Those that had changed since its snapshot read them, whose last values are kept with it. */
  changedSince?: number;
  /** Those that held other values, which nothing tells typed from written by a masking. */
  changedUnsure?: number;
  /** Of a run that keeps no value, those created too late for it to mask them. */
  createdDuring?: number;
  /** Of either, those the user the run writes as created; absent when the org did not say. */
  createdByRunUser?: number;
  /** Those masked in part: they keep what they held in some of `values`, where the org took no other. */
  keepAValue?: number;
  /** Of those refused, the ones a resume would have refused again. */
  failedToStay?: number;
  /** Of those not masked, the ones no one may change, which no resume masks. */
  neverChanged?: number;
  /** Of those refused, the ones the org refused any change of, which no resume masks either. */
  notAllowed?: ChangeNotAllowed;
  /** Of those still original, the ones whose texts alone the run redacted. */
  textsAlone?: { records: number };
  /** Of those refused, the ones that may be masked all the same, which the message names. */
  mayBeMasked?: number;
  /** Of `failed`, the ones left as someone changed them, which the message names too. */
  changedMeanwhile?: number;
}

/** The most Ids a line to run again is given: past it, the same line is run whole. */
const IDS_IN_A_LINE = 50;

/** The rules of a template that mask `object`: those naming it, and a wildcard. */
function rulesOf(template: Listed, object: string): Listed['rules'] {
  const prefix = `${object.toLowerCase()}.`;
  return template.rules.filter(
    (r) => r.fieldPattern.toLowerCase().startsWith(prefix) || r.fieldPattern === '*',
  );
}

/**
 * Whether a template masks anything of `object`: a rule of its own, or — on
 * Account — what its Contact rules mask on a person account
 * (`personAccountRules`), which the handler applies to person accounts alone.
 * Refused for want of a rule on Account, `--object Account` could not mask a
 * person account with the CCPA template, whose rules name Contact and Lead.
 */
export function masksObject(template: Listed, object: string): boolean {
  if (rulesOf(template, object).length > 0) return true;
  return (
    object.toLowerCase() === ACCOUNT.toLowerCase() &&
    personAccountRules(template.rules as AnonymizationTemplateRule[]).length > 0
  );
}

/** Whether two templates' rules mask the same fields the same way. */
function sameRules(a: Listed['rules'], b: Listed['rules']): boolean {
  const key = (rules: Listed['rules']): string =>
    JSON.stringify(
      rules
        .map((r) => [r.fieldPattern.toLowerCase(), r.ruleType, r.config ?? null])
        .sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
    );
  return key(a) === key(b);
}

/** A value as a line shows it: text in quotes, cut at forty characters. */
function shown(value: unknown): string {
  if (value === null || value === undefined || value === '') return '(empty)';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return JSON.stringify(text.length > 40 ? `${text.slice(0, 39)}…` : text);
}

/**
 * The lines a run's answer comes to, as the panel shows it: the message its
 * notification carries, then each object's records — counted, masked, masked
 * in part, refused, still holding their original values, holding nothing to
 * mask — the first refusal, and the snapshot with the line that puts it back. Exported so it can be tested.
 */
export function resultLines(
  payload: Record<string, unknown>,
  restoreLine: (snapshotId: string) => string,
): string[] {
  const lines: string[] = [];
  if (typeof payload.message === 'string') lines.push(payload.message);
  const inPart = (payload.maskedInPart as MaskedInPart[] | undefined) ?? [];
  for (const o of (payload.objects as ResultObject[] | undefined) ?? []) {
    const part = inPart.find(({ objectApiName }) => objectApiName === o.objectApiName);
    lines.push(
      `  ${o.objectApiName.padEnd(28)} counted ${o.total}  ` +
        `masked ${o.processed - (o.nothingToMask ?? 0)}  ` +
        (part ? `masked in part ${part.records} (${keptFieldsWords(part)})  ` : '') +
        `refused ${o.failed - (o.changedMeanwhile ?? 0)}  still original ${o.notMasked - (part?.records ?? 0)}` +
        (o.neverChanged ? `, ${o.neverChanged} of them no one may change` : '') +
        (o.notAllowed
          ? `, ${o.notAllowed.records} of them refused under ${o.notAllowed.codes.join(', ')}`
          : '') +
        (o.textsAlone ? `, ${o.textsAlone.records} of them with a text redacted` : '') +
        (o.copiesLeft ? `, ${o.copiesLeft} of them copies in invitees' calendars` : '') +
        (o.mayBeMasked ? `, ${o.mayBeMasked} of them masked or not` : '') +
        (o.changedMeanwhile ? `, ${o.changedMeanwhile} of them changed meanwhile` : '') +
        (o.nothingToMask ? `  nothing to mask ${o.nothingToMask}` : '') +
        (o.copies ? `  copies left to Salesforce ${o.copies}` : '') +
        (o.alreadyMasked !== undefined ? `  already held ${o.alreadyMasked}` : '') +
        (o.notInSnapshot ? `  not in the snapshot ${o.notInSnapshot}` : '') +
        (o.leftSince ? `  gone or out of the filter since the snapshot ${o.leftSince}` : '') +
        (o.changedSince ? `  changed since the snapshot ${o.changedSince}` : '') +
        (o.changedUnsure ? `  changed since, by no one known ${o.changedUnsure}` : '') +
        (o.createdDuring ? `  created during the run ${o.createdDuring}` : '') +
        (o.createdByRunUser
          ? `, of which ${o.createdByRunUser} created by the user this run writes as`
          : ''),
    );
  }
  const errors = (payload.errors as Array<{ objectApiName: string; message: string }>) ?? [];
  if (errors[0]) lines.push(`  e.g. ${errors[0].objectApiName}: ${errors[0].message}`);
  const snapshot = payload.snapshot as { operationId: string; totalRecords: number } | undefined;
  // Refused every record, the run wrote none: a restore would find them as they are.
  const nothingToPutBack = payload.wroteNothing === true;
  if (snapshot) {
    lines.push(
      `snapshot ${snapshot.operationId}: ${snapshot.totalRecords} record(s) as they were before ` +
        (nothingToPutBack
          ? 'the run, and as they still are: it wrote none of them.'
          : 'the run. To put their values back:'),
      ...(nothingToPutBack ? [] : [`  ${restoreLine(snapshot.operationId)}`]),
    );
  }
  const set = payload.slices as SliceSetResult | undefined;
  if (set) lines.push(...sliceSetLines(set, nothingToPutBack ? undefined : restoreLine));
  lines.push(...historyResultLines(payload.history as MaskingHistoryRun | undefined));
  const elsewhere = namesElsewhereSaid(payload);
  if (elsewhere) lines.push(elsewhere);
  return lines;
}

/**
 * What a run that left records says of --resume: that it masks them, unless
 * the org would refuse each of them again for the reason it gave, which the
 * message says with what lets it take them. Nothing where a resume masks
 * none: a record masked in part is not masked a second time, and one
 * the org lets no one change is not masked at all, nor is a copy of an event,
 * which Salesforce alone writes; but where the run left field history or posts
 * it was asked to delete, which the resume then deletes. Exported so it can be
 * tested.
 *
 * @param left - The records the run left that its snapshot holds.
 * @param history - Whether it left some of that history.
 */
export function resumeOfferLines(
  left: number,
  objects: readonly ResultObject[],
  history = false,
): string[] {
  const sum = (of: (object: ResultObject) => number): number =>
    objects.reduce((total, object) => total + of(object), 0);
  const toResume =
    left -
    sum(
      ({ keepAValue = 0, copiesLeft = 0, neverChanged = 0, notAllowed }) =>
        keepAValue + copiesLeft + neverChanged + (notAllowed?.records ?? 0),
    );
  const again = 'the same line with --resume, in place of the snapshot it does not take again.';
  if (toResume <= 0) {
    return history
      ? [`A resume deletes what this run left of the history and the feed: ${again}`]
      : [];
  }
  return toResume <= sum(({ failedToStay = 0 }) => failedToStay)
    ? [`Once the org takes what it refused: ${again}`]
    : [`A resume masks only what this run left: ${again}`];
}

/**
 * The line that masks the records a run left because its snapshot holds no
 * copy of them, object by object: them alone, named by their Ids, for a whole
 * run would mask again what this one masked; the same line when they are too
 * many for one. Exported so it can be tested.
 *
 * @param words - The words of the line the run was given, after the command.
 */
export function notInSnapshotLines(
  words: readonly string[],
  objects: readonly ResultObject[],
): string[] {
  return objects.flatMap(({ objectApiName, notInSnapshot = 0, notInSnapshotIds: ids = [] }) => {
    if (notInSnapshot === 0) return [];
    const head = `To mask the ${notInSnapshot} ${objectApiName} record(s) its snapshot does not hold`;
    if (ids.length < notInSnapshot || ids.length > IDS_IN_A_LINE) {
      return [`${head}: the same line again, without --resume, which masks every record again.`];
    }
    const only = `Id IN (${ids.map((id) => `'${id}'`).join(', ')})`;
    const again = realRunWords(words, {
      drop: ['--resume'],
      // The attestation of this run stays where it was written.
      dropValues: ['--object', '--where', '--out'],
      add: ['--object', objectApiName, '--where', only],
    });
    return [`${head}, and them alone:`, `  ${realRunLine({ tool: 'dataops', words: again })}`];
  });
}

/**
 * What a run in slices says of its set once it ends: its id, a line per
 * slice — its snapshot, what it masked, what the org refused, what was
 * deleted since its snapshot —, and the line that puts their values back,
 * the set named. Exported so it can be tested.
 */
export function sliceSetLines(set: SliceSetResult, restoreLine?: (id: string) => string): string[] {
  const slices = set.objects.flatMap((o) => o.slices).sort((a, b) => a.index - b.index);
  const lines = [
    `set ${set.setId} (${set.state}): ${slicesReachedWords(slicesReachedOf(slices))}; up to ` +
      `${set.size} records a slice, ${set.requestsSpent} request(s) sent by this run`,
    ...slices.map(
      (s) =>
        `  slice ${s.index}  ${s.objectApiName.padEnd(20)} ${sliceStateWords(s.state).padEnd(13)} ` +
        `${s.rows} record(s)  masked ${s.masked}` +
        `${s.keepAValue ? `, ${s.keepAValue} of them in part` : ''}  refused ${s.refused}  deleted since ` +
        `${s.deletedSince}${s.putBack ? `  put back since ${s.putBack}` : ''}` +
        `${s.late ? '  created during the run' : ''}` +
        `${s.sizeUsed !== undefined ? `  read ${s.sizeUsed} at a time` : ''}  snapshot ${s.snapshotId}`,
    ),
  ];
  if (set.lateRecords > 0) {
    lines.push(
      `  ${set.lateRecords} record(s) created during the run in a range a slice masked, or past ` +
        'its last: no snapshot holds them, and they keep their values',
    );
  }
  if (restoreLine && slices.some((s) => s.state !== 'pending')) {
    lines.push(
      'To put back the values its slices hold, every slice in one line:',
      `  ${restoreLine(set.setId)}`,
    );
  }
  return lines;
}

/**
 * What a dry run says of a field the template names and the org does not
 * show the user, on an object that holds records: a run is refused for it, and
 * masks nothing. Exported for the environments, which refuse a mask resource
 * in these words.
 */
export function missingFieldLine(objectApiName: string, fieldApiName: string): string {
  return (
    `${objectApiName}.${fieldApiName}: the org has no such field, or field-level security ` +
    'hides it from this user — a run is refused and masks nothing (give the user read and ' +
    'edit access to it, or take it out of the template)'
  );
}

/**
 * What a dry run says of what the user may not edit on an object that holds
 * records: a field it may read, or the object itself when no field is given.
 * A run is refused for it, `CRUD_FLS_DENIED`, and masks nothing. Exported for
 * the environments, which refuse a mask resource in these words.
 */
export function notWritableLine(objectApiName: string, fieldApiName?: string): string {
  return fieldApiName === undefined
    ? `${objectApiName}: this user may not edit its records — a run is refused ` +
        '(CRUD_FLS_DENIED) and masks nothing (give the user edit access to the object)'
    : `${objectApiName}.${fieldApiName}: this user may read it and not edit it — a run is ` +
        'refused (CRUD_FLS_DENIED) and masks nothing (give the user edit access to it, or take ' +
        'it out of the template)';
}

/**
 * What the run a dry run stands for would be refused for, each under the code
 * the run is refused with, or none: a field the org does not show the user on
 * an object that holds records, or such an object with no field left; what
 * the user may not edit there; or an object the org would not count or read,
 * at which the run stops before it writes, as the environments' plan reads
 * it. A step that rehearses before it runs stops here, not at the run. A run
 * in slices plans an object the org would not count on its own figure of it,
 * and goes. Exported so it can be tested.
 *
 * @param coverage - The coverage's answer: the records it counted per object.
 * @param slices - Whether the run is asked in slices.
 */
export function previewRefusals(
  preview: Record<string, unknown>,
  coverage: Record<string, unknown> = {},
  slices = false,
): RunRefusal[] {
  const missing =
    (preview.fieldsNotFound as
      | Array<{ objectApiName: string; fieldApiName: string }>
      | undefined) ?? [];
  const objects =
    (preview.objects as
      | Array<{
          objectApiName: string;
          notCovered?: true;
          error?: string;
          writeDenied?: { deniedFields: string[] };
        }>
      | undefined) ?? [];
  const counted = (coverage.objects as CoveredObject[] | undefined) ?? [];
  return [
    ...counted
      .filter((o) => o.count === null && !(slices && o.slicePlan !== undefined))
      .map((o) => ({
        code: COUNT_FAILED,
        message: `${o.objectApiName}: the org did not count the records a run would mask`,
      })),
    ...missing.map((m) => ({
      code: PIPELINE_MASKING_REFUSAL.fieldsUnseen,
      message: missingFieldLine(m.objectApiName, m.fieldApiName),
    })),
    ...objects.flatMap((o) => {
      if (o.error !== undefined) {
        // Counted and not read: no snapshot of it can be taken.
        return [{ code: SNAPSHOT_NOT_TAKEN, message: `${o.objectApiName}: not read: ${o.error}` }];
      }
      const denied = o.writeDenied?.deniedFields;
      return [
        ...(o.notCovered === true
          ? [
              {
                code: PIPELINE_MASKING_REFUSAL.masksNothing,
                message: `${o.objectApiName}: no field of it can be masked: a run is refused and masks nothing`,
              },
            ]
          : []),
        ...(denied === undefined
          ? []
          : (denied.length === 0 ? [undefined] : denied).map((field) => ({
              code: CRUD_FLS_DENIED,
              message: notWritableLine(o.objectApiName, field),
            }))),
      ];
    }),
  ];
}

/** What a masking's dry run says of what its preview found that a run would refuse. */
const PREVIEW_REFUSED =
  'what the preview above names: a field the org does not hold, an object no rule covers, ' +
  'one the user cannot write, or one the org would not count';

/**
 * What a masking's dry run ends on (`dryRunVerdict.ts`): per object the
 * records a real run would mask, and its line, the dry run's without
 * `--dry-run`. Exported so it can be tested.
 */
export function maskingDryRunVerdict(
  argv: readonly string[],
  org: string,
  masked: ReadonlyArray<{ objectApiName: string; records: number }>,
  refused: Pick<DryRunVerdict, 'refusals' | 'alsoRefused'>,
): DryRunVerdict {
  return {
    target: org,
    writes: {
      verb: 'mask',
      objects: masked.map(({ objectApiName, records }) => ({ objectApiName, count: records })),
    },
    ...refused,
    realRun: { tool: 'dataops', words: realRunWords(argv.slice(2)) },
  };
}

/** One object of a coverage's answer, as a dry run and a run read it. */
interface CoveredObject {
  objectApiName: string;
  count: number | null;
  /** Of a task or an event, those of `count` the org archived; null when it would not say. */
  archived?: number | null;
  /** Those the line asks for that no one may change, not among `count`. */
  neverChanged?: number;
  /** Of an event, those of `count` that are copies in invitees' calendars; null when it would not say. */
  copies?: number | null;
  /** Set when a filter may leave out the event of one, which then keeps what it holds. */
  copiesUnderFilter?: true;
  /** How a run in slices cuts it: planned when asked, or when it holds more than a snapshot does. */
  slicePlan?: SlicePlanObject;
  /** The fields whose rule the org does not take on every record, a fixed value in a unique one among them. */
  otherValues?: MaskedValueAhead[];
}

/**
 * What a dry run says a run would be refused for that only a run in slices
 * avoids, or that a run in slices meets, each under its code, or none: an object of
 * more records than a snapshot holds of one (`--max-records`), without
 * `--slices`; more slices than a set holds; a disk short of what the slices'
 * snapshots take; a set of the template left open. The run is refused for
 * each before the guard is asked, in the handler's words; a dry run, which
 * asks the handler for no run, says it here. Exported so it can be tested.
 *
 * @param coverage - The coverage's answer: the records counted, the plan in
 *   slices, the set left open.
 * @param slices - Whether the line asks for slices.
 */
export function sliceRefusals(coverage: Record<string, unknown>, slices: boolean): RunRefusal[] {
  const refusals: RunRefusal[] = [];
  const counted = (coverage.objects as CoveredObject[] | undefined) ?? [];
  for (const { objectApiName, count, slicePlan } of counted) {
    if (slicePlan === undefined) continue;
    if (!slices && count !== null && count > slicePlan.size) {
      refusals.push({
        code: SNAPSHOT_NOT_TAKEN,
        message:
          `${objectApiName} holds ${count} record(s), more than the ${slicePlan.size} a snapshot ` +
          `holds of one object: --slices masks it in ${slicePlan.slices} slices, each backed up ` +
          'just before it is masked (the same line with --slices shows their plan), or narrow ' +
          'the run with --where',
      });
    }
    if (slices && slicePlan.slices > MAX_SLICES_PER_SET) {
      refusals.push({
        code: SLICE_REFUSAL.tooMany,
        message:
          `${objectApiName} would take ${slicePlan.slices} slices of ${slicePlan.size} records, ` +
          `more than the ${MAX_SLICES_PER_SET} a set holds: give --max-records up to ` +
          `${BACKUP_CAP_MAX}, or narrow the run with --where`,
      });
    }
  }
  const plan = coverage.plan as SlicePlan | undefined;
  if (slices && plan?.diskFree !== undefined && diskNeeded(plan.diskBytes) > plan.diskFree) {
    refusals.push({
      code: SLICE_REFUSAL.diskShort,
      message:
        `the slices' snapshots take about ${bytesWords(diskNeeded(plan.diskBytes))}, and the store ` +
        `has ${bytesWords(plan.diskFree)} free: give --store a folder on another disk, delete the ` +
        'backups no longer needed, or keep backups fewer days (--max-age-days)',
    });
  }
  const open = coverage.sliceSet as SliceSetOpen | undefined;
  if (open?.state === 'open') {
    refusals.push({
      code: SLICE_REFUSAL.runOpen,
      message:
        `set ${open.setId} of this template is still open on the org ` +
        `(${slicesReachedWords(open)}, last moved ${open.savedAt}), and a new run would mask its ` +
        (typeof coverage.resumeRefused === 'string'
          ? `rows again. No resume carries it on: ${coverage.resumeRefused}`
          : 'rows again: the same line with --resume masks the rest, and --abandon gives it up'),
    });
  }
  return refusals;
}

/** How a plan's requests sit against what the org has left today, in words. */
function budgetWords(plan: SlicePlan, slices: number): string {
  const budget = plan.apiBudget;
  if (budget.verdict === 'unread') {
    return (
      `the org's requests left today were not read (${budget.unread ?? 'no answer'}): the run ` +
      "stops between two slices if the org's day runs short, and --resume masks the rest"
    );
  }
  const left = `of ${budget.remaining ?? '?'} the org has left today`;
  if (budget.verdict === 'fits') return `${left}: fits`;
  if (budget.verdict === 'near') {
    return (
      `${left}: near it — the run stops between two slices before the org's integrations ` +
      'run short, and --resume masks the rest'
    );
  }
  // About as many slices as the day's requests take, the rest left to --resume.
  const perSlice = plan.requests / Math.max(1, slices);
  const today = Math.max(0, Math.floor((budget.remaining ?? 0) / Math.max(1, perSlice)));
  return (
    `${left}: more than that — about ${Math.min(today, slices)} of the ${slices} slices go ` +
    'today, the run stops between two of them, and --resume masks the rest'
  );
}

/**
 * The plan of a run in slices, as a dry run says it under its objects: the
 * requests it sends against what the org has left today, the Bulk API
 * batches — none —, the disk its snapshots take where they go, and how long
 * it takes. Exported so it can be tested.
 *
 * @param plan - The coverage's plan.
 * @param slices - The slices of every object.
 * @param store - Where the snapshots go.
 */
export function slicePlanLines(plan: SlicePlan, slices: number, store: string): string[] {
  const { snapshots, updates, reads } = plan.parts;
  return [
    '  a run in slices:',
    `    requests: about ${plan.requests} (snapshots ${snapshots}, updates ${updates}, reads ` +
      `${reads}) ${budgetWords(plan, slices)}`,
    ...(plan.firstSlice !== undefined
      ? [
          `    --max-requests: at least ${plan.firstSlice}, for what the run reads before it writes ` +
            'and its first slice',
        ]
      : []),
    ...(plan.verify !== undefined
      ? [
          `    --verify: about ${plan.verify} more, which --max-requests holds too: ` +
            `${plan.requests + plan.verify} for the run and its verification` +
            (plan.verify > VERIFY_MAX_REQUESTS
              ? `; without --max-requests, it stops at ${VERIFY_MAX_REQUESTS}`
              : ''),
        ]
      : []),
    '    Bulk API batches: none (the run writes over REST, 200 records a call)',
    `    disk: about ${bytesWords(plan.diskBytes)} in ${store}` +
      (plan.diskFree !== undefined ? ` (${bytesWords(plan.diskFree)} free)` : ''),
    `    time: about ${formatDurationSec(plan.seconds)}`,
  ];
}

/** The fields the rules overwrite, each with its method, a line per object: what the question asks to accept. */
function rulesByObject(plan: AutomaticMaskingPlan): string[] {
  const fields = new Map<string, string[]>();
  for (const { fieldPattern, ruleType } of plan.rules) {
    const [objectApiName, ...field] = fieldPattern.split('.');
    const said = `${field.join('.')} (${ruleType})`;
    fields.set(objectApiName, [...(fields.get(objectApiName) ?? []), said]);
  }
  return [...fields].map(([objectApiName, said]) => `    ${objectApiName}: ${said.join(', ')}`);
}

/**
 * What a run of the automatic template masks with, as it drew it from the
 * org: the objects (the default ones, said so), each rule, the fields
 * the org classifies that the user cannot see, the personal fields no run
 * may write, the objects not read, the classification refused and the other
 * objects of the org that hold personal fields. No value.
 *
 * @param plan - The coverage's plan; none for a template of its own rules.
 * @param tied - The records tied to those it masks, where they were said before it.
 * @param alias - The alias of the org, which the lines it gives name.
 */
export function automaticPlanLines(
  plan: AutomaticMaskingPlan | undefined,
  tied?: readonly MaskingTiedObject[],
  alias?: string,
): string[] {
  if (plan === undefined) return [];
  const lines = [
    `  anonymize everything: ${plan.rules.length} rule(s) drawn from the org` +
      (plan.frozen ? ', those of the run that stopped, kept with where it stopped' : '') +
      ` on ${plan.objects.join(', ') || 'no object'}` +
      (plan.defaultObjects
        ? ' (the objects the other templates mask, the tasks and the events, and those the ' +
          'org classifies a field of: name another with --object)'
        : ''),
    ...rulesByObject(plan),
    '    fields field-level security hides from this user are not read, so not masked',
  ];
  if ((plan.classifiedObjects ?? []).length > 0) {
    lines.push(
      `    classified by the org, masked beside the others: ${(plan.classifiedObjects ?? []).join(', ')}`,
    );
  }
  // An object the org classifies that no rule masks is said so, with why.
  const unmasked = plan.classifiedObjectsUnmasked ?? [];
  for (const [reason, why] of [
    [
      'hidden',
      'its classified fields are hidden from you; give the connected user Read and Edit access ' +
        'to them (field-level security, in a permission set)',
    ],
    ['unwritable', 'no run may write its personal fields'],
    ['unread', 'the org would not read it'],
  ] as const) {
    const objects = unmasked.filter((o) => o.reason === reason).map((o) => o.objectApiName);
    if (objects.length > 0) {
      lines.push(`    classified by the org, nothing it can mask: ${objects.join(', ')}: ${why}`);
    }
  }
  if (plan.classifiedObjectsUnread !== undefined) {
    lines.push(
      `    the objects the org classifies a field of could not be searched ` +
        `(${plan.classifiedObjectsUnread}): these rules are of the objects the other templates ` +
        'mask, the tasks and the events alone',
    );
  }
  const byObject = (fields: ReadonlyArray<{ objectApiName: string; fieldApiName: string }>) =>
    fields.map((f) => `${f.objectApiName}.${f.fieldApiName}`).join(', ');
  if (plan.hidden.length > 0) {
    lines.push(
      `    classified by the org, hidden from this user, not masked: ${byObject(plan.hidden)}`,
    );
  }
  if (plan.hiddenNames && plan.hiddenNames.length > 0) {
    lines.push(
      `    names of people hidden from this user: ${byObject(plan.hiddenNames)}: not masked, and ` +
        'a text may still say them. Give the user Read and Edit access to them (field-level ' +
        'security, in a permission set) to have them masked, and looked for in the texts',
    );
  }
  for (const line of choicesLeftLine(
    (plan.optOuts ?? []).map((f) => `${f.objectApiName}.${f.fieldApiName}`),
  )) {
    lines.push(`    ${line}`);
  }
  for (const line of peopleByTheirFieldsLine(plan.personObjects ?? [])) lines.push(`    ${line}`);
  if (plan.keysLeft && plan.keysLeft.length > 0) {
    lines.push(
      `    left as they are, whatever they hold: ${byObject(plan.keysLeft)}: a write finds records ` +
        'by an External ID or a unique field. A verification looks there too, and says what it ' +
        'finds left. To have one emptied, or made up where the org requires a value, classify it ' +
        'as personal in Setup (Compliance Categorization) and run again: a later upsert on it no ' +
        'longer finds the record',
    );
  }
  if (plan.encryptedLeft && plan.encryptedLeft.length > 0) {
    lines.push(
      `    encrypted, shown masked to this user, left as they are: ${byObject(plan.encryptedLeft)}: ` +
        'give the user View Encrypted Data to have them read',
    );
  }
  if (plan.unwritable.length > 0) {
    lines.push(`    personal, but no run may write them: ${byObject(plan.unwritable)}`);
  }
  for (const o of plan.unread) lines.push(`    ${o.objectApiName} not read: ${o.message}`);
  for (const o of plan.classificationRefused) {
    lines.push(
      `    ${o.objectApiName}: how the org classifies its fields was not read (${o.message}); ` +
        'the detector alone named them',
    );
  }
  for (const line of otherObjectsWords(plan, { onPage: false, alias, tied }))
    lines.push(`    ${line}`);
  return lines;
}

/**
 * The lines a dry run comes to: per object, the records a run would mask
 * under its filter, each field with its method, the fields the org lacks, and
 * the first records masked as a run masks them — their new values only. An
 * object of which a run could mask no field is said, as it refuses that run,
 * and so is what the user may not edit. A stopped run that a resume would
 * carry on is said. In slices, each object's slices, and the plan of the
 * run. Exported so it can be tested.
 *
 * @param inSlices - Of a run asked in slices: where its snapshots go.
 * @param alias - The alias of the org, which the lines it gives name.
 */
export function dryRunLines(
  template: Listed,
  coverage: Record<string, unknown>,
  preview: Record<string, unknown>,
  inSlices?: { store: string },
  alias?: string,
): string[] {
  const lines = ['dry run — nothing is written'];
  const counted = (coverage.objects as CoveredObject[] | undefined) ?? [];
  const previewed =
    (preview.objects as Array<{
      objectApiName: string;
      fields: string[];
      notCovered?: true;
      writeDenied?: { deniedFields: string[] };
      methods?: Record<string, string>;
      rows: Array<{ id: string; after: Record<string, unknown> }>;
      error?: string;
    }>) ?? [];
  const missing =
    (preview.fieldsNotFound as Array<{ objectApiName: string; fieldApiName: string }>) ?? [];
  for (const o of counted) {
    const rows = o.count === null ? 'an unknown number of' : String(o.count);
    const apart = apartWords(o);
    lines.push(`  ${o.objectApiName}: ${rows} record(s) to mask${apart ? `, ${apart}` : ''}`);
    if (o.neverChanged) lines.push(`    ${neverChangedLine(o.neverChanged)}`);
    const sliced = inSlices !== undefined ? o.slicePlan : undefined;
    if (o.count === null) {
      lines.push(
        sliced !== undefined
          ? '    not counted by the org: its own figure of the records plans the slices, ' +
              'approximate; the run reads the object a slice at a time by Id, whatever it holds'
          : '    not counted by the org: a run stops at its count and masks nothing',
      );
    }
    if (sliced !== undefined) {
      lines.push(
        `    slices: ${sliced.approximate ? 'about ' : ''}${sliced.slices} of up to ` +
          `${sliced.size} records, each backed up just before it is masked`,
      );
    }
    const shownObject = previewed.find((p) => p.objectApiName === o.objectApiName);
    if (shownObject?.error) {
      lines.push(`    not read: ${shownObject.error}`);
      continue;
    }
    // The method the handler says each field is masked by — a person
    // account's fields the template does not name included — or else the
    // template's.
    const methods = new Map([
      ...rulesOf(template, o.objectApiName).map(
        (r) => [r.fieldPattern.split('.').pop()?.toLowerCase() ?? '', r.ruleType] as const,
      ),
      ...Object.entries(shownObject?.methods ?? {}).map(
        ([field, method]) => [field.toLowerCase(), method] as const,
      ),
    ]);
    const fields = shownObject?.fields ?? [];
    lines.push(
      `    fields: ${
        fields.map((f) => `${f} (${methods.get(f.toLowerCase()) ?? '?'})`).join(', ') || '(none)'
      }`,
    );
    for (const m of missing.filter((m) => m.objectApiName === o.objectApiName)) {
      lines.push(`    ${missingFieldLine(m.objectApiName, m.fieldApiName)}`);
    }
    for (const line of valuesAheadLines(o.objectApiName, o.otherValues)) lines.push(`    ${line}`);
    if (shownObject?.notCovered) {
      lines.push('    no field of it can be masked: a run is refused and masks nothing');
    }
    const denied = shownObject?.writeDenied?.deniedFields;
    if (denied?.length === 0) lines.push(`    ${notWritableLine(o.objectApiName)}`);
    for (const field of denied ?? []) {
      lines.push(`    ${notWritableLine(o.objectApiName, field)}`);
    }
    const sample = shownObject?.rows ?? [];
    if (sample.length > 0) {
      // The handler masks with a key its window draws, and each command is a
      // window of its own: run for real after this dry run, the first contact
      // was given another made-up name than the one shown here. A mask, a
      // constant or a truncation is what the run writes.
      lines.push(
        '    the first records, masked as a run masks them (a run draws its own key, so its ' +
          'made-up names and digests differ from these):',
      );
      for (const row of sample) {
        lines.push(
          `      ${row.id}: ${fields.map((f) => `${f} ${shown(row.after[f])}`).join(', ')}`,
        );
      }
    }
  }
  const total = counted.reduce((sum, o) => sum + (o.count ?? 0), 0);
  const plan = coverage.plan as SlicePlan | undefined;
  if (inSlices !== undefined && plan !== undefined) {
    const slices = counted.reduce((sum, o) => sum + (o.slicePlan?.slices ?? 0), 0);
    lines.push(...slicePlanLines(plan, slices, inSlices.store));
    lines.push(
      '  a run backs each slice up just before it masks it, and masks it from that backup: a ' +
        'slice that cannot be backed up whole stops the run there, and the slices before it ' +
        'stay masked with their backups',
    );
  } else if (total > 0) {
    lines.push(
      `  a run takes a snapshot of these ${total} record(s) first, and writes nothing without it`,
    );
  }
  if (total > 0) {
    // With nothing to mask, the refusal a run ends on says what can be done.
    const never = counted.map((o) => ({ ...o, records: o.neverChanged ?? 0 }));
    for (const way of neverChangedWays(never, { onPage: false, alias })) lines.push(`  ${way}`);
    lines.push(...tiedLines(coverage.tied as MaskingTiedObject[] | undefined, alias));
  }
  const checkpoint = coverage.checkpoint as ResumeOffered | undefined;
  if (checkpoint) {
    lines.push(
      `  a run of this template, object and filter ${resumedEndedWhen(checkpoint)}: ` +
        '--resume masks only what it left',
    );
  }
  return lines;
}

/**
 * What a restore Ctrl-C stopped says last: the line that puts back the rest.
 * Exported so it can be tested.
 */
export function restoreInterruptedLine(again: string): string {
  return (
    'interrupted: the restore stopped before it was through; what it restored is in the audit ' +
    `trail, and the same line puts back the rest: ${again}`
  );
}

/**
 * What a masking run Ctrl-C stopped says last; of a run in slices, the set
 * whose slices' snapshots put the values back. Exported so it can be tested.
 */
export function maskingInterruptedLine(setId?: string): string {
  return setId !== undefined
    ? 'interrupted: the masking stopped before it was through; what it masked is in the audit ' +
        `trail, each slice it masked has its snapshot (--restore ${setId} puts their values ` +
        'back), and the same line with --resume masks the rest, from where its slice stopped'
    : 'interrupted: the masking stopped before it was through; what it masked is in the audit ' +
        'trail, the snapshot puts their values back (--restore), and the same line with --resume ' +
        'masks only what it left';
}

/**
 * What a masking run says last when a stop came as it was through, and kept
 * its `--verify` from it. Exported so it can be tested.
 *
 * @param line - The line that makes the verification.
 */
export function verificationNotMadeLine(line: string): string {
  return (
    'interrupted: the masking went through, and the verification --verify asks for was not ' +
    `made: ${line}`
  );
}

/** The checkpoint a coverage offers to resume, and what the resume does by object. */
type ResumeOffered = NonNullable<CoveredLastRun['checkpoint']>;

/**
 * What a resume's dry run says of the rows of the call the run stopped
 * during: how many of them the org holds as the call sent them, read back by
 * Id as the resume reads them — the number its result says once it ran.
 *
 * @param held - How many hold what the call sent; null when the org would
 *   not read them, absent when no one read them.
 */
function readBackSaid(toReadBack: number, held: number | null | undefined): string {
  const head =
    `reads back by Id the ${toReadBack} record(s) of the call it stopped during, whose ` +
    'answer never came';
  if (held === undefined || held === null) {
    return (
      `${head}${held === null ? ' (the org did not read them for this dry run)' : ''}: those ` +
      'holding what the call sent are not written again, the others are masked'
    );
  }
  if (held === 0) return `${head}: none of them holds what the call sent, and they are masked`;
  return (
    `${head}: ${held} of them hold what the call sent, and are not written again` +
    (held < toReadBack ? `; the other ${toReadBack - held} are masked` : '')
  );
}

/** Said of a resume, before it writes, when its run did not keep whole where it stopped. */
const MADE_AGAIN =
  'what the run kept does not say whole where it stopped: made again from what this machine ' +
  'still holds of it, and records it may have masked past there are masked again';

/**
 * What `--resume --dry-run` says a resume would do, object by object: the
 * records of the call the run stopped during, read back by Id first; those
 * the org refused, tried again; those past where it stopped, masked.
 * Exported so it can be tested.
 */
export function resumeDryRunLines(offered: ResumeOffered): string[] {
  const lines = [`a resume carries on run ${offered.id}, which ${resumedEndedWhen(offered)}:`];
  if (offered.rebuilt) lines.push(`  ${MADE_AGAIN}`);
  for (const o of offered.objects ?? []) {
    const does: string[] = [];
    if (o.toReadBack > 0) does.push(readBackSaid(o.toReadBack, o.alreadyMasked));
    if (o.toRetry > 0) {
      does.push(
        `tries again the ${o.toRetry} record(s) the org refused` +
          (o.refusedToStay
            ? `, ${o.refusedToStay} of them for a reason it would refuse them for again: change ` +
              'in the org what refuses them first'
            : ''),
      );
    }
    if (o.putBack) does.push(`masks again the ${o.putBack} record(s) put back since`);
    if (!o.done) {
      does.push(
        o.toRead === undefined
          ? 'masks the rest of its slices'
          : o.toRead === null
            ? 'masks the records past where it stopped, which the org did not count'
            : `masks the ${o.toRead} record(s) past where it stopped`,
      );
    }
    if (o.keepAValue) {
      does.push(
        `leaves the ${o.keepAValue} record(s) it masked in part as they are, and ends ` +
          'saying which',
      );
    }
    if (o.historyOf) {
      does.push(
        `deletes what field history and the feed still hold of ${o.historyOf} record(s) it masked`,
      );
    }
    if (o.copiesLeft) {
      does.push(
        `leaves the ${o.copiesLeft} copies of events in invitees' calendars it could not tell ` +
          'masked, which Salesforce writes, and ends saying which',
      );
    }
    lines.push(
      `  ${o.objectApiName}: ${does.length > 0 ? does.join('; ') : 'read to its end, nothing left'}`,
    );
  }
  const masksMore = (offered.objects ?? []).some((o) => o.toReadBack + o.toRetry > 0 || !o.done);
  if (masksMore) {
    lines.push(
      '  of a record someone changed since the snapshot read it, the values it holds are kept with ' +
        'the snapshot before they are masked, and --restore puts those back',
    );
  }
  lines.push('a dry run writes nothing');
  return lines;
}

/**
 * The records of each object a resume writes at most, as the read of what
 * the org runs takes them: those it reads back, tries again and masks. An
 * object the org did not count past where it stopped, or of a run in slices,
 * is taken as the coverage counted it.
 */
function resumeWrites(
  offered: ResumeOffered,
  counted: ReadonlyArray<{ objectApiName: string; records: number }>,
): Array<{ objectApiName: string; records: number }> {
  return (offered.objects ?? []).map((o) => ({
    objectApiName: o.objectApiName,
    records:
      typeof o.toRead === 'number' || o.done
        ? o.toReadBack + o.toRetry + (o.putBack ?? 0) + (o.toRead ?? 0)
        : (counted.find((c) => c.objectApiName === o.objectApiName)?.records ?? 0),
  }));
}

/** The modes that write: a run, a resume and their dry run, and a restore. */
const WRITING_MODES: readonly Mode[] = ['run', 'resume', 'dry-run', 'restore'];

/**
 * Of a masking or a restore, the refusal a production org meets, the org
 * typed from what its connection answered, as every command that writes
 * types its target (`targetKind.ts`). The handler's guard asked a question
 * nobody answers on a command line, and its no read as a cancel by the user,
 * under no code a pipeline could read. A restore takes no dry run: what
 * reads the org against a snapshot is `verify`.
 */
function productionMasking(
  alias: string,
  identity: { orgId: string; isSandbox: boolean; orgType?: string },
  restore = false,
): RunRefusal | undefined {
  const typed: TypedTarget = identity.isSandbox
    ? { id: identity.orgId, sandbox: true }
    : {
        id: identity.orgId,
        sandbox: false,
        ...(identity.orgType ? { edition: identity.orgType } : {}),
      };
  const message = productionTargetRefusal(alias, typed, {
    tool: 'sandforge dataops',
    action: 'write',
    readOnly: restore ? `${commandOf('dataops')} verify` : '--dry-run',
  });
  return message === undefined ? undefined : { code: 'PRODUCTION_TARGET', message };
}

/**
 * What a run's `--json` says of the refusals it ended on: the first under
 * `refused`, the others beside it.
 *
 * @param stopped - Whether it stopped on what it could not read, no refusal saying so.
 */
function refusedJson(refusals: readonly RunRefusal[], stopped = false): Record<string, unknown> {
  const [first, ...also] = lostSessionFirst(refusals, stopped).map((each) => withComeBack(each));
  return first ? { refused: first, ...(also.length > 0 ? { alsoRefused: also } : {}) } : {};
}

/** The posted messages, with a preview's original values left out (see --json). */
function withoutOriginals(posted: readonly Posted[]): Posted[] {
  return posted.map((message) => {
    if (message.type !== 'dataops:anonymize:preview:response') return message;
    const objects = (message.payload?.objects as Array<Record<string, unknown>>) ?? [];
    return {
      ...message,
      payload: {
        ...message.payload,
        objects: objects.map((o) => ({
          ...o,
          rows: ((o.rows as Array<Record<string, unknown>>) ?? []).map(({ id, after }) => ({
            id,
            after,
          })),
        })),
      },
    };
  });
}

/** Run one DataOps masking operation; exported so its parsing can be tested. */
export async function main(argv: string[] = process.argv): Promise<void> {
  await countedCommandReadingOnce(() => heardUntilOver((hold) => dataopsMain(argv, hold)));
}

/** One line of the command, `hold` given what lets its stop signals go once it is over. */
async function dataopsMain(argv: string[], hold: (release: () => void) => void): Promise<void> {
  // Its own line, read by its own flags; --help prints the one help of both.
  if (argv[2] === 'verify' && !argv.includes('--help') && !argv.includes('-h')) {
    await verifyMain(argv);
    return;
  }
  // The templates a run names, and one written to a file: no org, no store made.
  const words = argv.slice(2);
  // What this machine keeps of an org, from its folders alone: no org, no store made.
  if (words[0] === 'copies' && !words.includes('--help') && !words.includes('-h')) {
    process.exitCode = await runCopies(parseCopiesArgs(words, refuseLine), {
      stdout: (text) => process.stdout.write(text),
      stderr: (text) => process.stderr.write(text),
    });
    return;
  }
  if (words[0] === 'templates' && !words.includes('--help') && !words.includes('-h')) {
    process.exitCode = runTemplates(parseTemplatesArgs(words, refuseLine), {
      stdout: (text) => process.stdout.write(text),
      stderr: (text) => process.stderr.write(text),
    });
    return;
  }
  const args = parseArgs(argv);
  // On stderr with --json, where stdout carries the JSON alone: dropped there,
  // the guard's refusal said nothing at all.
  const log = (line: string): void => {
    process[args.json ? 'stderr' : 'stdout'].write(`${saidLine(line)}\n`);
  };
  /** End the run as failed, saying why. */
  const fail = (message: string): void => {
    process.stderr.write(`${saidLine(message)}\n`);
    process.exitCode = 1;
  };

  const refused = openBackupStore(args.storeDir);
  if (refused !== undefined) {
    fail(refused);
    return;
  }
  /** What the line sends the org, from here on: what --max-requests holds, a dry run's aside. */
  const requests = commandRequests();
  /** The bound a run or a resume is held to; a dry run says what one takes. */
  const most = ['run', 'resume'].includes(args.mode) ? args.maxRequests : undefined;
  requests.holdTo(most);
  const boundReads = { most, tally: requests, size: backupCapOf(args.maxRecords), objects: [] };
  const resumes = args.mode === 'resume' || args.resume === true;
  // Too low for any run: refused before the org is asked anything.
  const hopeless =
    most !== undefined && most < LEAST_REQUESTS
      ? boundRefusal({
          ...boundReads,
          pageSize: getQueryLimits('production').defaultQueryLimit,
          resumes,
        })
      : undefined;
  if (hopeless) {
    if (args.json) {
      const said = { tool: 'sandforge-dataops', command: args.mode, org: args.org, posted: [] };
      process.stdout.write(`${JSON.stringify({ ...said, ...refusedJson([hopeless]) }, null, 2)}\n`);
    }
    fail(refusedLine(hopeless));
    return;
  }
  const session = await loadOrg(args.org);
  // Typed as the extension types an org it connects (`orgTypeOf`): its
  // `Organization` record, `IsSandbox` and its edition.
  const identity = await readOrgRecord(args.org, () =>
    new AuthProvider().validateConnection(session.accessToken, session.instanceUrl),
  );
  const org = {
    alias: args.org,
    // The Organization Id the connection answered with: what a masking run
    // keeps beside the org's checkpoints, for a rewind to one taken before.
    orgId: identity.orgId,
    orgType: orgTypeOf({ isSandbox: identity.isSandbox, edition: identity.orgType }),
    metadata: { apiVersion: '66.0', edition: identity.orgType },
  };
  log(
    `sandforge dataops  ${args.org} (${identity.isSandbox ? 'sandbox' : identity.orgType || 'production'})` +
      `  store: ${args.runStore ?? args.storeDir}`,
  );
  const pageSize = getQueryLimits(resolveOrgTier(identity.isSandbox)).defaultQueryLimit;
  /** Of a masking or a restore on a production org, the refusal it meets there, before the handler acts. */
  const production = WRITING_MODES.includes(args.mode)
    ? productionMasking(args.org, identity, args.mode === 'restore')
    : undefined;
  const dryRun = args.mode === 'dry-run';
  const kept = maskingStore(args.storeDir, dryRun);
  const configStore = kept.config;
  /** The org of the line, for what the store keeps of it under another alias (`orgNamesKept.ts`). */
  const ofOrg = { alias: args.org, organizationId: identity.orgId };

  // What the panel would have received, kept rather than posted; the progress
  // of a run is printed as it goes, every tenth of the way.
  const posted: Posted[] = [];
  const lastPercent = new Map<string, number>();
  // Where the masking run and its snapshot are listed while they go, as in
  // the extension: what Ctrl-C stops them through.
  const registry = new BackgroundOperationRegistry();
  const handlerDeps = {
    log: (message: string) => {
      if (/^\[(WARN|INFO)\]/.test(message)) log(`  ${message}`);
    },
    broker: {
      postToWebview: (message: Posted) => {
        posted.push(message);
        if (message.type !== 'operation:progress') return;
        // The snapshot and the run are two operations, each with its own progress.
        const operation = String(message.payload?.operationId ?? '');
        const percent = Number(message.payload?.percentage ?? 0);
        if (percent - (lastPercent.get(operation) ?? -10) >= 10 || percent === 100) {
          lastPercent.set(operation, percent);
          log(`  ${percent}%  ${String(message.payload?.currentStep ?? '')}`);
        }
      },
    },
    orgManager: { getOrg: () => org },
    orgRegistry: {
      getCredentials: async () => ({
        accessToken: session.accessToken,
        instanceUrl: session.instanceUrl,
      }),
    },
    configStore,
    // The settings a snapshot and the retention read, as the line sets
    // them; every other one takes the extension's default.
    services: { getSandforgeSetting: settingsOf(args) },
    infraServices: {
      backgroundRegistry: registry,
      // The guard asks before a write to a production org, and the question is
      // answered here: no. `--yes` answers the question this command asks, not
      // the one the guard would put to a person in front of the extension.
      productionGuard: new ProductionGuard({
        requestConfirmation: (impactSummary: string, tier: string): Promise<boolean> => {
          log(
            `refused: ${args.org} is taken for a ${tier} org, and this command writes to none ` +
              `(${impactSummary})`,
          );
          return Promise.resolve(false);
        },
      }),
      // As sandforge-backup asks it: a snapshot of the org an alias reached
      // before a refresh goes into the org it reaches now only on a yes typed here.
      confirmRestoreIntoReplacedOrg: ({
        alias,
        backedUpFrom,
        now,
      }: ReplacedOrgRestoreQuestion): Promise<boolean> =>
        args.yes
          ? Promise.resolve(false)
          : confirm(
              `${alias} answered as org ${backedUpFrom} when this snapshot was taken and ` +
                `answers as org ${now} now. Write its saved values into the org it is now?`,
            ),
    },
    // Built rather than stubbed: the handler stamps every message it posts
    // with one, and a message with no id settles nothing on the other side.
    nextId: () => `cli-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  } as never;
  const handler = new DataOpsHandler(handlerDeps);
  const { runStore, environment } = args;
  if (runStore !== undefined) handler.setFreeBytes(() => bytesFreeUnder(runStore));
  // What the template leaves, read by a dry run: the panel's own handler of it.
  const templateHandler = new DataOpsTemplateHandler(handlerDeps);
  // Every snapshot the retention removes, or would after a dry run, is said on
  // stderr, the one a Sync run kept named, with those it leaves for a masking
  // that did not end, and the retention runs to its end
  // before anything else.
  handler.setExpiryListener(sayExpired(args.storeDir, dryRun));
  // The key of a run in slices, kept in the store until its set ends, and
  // gone with a set the retention removes as the store is opened: without
  // it, a resume by another command was refused, its key lost with the
  // process that drew it.
  handler.setRunKeyStore(kept.keys);
  handler.setBackupRecordStore(kept.records);
  await handler.swept();
  // The Sync runs kept beside the store, or by the command line: a restore of a
  // run's snapshot reads when the run last wrote, and leaves what changed since as it is.
  handler.setSyncRuns(syncRunsOfStore(args.storeDir));
  // Relayed by an environment, whose mask resources never mute, a refusal
  // names no --mute-automation.
  handler.setMuteOffered(relayTakes('--mute-automation'));
  // Its refusals name this line's flags, not the editor's settings.
  handler.setOnCommandLine(true);
  // A restore tells the maskings left stopped of the values it gives back, those of the other folders too.
  const maskingStores = new MaskingStores(args, args.storeDir);
  handler.maskingsBeside = () => maskingStores.beside(ofOrg, (line) => log(`  ${line}`));

  /**
   * Send a request as the panel does, and take what answers it as the
   * panel's hook does: its response type, or the error channel, carrying the
   * request's id.
   */
  const send = async (type: string, payload: Record<string, unknown>): Promise<Posted> => {
    // No colon in it: a masking's snapshot is named after its run's id, and a
    // store reads `backup:<id>:<object>` as an object's records — with one,
    // the snapshot was never listed, nor removed by the retention.
    const id = `cli-${type.replaceAll(':', '-')}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const request = { id, type, timestamp: Date.now(), payload } as never;
    if (!(await templateHandler.handle(request))) await handler.handle(request);
    const answer = posted.find(
      (m) =>
        m.correlationId === id && (m.type === `${type}:response` || m.type === 'dataops:error'),
    );
    return answer ?? { type: 'dataops:error', payload: { message: `${type} was not answered.` } };
  };
  const failed = (answer: Posted): boolean => answer.type === 'dataops:error';
  const reason = (answer: Posted): string => String(answer.payload?.message ?? answer.type);
  /** End on why the handler refused, under its code when it names a reason, or on what failed. */
  const failOn = (answer: Posted): void => {
    const refusals = lostSessionFirst(refusalsAnswered(answer));
    if (refusals.length === 0) fail(reason(answer));
    for (const refusal of refusals) fail(refusedLine(refusal));
  };
  const restoreLine = (snapshotId: string): string =>
    `${commandOf('dataops')} anonymize --org ${args.org} ` +
    `--restore ${snapshotId} --store ${typedWord(args.storeDir)}`;
  /** What the org runs as the act writes the records of `objects`, asked as the panel asks it. */
  const readAutomation = (
    act: 'masking' | 'restore',
    objects: readonly DataOpsAutomationObject[],
  ): Promise<Posted> =>
    send('dataops:automation', { orgId: args.org, act, objects, ...args.accord });
  /**
   * What the org runs as the act writes the records of `objects`, read before
   * the question, said line by line, with the refusals a run would stop on.
   * A sandbox marked Staging that nobody answered for is one of them, or
   * `staged`, said in the question of a line that asks one.
   */
  const automationOf = async (
    act: 'masking' | 'restore',
    objects: readonly DataOpsAutomationObject[],
    asked: Posted | Promise<Posted> = readAutomation(act, objects),
  ): Promise<(DataOpsAutomationAnswer & { staged?: RunRefusal }) | undefined> => {
    const answer = await asked;
    if (failed(answer)) {
      failOn(answer);
      return undefined;
    }
    const read = answer.payload as unknown as DataOpsAutomationAnswer;
    for (const line of read.lines) log(line);
    const staged = await writeOverUnconfirmed(act, args, identity.orgId, objects);
    if (staged === undefined) return read;
    return dryRun || args.yes
      ? { ...read, refusals: [...read.refusals, staged] }
      : { ...read, staged };
  };
  const emit = (command: Mode, extra: Record<string, unknown> = {}): void => {
    if (args.json) {
      process.stdout.write(
        `${JSON.stringify(
          filtersInJson({
            tool: 'sandforge-dataops',
            command,
            org: args.org,
            // What the run anonymizes by default: every personal field with
            // the automatic template, its own rules with any other.
            ...(command !== 'restore'
              ? {
                  anonymizationMode:
                    args.templateId === AUTO_PERSONAL_TEMPLATE_ID ? 'everything' : 'standard',
                }
              : {}),
            // What the coverage's counts are read against: a run in slices
            // masks an object past what one snapshot holds.
            ...(args.slices ? { slices: true } : {}),
            // What its history is read against: a delete the user may not make refuses it.
            ...(args.purgeHistory ? { purgeHistory: true } : {}),
            ...(args.purgeCommentedPosts ? { purgeCommentedPosts: true } : {}),
            posted: withoutOriginals(posted),
            ...extra,
          }),
          null,
          2,
        )}\n`,
      );
    }
  };

  if (args.mode === 'restore') {
    // Refused before any snapshot is read or written back, as a masking is.
    if (production) {
      emit('restore', refusedJson([production]));
      fail(refusedLine(production));
      return;
    }
    const restoreId = args.restoreId!;
    // A snapshot, or a set of slices, the slices it puts back counted as the
    // restore chooses them.
    const target = restoreTargetOf(configStore, restoreId, {
      ...(args.restoreSlices ? { slices: args.restoreSlices } : {}),
      rewriteAll: args.rewriteAll,
    });
    if (!target) {
      fail(
        `No snapshot or set of slices "${restoreId}" in ${args.storeDir}. ` +
          snapshotElsewhereWords(args.storeDir, restoreId, args.org),
      );
      return;
    }
    // None of its records left in the store: it asked its question, read the
    // org and wrote nothing.
    const gone = await restoreGoneRefusal(configStore, args.storeDir, restoreId, target);
    if (gone) {
      const refusal = { code: gone.code, message: gone.message };
      emit('restore', refusedJson([refusal]));
      fail(refusedLine(refusal));
      return;
    }
    // A copy kept before a subject erasure still holds the person: run for
    // real, the restore brought an erased contact back from the recycle bin,
    // exit 0. Refused before the org is read further and before the question.
    const erasedSince = args.acceptErased
      ? undefined
      : await restoreErasedSince(target, identity.orgId);
    if (erasedSince !== undefined) {
      const refusal = restoreErasureRefusal(args.org, erasedSince, 'command line');
      emit('restore', { refusal });
      fail(refusedLine(refusal));
      return;
    }
    const objects = target.objects.map((o) => o.objectApiName).join(', ');
    // What the org runs as the restore brings records back from the recycle
    // bin and writes the snapshot's values over them, before it asks: a
    // restore fired the org's update flows on every record, unasked.
    const restoreAutomation = await automationOf('restore', target.objects);
    if (!restoreAutomation) {
      emit('restore', refusedJson([], true));
      return;
    }
    if (restoreAutomation.refusals.length > 0) {
      emit('restore', refusedJson(restoreAutomation.refusals));
      for (const refusal of lostSessionFirst(restoreAutomation.refusals))
        fail(refusedLine(refusal));
      return;
    }
    if (
      !args.yes &&
      !(await confirm(
        stagedQuestion(
          restoreAutomation.staged,
          args.org,
          `Put back into ${args.org} the values ${target.words} holds? ` +
            `${target.totalRecords} record(s) of ${objects} will have those fields written over.`,
        ),
      ))
    ) {
      log('Nothing written.');
      return;
    }
    log(
      `restoring ${restoreId} into ${args.org}` +
        `${args.rewriteAll ? ', every row written back' : ''}…`,
    );
    for (const line of maskingStores.lines()) log(line);
    // Ctrl-C stops the restore as the panel's Cancel does, through the
    // registry it is listed in: before its next batch, with what it restored
    // kept in the audit trail. It used to end the process part way. A second
    // Ctrl-C ends the process at once. A SIGTERM or a SIGHUP stops it the same way.
    let restoreInterrupted: StopSignal | undefined;
    const interruptRestore = (signal: StopSignal): void => {
      restoreInterrupted = signal;
      sayInterrupted('the restore stops before its next batch, and says what it restored', signal);
      for (const operation of registry.getRunning()) registry.abort(operation.operationId);
    };
    hold(onStopSignal(interruptRestore));
    const answer = await send('dataops:rollback', {
      // By the alias it was taken under, when that one names this org too.
      orgId: nameTakenUnder(configStore, restoreId, ofOrg),
      operationId: restoreId,
      ...(args.rewriteAll ? { rewriteAll: true } : {}),
      ...(args.includeChanged ? { includeChanged: true } : {}),
      ...(args.restoreSlices ? { slices: args.restoreSlices } : {}),
      ...(args.acceptErased ? { acceptErased: true } : {}),
      ...(args.acceptUnreadJobs ? { acceptUnreadJobs: args.acceptUnreadJobs } : {}),
      ...args.accord,
    });
    emit('restore', {
      ...maskingStores.json(),
      ...(restoreInterrupted ? {} : refusedJson(refusalsAnswered(answer))),
    });
    if (failed(answer)) {
      failOn(answer);
      if (args.yes && answer.payload?.code === 'ORG_REPLACED_SINCE_BACKUP') {
        // The question --yes answers is this command's own; this one, the
        // org's, it answers no. A CI step was told the restore "was not
        // confirmed", with no flag left that would confirm it.
        fail(
          '--yes does not answer this question: it is answered yes only when typed in a ' +
            'terminal. Run the same line without --yes in a terminal to answer it; nothing ' +
            'answers it from a CI step.',
        );
      }
      return;
    }
    log(String(answer.payload?.message ?? ''));
    for (const line of restoredSliceLines(answer.payload ?? {})) log(line);
    for (const line of restoreRefusedLines(answer.payload ?? {})) log(line);
    if (restoreInterrupted && answer.payload?.cancelled !== true) {
      process.stderr.write(`${saidLine(stopCutNothingLine('the restore'))}\n`);
    } else if (restoreInterrupted) {
      process.stderr.write(`${saidLine(restoreInterruptedLine(restoreLine(restoreId)))}\n`);
      process.exitCode = stopExitCode(restoreInterrupted);
      return;
    }
    // A restore the org refused rows of, or of a snapshot holding part of the
    // records, left values masked: it exited 0 as one that put them all back.
    endWith(restoreExitCode(answer.payload ?? {}));
    return;
  }

  // A production org refuses a run before anything is read of it; a dry run
  // only reads, and says the refusal with the others a run would meet.
  if (production && args.mode !== 'dry-run') {
    emit(args.mode, refusedJson([production]));
    fail(refusedLine(production));
    return;
  }
  if (production) log(`  ${wouldBeRefusedLine(production)}`);
  /** What a dry run says a run would be refused for, with what the org runs as it writes. */
  const wouldBe = (also: readonly RunRefusal[] = []): Record<string, unknown> =>
    wouldBeRefusedJson([...(production ? [production] : []), ...also]);

  // The template, as the panel lists it: one that ships, one saved in the
  // store, or the rules file saved as one the way the panel's editor saves it.
  const listed = await send('dataops:anonymization-templates', {});
  const templates = (listed.payload?.templates as Listed[] | undefined) ?? [];
  const noTemplate = (): string =>
    `No template "${args.templateId ?? ''}". Templates: ` +
    templates.map((t) => `${t.id}${t.saved ? ` (saved: ${t.name})` : ''}`).join(', ');
  /** What the lines that end a masking which waits name: the org, and the store given. */
  const waitingOf: WaitingOf = {
    org: args.org,
    ...(args.storeDir !== defaultBackupStoreOf() ? { store: args.storeDir } : {}),
  };
  if (args.mode === 'abandon') {
    // Giving a run up needs no rules: the run or the set named, or that of the
    // template the line names, whatever the rules of its file are now — the one
    // given the object and the filter of the line, when it gives them.
    // Read from the store alone: its slices stay to be restored.
    const sets = new BackupSetStore(configStore);
    const ofFile = args.rules;
    const fileName = ofFile?.name.trim().toLowerCase();
    // Of a file, the template its run takes: the rules it saved under their
    // name before one that ships under it, unless the file still is that one's.
    const named = templates.filter((t) => t.name.trim().toLowerCase() === fileName);
    const ofLine =
      ofFile !== undefined
        ? (named.find((t) => t.saved !== true && sameRules(t.rules, ofFile.rules)) ??
          named.find((t) => t.saved === true) ??
          named[0])
        : templates.find((t) => t.id === args.templateId);
    /** The masking the line names by its id: a run of whole objects, or a set of slices. */
    const byId =
      args.abandonId !== undefined ? handler.waiting.named(args.org, args.abandonId) : undefined;
    if (args.abandonId !== undefined && !byId) {
      const set = sets.get(args.abandonId);
      const withdrawn = handler.waiting.withdrawn(args.org, args.abandonId);
      fail(
        set?.kind === 'masking' && set.orgId === nameTakenUnder(configStore, args.abandonId, ofOrg)
          ? `Set ${set.setId} is not open (${set.state}): there is nothing to give up.`
          : withdrawn
            ? withdrawnSentence(withdrawn)
            : `This store keeps no masking run or set "${args.abandonId}" of ${args.org} ` +
              `(${args.storeDir}).`,
      );
      for (const line of othersWaitingLines(handler.waiting.saidOn(args.org), waitingOf)) log(line);
      return;
    }
    const templateId = byId?.templateId ?? ofLine?.id ?? args.templateId;
    if (templateId === undefined || (!byId && !ofLine)) {
      fail(
        args.rules
          ? `No template "${args.rules.name}" is saved in ${args.storeDir}: there is nothing to give up.`
          : noTemplate(),
      );
      return;
    }
    const abandoned = {
      orgId: args.org,
      templateId,
      ...(args.abandonId !== undefined ? { abandonRun: args.abandonId } : {}),
      ...(args.object !== undefined ? { objects: [args.object] } : {}),
      ...(args.where !== undefined ? { where: args.where } : {}),
    };
    const found = handler.waiting.toGiveUp(abandoned);
    if ('given' in found && !args.yes) {
      const name =
        templates.find((t) => t.id === found.given.templateId)?.name ?? 'a template deleted since';
      const unanswered = handler.waiting.unansweredOf(found.given);
      const question = giveUpQuestion(found.given, name, args.org, unanswered);
      if (question !== undefined && !(await confirm(question))) {
        log('Nothing given up.');
        return;
      }
    }
    // Refused by the handler when none is open or stopped, or when several are and none is named.
    const answer = await send('dataops:anonymize', { ...abandoned, abandon: true });
    emit('abandon', refusedJson(refusalsAnswered(answer)));
    if (failed(answer)) {
      failOn(answer);
      const waiting = handler.waiting.saidOn(args.org);
      for (const line of othersWaitingLines(waiting, waitingOf, namedToGiveUp(found))) log(line);
    } else for (const line of resultLines(answer.payload ?? {}, restoreLine)) log(line);
    return;
  }

  // What no masking writes, by the line or by a rule: before the rules of a
  // file are held or saved, and before a record of the org is read.
  const ofTemplate = args.rules ?? templates.find((t) => t.id === args.templateId);
  const neverMasked = neverMaskedRefusal([
    ...(args.object !== undefined ? [args.object] : objectsOfRules(ofTemplate?.rules ?? [])),
    ...objectsOfRules(args.rules?.rules ?? []),
  ]);
  if (neverMasked !== undefined) {
    fail(refusedLine({ code: OBJECT_NEVER_MASKED, message: neverMasked }));
    return;
  }

  let template: Listed | undefined;
  /** The name a run saves the rules of `--rules` under, when a dry run holds them unsaved. */
  let savedAs: string | undefined;
  if (args.rules) {
    const fileRules = args.rules;
    const same = templates.find(
      (t) => t.saved === true && t.name.trim().toLowerCase() === fileRules.name.toLowerCase(),
    );
    // The file `templates --export` wrote of a template that ships, as it
    // wrote it: that template, whose name no copy may take.
    const shipped = templates.find(
      (t) =>
        t.saved !== true &&
        t.name.trim().toLowerCase() === fileRules.name.toLowerCase() &&
        sameRules(t.rules, fileRules.rules),
    );
    if (shipped) {
      template = shipped;
    } else if (same && sameRules(same.rules, fileRules.rules)) {
      // Saved by a run before this one: its checkpoint is kept under its id.
      template = same;
    } else if (args.mode === 'dry-run') {
      // A dry run saves nothing: the rules are held by the handlers for this
      // command alone, and the line says what a run saves. It saved them in
      // the store, and replaced a saved template of the same name.
      const inUse = same && new BackupSetStore(configStore).openFor(undefined, same.id);
      if (inUse) {
        fail(
          `a run would be refused: set ${inUse.setId} of template "${same.name}" is still open on ` +
            `${inUse.orgId}, masked with the rules this file held before. Give the file those ` +
            `rules back and end it with --resume, or give it up with --abandon ${inUse.setId}`,
        );
        return;
      }
      const named = fileRules.name.trim().toLowerCase();
      if (templates.some((t) => t.saved !== true && t.name.trim().toLowerCase() === named)) {
        fail(
          `a run would be refused: a template named "${fileRules.name}" ships with SandForge, ` +
            'and these rules are not its own; name the file otherwise',
        );
        return;
      }
      const held = {
        id: DRY_RUN_TEMPLATE_ID,
        name: fileRules.name,
        description: '',
        complianceFramework: 'custom',
        saved: true,
        // Held to the schema the panel's save goes through as the file was read.
        rules: fileRules.rules.map((rule) => ({ ...rule, description: '' })),
      };
      handler.holdTemplate(held as ListedAnonymizationTemplate);
      templateHandler.holdTemplate(held as ListedAnonymizationTemplate);
      template = held;
      savedAs = fileRules.name;
      log(
        same
          ? `a run replaces template "${same.name}" (${same.id}) in the store, its rules changed, ` +
              'and saves these; a dry run saves nothing'
          : `a run saves these rules in the store as template "${fileRules.name}"; a dry run ` +
              'saves nothing',
      );
    } else {
      if (same) {
        // Its rules were edited since: a checkpoint of the old ones resumes
        // nothing. Refused while its run in slices is open: a second template
        // of its name would leave the set with no line to end it by.
        const deleted = await send('dataops:anonymization-template:delete', {
          templateId: same.id,
        });
        if (failed(deleted)) {
          failOn(deleted);
          return;
        }
      }
      const saved = await send('dataops:anonymization-template:save', {
        name: fileRules.name,
        rules: fileRules.rules,
      });
      if (failed(saved)) {
        failOn(saved);
        return;
      }
      template = saved.payload?.template as Listed;
      log(`rules saved in the store as template "${template.name}" (${template.id})`);
    }
  } else {
    template = templates.find((t) => t.id === args.templateId);
    if (!template) {
      fail(noTemplate());
      return;
    }
  }
  const object = args.object;
  /** The automatic template, whose rules the run draws from the org. */
  const automaticRun = template.automatic === true;
  if (object !== undefined && !automaticRun && !masksObject(template, object)) {
    fail(`Template "${template.name}" has no rule for ${object}: a run would mask nothing.`);
    return;
  }
  const asked = {
    orgId: args.org,
    templateId: template.id,
    ...(object !== undefined ? { objects: [object] } : {}),
    ...(args.where !== undefined ? { where: args.where } : {}),
  };
  // Under the name of the org the masking it carries on is kept by, if any is.
  const scope = { ...asked, orgId: handler.waiting.nameFor(asked) };
  log(
    `template: ${template.name} (${template.id})  ` +
      (object !== undefined
        ? `object: ${object}`
        : automaticRun
          ? 'objects: those the other templates mask, Task, Event and those the org classifies'
          : 'objects: every object the template masks') +
      (args.where !== undefined ? `  where: ${filterInWords(args.where)}` : '') +
      (args.slices ? '  in slices' : ''),
  );

  // What a run would mask, as the panel shows it before Apply: the records
  // under the filter, the checkpoint a resume would carry on from, the set of
  // slices of the template left open, and, in slices, the plan of the run.
  const coverage = await send('dataops:anonymize:coverage', {
    ...scope,
    ...(args.slices ? { slices: true } : {}),
    // Of a resume, dry run or not, the rules the run that stopped kept: those it masks with.
    ...(args.resume || args.mode === 'resume' ? { resume: true } : {}),
  });
  if (failed(coverage) && !requests.cut) {
    failOn(coverage);
    return;
  }
  const counted = (coverage.payload?.objects as CoveredObject[] | undefined) ?? [];
  const plan = coverage.payload?.plan as SlicePlan | undefined;
  /** What a run of whole objects sends, where the coverage says it. */
  const wholeRun = coverage.payload?.wholeRun as RunAndVerification | undefined;
  /** Why the bound does not take the run to the end of its first slice, once its reads are made. */
  const boundTooLow = (): RunRefusal | undefined =>
    boundRefusal({ ...boundReads, objects: counted, pageSize, resumes, ...(plan ? { plan } : {}) });
  // Cut short by the bound, what the coverage read is not the org's answer.
  const cutShort = requests.cut ? boundTooLow() : undefined;
  if (cutShort) {
    emit(args.mode, refusedJson([cutShort]));
    fail(refusedLine(cutShort));
    return;
  }
  const toMask = counted.reduce((sum, o) => sum + (o.count ?? 0), 0);
  /**
   * In slices, the objects the org would not count, planned on its own
   * figure of them: the run reads them a slice at a time by Id, and needs a
   * count only to plan.
   */
  const approximated = args.slices
    ? counted.filter((o) => o.count === null && o.slicePlan !== undefined)
    : [];
  /** The set of slices of the template left open on the org, if one is. */
  const openSet = coverage.payload?.sliceSet as SliceSetOpen | undefined;
  /** What field history keeps of the fields a run masks, and whether --purge-history may delete it. */
  const history = coverage.payload?.history as MaskingHistoryObject[] | undefined;
  const historyRefused = historyRefusedLine(history, args.purgeHistory);
  /** The encrypted fields a run is refused over, no snapshot able to keep their values. */
  const encrypted = coverage.payload?.encryptedNotKept as { message: string } | undefined;
  /** Why a run is refused whose every record is one no one may change. */
  const nothingToChange = coverage.payload?.nothingToChange as RunRefusal | undefined;
  /** What the automatic template masks with, drawn from the org. */
  const automaticPlan = coverage.payload?.automatic as AutomaticMaskingPlan | undefined;
  /** The objects it masks without the org saying how it classifies their fields, none accepted. */
  const unread = maskingUnreadRefusals(automaticPlan, counted, args);
  /** What stops a run before it writes, whatever the org runs: each under its code. */
  const coverageRefused: RunRefusal[] = [
    ...(nothingToChange !== undefined ? [nothingToChange] : []),
    ...unread,
    // A resume of whole objects keeps no value first: the run it resumes did.
    ...(encrypted !== undefined && (!args.resume || openSet !== undefined)
      ? [{ code: SNAPSHOT_NOT_TAKEN, message: encrypted.message }]
      : []),
    ...(historyRefused !== undefined
      ? [{ code: HISTORY_NOT_DELETABLE, message: historyRefused }]
      : []),
  ];
  /**
   * The records of each object a run would mask, as the read of what the org
   * runs takes them: of an object planned on the org's figure, as many as its
   * slices hold at most, which says no fewer emails than the run sends.
   */
  const masked = counted.map((o) => ({
    objectApiName: o.objectApiName,
    records:
      o.count ??
      (args.slices && o.slicePlan !== undefined ? o.slicePlan.slices * o.slicePlan.size : 0),
  }));

  /** What the org runs as the run writes `records`, what reading it and its mute send added to the plan. */
  const automationPlanned = async (records: typeof masked): Promise<Posted> => {
    const sent = requests.sent();
    const answer = await readAutomation('masking', records);
    const { mutePlan } = answer.payload as Partial<DataOpsAutomationAnswer>;
    const sends = plan ?? wholeRun;
    if (sends && !failed(answer)) {
      planWithTheRest(sends, {
        readSince: requests.sent() - sent,
        ...(mutePlan ? { mutePlan } : {}),
        history: { of: history ?? [], purge: args.purgeHistory, masked: records },
      });
    }
    return answer;
  };

  const checkpoint = coverage.payload?.checkpoint as ResumeOffered | undefined;
  /** Why a resume finds nothing to carry on, as its line and its dry run say it. */
  const notResumed = (): RunRefusal =>
    resumeRefusal((coverage.payload ?? {}) as CoveredLastRun, args);
  /** The run of this line no resume carries on, which its refusal says. */
  const { resumeRefusedRun } = coverage.payload ?? {};
  const refusedRun = typeof resumeRefusedRun === 'string' ? [resumeRefusedRun] : [];
  /** The maskings of the org that wait, but for the one of this line, each with its lines. */
  const waitingBeside = (waiting = coverage.payload?.waiting): string[] =>
    othersWaitingLines(
      ((waiting ?? []) as MaskingWaiting[]).filter(({ id }) => id !== checkpoint?.id),
      waitingOf,
      refusedRun,
    );

  /** In a dry run, what a run would be refused for its bound, once the plan is whole. */
  const overBound = (): RunRefusal[] => {
    const { maxRequests } = args;
    const refusal = boundRefusal({
      ...boundReads,
      ...(plan ? { plan } : {}),
      most: maxRequests,
      objects: counted,
      pageSize,
      resumes,
    });
    return refusal ? [refusal] : [];
  };

  if (args.mode === 'dry-run' && args.resume) {
    // What a resume would do, read from where the run stopped: no record is
    // read for a preview, whose first records a resume does not write again.
    if (!checkpoint) {
      const refused = notResumed();
      emit('dry-run', wouldBe([refused]));
      fail(refused.message);
      for (const line of waitingBeside()) log(line);
      return;
    }
    const writes = resumeWrites(checkpoint, masked);
    const ran = await automationPlanned(writes);
    for (const line of resumeDryRunLines(checkpoint)) log(line);
    if (openSet !== undefined && plan !== undefined) {
      const planned = counted.reduce((sum, o) => sum + (o.slicePlan?.slices ?? 0), 0);
      const left = Math.max(1, planned - openSet.done);
      for (const line of slicePlanLines(plan, left, args.storeDir)) log(line);
    }
    for (const line of waitingBeside()) log(line);
    for (const line of historyLines(history, args)) log(line);
    for (const line of automaticPlanLines(automaticPlan)) log(line);
    for (const line of recognizedSinceLines(checkpoint)) log(line);
    const automation = await automationOf('masking', writes, ran);
    const alsoRefused = [...coverageRefused, ...overBound()];
    emit('dry-run', wouldBe([...(automation?.refusals ?? []), ...alsoRefused]));
    if (!automation) return;
    for (const line of wouldBeRefusedLines(automation)) log(line);
    for (const each of alsoRefused) log(`  a run would be refused: ${each.message}`);
    endWith(dryRunExit([production, ...automation.refusals, ...alsoRefused]));
    return;
  }

  if (args.mode === 'dry-run') {
    const preview = await send('dataops:anonymize:preview', scope);
    if (failed(preview)) {
      emit('dry-run', wouldBe());
      fail(reason(preview));
      return;
    }
    const ran = await automationPlanned(masked);
    for (const line of dryRunLines(
      template,
      coverage.payload ?? {},
      preview.payload ?? {},
      args.slices ? { store: args.runStore ?? args.storeDir } : undefined,
      args.org,
    )) {
      log(line);
    }
    for (const line of waitingBeside()) log(line);
    for (const line of historyLines(history, args)) log(line);
    for (const line of automaticPlanLines(
      automaticPlan,
      coverage.payload?.tied as MaskingTiedObject[] | undefined,
      args.org,
    )) {
      log(line);
    }
    // The personal fields of those objects no rule masks, read as the
    // panel's Masking reads them: an inventory of their last records. The
    // automatic template's rules are that inventory's.
    const gaps = automaticRun
      ? undefined
      : await send('dataops:anonymize:gaps', {
          orgId: scope.orgId,
          templateId: template.id,
          ...(object !== undefined ? { objects: [object] } : {}),
        });
    // Refused of the org's classification, or whole, the list is no finished
    // answer: said on its first line, and by the exit code a pipeline reads.
    let listed = true;
    if (gaps !== undefined && failed(gaps)) {
      listed = false;
      log(`  the personal fields no rule masks were not read: ${reason(gaps)}`);
    } else if (gaps !== undefined) {
      listed = gapsWhole(gaps.payload as unknown as MaskingTemplateGaps);
      // Of a rules file, the rules it leaves go back to that file: the
      // template a dry run holds is in no store to export.
      const ofFile =
        args.rulesFile !== undefined
          ? { path: args.rulesFile, ...(savedAs !== undefined ? { savedAs } : {}) }
          : undefined;
      const fromFile =
        environment !== undefined
          ? { environment, ...(args.rules !== undefined ? { set: args.rules.name } : {}) }
          : ofFile;
      for (const line of gapLines(
        gaps.payload as unknown as MaskingTemplateGaps,
        template.id,
        fromFile,
      )) {
        log(line);
      }
    }
    // What the org runs as a run would update them, its emails and the mute
    // asked for, and what a real run would be refused for: a dry run said
    // nothing of it, and the run then fired the org's update flows unasked.
    const automation = await automationOf('masking', masked, ran);
    const alsoRefused = [
      ...sliceRefusals(coverage.payload ?? {}, args.slices),
      ...coverageRefused,
      ...overBound(),
    ];
    const previewRefused = previewRefusals(
      preview.payload ?? {},
      coverage.payload ?? {},
      args.slices,
    );
    emit('dry-run', wouldBe([...(automation?.refusals ?? []), ...alsoRefused, ...previewRefused]));
    if (!automation) return;
    for (const line of wouldBeRefusedLines(automation)) log(line);
    for (const each of alsoRefused) log(`  a run would be refused: ${each.message}`);
    const refusals = [production, ...automation.refusals, ...alsoRefused, ...previewRefused];
    endWith(dryRunExit(refusals, listed ? DONE_EXIT : PARTIAL_EXIT));
    // What it ends on, last on stderr under --json: what a real run would
    // mask, and its line or what would refuse it.
    sayDryRunVerdict(
      maskingDryRunVerdict(argv, args.org, masked, {
        refusals: [...(production ? [production] : []), ...automation.refusals],
        alsoRefused: [
          ...alsoRefused.map(({ message }) => message),
          ...(previewRefused.length > 0 ? [PREVIEW_REFUSED] : []),
        ],
      }),
      log,
    );
    return;
  }

  if (args.mode === 'resume' && !checkpoint) {
    const refused = notResumed();
    // Never to be resumed, what the store kept of the run is of no use.
    if (coverage.payload?.resumeGone === true) {
      await send('dataops:anonymize', { ...scope, abandon: true, abandonRun: resumeRefusedRun });
    }
    emit('resume', refusedJson([refused]));
    fail(refused.message);
    if (
      coverage.payload?.resumeGone === true &&
      handler.waiting.withdrawn(args.org, String(resumeRefusedRun))
    ) {
      log(
        `Masking run ${resumeRefusedRun} is withdrawn: it waits no more, with nothing to give up.`,
      );
    }
    for (const line of waitingBeside(handler.waiting.saidOn(args.org))) log(line);
    return;
  }
  /** A resume of a set of slices: its slices left, each backed up just before it is masked. */
  const resumesSet = args.mode === 'resume' && openSet !== undefined;
  if (args.mode === 'run' && toMask === 0 && approximated.length === 0) {
    // A count the org refused is no zero: a filter on a field field-level
    // security hides was refused, taken for none, and the line exited 0
    // having read and written nothing.
    const uncounted = counted.filter((o) => o.count === null).map((o) => o.objectApiName);
    if (uncounted.length > 0) {
      const message =
        `${uncounted.join(', ')}: the org did not count the records a run would mask, so ` +
        'nothing was masked (its reason is in the warning above).';
      emit('run', refusedJson([{ code: COUNT_FAILED, message }]));
      fail(message);
      return;
    }
    if (nothingToChange !== undefined) {
      emit('run', refusedJson([nothingToChange]));
      fail(refusedLine(nothingToChange));
      return;
    }
    // No record of an object the org was heard on: the others may hold some.
    if (unread.length > 0) {
      emit('run', refusedJson(unread));
      for (const refusal of unread) fail(refusedLine(refusal));
      return;
    }
    log(
      object !== undefined
        ? 'Nothing to mask: no record of the object is under the filter.'
        : 'Nothing to mask: no object the template masks holds a record.',
    );
    emit('run');
    return;
  }
  // An object past what a snapshot holds, run without --slices, and a set
  // of the template left open are refused by the handler before the guard,
  // in its words: a refusal of the line's own said the same twice over.

  if (args.mode === 'resume' && checkpoint?.rebuilt) log(MADE_AGAIN);
  // What the automatic template masks with, drawn from the org, said before the question.
  for (const line of automaticPlanLines(automaticPlan, undefined, args.org)) log(line);
  if (args.mode === 'resume') for (const line of recognizedSinceLines(checkpoint)) log(line);
  // A rule the org takes on one record alone, as a dry run says it.
  for (const o of counted) {
    for (const line of valuesAheadLines(o.objectApiName, o.otherValues)) log(line);
  }
  // What the org did not say the classification of, refused before the question.
  if (unread.length > 0) {
    emit(args.mode, refusedJson(unread));
    for (const refusal of unread) fail(refusedLine(refusal));
    return;
  }
  // What field history keeps of what it masks, said before the question; a
  // delete of it the user may not make is refused before it is asked.
  for (const line of historyLines(history, args)) log(line);
  if (historyRefused !== undefined) {
    emit(args.mode);
    fail(historyRefused);
    return;
  }

  // What the org runs as the run updates them, said before the question, and
  // refused before it unless accepted: nothing is asked, nothing written.
  // Of a resume, what it has left, as its dry run says it.
  const writes = args.mode === 'resume' && checkpoint ? resumeWrites(checkpoint, masked) : masked;
  const automation = await automationOf('masking', writes, automationPlanned(writes));
  // Of a set, the plan is what is left of it: the bound is held to that.
  const tooLow = plan || requests.cut ? boundTooLow() : undefined;
  if (tooLow) {
    emit(args.mode, refusedJson([tooLow]));
    fail(refusedLine(tooLow));
    return;
  }
  if (!automation) {
    emit(args.mode, refusedJson([], true));
    return;
  }
  if (automation.refusals.length > 0) {
    emit(args.mode, refusedJson(automation.refusals));
    for (const refusal of lostSessionFirst(automation.refusals)) fail(refusedLine(refusal));
    return;
  }
  // A bound that holds the masking alone, said before it is asked for.
  const mayNotFit = args.verify ? verificationMayNotFit(most, plan) : undefined;
  if (mayNotFit !== undefined) log(mayNotFit);
  if (!args.yes) {
    /** What the run masks, in words: the object, or the objects the coverage counted. */
    const maskedWords = object ?? counted.map((o) => o.objectApiName).join(', ');
    const question = stagedQuestion(
      automation.staged,
      args.org,
      maskingQuestion(args, template.name, maskedWords, coverage, resumesSet),
    );
    if (!(await confirm(`${question}${historyQuestionWords(history, args)}`))) {
      log('Nothing written.');
      return;
    }
  }

  log(args.mode === 'resume' ? 'resuming…' : 'masking…');
  // Ctrl-C stops the run as the panel's Cancel does, through the registry
  // the run is listed in: before its next page, with what it masked kept in
  // the audit trail and the checkpoint a resume carries on from. Killed
  // outright, it left neither. A second Ctrl-C ends the process at once. A
  // SIGTERM — a CI job cancelled or timed out — or a SIGHUP stops it the same way.
  let interrupted: StopSignal | undefined;
  const interrupt = (signal: StopSignal): void => {
    interrupted = signal;
    sayInterrupted('the masking stops before its next page, and says what it masked', signal);
    for (const operation of registry.getRunning()) registry.abort(operation.operationId);
  };
  const releaseStop = onStopSignal(interrupt);
  hold(releaseStop);
  /** In slices: a run asked so, or the resume of a set, which carries its slices on. */
  const inSlices = args.slices || resumesSet;
  const answer = await send('dataops:anonymize', {
    ...scope,
    ...(args.mode === 'resume' ? { resumeFrom: checkpoint!.id } : { snapshot: true }),
    ...(inSlices ? { slices: true } : {}),
    ...(inSlices && args.maxRequests !== undefined ? { maxRequests: args.maxRequests } : {}),
    ...(args.purgeHistory ? { purgeHistory: true } : {}),
    ...(args.purgeCommentedPosts ? { purgeCommentedPosts: true } : {}),
    ...(args.acceptUnreadClassification
      ? { acceptUnreadClassification: args.acceptUnreadClassification }
      : {}),
    ...args.accord,
  });
  // Refused as it began, nothing written: under its code, as a refusal before
  // the question is. A stop asked for is said as one, below.
  const refusedAnswer = interrupted ? [] : lostSessionFirst(refusalsAnswered(answer));
  // With --verify, what the panel would receive is said once the verification is in, with it.
  if (!args.verify) emit(args.mode, refusedJson(refusedAnswer));
  for (const refusal of refusedAnswer) fail(refusedLine(refusal));
  const { message: said, ...rest } = answer.payload ?? {};
  for (const line of resultLines(
    refusedAnswer.length > 0 ? rest : { ...rest, message: said },
    restoreLine,
  )) {
    log(line);
  }
  if (!failed(answer)) for (const line of waitingBeside(answer.payload?.waiting ?? [])) log(line);
  const set = answer.payload?.slices as SliceSetResult | undefined;
  // A stop that came once the masking had looked at every record, those
  // created while it went among them, cut none of it: the run ends as it is.
  // Its verification, asked and not begun, is cut. Nor is it cut by one that
  // came as it counted the posts left, every record masked.
  const countCut =
    answer.payload?.status === 'success' &&
    postsCountCut(answer.payload.history as MaskingHistoryRun | undefined);
  const cut =
    failed(answer) ||
    (answer.payload?.cancelled === true && !countCut) ||
    answer.payload?.status !== 'success';
  // The run says where its values are, a resume those of the run it carries on, if it kept any.
  const keptIn = answer.payload?.valuesKeptIn;
  const backupId = typeof keptIn === 'string' ? keptIn : undefined;
  /** What its verification takes, as the plan said it; and the line that makes it, on its own. */
  const takes = plan?.verify;
  const verifyLine =
    `${commandOf('dataops')} verify --org ${args.org} --backup ${backupId ?? '<snapshot>'} ` +
    `--store ${typedWord(args.storeDir)}${verifyBound(takes)}`;
  if (interrupted && (cut || (args.verify && backupId !== undefined))) {
    if (args.verify) emit(args.mode);
    const line = cut ? maskingInterruptedLine(set?.setId) : verificationNotMadeLine(verifyLine);
    process.stderr.write(`${saidLine(line)}\n`);
    process.exitCode = stopExitCode(interrupted);
    return;
  }
  if (interrupted) {
    const line = countCut ? POSTS_COUNT_CUT : stopCutNothingLine('the masking');
    process.stderr.write(`${saidLine(line)}\n`);
  }
  if (failed(answer)) {
    if (args.verify) emit(args.mode, refusedJson(refusedAnswer));
    process.exitCode = FAILED_EXIT;
    return;
  }
  /** What --verify comes to, once the run ended: its own exit code stands when it has one. */
  let verified = 0;
  if (args.verify) {
    /** What the run left of its bound, which holds its verification too. */
    const room = most === undefined ? undefined : most - requests.sent();
    if (backupId === undefined) {
      process.stderr.write('--verify: the run kept no values to verify it against.\n');
      verified = FAILED_EXIT;
      emit(args.mode);
    } else if (room !== undefined && room < 1) {
      const past = verificationPastBoundLine(most, { line: verifyLine, takes });
      process.stderr.write(`${saidLine(past)}\n`);
      verified = FAILED_EXIT;
      emit(args.mode);
    } else {
      // The verification hears no stop: a signal ends it at once, the masking said.
      releaseStop();
      // Against the values the run kept, in the store it kept them in.
      const verifier = new DataOpsVerifyHandler(handlerDeps);
      verifier.setBackupRecordStore(kept.records);
      const outcome = await verifyAndSay(
        verifier,
        {
          orgId: scope.orgId,
          backupId,
          // Given a bound, what is left of it: its own thousand stopped it short of the number said.
          ...(room !== undefined ? { maxRequests: room } : {}),
        },
        { json: false, ...(args.out !== undefined ? { out: args.out } : {}), log },
      );
      verified = outcome.code;
      emit(args.mode, outcome.verification ? { verification: outcome.verification } : {});
      const reads = outcome.verification?.reads;
      if (takes !== undefined && reads?.stoppedAtBound) {
        const stoppedAt = reads.maxRequests;
        const past = verificationPastBoundLine(most, { line: verifyLine, takes, stoppedAt });
        process.stderr.write(`${saidLine(past)}\n`);
      }
    }
  }
  const left = Number(answer.payload?.recordsNotMasked ?? 0);
  // A set left open holds slices not reached, or rows created in a range a
  // slice masked: personal data the run did not mask, whatever it counted. A
  // run whose store could not keep what it left, that could not look for the
  // records created while it went, or that the org refused to say whom its
  // texts are about, says so, and is no success. Nor is one that left some of
  // the field history or the posts it was asked to delete.
  const historyLeft = historyToDelete(answer.payload?.history as MaskingHistoryRun | undefined);
  if (
    historyLeft ||
    left > 0 ||
    set?.state === 'open' ||
    set?.lateNotCounted !== undefined ||
    answer.payload?.lateNotCounted !== undefined ||
    answer.payload?.namesNotRead !== undefined ||
    answer.payload?.leftNotKept === true
  ) {
    // Of a set, the handler's own words say how the run goes on. A resume
    // masks nothing its snapshot does not hold: a run of their own does.
    const uncopied = Number(answer.payload?.recordsNotInSnapshot ?? 0);
    const objects = (answer.payload?.objects as ResultObject[] | undefined) ?? [];
    if (set === undefined) {
      for (const line of resumeOfferLines(left - uncopied, objects, historyLeft)) log(line);
    }
    for (const line of notInSnapshotLines(argv.slice(2), objects)) log(line);
    // Personal data stays in the org: a pipeline that masks after a refresh
    // went on as if it had masked everything.
    process.exitCode = PARTIAL_EXIT;
    return;
  }
  endWith(verified);
}

/**
 * The question a run asks before it writes, without `--yes`: the records
 * and the template; in slices, how many, what each slice's backup means if
 * one cannot be taken, and, when the org's day is short, about how many go
 * today; a resume, from where. Exported so it can be tested.
 *
 * @param coverage - The coverage's answer: the counts, the plan, the set left open.
 * @param resumesSet - Whether the run resumes a set of slices.
 */
export function maskingQuestion(
  args: Pick<CliArgs, 'mode' | 'org' | 'slices'>,
  templateName: string,
  maskedWords: string,
  coverage: Posted,
  resumesSet: boolean,
): string {
  const counted = (coverage.payload?.objects as CoveredObject[] | undefined) ?? [];
  const openSet = coverage.payload?.sliceSet as SliceSetOpen | undefined;
  const checkpoint = coverage.payload?.checkpoint as ResumeOffered | undefined;
  if (args.mode === 'resume') {
    return resumesSet && openSet !== undefined
      ? `Resume the masking of ${maskedWords} in ${args.org} in slices, set ${openSet.setId}: ` +
          `${slicesReachedWords(openSet)}, last moved ${openSet.savedAt}? ` +
          'Each slice left is backed up just before it is masked, with the key the set was ' +
          'masked with.'
      : `Resume the masking of ${maskedWords} in ${args.org} that ` +
          `${checkpoint ? resumedEndedWhen(checkpoint) : 'stopped'}? What it left is written ` +
          'over; the snapshot the first run took holds their values.';
  }
  const toMask = counted.reduce((sum, o) => sum + (o.count ?? 0), 0);
  const uncounted = counted.some((o) => o.count === null);
  const records = uncounted
    ? `the records of ${maskedWords}`
    : `${toMask} record(s) of ${maskedWords}`;
  if (!args.slices) {
    return (
      `Mask ${records} in ${args.org} with ${templateName}? A snapshot of their values is ` +
      'taken first.'
    );
  }
  const slices = counted.reduce((sum, o) => sum + (o.slicePlan?.slices ?? 0), 0);
  const plan = coverage.payload?.plan as SlicePlan | undefined;
  const budget = plan?.apiBudget;
  const perSlice = plan !== undefined ? plan.requests / Math.max(1, slices) : 0;
  const today =
    budget?.remaining !== undefined && perSlice > 0
      ? Math.min(slices, Math.floor(budget.remaining / perSlice))
      : undefined;
  return (
    `Mask ${records} in ${args.org} with ${templateName}, in ${uncounted ? 'about ' : ''}` +
    `${slices} slice(s)? Each slice is backed up just before it is masked; if one cannot be ` +
    'backed up whole, the run stops there and the slices before it stay masked with their ' +
    'backups.' +
    (budget?.verdict === 'exceeds' && today !== undefined
      ? ` The org has ${budget.remaining} requests left today, enough for about ${today} of ` +
        'them: the run stops between two slices, and the same line with --resume masks the rest.'
      : '')
  );
}

// `tsx` runs this file directly; the check keeps it silent under test.
if (/sandforge-dataops\.[cm]?[jt]s$/.test(process.argv[1] ?? '')) {
  holdOutputWhole();
  main()
    .then(() => process.exit())
    .catch((err: unknown) => {
      process.stderr.write(`${saidThrown(err)}\n`);
      process.exit(1);
    });
}

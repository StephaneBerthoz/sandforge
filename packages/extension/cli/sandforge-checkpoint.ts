#!/usr/bin/env tsx
/**
 * sandforge-checkpoint — take a checkpoint of an org's data, list the
 * checkpoints kept, preview what a rewind to one would do, rewind the org to
 * one and undo that rewind, and delete them, without the editor.
 *
 * Every command goes through the extension's own composition (`panelHost.ts`):
 * the Checkpoints page's requests, answered by the handler the page talks to,
 * over the store the page keeps its checkpoints in. A checkpoint taken here is
 * listed in the editor, and the other way round.
 *
 * `export` writes a checkpoint, encrypted, to a `.sfcheckpoint` file for a
 * teammate who rewinds the same org from another machine, and `import` keeps
 * such a file as a checkpoint here once the org has answered for it: the key
 * is shown once on stderr, typed back without echo or read from a variable a
 * CI step sets, and never written to stdout, a file or the audit trail.
 *
 * `replay` sets a checkpoint's records up again in another org, with new
 * Ids, its own org never reached — a sandbox refreshed since, a scratch org
 * expired, a teammate's org whose file and key it was sent: the Frozen
 * Dataset handler's load, its dry run first (`checkpointReplay.ts`).
 * `replays` lists them from this machine's files.
 *
 * `list` and `delete` read this machine alone and never contact the org: an
 * org's checkpoints are told by the alias or username each was taken under,
 * and by the Organization Id they are filed under, so a scratch org that has
 * expired, whose alias no longer reaches it, still lists its checkpoints and
 * has them deleted. `take`, `preview`, `rewind` and `undo` reach the org
 * through the `sf` CLI's session. A production org is refused by the
 * checkpoint's own guard, before any record is read, and no flag lifts it.
 *
 * `rewind` shows the preview, asks, then rewinds from that same preview, as
 * it read the org: what changed since it read is left as it is and named. A
 * rewind or an undo that does not ask (`--yes`) names its checkpoint: `latest`
 * could be one taken since by someone else.
 *
 * The host keeps nothing of its own past the command: its config store is a
 * folder of the system's temp directory made for the run, its owner's alone,
 * removed as the command ends. What lasts is the checkpoints, in the store.
 *
 * Usage:
 *   pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts take --org DEV --name baseline
 *   pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts preview --org DEV --fail-on-change
 *   pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts rewind --org DEV --checkpoint baseline --yes
 *   pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts list
 *
 * Run from the repository root of a checkout, after pnpm install and
 * pnpm build:shared.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  checkpointIdSchema,
  checkpointIgnoredFieldsSchema,
  encryptedViewWords,
  firedOnRemovalStepsOf,
  keptByUser,
  rewindWroteNothing,
  type CheckpointCustomSettingKind,
  type CheckpointCustomSettings,
  type CheckpointEmails,
  type CheckpointEstimate,
  type CheckpointLeftOutObject,
  type CheckpointListEntry,
  type CheckpointObject,
  type CheckpointRefusal,
  type CheckpointRefusalReason,
  type CheckpointScopeCustomSetting,
  type CheckpointScopeFiles,
  type CheckpointScopeMode,
  type CheckpointScopeObject,
  type CheckpointTakeRequests,
  type ForgeRemovalSteps,
  type ForgeTargetAutomation,
  type OrgCheckpoint,
  type RewindDiff,
  type RewindQuestion,
  type RewindDiffObject,
  type RewindResidual,
  type RewindResult,
  type RewindSelectionLeftReason,
  type RewindSelectionPlan,
  type RewindStatus,
  type RewindUndoCannot,
  type RewindUndoCannotReason,
  type RunDeliverability,
  type RunNotice,
  type SalesforceOrg,
  CHECKPOINT_REPLAY_FOR_ANOTHER_ORG,
  lastMaskedAt,
} from '@sandforge/shared';
import { callerAsked, type AskCaller } from './askedByCaller.js';
import { createPanelHost } from './panelHost.js';
import type {
  PanelAnswer,
  PanelHost,
  PanelHostOptions,
  PanelHostWiring,
  PostedMessage,
} from './panelHost.js';
import { refuseUnreadArguments, type CommandFlags } from './commandLine.js';
import {
  DONE_EXIT,
  FAILED_EXIT,
  PARTIAL_EXIT,
  UNSTABLE_EXIT,
  dryRunExit,
  endWith,
} from './exitCodes.js';
import { confirm, hidden, typed } from './prompt.js';
import { onStopSignal, sayInterrupted, stopExitCode, type StopSignal } from './stopSignals.js';
import { checkpointTakePayloadSchema } from '../src/bridge/validatePayload.js';
import type { InfraServices } from '../src/bridge/handlers/HandlerTypes.js';
import type { ExtensionHandlers } from '../src/bridge/ExtensionHandlers.js';
import { parseArchiveKey } from '../src/modules/checkpoint/checkpointArchive.js';
import { BackgroundOperationRegistry } from '../src/core/engine/BackgroundOperationRegistry.js';
import {
  DEFAULT_KEEP_DAYS,
  defaultCheckpointStoreRoot,
  openCheckpointStore,
  storeRefusalWords,
  type OrgCheckpointStore,
} from '../src/modules/checkpoint/OrgCheckpointStore.js';
import {
  erasedSinceRefusal,
  type ChangedSince,
} from '../src/modules/checkpoint/dataChangeMarks.js';
import { objectsWrittenBy } from '../src/modules/checkpoint/previewCheckpoint.js';
import {
  acceptanceRefusal as acceptanceOf,
  boundsRefusals,
  previewTotals,
  remakeUnasked,
  rewindStepsOf,
  selectionDiff,
  withAnsweredBefore,
  type BoundWords,
  type RewindAccepted,
} from '../src/modules/checkpoint/rewindBounds.js';
import { foretoldRewindStatus, rewindStaysOf } from '../src/modules/checkpoint/rewindForetold.js';
import {
  actEmailsGate,
  actSendersOf,
  emailsOfLimit,
} from '../src/modules/checkpoint/rewindEmails.js';
import { DUPLICATE_SET_OBJECT } from '../src/modules/checkpoint/rewindDuplicateSets.js';
import { POST_OBJECT } from '../src/core/common/platformPosts.js';
import { sourceDataOf } from '../src/modules/checkpoint/replay/replaySourceGuard.js';
import { rewindWriters } from '../src/modules/checkpoint/rewindPlan.js';
import {
  undoChangedSince,
  undoMaskedParts,
  undoPredatesRefusal,
} from '../src/modules/checkpoint/undoPredates.js';
import { sureOf } from '../src/modules/checkpoint/undoDeeper.js';
import { undoCounts, type UndoCounts } from '../src/modules/checkpoint/undoCounts.js';
import { markedStaging } from '../src/modules/checkpoint/stagingMarks.js';
import {
  asksOnStaging,
  rewindWrites,
  stagingRefusal,
  stagingWords,
  undoWrites,
  type ActWrites,
} from '../src/modules/checkpoint/stagingQuestion.js';
import { REWIND_AUTOMATION_LIFTED_BY } from '../src/modules/checkpoint/rewindOrg.js';
import { CHECKPOINT_VALUE_NOT_TAKEN } from '../src/modules/checkpoint/refusedValues.js';
import { UNDO_AUTOMATION_LIFTED_BY } from '../src/modules/checkpoint/undoCheckpoint.js';
import { HELD_WHEN_PICKED } from '../src/modules/checkpoint/checkpointScope.js';
import {
  DEFAULT_MAX_TOTAL,
  OBJECT_ROWS_MAX,
  holdingLimit,
  takeOrgOf,
} from '../src/modules/checkpoint/takeCheckpoint.js';
import { connectionCheckRequests } from '../src/core/connection/connectionChecks.js';
import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { formatMB } from '../src/modules/forge/ForgeRunGate.js';
import { setBackToDraftOf } from '../src/modules/forge/ForgeRunRemoval.js';
import { rewindLeftLines } from './removal/rewindLeftLines.js';
import { undoLeftLines } from './removal/undoLeftLines.js';
import { STATUS_LIFECYCLES } from '../src/core/common/platformRecords.js';
import { OrgUntypedError } from '../src/core/precheck/orgKindLive.js';
import { ACCEPT_UNREAD_CLASSIFICATION } from '../src/core/precheck/unreadClassification.js';
import { muteLines, planMute } from '../src/modules/forge/AutomationMuteLease.js';
import { sayDryRunVerdict } from './dryRunVerdict.js';
import { relayedBy } from './relayWords.js';
import { rewindStaysLine } from './rewindStays.js';
import { rewindVerdict } from './moduleVerdicts.js';
import { madeUpLines, remadeRequiredLines } from './remadeRequiredLines.js';
import { lostSessionFirst } from './lostSession.js';
import { acceptedJobArgsOf, type AcceptedJobArgs } from './unreadJobs.js';
import { ACCEPT_UNREAD_JOB, withUnreadJobFlag } from '../src/modules/sync/settledJobs.js';
import { refusedLine } from './runRefused.js';
import { idsNamed, removalStepsWrites, remadeRefused, valueRefusedOn } from '@sandforge/shared';
import type { ForgeRedatedByAutomation } from '@sandforge/shared';
import { redatedMerged } from '../src/modules/forge/changedWhileWriting.js';
import {
  keptOnceChangedAgain,
  namedIn,
  redatedByAutomationLines,
} from './removal/redatedByAutomation.js';
import { LOADED_AT } from './frozenLoadAsked.js';
import { ACCEPT_FLAGS } from './unreadCalls.js';
import { holdOutputWhole } from './wholeOutput.js';
import { SfSessionError } from './sfFailure.js';
import { sayCommittedWithHome } from './homeInGit.js';
import { commandRequests, countedCommand } from './commandRequests.js';
import { commandOf, typedWord } from './invocation.js';
import {
  MASKING_STORE,
  maskingStoreArgsOf,
  MaskingStores,
  type MaskingStoresArgs,
} from './maskingStores.js';
import { maskingsSaid, type MaskingsTold } from '../src/modules/dataops/maskingsTold.js';
import { CHECKPOINT_FIRST_FLAGS } from './beforeRunCheckpoint.js';
import {
  ReplayStop,
  parseReplay,
  parseReplays,
  replayCommandOf,
  replayFileCommandOf,
  replaysLeftBy,
  replayEntryJson,
  runReplay,
  runReplays,
  type ReplayAsked,
} from './checkpointReplay.js';
import {
  requestsOfTheCommand,
  requestsUsedLine,
  type ActRequests,
  type SentBeforeTheAct,
} from './checkpointRequests.js';
import { saidLine, saidLines, saidThrown } from './saidLine.js';

// The counts the bounds of a rewind are read by (`rewindBounds.ts`), which
// the lines of this command are made of too.
export { previewTotals, rewindStepsOf, selectionDiff };

const HELP = `sandforge checkpoint — take a checkpoint of an org's data, and rewind the org to it, without the editor.

Examples (DEV stands for the sf alias of your org):
  pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts take --org DEV --name before-tests
  pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts rewind --org DEV --checkpoint before-tests --dry-run
  pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts rewind --org DEV --checkpoint before-tests

Usage:
  pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts <command> --org <alias> [options]

Commands:
  take      read the org's records and keep them as a checkpoint on this machine
  list      name the checkpoints kept, newest first, with what a rewind and an undo can still reach
  preview   say what a rewind would delete, give back and bring back, who last changed it, and what
            it and an undo cannot give back; writes nothing
  rewind    return the org to a checkpoint: bring back from the recycle bin the records deleted
            since, give the records changed since their values back, delete the records created
            since, and put the files attached to its records back as they were — whoever made the
            changes; keep what it changes so it can be undone; then read the org again
  undo      reverse the org's last rewind: bring back what it deleted, give back what it wrote
            over, send back to the bin what it brought back; what anyone changed since the rewind,
            or someone else while it was still writing, stays, and is said
  delete    delete a checkpoint from this machine; the org is not touched
  export    write a checkpoint to a .sfcheckpoint file, encrypted, for a teammate who rewinds the
            same org from another machine; the org is not contacted
  import    keep a .sfcheckpoint file a teammate exported as a checkpoint of the org on this
            machine, once the org answers that it is the file's, and its user sees all data
  replay    set a checkpoint's records up again in another org, with new Ids — the sandbox its
            org became once refreshed, another sandbox, a scratch org —, its own org never
            reached: its dry run first, then a question; nothing the other org holds is changed
            or deleted, and --remove deletes what it created
  replays   name the replays kept on this machine, and what each left in its org; no org is
            contacted

Required:
  --org <alias>                  sf CLI alias of the org (list: every org of the store without it;
                                 replay names --target instead)

take:
  --name <text>                  what it is called (default: the date and time)
  --object <ApiName>             an object to keep; repeat for more (default: every object people
                                 work in, empty ones included, setup and log objects left out)
  --exclude-object <ApiName>     leave an object out; repeat for more
  --custom-setting <ApiName|all> keep a custom setting, or all of them, which a checkpoint leaves
                                 out unless named: a rewind sets their rows back, an integration's
                                 endpoint or an admin's switch among them; repeat for more; needs
                                 Customize Application
  --ignore-field <Object.Field>  do not compare a field, nor write it back (one your automation sets
                                 on every save); repeat for more
  --max-total <n>                refuse, before reading, more than <n> records (default: ${DEFAULT_MAX_TOTAL},
                                 ${OBJECT_ROWS_MAX} at most)
  --keep-days <n>                when it expires (default: ${DEFAULT_KEEP_DAYS}; 0 keeps it until deleted)
  --estimate                     say the records, API requests, time and disk it would take, then stop
preview, rewind, undo, delete, export:
  --checkpoint <id|name|latest>  which one (default: latest, for undo the one the last rewind went
                                 back to; rewind and undo with --yes need it named, by id or name)
preview, rewind:
  --object <ApiName>             limit the rewind to an object of the checkpoint; repeat for more
                                 (default: every object). It writes the others only to delete again
                                 the records made since that come back with a record it brings
                                 back, and never adds what the objects named depend on: what it
                                 leaves of them for that is said, with the --object to add
preview, rewind, undo:
  --accept-unread-job <id>       say that a Bulk API job has ended: one another run left without an
                                 answer, and that the org cannot be asked about (RUN_WRITING names
                                 it), once Bulk Data Load Jobs in the org's Setup shows it ended.
                                 It is kept on this machine, for every rewind, undo and restore,
                                 which still wait until the job is priced to have ended. A job the
                                 org answers for is read, whatever this says. Repeat for more
preview:
  --fail-on-change               exit 3 when the org differs from the checkpoint
rewind:
  --dry-run                      the preview, then stop: exit 1 when a rewind with these flags
                                 would be refused, which a preview, given none, does not judge;
                                 exit 3 when it would leave records that still differ
  --accept-automation            rewind even when the org runs flows, Apex triggers, processes or
                                 workflow rules as records are updated, deleted or brought back;
                                 without it such a rewind writes nothing, exit 1
  --accept-emails                rewind even when the org delivers every email its automation
                                 sends (Setup > Deliverability: All email), or would not say
                                 whether it does, and what still runs as it writes sends some:
                                 they go to the addresses the records and the alerts name, and to
                                 the records' owners. Without it such a rewind writes nothing,
                                 exit 1. --accept-automation never stands for it. Read with one
                                 line of anonymous Apex that sends nothing, only when something
                                 that still runs sends an email; what Apex triggers send is not
                                 read
  --mute-automation              mute the org's automation for the rewind through its own bypass:
                                 assign the user it writes as, for the rewind alone, the permission
                                 sets holding the custom permissions its flows, processes and
                                 workflow rules test to stay quiet, and take them back as it ends;
                                 what no bypass keeps quiet still runs, and still needs
                                 --accept-automation. Refused on a production org and for a user
                                 who cannot assign permission sets, exit 1; with --dry-run, says
                                 what would be muted, or why it would be refused, and assigns
                                 nothing
  --accept-no-undo               rewind even when undo could not bring back some records it deletes
                                 (objects Salesforce undeletes only with their parent, such as
                                 OpportunityLineItem); without it such a rewind writes nothing, exit 1
  --accept-recreate              make again, with new Ids, the records deleted since that the
                                 recycle bin no longer gives back: what outside Salesforce names
                                 their old Ids no longer finds them; without it a rewind that
                                 counts such records writes nothing, exit 1, and one Salesforce
                                 answers is no longer in the bin as it brings it back is left,
                                 named
  --accept-outside               (a checkpoint of picked objects) also delete the records outside it
                                 created under records it deletes, and the files it deletes that are
                                 attached outside it too; without it those parents stay, and those
                                 files are only removed from its records
  --accept-unseen                (a user without View All Data and Modify All Data) delete records
                                 whose delete also deletes records of objects the user is not
                                 proven to see whole — tasks and events always: the preview names
                                 those objects, and no count holds what is deleted with them;
                                 without it such a rewind writes nothing, exit 1
  --accept-unmask                give back the fields a DataOps masking on this machine wrote over
                                 since the checkpoint was taken: it holds the values from before,
                                 and the org is unmasked. Without it those fields are left as
                                 they are, neither compared nor written back, and named
  --accept-erased                rewind even though a DataOps subject erasure on this machine ended
                                 since the checkpoint was taken: it still holds the person's
                                 records, and the rewind brings them back. Without it such a
                                 rewind writes nothing, exit 1
  --accept-staging               with --yes, rewind a sandbox marked Staging, which may hold real
                                 data, though the rewind deletes records there or writes more than
                                 10,000: what Production Guard asks in the extension, and this
                                 command's own question says. Without it such a rewind writes
                                 nothing, exit 1 (STAGING_UNCONFIRMED)
  --max-records <n>              refuse, before it writes, a rewind that would delete, give back,
                                 bring back and make again more than <n> records together, exit 1:
                                 with --yes in a cron job or a CI step, what stands in for reading
                                 the preview
  --refuse-when-active           refuse, before it writes, a rewind of an org where anyone but the
                                 user it writes as and the org's Automated Process changed records
                                 of the checkpoint's objects in the hour before it read the org,
                                 whose work it would undo, exit 1; the refusal says how many
                                 people. Where people sign in as the user SandForge connects as,
                                 their changes are that user's, and are not told apart
  --ignore-field <Object.Field>  stop comparing a field from now on; kept in the checkpoint, by a
                                 --dry-run too
  --masking-store <dir>          a folder sandforge dataops keeps maskings in, its --store: one
                                 left stopped there is told of the values the rewind gives back,
                                 and masks them again once resumed. The folder dataops uses when
                                 it names none is read without it. Repeat it for several; one that
                                 holds no masking of dataops is refused, exit 2
  --yes                          do not ask before writing; without it and with no terminal — a CI
                                 step — it stops at its question, exit 2, having written nothing
undo:
  --accept-automation            as for rewind
  --accept-emails                as for rewind
  --mute-automation              as for rewind
  --accept-unmask                undo even though a DataOps masking on this machine ended since the
                                 rewind and wrote over fields it brings back values of: a record
                                 the rewind deleted, or one outside the checkpoint deleted with
                                 it, was in the recycle bin, unmasked, and comes back with its
                                 values. Without it such an undo writes nothing, exit 1
                                 (REWIND_PREDATES_ERASURE)
  --accept-erased                undo even though a DataOps subject erasure on this machine ended
                                 since the rewind: what it brings back may be the person's. Without
                                 it such an undo writes nothing, exit 1 (REWIND_PREDATES_ERASURE)
  --accept-staging               as for rewind
  --masking-store <dir>          as for rewind
  --yes                          as for rewind
delete:
  --all                          every checkpoint of the org
  --yes                          do not ask
export:
  --out <file>                   the file to write; refused when one is there already
  --key-env <VAR>                encrypt under the key this environment variable holds, one an
                                 export showed (a CI step's secret); without it a new key is
                                 drawn and shown once, on stderr
import:
  --file <file>                  the .sfcheckpoint file
  --key-env <VAR>                read the key from this environment variable; without it the key
                                 is asked on the terminal, not echoed, and with no terminal it
                                 stops, exit 2, having imported nothing
  --keep-days <n>                when it expires on this machine (default: ${DEFAULT_KEEP_DAYS}; 0 keeps it until
                                 deleted)
replay:
  --checkpoint <id|name|latest>  which one: by its id, wherever it is kept (list names it); by its
                                 name, or latest, with --from
  --from <alias|username|00D…>   the org it was taken of, as list names it; refreshed or expired
                                 since, it is not reached
  --file <file>                  a .sfcheckpoint file a teammate sent, in place of --checkpoint:
                                 replayed without its org, the key standing for the teammate's
                                 consent; its checkpoint is kept on this machine apart from those
                                 it rewinds. A file of a Partial Copy, a Full or a Staging sandbox
                                 is refused unmasked before its key is read
  --key-env <VAR>                with --file: the environment variable that holds its key; without
                                 it the key is asked on the terminal, not echoed, and with no
                                 terminal it stops, exit 2
  --keep-days <n>                with --file: when its checkpoint expires here (default: ${DEFAULT_KEEP_DAYS}; 0 keeps
                                 it until deleted)
  --target <alias>               the org the records go into: a sandbox, a scratch org or a
                                 Developer Edition org; never a production org nor the
                                 checkpoint's own org, which rewind brings back. Into a sandbox
                                 the editor of this machine marks Staging, it asks for that org's
                                 alias, and is refused where nobody answers (--accept-staging)
  --dry-run                      say what it would create, link, leave and refuse, and write
                                 nothing
  --objects <A,B>                replay these objects alone (default: every object it holds);
                                 separate with commas, or repeat
  --exclude-object <ApiName>     leave an object out; repeat for more
  --owners same|me               same (default): a record keeps its owner where the other org has
                                 that user active — by its Id, or by its username without a
                                 sandbox's suffix —, and goes to the user who replays otherwise;
                                 me: every record to the user who replays
  --owner-map <file.json>        {"<user Id there>": "<user Id here>"}: who owns the records of
                                 each user of the checkpoint's org, an active user of the other org
  --link <Object=Field[,Field]>  link to the records of an object the other org holds with the
                                 same values of these fields as the checkpoint, masked or made
                                 unreachable by the replay or not, rather than create them; repeat
  --custom-settings              set up the custom settings the checkpoint holds too; a row the
                                 other org has already is kept, never written over
  --mask                         mask personal data as a Forge clone does: the fields the detector
                                 names (the first and last names of people among them) and those
                                 the org classifies, as the take kept it or the other org holds
                                 it, the free text redacted where it stands;
                                 required of a checkpoint of a Partial Copy, a Full or a Staging
                                 sandbox, told by its data storage and its mark
  --anonymize-everything         mask, and account and company names, an assistant's name, a name
                                 in a field such as Spouse_Name__c, the Name of a custom object
                                 whose own fields say its records are people, websites, the rest
                                 of most addresses, a person's number in a Number field such as
                                 Mobile__c and a birthdate under a name such as Born_On__c too,
                                 and in the texts the full names of the replay's other people; an
                                 External ID or a field the other org holds unique is a key: as
                                 read, and named when it holds personal data;
                                 SANDFORGE_ANONYMIZATION=everything does the same, and a value
                                 other than everything and standard is refused, exit 2
  --no-real-data                 declare that a sandbox's checkpoint taken before SandForge 1.81,
                                 which does not say which sandbox, holds no real data: replayed
                                 unmasked, the declaration kept in the audit trail
  --keep-contact-points          keep emails and phone numbers as they are (default: made
                                 unreachable, addresses in .invalid and numbers that ring nobody)
  --replay-config <file.json>    the load's part of a Frozen project's configuration: required field
                                 defaults, lookup placeholders, picklist rules, identity keys, …
  --again                        replay over what the replays before created there, deleted
                                 first; what they linked stays
  --max-records <n>              the most records it may create (default: the count of the dry run
                                 it reads first)
  --mute-automation              mute what the other org runs as the replay writes, or as --remove
                                 deletes, through its own bypass, for that run alone, as a Frozen
                                 load does; what no bypass keeps quiet still needs
                                 --accept-automation
  --accept-automation            write, or delete, although the other org runs flows, Apex
                                 triggers, processes or workflow rules as it does: named first,
                                 and without it such a replay writes nothing, exit 1
  --accept-emails                write although the other org delivers the emails what still runs
                                 sends, or would not say: without it such a replay writes nothing,
                                 exit 1
  --accept-unmask                replay even though a DataOps masking of the checkpoint's org ended
                                 on this machine since it was read, and wrote over fields the
                                 replay would set up as they were before: the dry run names them.
                                 Without it such a replay writes nothing, exit 1
                                 (REWIND_PREDATES_ERASURE). A field --mask masks, or of an object
                                 left out, asks nothing
  --accept-erased                replay even though a DataOps subject erasure of the checkpoint's
                                 org ended on this machine since it was read, or one was made in
                                 the other org: the checkpoint may still hold the person. Without
                                 it such a replay writes nothing, exit 1 (REWIND_PREDATES_ERASURE)
  --accept-unread-classification <Object>[,<Object>...]
                                 of a replay that masks, write these objects although neither the
                                 checkpoint nor the other org says how their fields are classified
                                 in Setup: a field that classification alone names as personal is
                                 written as the checkpoint holds it, and the replay says so.
                                 Without it such a replay writes nothing, exit 1
                                 (CLASSIFICATION_UNREAD). Repeatable
  --accept-staging               with --yes, replay into a sandbox marked Staging on this machine,
                                 which may hold real data, or with --remove, delete there; without
                                 it, exit 1 (STAGING_UNCONFIRMED), nothing written, and the dry run
                                 and the removal's --preview say so
  --checkpoint-first             take a checkpoint of what the replay writes in the other org
                                 before its first write: a rewind to it undoes the replay, and
                                 the work of anyone else on those objects since
  --checkpoint-keep-days <n>     the days that checkpoint is kept on this machine (default: 7)
  --checkpoint-exclude-object <ApiName>
                                 leave an object out of that checkpoint; repeat for more
  --yes                          do not ask before it writes, nor before --remove deletes; without
                                 it and with no terminal, it stops at its question, exit 2
  --verify                       verify the last replay into the other org: what it created there,
                                 counted against what it said it created
  --remove                       delete from the other org what the replays created there, children
                                 first, the checkpoint kept or not; --preview says what it would
                                 delete; --sweep deletes too what the other org's automation made
                                 for them, and --sweep-list lists it and deletes nothing;
                                 --include-changed deletes too what was changed since, or by
                                 someone else while a replay was still writing
  --sweep-late                   with --sweep: delete too what it lists as made late, refused
                                 when a run whose records nothing names (Autopilot, Frozen, a
                                 restore, a rewind, another replay, any run of the extension)
                                 wrote by then; with --sweep-list, say what it would delete
  --sweep-untied                 with --sweep: delete too what it lists as tied to nothing of
                                 the replay, refused when another run of this machine wrote to
                                 the other org meanwhile; with --sweep-list, say what it would
                                 delete
  --loaded-at <date>             with --remove: the replay it is of, by the date its lines name
                                 it by, when a call is all that is left of it; without it, the
                                 one a removal is of next
  --accept-unread-call <Object>@<date>, --accept-unread-job <id>
                                 with --remove: settle at your word, deleting nothing, a call of
                                 a replay no sweep settles, or a Bulk API job the
                                 other org can no longer be asked about, as the removal of
                                 "sandforge frozen" does. Until then a replay of the checkpoint
                                 into that org is refused. The command ends there
replays:
  --target <alias|00D…>          the replays into this org alone
Options:
  --store <dir>                  where checkpoints live (default: ~/.sandforge/checkpoints, or
                                 checkpoints/ in the folder SANDFORGE_JOURNAL_DIR names); the
                                 replays of its checkpoints are kept in it too, in .replays
  --json                         the answer alone on stdout, every other line on stderr
  --help                         this text

A production org is refused before anything is read or written, exit 1. No flag lifts it.
With View All Data and Modify All Data, the user the alias connects as sees every record and
rewinds whoever changed it; import needs both. Without them, take holds only the objects the
user has View All and Modify All on, or, for an object with no permissions of its own, on every
record it hangs from — never tasks and events, products and price books, files or custom
settings — and preview, rewind and undo read those permissions again: an object no longer held
is not read, and is left as it is; what another user deleted since stays in the recycle bin,
named; undo reverses the user's own rewind alone. A checkpoint that keeps custom settings
needs Customize Application too: View All Custom Settings reads them, never writes them.
A checkpoint holds the records' values as the org held them, personal data among them,
unencrypted, in files only you can read; on Windows, which keeps no such modes, as private as
their folder: your user profile for the default store, the folder itself for a --store or a
SANDFORGE_JOURNAL_DIR outside it. Expired checkpoints are deleted as any command starts,
each named.
list and delete read this machine alone and never contact the org. An org's checkpoints are the
ones taken under its alias or username, and the others kept of the same Organization Id.
export never writes a checkpoint unencrypted: AES-256-GCM, under a key of 52 letters and digits
shown once and kept nowhere. Anyone who has the file and its key reads every record it holds:
send the key another way than the file, and only to people who already see all data in the org.
The file does not expire: delete it once it has served. It carries neither the journals of
rewinds nor their undo, which stay on this machine.
import reads the file's header, then asks the org: another org, a production org, a user without
View All Data and Modify All Data, a file a newer SandForge made, are each refused before the key
is asked. A wrong key, or a file changed since it was exported, is refused before anything is
kept. A checkpoint kept already the same is left as it is, exit 0; another of its id is refused.
The lock against two rewinds at once is per machine: agree on who rewinds the org.
replay never reaches the checkpoint's own org. It reads the other org, then creates copies of
the checkpoint's records there, parents first, with new Ids, and changes or deletes nothing that
org holds. A checkpoint keeps no file's content: files, attachments and documents are never
replayed, each named. Owners, record types, currencies, person accounts and the standard price
book are read from the other org, and every record that does not go across as it was is said,
with why: a checkpoint taken before SandForge 1.81 keeps no record types, users or price book,
and its records get the other org's. Its created and modified dates and users are the replay's.
A replay runs its dry run first, asks, then creates no more than that dry run counted. What it
wrote is kept on this machine apart from the checkpoint (replays/ beside checkpoints/, or .replays
in the folder --store names), and --remove deletes what it created even once the checkpoint is
deleted. A checkpoint of a Partial Copy, a Full or a Staging sandbox replays masked only, but into
that sandbox refreshed; delete names the replays a checkpoint leaves in place.
rewind shows its preview and asks you to type the org's alias exactly as --org gives it before it
writes, then rewinds from that preview as it read the org: a record someone changes after it read
is left as they made it, and said. Just before its first write it asks the org what changed
since, so what the user it writes as changed while it waited for the alias is left too, and
listed as changed since the preview, exit 3, or 1 when that leaves nothing to rewind; what that
user changes after that first write is taken for the rewind's own, and rewound, but for what they
change of a record, whichever field, while a call of the rewind on it waits for the connection to
come back: rewind and undo leave it, and rewind says it changed during it, exit 4. When the org had
taken that call and only its answer was lost, what that user changed before the connection broke or
in the second after, or in one go on every record of the call, is still taken for the rewind's own.
undo says what it undoes and asks the same before it writes. It leaves what anyone changed since the rewind, but
takes a change made less than 10 seconds after the rewind's last write, by the user it wrote as,
for the rewind's own, and undoes it with it: change the record again before undo to keep it. A
take, a rewind or an undo of the org under way on this machine, in the editor or in another command
line, refuses a rewind and an undo; other runs writing to the org are not seen here, and what one
of them changes after the preview read the org is left and said the same way.
Ctrl-C stops a take between two reads, and nothing of it is kept; a second Ctrl-C ends it at once,
and leaves a checkpoint listed as never taken, until it is deleted. Ctrl-C stops a rewind or an
undo before its next call to the org, and leaves its journal: rewind again takes up from what still
differs, and undo still returns the org to how it was before the rewind. What the stopped rewind was
accepted, of the records and the automation it was asked about, is not asked again: it needs none of
those flags, and its preview names them. --accept-outside is always yours to give. A rewind stopped
before it sent anything leaves none, and the undo of the rewind before it stays offered.

A record someone changes while rewind or undo gives values back is left as they made it too: right
before each update, of 200 records at most, the org is asked again who last changed them, and
when, and the update carries that time: the org refuses, alone, a record changed since, which is
read again and judged the same way. Right before each delete, the org is asked the same: a record
someone changed since stays, named, with what it hangs from: rewind then exits 4, undo 3. A delete
takes no such time: what changes between that read and the delete, a second or two, or until a Bulk
API job reaches the record, goes to the recycle bin with it. The org signs an account as that user
when an opportunity under it comes back or is deleted: before each such call it is asked what others
changed, which stays, whoever it names since. As a check, where the org keeps the field history of
the field, rewind names a change the org let it write over, and exits 4, unless it is stopped part
way: it then does not read that history, and says so, as does the rewind that takes it up.

A record deleted since that the recycle bin no longer gives back is made again from the
checkpoint, with a new Id, once --accept-recreate says so: the lookups the checkpoint holds that
named it name the new Id, and undo deletes it again. Salesforce still lists a record emptied from
the bin as deleted, for minutes to hours, and says the bin no longer holds it only as the rewind
asks it back: such a record, with what was to come back with it, is made again then, or left
and named without --accept-recreate.
Of a record made again, a field Salesforce requires that a masking wrote over since is written with
a made-up value, unless --accept-unmask gives back what the checkpoint holds. Where none fits — a
number, a picklist, a lookup — or the field is one you stopped comparing, Salesforce refuses the
record: the dry run counts it, and says what has it made.
A record the checkpoint does not hold whose delete since deleted records of it too is
brought back for a moment with them, then deleted again with what came back with it.
A custom setting is kept only when --custom-setting names it. A rewind brings a row of one back
only once no other row holds its owner (a hierarchy: the org's default, a profile, a user) or
its name (a list): it deletes the row made since first, then brings the row back with its Id.
A checkpoint holds the files attached to its records, Salesforce Files and classic attachments:
which records each is attached to, its latest version and its size, never its content. A rewind
deletes the files attached to them since, brings back those deleted since with their links,
removes the links added since and puts back those removed since, under new Ids; a file
attached to no record of the checkpoint, a user's own or a library's, is left and counted.
Bringing files back from the recycle bin takes file storage again: a rewind or an undo that would
take more than the org has left is refused before it writes. Without Query All Files, other
users' files that no record of the checkpoint is attached to are not seen.
What a rewind cannot undo: a file deleted since and no longer in the recycle bin, whose body the
checkpoint does not hold, a file given a new version since, which keeps it, a lead converted
since, a contract activated since, a record deleted with a parent created since that Salesforce
does not undelete on its own, or with its parent of an object the checkpoint does not hold
(preview counts them); without View All Data and Modify All Data, a record another user deleted
since, and a record of an object held through what it hangs from that the recycle bin does not
show the user (preview counts them too); a field added since, deleted since, or hidden since from
the user by field-level security, which the preview tells apart and names in an object something
changed in since — in an object nothing changed in, which a rewind writes nothing to, the fields
are not checked, and the preview counts those objects; the values the org computes or keeps
itself (formulas, roll-ups, auto-numbers, created and modified dates); what left the org
(emails, callouts, outbound messages, platform events); metadata; the files of a checkpoint taken
before SandForge 1.70, which holds none. A record the org refuses to put back, or to make again,
is named by rewind, with its words.

JSON (--json), one value on stdout:
  list               [{id, name, org, organizationId, takenAt, records, bytes, expiresAt,
                       expiresSoon, binReachSince, lastRewind?, valid, why?, refreshedAt?,
                       replayWith?}]
                     (name, org, takenAt, records and bytes are null for a damaged checkpoint;
                     expiresAt is null for one kept until deleted; replayWith, of one that no
                     longer rewinds its org, the dry run of its replay)
  take               {checkpoint, requests?, estimate}: the checkpoint as kept (its
                     checkpoint.json; files?, {documents, links, anchored, readByIds?}, for one
                     that holds files); requests, {total, byPhase}, the API requests the take sent
                     the org, SOAP calls among them, byPhase.connection those that connected it;
                     estimate, what it said before reading a record
  take --estimate    {mode, objects, leftOut, estimate, refusal?, files?, customSettings?}:
                     estimate.requestsByPhase splits the requests over a take's phases as
                     requests.byPhase does: connection, guard, scope, start, counts, bin, snapshot,
                     stability;
                     files, {held, queryAllFiles, addedToPicked}; customSettings, every custom
                     setting of the org, kept or not, [{objectApiName, label, kind?, records?}],
                     kind hierarchy or list, and objects[].customSetting for one kept; {mode,
                     refusal} for a take refused before its scope is read (a production org, a
                     user without the permissions)
  preview            {checkpoint: {id, name, takenAt, org}, toDelete, toGiveBack, toBringBack,
                      toRecreate, carriers, differs, diff, estimate, automation?, emails?,
                      emailsUncounted?, deliverability?, refusal?}: carriers, the records
                     brought back for a moment and deleted again, in none of the other numbers;
                     diff, estimate
                     and automation as the extension answers them; refusal, the first a rewind
                     given no flag would meet now, of those its lines name with what lifts
                     each, as rewind --dry-run lists them: the extension's own (the org's lock,
                     a run writing, the day's API requests or emails, file storage), then an
                     acceptance it needs (NO_UNDO, RECREATE, UNSEEN, AUTOMATION,
                     EMAILS_DELIVERED, in that order); emails, one per daily limit its writes send
                     against: {limit, emails, verdict, remaining?, max?, alertsCounted?,
                     objects: [{objectApiName, write, records, perRecord, sentBy}]};
                     emailsUncounted, what sends emails as it writes that could not be read — a
                     flow whose definition was refused, or a managed package hides — its
                     emails not counted, which --accept-automation covers; deliverability,
                     when something that still runs may send an email: {reading: {level: all
                     or withheld} or {unread}, senders: [{objectApiName, kind, name, why,
                     hiddenByPackage?}]},
                     which --accept-emails answers for all and unread;
                     diff.objects[].schemaDrift, of an object whose fields changed since:
                     {removed, added, changed, hidden?, uncertain?: {fields, reason?}}, removed
                     the custom fields deleted since, hidden those field-level security hides
                     from the user, uncertain those the org would not say which of;
                     diff.described, {first, later}, the objects it described again, asked
                     whether their fields changed since the take: first those something moved
                     in, later those nothing moved in that hold fewer records than the
                     checkpoint; diff.fieldsNotChecked, the objects nothing changed in whose
                     fields it did not describe: a rewind writes nothing there, and a field
                     deleted or hidden since in one of them is not known; diff.files,
                     for a checkpoint that holds files: {unlink, relink, updateLinks,
                     outsideAdded, outsideDeleted, storage: {bringBack, remaining?, undo},
                     blindSpot?}, the links to remove, put back and give their sharing back, the
                     files left, and file storage in bytes; diff.access, {kind, requests?}, org
                     for a user with View All Data and Modify All Data, perObject for one read
                     object by object, with the API requests that read; diff.unseen, read
                     object by object: [{objectApiName, children, records}], of the records to
                     delete of an object, the objects whose records their delete deletes too,
                     out of the user's sight; diff.objects[].platformRows, [{objectApiName,
                     count, parents}], of the records to delete, the posts of their creation and
                     changes no one answered, and the reports of the org's duplicate rules, which
                     are deleted with them and need no --accept-outside; with --object, objects, the
                     objects named, and selection, {objects, acts: [{objectApiName, picked,
                     toDelete, withParent?, toGiveBack, toBringBack, toRecreate}], left:
                     [{objectApiName, reason, count}], needs: [{objectApiName, records}],
                     undoCannot}, what a rewind of them alone would do and leave — withParent, of
                     toDelete, the records that go with a record it deletes, of an object named or
                     not; reason needsUnpickedParent, heldByUnpicked, outsideNotAccepted, holdsLeft,
                     contactKept or keyTaken — and the objects to add; the numbers, differs and
                     estimate are then the rewind's of those objects, diff the whole diff; of a
                     checkpoint of picked objects whose records outside it were made since under
                     records a rewind would delete, kept: [{objectApiName, reason, count}], what
                     a rewind without --accept-outside keeps for them — reason
                     outsideNotAccepted, holdsLeft or contactKept —, the numbers then those of
                     what it writes, differs the whole diff's (preview previews that rewind)
  rewind --dry-run   as preview, with wouldBeRefused: ["refused (CODE): message"] and
                     wouldBeRefusedCodes: ["CODE"], one for each refusal a rewind with these
                     flags would meet, in order; wouldEnd: "partial" or "failure" when it is known
                     to leave records that still differ; asked to mute, emails and deliverability are
                     of what still runs, with mutedAutomation and mutePlan
  rewind             {checkpoint: {id, name, takenAt, org}, rewindId, status, deleted, givenBack,
                      broughtBack, recreated (each {planned, done, left}), cannotUndo: [{object,
                      reason, count}], carriers?: [{object, count}], draftsLeft?: [{object,
                      count, ids}], undo?: {until, cannot: [{object, count, reason?}]}, verify:
                      {differences, stable, passes, notCompared}, residual: [{object, reason,
                      by?, byName?, count, ids, message?}], writtenOver?: [{object, by, byName?,
                      count, ids}], historyUnread?: [object], unread: [{object, reason}],
                      objects: [{object, deleted, givenBack, broughtBack, refused}],
                      apiRequests: {used, leftToday, byPhase, estimated?}, result}:
                     status success, partial, unstable, failure or cancelled; result as the
                     extension answers it; apiRequests.used, every request the command sent the
                     org, byPhase naming them: connection, those that connected it; preview;
                     checks, what the rewind read again before its first write; writes, those from
                     that write on, its reads after them included; estimated, about how many its
                     preview said of the last two; residual's ids, the first 50 of each, and its
                     reason refused, with message: a value of the checkpoint the org no longer
                     takes among them, the record's other values given back; undo.cannot's reason
                     deletedBeforeParent: deleted before a record they point at, which the
                     rewind deleted next; broughtBack counts what came back with a record it
                     brought back, a contact with its account or a task with its email, which
                     result.cameBackAlong counts alone; carriers, of what it brought back and deleted, the
                     records brought back for a moment;
                     typedSinceStop?: [{object, count}], of a rewind stopped part way and taken
                     up, the records it had given back that someone changed in between: what they
                     typed is kept, for its undo to give back;
                     draftsLeft, of a rewind stopped part way, the orders and contracts it made
                     again as drafts and had not given their status back yet, by their new Ids;
                     writtenOver, what someone changed in the second before the rewind wrote the
                     record, as its field history tells; historyUnread, the objects whose field
                     history was not read, or not for every record updated: the rewind was
                     stopped first, takes up one that was, or the org refused the read;
                     files?: {unlinked, relinked, linksUpdated, linksRefused}, the links between
                     files and records it wrote, when it wrote one; maskingsTold?, a sentence
                     for each masking sandforge dataops left stopped that masks again, once
                     resumed, records this rewind put back; with --object, limitedTo,
                     the objects named, and notRewound, {objects, records}, the objects not
                     named that still differ and their records that do, which the status
                     does not count
  undo               as rewind, without recreated, cannotUndo, carriers, draftsLeft and undo,
                     with carriedAlone?: [{object, count}], the records sent back to the
                     recycle bin on their own that had gone there with a record the rewind
                     brought back for a moment; of what it kept (keptChanged), keptChangedDuring,
                     what someone else changed while the rewind was still writing, and
                     keptAsChanged?: [{object, count, records: [{id, by?}]}], the first fifty
                     per object of all it kept so, each with the user who last changed it, by
                     left out where the org does not say, or an undo dated it since; and
                     redatedByAutomation, what it undid that a user it reads as the org's
                     automation changed then; the users of both named in result.userNames;
                     typedSinceStop, the records that hold what was typed so;
                     residual's reason kept, with message: what it left in the org for the
                     records that hang from it, or as they could not be read; result.deleted
                     counts every record it left, each under why
  delete             {deleted: [id], kept: [id], replaysInPlace?}: replaysInPlace, as replays
                     lists them, those of the checkpoints deleted that left records in their org
  replay             {command, action, dryRun, checkpoint: {id, name, organizationId, takenAt,
                      tier, annex}, target: {alias, organizationId}, choices?, file?, plan?,
                      replay?: {records, owners, recordTypes, notReplayed, filesLeft,
                      lookupsEmptied, refused, fieldsNotInTarget, customSettings?, currencies,
                      standardPricebook?, masked, contactPoints, archivedActivities?,
                      degraded, auditDates, storage?, changedSince?, requests}, result?,
                      removal?, objects?,
                      status?, verdict?, mapping?, refusals?, refusalCodes?, refused?, error?,
                      mutedAutomation?, mutePlan?, checkpointFirst?, removeWith, ended?, exit}:
                     plan, result and removal as a Frozen load and its removal answer them;
                     changedSince, of a checkpoint read before a DataOps masking or erasure of
                     its org, or of an erasure in the org replayed into: {maskedSince?:
                     {fields, at, givenBack?}, erasedSince?: {objects, at}, erasedInTarget?:
                     {objects, at}, refusal?: {code, message}}, refusal until it is accepted;
                     objects, status, verdict and refusals as a Frozen step gives them; error,
                     {code, message}, why a dry run that nothing refused came to no plan, or
                     what ended a replay once it had created records: status is failure
                     then, objects what it had written of each
  replays            [{checkpointId, checkpointName?, sourceOrganizationId, takenAt?, target:
                      {organizationId, name?}, choices?, replayedAt?, inPlace, inPlaceByObject,
                      removed?, removeWith}]
  export             {checkpoint: {id, name, takenAt, org}, file, bytes, sha256, records, objects,
                      keyShown}: keyShown, whether a new key was drawn and shown on stderr; never
                     the key itself
  import             {outcome, checkpoint: {id, name, takenAt, org}, records, objects, expiresAt,
                      warnings}: outcome imported, or alreadyKept for the same checkpoint kept here
                     already
  refused or failed  {refusal: {code, message}}; a rewind or an undo refused before it wrote
                     for more than one reason adds wouldBeRefused and wouldBeRefusedCodes, as
                     rewind --dry-run gives them: every refusal, the first among them, each other
                     also on a line of its own, refused (CODE): message
  A bad command line (exit 2) answers {tool, exitCode, refused: {code, message}}, as every
  script's failure it prints no JSON for: refused, not refusal.

replay ends as a Frozen load ends: 0 its dry run said, or the replay done and verified; 1 refused
before it wrote (REPLAY_SAME_ORG, REPLAY_REAL_DATA, REPLAY_COPY_UNKNOWN, REPLAY_TOO_MANY,
REPLAY_NOTHING, a target refused, what it runs or sends unanswered, what DataOps masked or erased
since not accepted: REWIND_PREDATES_ERASURE, objects it masks whose classification no org gave:
CLASSIFICATION_UNREAD; with --yes, a sandbox marked Staging without
--accept-staging: STAGING_UNCONFIRMED; with --again, records of the replays before it
someone changed since: REPLACE_LEAVES_RECORDS) or failed; 2 a bad line or a question with no
terminal; 3 done with records refused or left, or its verification PARTIAL.
Exit codes: 0 done (take: every record of its objects is kept; rewind and undo: read again, the
org matches among the objects and fields compared — with --object, among the objects named,
whatever still differs in the others; preview and list answered, rewind --dry-run whose rewind
would go and is known to leave nothing that differs;
delete: every checkpoint named is deleted; export: the file is written; import: the checkpoint is
kept, or was already); 1 refused before it read or wrote, or a rewind --dry-run or a take
--estimate whose rewind or take would be (a production org,
missing permissions, automation without --accept-automation, emails the org delivers or would not
say it withholds without --accept-emails (refusal code EMAILS_DELIVERED), deletions undo could not
bring back without --accept-no-undo, records to make again with new Ids without --accept-recreate,
deletions that would also delete records the user is not proven to see without --accept-unseen,
with --yes a rewind or an undo that deletes in a sandbox marked Staging without --accept-staging,
more than --max-total records, more records to rewind than --max-records, people working in the org
in the hour before with --refuse-when-active, more API requests or emails than the org has left
today, files to bring back taking more file storage than it has left, a checkpoint of
the org before a refresh or of an expired scratch org, a SandForge run writing to it; an import
of another org's file, with the wrong key, of a file changed since its export), or nothing
done; 2 a bad command line, a --checkpoint name several checkpoints
have, an --object the checkpoint does not hold,
rewind or undo with --yes and no checkpoint named, or a question with no terminal (give
--yes; import's key: --key-env); 3 partial (rewind and undo: records still differ, each said
with why; rewind --dry-run: the rewind is known to leave some, said last;
undo: records someone changed before it wrote them, kept as they made them; with
--fail-on-change, the org differs: records to delete, give back, bring back or make again,
links between files and records to remove, put back or give their sharing back, records the rewind
cannot undo or the checkpoint does not hold although they are dated before it, files added or
deleted since that no record of it is attached to, a field it compares deleted or hidden since in an
object something moved in, an object that could not be read; delete: some were kept, each said with
why); 4 unstable (rewind: someone else changed records during it: left as they made them, or, in the
second before an update, maybe written over and named; undo: someone else changed records it had
given back, before it read them again); 130, 143, 129 Ctrl-C, SIGTERM or SIGHUP stopped it — run
rewind again: it takes up from what still differs, and undo still reaches the state before it.
`;

// ─── The command line ────────────────────────────────────────────────────────

/** What the tool does, as its first word names it. */
const COMMANDS = [
  'take',
  'list',
  'preview',
  'rewind',
  'undo',
  'delete',
  'export',
  'import',
  'replay',
  'replays',
] as const;
type Command = (typeof COMMANDS)[number];

const isCommand = (word: string): word is Command => (COMMANDS as readonly string[]).includes(word);

/** The flags of every command. */
const COMMON: Pick<CommandFlags, 'switches' | 'values'> = {
  switches: ['--json'],
  values: ['--org', '--store'],
};

/** What each command reads of its line, after its own word. */
const FLAGS: Readonly<Record<Command, CommandFlags>> = {
  take: {
    words: 1,
    switches: [...COMMON.switches, '--estimate'],
    values: [
      ...COMMON.values,
      '--name',
      '--object',
      '--exclude-object',
      '--custom-setting',
      '--ignore-field',
      '--max-total',
      '--keep-days',
    ],
  },
  list: { words: 1, ...COMMON },
  preview: {
    words: 1,
    switches: [...COMMON.switches, '--fail-on-change'],
    values: [...COMMON.values, '--checkpoint', '--object', ACCEPT_UNREAD_JOB],
  },
  rewind: {
    words: 1,
    switches: [
      ...COMMON.switches,
      '--dry-run',
      '--accept-automation',
      '--accept-emails',
      '--mute-automation',
      '--accept-no-undo',
      '--accept-recreate',
      '--accept-outside',
      '--accept-unseen',
      '--accept-unmask',
      '--accept-erased',
      '--accept-staging',
      '--refuse-when-active',
      '--yes',
    ],
    values: [
      ...COMMON.values,
      '--checkpoint',
      '--ignore-field',
      '--object',
      '--max-records',
      MASKING_STORE,
      ACCEPT_UNREAD_JOB,
    ],
  },
  undo: {
    words: 1,
    switches: [
      ...COMMON.switches,
      '--accept-automation',
      '--accept-emails',
      '--mute-automation',
      '--accept-unmask',
      '--accept-erased',
      '--accept-staging',
      '--yes',
    ],
    values: [...COMMON.values, '--checkpoint', MASKING_STORE, ACCEPT_UNREAD_JOB],
  },
  delete: {
    words: 1,
    switches: [...COMMON.switches, '--all', '--yes'],
    values: [...COMMON.values, '--checkpoint'],
  },
  export: {
    words: 1,
    switches: COMMON.switches,
    values: [...COMMON.values, '--checkpoint', '--out', '--key-env'],
  },
  import: {
    words: 1,
    switches: COMMON.switches,
    values: [...COMMON.values, '--file', '--key-env', '--keep-days'],
  },
  // A replay reads its checkpoint, its file, the other org, its choices and
  // the gates of the load it runs; `--org` is none of them: its org is not reached.
  replay: {
    words: 1,
    switches: [
      '--json',
      '--dry-run',
      '--verify',
      '--remove',
      '--preview',
      '--sweep',
      '--sweep-list',
      '--sweep-late',
      '--sweep-untied',
      '--include-changed',
      '--custom-settings',
      '--mask',
      '--anonymize-everything',
      '--keep-contact-points',
      '--no-real-data',
      '--again',
      '--mute-automation',
      '--accept-automation',
      '--accept-emails',
      '--accept-unmask',
      '--accept-erased',
      '--accept-staging',
      '--yes',
      ...CHECKPOINT_FIRST_FLAGS.switches,
    ],
    values: [
      '--store',
      '--checkpoint',
      '--from',
      '--file',
      '--key-env',
      '--keep-days',
      '--target',
      '--objects',
      '--exclude-object',
      '--owners',
      '--owner-map',
      '--link',
      '--replay-config',
      '--max-records',
      ACCEPT_UNREAD_CLASSIFICATION,
      LOADED_AT,
      ...ACCEPT_FLAGS,
      ...CHECKPOINT_FIRST_FLAGS.values,
    ],
  },
  replays: { words: 1, switches: ['--json'], values: ['--store', '--target'] },
};

/** The flag that gave each field of a take's request, as a refusal of it names it. */
const FLAG_OF_FIELD: Readonly<Record<string, string>> = {
  name: '--name',
  objects: '--object',
  excluded: '--exclude-object',
  customSettings: '--custom-setting',
  ignoredFields: '--ignore-field',
  maxTotal: '--max-total',
  keepDays: '--keep-days',
};

/** What a take of the org is asked, as the page asks it, but for the org's id. */
export interface TakeAsked {
  name: string;
  mode: CheckpointScopeMode;
  objects?: string[];
  excluded?: string[];
  customSettings?: CheckpointCustomSettings;
  ignoredFields?: string[];
  maxTotal?: number;
  keepDays: number;
}

interface CommonArgs {
  /** Where the checkpoints live, absolute. */
  storeRoot: string;
  /** Set when --store named it: what the store keeps beside its checkpoints is kept in it too. */
  storeNamed?: true;
  json: boolean;
}

/** What a preview, a rewind and an undo are given alike. */
type ActArgs = CommonArgs & AcceptedJobArgs;

/** What a rewind and an undo are, which give values back. */
type WriteArgs = ActArgs & MaskingStoresArgs;

/** The jobs a line says have ended, as its requests carry them. */
const jobsAccepted = ({ acceptUnreadJobs }: AcceptedJobArgs): AcceptedJobArgs =>
  acceptUnreadJobs ? { acceptUnreadJobs } : {};

/** Everything the command line settled. */
export type CliArgs =
  | (CommonArgs & { command: 'take'; org: string; take: TakeAsked; estimate: boolean })
  | (CommonArgs & { command: 'list'; org?: string })
  | (ActArgs & {
      command: 'preview';
      org: string;
      checkpoint: string;
      failOnChange: boolean;
      /** The objects a rewind would be limited to; every object when none. */
      objects: string[];
    })
  | (WriteArgs & {
      command: 'rewind';
      org: string;
      checkpoint: string;
      /** The objects the rewind is limited to; every object when none. */
      objects: string[];
      dryRun: boolean;
      acceptAutomation: boolean;
      /** Send the emails what still runs as it writes sends, where the org delivers them. */
      acceptEmails: boolean;
      /** Mute the org's automation for the rewind, through its own bypass. */
      muteAutomation: boolean;
      acceptNoUndo: boolean;
      acceptRecreate: boolean;
      acceptOutside: boolean;
      acceptUnseen: boolean;
      /** Give back the fields a masking of DataOps wrote over since the checkpoint. */
      acceptUnmask: boolean;
      /** Rewind even though a subject erasure of DataOps ended since the checkpoint. */
      acceptErased: boolean;
      /** What Production Guard asks before a write to a sandbox marked Staging, answered for `yes`. */
      acceptStaging: boolean;
      /** The most records it may delete, give back, bring back and make again, all together. */
      maxRecords?: number;
      /** Refused when people other than its own writers changed the org in the hour before. */
      refuseWhenActive: boolean;
      /** Fields, `Object.Field`, to stop comparing from now on. */
      ignoreFields: string[];
      yes: boolean;
    })
  | (WriteArgs & {
      command: 'undo';
      org: string;
      /** Absent: the checkpoint the org's last rewind went back to. */
      checkpoint?: string;
      acceptAutomation: boolean;
      /** Send the emails what still runs as it writes sends, where the org delivers them. */
      acceptEmails: boolean;
      /** Mute the org's automation for the undo, through its own bypass. */
      muteAutomation: boolean;
      /** Undo even though it brings back values a masking of DataOps wrote over since the rewind. */
      acceptUnmask: boolean;
      /** Undo even though a subject erasure of DataOps ended since the rewind. */
      acceptErased: boolean;
      /** As for a rewind. */
      acceptStaging: boolean;
      yes: boolean;
    })
  | (CommonArgs & {
      command: 'delete';
      org: string;
      /** Absent with --all. */
      checkpoint?: string;
      all: boolean;
      yes: boolean;
    })
  | (CommonArgs & {
      command: 'export';
      org: string;
      checkpoint: string;
      /** The file to write, absolute. */
      out: string;
      /** The variable that holds the key; a new key is drawn without it. */
      keyEnv?: string;
    })
  | (CommonArgs & {
      command: 'import';
      org: string;
      /** The file to import, absolute. */
      file: string;
      /** The variable that holds the key; it is asked on the terminal without it. */
      keyEnv?: string;
      keepDays: number;
    })
  | (CommonArgs & { command: 'replay'; replay: ReplayAsked })
  | (CommonArgs & {
      command: 'replays';
      /** One org's replays: those into it, by its alias or its Organization Id. */
      target?: string;
    });

/** An object's API name, as `--object` takes one. */
const OBJECT_API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** Stop the command, exit 2, on a line it cannot read: said on stderr, nothing on stdout. */
function refuseLine(line: string): never {
  process.stderr.write(`${saidLines(line)}\n`);
  process.exit(2);
}

/** A checkpoint not given a name: the date and time, as the page prefills its field. */
export function defaultName(now: Date): string {
  const at = now.toISOString();
  return `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;
}

/**
 * Read the command line, or stop, exit 2, on one that cannot be read. A
 * take's request is checked here with the rules its handler checks it by, so
 * a name, an object or a field it would refuse is said before any org is
 * reached.
 */
export function parseArgs(argv: readonly string[], now: Date = new Date()): CliArgs {
  const args = argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(HELP);
    process.exit(0);
  }
  const command = args[0];
  if (command === undefined || command.startsWith('-')) {
    return refuseLine(
      'Name the command first: take, list, preview, rewind, undo, delete, export, import, ' +
        'replay or replays. Run with --help.',
    );
  }
  if (!isCommand(command)) {
    return refuseLine(
      `"${command}" is not a command of sandforge checkpoint: take, list, preview, rewind, undo, ` +
        'delete, export, import, replay or replays. Nothing was run. Run with --help.',
    );
  }
  // A misspelt flag, or `--org=ALIAS`, would be dropped without a word.
  refuseUnreadArguments(args, FLAGS[command]);

  const values = (flag: string): string[] => {
    const out: string[] = [];
    for (let at = 1; at < args.length; at++) {
      if (args[at] !== flag) continue;
      const value = args[at + 1];
      if (value === undefined || value.startsWith('--')) {
        return refuseLine(`${flag} wants a value.`);
      }
      out.push(value);
      at++;
    }
    return out;
  };
  // One org, one name: a second one would be taken for the first without a word.
  const single = (flag: string): string | undefined => {
    const given = values(flag);
    if (given.length > 1) refuseLine(`${flag} is given ${given.length} times: give it once.`);
    return given[0];
  };
  const wholeNumber = (flag: string): number | undefined => {
    const value = single(flag);
    if (value === undefined) return undefined;
    if (!/^\d{1,15}$/.test(value)) refuseLine(`${flag} takes a whole number, not "${value}".`);
    return Number(value);
  };
  const store = single('--store');
  const common: CommonArgs = {
    storeRoot: store !== undefined ? resolve(store) : defaultCheckpointStoreRoot(),
    ...(store !== undefined ? { storeNamed: true as const } : {}),
    json: args.includes('--json'),
  };
  const org = single('--org');
  const orgNamed = (): string => org ?? refuseLine(`${command} needs --org. Run with --help.`);
  // A rewind or an undo that does not ask is told which checkpoint it acts
  // on: `latest` could be one taken since, by someone else.
  const namedForYes = (checkpoint: string | undefined): void => {
    if (!args.includes('--yes')) return;
    if (checkpoint === undefined) {
      refuseLine(
        `${command} --yes needs --checkpoint <id|name>: one that does not ask is told which ` +
          'checkpoint it acts on. Nothing was run.',
      );
    }
    if (checkpoint === 'latest') {
      refuseLine(
        `${command} --yes needs the checkpoint named by its id or its name, not latest: a ` +
          'checkpoint taken since would be the one it acts on. Nothing was run.',
      );
    }
  };

  // The objects a rewind is limited to, each once, by API name.
  const objectsNamed = (): string[] => {
    const named = values('--object');
    const bad = named.find((name) => !OBJECT_API_NAME.test(name));
    if (bad !== undefined) refuseLine(`--object takes an object's API name, not "${bad}".`);
    return named.filter(
      (name, at) => named.findIndex((other) => other.toLowerCase() === name.toLowerCase()) === at,
    );
  };

  switch (command) {
    case 'list':
      return { ...common, command, ...(org !== undefined ? { org } : {}) };
    case 'replay':
      return { ...common, command, replay: parseReplay(args, refuseLine) };
    case 'replays':
      return { ...common, command, ...parseReplays(args, refuseLine) };
    case 'take': {
      const named = orgNamed();
      const objects = values('--object');
      const excluded = values('--exclude-object');
      // `all` names every custom setting of the org, those named beside it among them.
      const settings = values('--custom-setting');
      const customSettings = settings.includes('all') ? ('all' as const) : settings;
      const ignoredFields = values('--ignore-field');
      const maxTotal = wholeNumber('--max-total');
      const take: TakeAsked = {
        name: single('--name') ?? defaultName(now),
        mode: objects.length > 0 ? 'picked' : 'everything',
        ...(objects.length > 0 ? { objects } : {}),
        ...(excluded.length > 0 ? { excluded } : {}),
        ...(customSettings.length > 0 ? { customSettings } : {}),
        ...(ignoredFields.length > 0 ? { ignoredFields } : {}),
        ...(maxTotal !== undefined ? { maxTotal } : {}),
        keepDays: wholeNumber('--keep-days') ?? DEFAULT_KEEP_DAYS,
      };
      const checked = checkpointTakePayloadSchema.safeParse({ ...take, orgId: 'command-line' });
      if (!checked.success) {
        const issue = checked.error.issues[0];
        const field = String(issue?.path[0] ?? '');
        return refuseLine(
          `${FLAG_OF_FIELD[field] ?? field}: ${issue?.message ?? 'not read'}. Nothing was run.`,
        );
      }
      return {
        ...common,
        command,
        org: named,
        // The name as the take keeps it: without the spaces around it.
        take: { ...take, name: checked.data.name },
        estimate: args.includes('--estimate'),
      };
    }
    case 'preview':
      return {
        ...common,
        command,
        org: orgNamed(),
        checkpoint: single('--checkpoint') ?? 'latest',
        failOnChange: args.includes('--fail-on-change'),
        objects: objectsNamed(),
        ...acceptedJobArgsOf(args),
      };
    case 'rewind': {
      const named = orgNamed();
      const checkpoint = single('--checkpoint');
      namedForYes(checkpoint);
      const ignoreFields = values('--ignore-field');
      const checked = checkpointIgnoredFieldsSchema.safeParse(ignoreFields);
      if (!checked.success) {
        return refuseLine(
          `--ignore-field: ${checked.error.issues[0]?.message ?? 'not read'}. Nothing was run.`,
        );
      }
      // A bound of none would refuse every rewind that writes: as a Rewind step's, one or more.
      const maxRecords = wholeNumber('--max-records');
      if (maxRecords === 0) {
        refuseLine('--max-records takes a whole number of 1 or more, not "0". Nothing was run.');
      }
      return {
        ...common,
        command,
        org: named,
        checkpoint: checkpoint ?? 'latest',
        objects: objectsNamed(),
        dryRun: args.includes('--dry-run'),
        acceptAutomation: args.includes('--accept-automation'),
        acceptEmails: args.includes('--accept-emails'),
        muteAutomation: args.includes('--mute-automation'),
        acceptNoUndo: args.includes('--accept-no-undo'),
        acceptRecreate: args.includes('--accept-recreate'),
        acceptOutside: args.includes('--accept-outside'),
        acceptUnseen: args.includes('--accept-unseen'),
        acceptUnmask: args.includes('--accept-unmask'),
        acceptErased: args.includes('--accept-erased'),
        acceptStaging: args.includes('--accept-staging'),
        ...(maxRecords !== undefined ? { maxRecords } : {}),
        refuseWhenActive: args.includes('--refuse-when-active'),
        ignoreFields,
        ...maskingStoreArgsOf(args),
        ...acceptedJobArgsOf(args),
        yes: args.includes('--yes'),
      };
    }
    case 'undo': {
      const named = orgNamed();
      const checkpoint = single('--checkpoint');
      namedForYes(checkpoint);
      return {
        ...common,
        command,
        org: named,
        ...(checkpoint !== undefined ? { checkpoint } : {}),
        ...maskingStoreArgsOf(args),
        ...acceptedJobArgsOf(args),
        acceptAutomation: args.includes('--accept-automation'),
        acceptEmails: args.includes('--accept-emails'),
        muteAutomation: args.includes('--mute-automation'),
        acceptUnmask: args.includes('--accept-unmask'),
        acceptErased: args.includes('--accept-erased'),
        acceptStaging: args.includes('--accept-staging'),
        yes: args.includes('--yes'),
      };
    }
    case 'delete': {
      const named = orgNamed();
      const checkpoint = single('--checkpoint');
      const all = args.includes('--all');
      if (all && checkpoint !== undefined) {
        refuseLine('Give --checkpoint or --all, not both.');
      }
      return {
        ...common,
        command,
        org: named,
        ...(all ? {} : { checkpoint: checkpoint ?? 'latest' }),
        all,
        yes: args.includes('--yes'),
      };
    }
    case 'export': {
      const named = orgNamed();
      const out = single('--out') ?? refuseLine('export needs --out <file>. Run with --help.');
      const keyEnv = keyVariable(single('--key-env'));
      return {
        ...common,
        command,
        org: named,
        checkpoint: single('--checkpoint') ?? 'latest',
        out: resolve(out),
        ...(keyEnv !== undefined ? { keyEnv } : {}),
      };
    }
    case 'import': {
      const named = orgNamed();
      const file = single('--file') ?? refuseLine('import needs --file <file>. Run with --help.');
      const keyEnv = keyVariable(single('--key-env'));
      return {
        ...common,
        command,
        org: named,
        file: resolve(file),
        ...(keyEnv !== undefined ? { keyEnv } : {}),
        keepDays: wholeNumber('--keep-days') ?? DEFAULT_KEEP_DAYS,
      };
    }
  }
}

/**
 * The name of the variable `--key-env` gives, or a refusal of the line: it
 * names a variable, never holds the key, which a shell's history and the
 * list of processes would keep.
 */
function keyVariable(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  // A key typed without its dashes is a name a variable could have: it is refused all the same.
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name) || parseArchiveKey(name) !== undefined) {
    // What was given is not repeated: it may be the key itself.
    return refuseLine(
      '--key-env takes the name of an environment variable that holds the key, never the key: ' +
        'a key on the command line stays in the shell’s history and the list of processes. ' +
        'Nothing was run.',
    );
  }
  return name;
}

// ─── Which checkpoints are an org's, and which one is meant ──────────────────

/** Whether two Organization Ids name one org: the 15-character id and its 18-character form alike. */
function sameOrganization(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && a.length >= 15 && a.slice(0, 15) === b.slice(0, 15);
}

/**
 * The checkpoints of the org `org` names, read from this machine alone: those
 * taken under that alias or username, and every other one filed under the
 * Organization Id of one of them, or under `organizationId` once the org has
 * answered — a checkpoint taken in the editor under another alias, a damaged
 * one whose file no longer says whose it is.
 */
export function checkpointsOf(
  entries: readonly CheckpointListEntry[],
  org: string,
  organizationId?: string,
): CheckpointListEntry[] {
  const orgs = organizationId !== undefined ? [organizationId] : [];
  for (const entry of entries) {
    const of = entry.checkpoint?.org;
    if (of === undefined) continue;
    if (of.alias === org || of.username.toLowerCase() === org.toLowerCase()) {
      orgs.push(entry.organizationId);
    }
  }
  return entries.filter((entry) => orgs.some((id) => sameOrganization(id, entry.organizationId)));
}

/** Where a checkpoint not in the folder read may be kept, and how it is read there. */
const ELSEWHERE_WORDS =
  'One kept in another folder is read with --store <folder>, or with SANDFORGE_JOURNAL_DIR set ' +
  'as when it was taken — in a CI job, a folder its cache restores; one taken on another machine ' +
  'comes here by export there, then import here.';

/**
 * Where a checkpoint the command did not find may be kept, and how each place
 * is read: "No checkpoint … is kept on this machine" was said of one kept in
 * another folder, or on the CI runner whose cache was not restored.
 */
function notKeptWords(orgName: string): string {
  return `"${commandOf('checkpoint')} list --org ${orgName}" names those it holds. ${ELSEWHERE_WORDS}`;
}

/** Which checkpoint `--checkpoint` means, or why none or more than one. */
export type Resolution =
  | { entry: CheckpointListEntry }
  | { none: string }
  /** A name several checkpoints have: the line must say which. */
  | { ambiguous: string };

/**
 * The checkpoint `asked` names: by its id, wherever it is kept; `latest`, the
 * org's newest; else the org's one of that name.
 *
 * @param all - Every checkpoint kept, newest first.
 * @param ofOrg - The org's, newest first.
 */
export function resolveCheckpoint(
  all: readonly CheckpointListEntry[],
  ofOrg: readonly CheckpointListEntry[],
  asked: string,
  orgName: string,
): Resolution {
  if (checkpointIdSchema.safeParse(asked).success) {
    const entry = all.find((candidate) => candidate.checkpointId === asked);
    return entry
      ? { entry }
      : { none: `No checkpoint ${asked} is kept in the folder read. ${notKeptWords(orgName)}` };
  }
  if (asked === 'latest') {
    const entry = ofOrg[0];
    return entry
      ? { entry }
      : {
          none: `No checkpoint of ${orgName} is kept in the folder read. ${notKeptWords(orgName)}`,
        };
  }
  const named = ofOrg.filter((entry) => entry.checkpoint?.name === asked);
  if (named.length === 1) return { entry: named[0] };
  if (named.length === 0) {
    return {
      none:
        `No checkpoint of ${orgName} named '${asked}' is kept in the folder read. ` +
        notKeptWords(orgName),
    };
  }
  return {
    ambiguous:
      `${named.length} checkpoints of ${orgName} are named '${asked}': give the id of the one ` +
      `you mean with --checkpoint (${named.map((entry) => entry.checkpointId).join(', ')}).`,
  };
}

/** Why a checkpoint listed cannot be previewed, as a refusal says it, with its code. */
export function invalidRefusal(entry: CheckpointListEntry): CheckpointRefusalLike | undefined {
  if (entry.valid) return undefined;
  const name = entry.checkpoint ? `'${entry.checkpoint.name}'` : entry.checkpointId;
  switch (entry.why) {
    case 'damaged':
      return {
        code: 'DAMAGED',
        message: `The file of checkpoint ${entry.checkpointId} cannot be read: it can only be deleted.`,
      };
    case 'taking':
      return {
        code: 'TAKING',
        message: `The checkpoint ${name} is being taken, or its take never ended: it can be previewed once taken, or deleted.`,
      };
    case 'failed':
      return {
        code: 'FAILED',
        message: `The take of checkpoint ${name} failed: it can only be deleted.`,
      };
    case 'refreshed':
      return {
        code: 'OTHER_ORG',
        message:
          `This sandbox was refreshed${entry.refreshedAt ? ` on ${when(entry.refreshedAt)}` : ''}: ` +
          `it is another org now, and the checkpoint ${name} is of the org before it. It no ` +
          `longer rewinds. ${replayWords(entry)}`,
      };
    case 'scratchExpired':
      return {
        code: 'SCRATCH_EXPIRED',
        message:
          `The scratch org of checkpoint ${name} has expired: its checkpoints no longer rewind ` +
          `it. ${replayWords(entry)}`,
      };
    default:
      return { code: 'INVALID', message: `The checkpoint ${name} cannot be previewed.` };
  }
}

/**
 * The command that replays a checkpoint that no longer rewinds its org, as a
 * line gives it: into the sandbox its org became once refreshed, by the alias
 * it still answers to; into an org to name, of a scratch org expired. Masked
 * when its org may have held real data, as the panel ticks it. Its dry run
 * first: it writes nothing.
 */
export function replayCommandFor(entry: CheckpointListEntry): string {
  const org = entry.checkpoint?.org;
  const target =
    entry.why === 'refreshed' && org !== undefined ? (org.alias ?? org.username) : '<alias>';
  const mask = org !== undefined && sourceDataOf(org).kind !== 'free' ? ' --mask' : '';
  return `${replayCommandOf(entry.checkpointId, target)}${mask} --dry-run`;
}

/** What sets a checkpoint that no longer rewinds its org up again in another, and the command. */
function replayWords(entry: CheckpointListEntry): string {
  return `${CHECKPOINT_REPLAY_FOR_ANOTHER_ORG.replace(/\.$/, '')}: ${replayCommandFor(entry)}`;
}

/** Whether a checkpoint listed no longer rewinds its org, and still replays into another. */
function replaysOnly(entry: CheckpointListEntry): boolean {
  return !entry.valid && (entry.why === 'refreshed' || entry.why === 'scratchExpired');
}

/** A refusal said by the command line, beside the ones the extension answers with. */
export interface CheckpointRefusalLike {
  code: string;
  message: string;
  /** Of a take past its limit, the least limit it is not refused at. */
  holdingLimit?: number;
  /** Of a refusal that waiting ends, when the same line may go, by this machine's clock. */
  retryAt?: string;
  /** Of the calls it waits for, the Bulk API jobs the org cannot be asked about. */
  unreadJobs?: string[];
  /** What DataOps did since that refuses it, by a code and names (`REWIND_PREDATES_ERASURE`). */
  reasons?: CheckpointRefusalReason[];
}

// ─── Words ───────────────────────────────────────────────────────────────────

const count = (n: number): string => n.toLocaleString('en-US');

/** An instant as the lines say it: `2026-10-22 14:05 UTC`. */
function when(iso: string): string {
  const at = new Date(Date.parse(iso)).toISOString();
  return `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;
}

/** An instant to the second, for the moments a checkpoint is of. */
function whenExactly(iso: string): string {
  const at = new Date(Date.parse(iso)).toISOString();
  return `${at.slice(0, 10)} ${at.slice(11, 19)} UTC`;
}

const megabytes = (bytes: number): string => `${formatMB(bytes / (1024 * 1024))} MB`;

/** Up to `max` names, then how many more. */
function someOf(names: readonly string[], max = 8): string {
  if (names.length === 0) return '—';
  const shown = names.slice(0, max).join(', ');
  return names.length > max ? `${shown} … (+${names.length - max})` : shown;
}

/** The records a checkpoint holds, all objects together. */
function recordsOf(checkpoint: Pick<OrgCheckpoint, 'objects'>): number {
  return checkpoint.objects.reduce((total, object) => total + object.records, 0);
}

/** How long a checkpoint is kept, as its line says it. */
function keptWords(expiresAt: string | null): string {
  return expiresAt === null ? 'kept until you delete it' : `kept until ${when(expiresAt)}`;
}

/** The org a checkpoint is of, as the user knows it. */
function orgOf(checkpoint: OrgCheckpoint): string {
  return checkpoint.org.alias ?? checkpoint.org.username;
}

/** A reason's own "Left out", which the line says before the objects. */
const SAID_LEFT_OUT = /^Left out(?::\s*|\s+(?=as asked\b))/;

/**
 * The objects a scope left out, one line per reason, "left out" said once:
 * a reason read on its own starts with it, and the line said "left out:
 * ProcessInstance — Left out: Salesforce alone creates its records".
 */
function leftOutLines(
  leftOut: readonly CheckpointLeftOutObject[],
  kept: readonly number[],
): string[] {
  // A limit that holds an object keeps every object no larger: "--max-total
  // 3542 or more holds it", said of Contact, kept its relations too, and the
  // take was refused for the 10902 records of all of them.
  const scoped = [
    ...kept,
    ...leftOut.flatMap(({ code, records }) =>
      code === 'pastTheLimit' && records !== undefined ? [records] : [],
    ),
  ];
  // Every object a limit can hold kept: from there, any higher limit keeps them.
  const whole = scoped
    .filter((records) => records <= OBJECT_ROWS_MAX)
    .reduce((total, records) => total + records, 0);
  const byReason = new Map<string, string[]>();
  for (const { objectApiName, reason, code, records } of leftOut) {
    // Past the limit the take was given, the flag that holds the object; past
    // what any checkpoint holds, the reason says there is none.
    let said = reason;
    if (code === 'pastTheLimit' && records !== undefined && records <= OBJECT_ROWS_MAX) {
      const limit = holdingLimit(scoped, records);
      said =
        limit > OBJECT_ROWS_MAX
          ? `${reason} With it, every object no larger is kept, more than ${OBJECT_ROWS_MAX} ` +
            'records in all, past any --max-total: --exclude-object <ApiName> leaves some out.'
          : `${reason} --max-total ${limit}${limit === whole ? ' or more' : ''} holds it.`;
    }
    byReason.set(said, [...(byReason.get(said) ?? []), objectApiName]);
  }
  return [...byReason].map(
    ([reason, objects]) => `  left out: ${someOf(objects)} — ${reason.replace(SAID_LEFT_OUT, '')}`,
  );
}

/** Why a field is not in the snapshot, as a person reads it. */
const FIELD_LEFT_OUT_WORDS: Readonly<Record<string, string>> = {
  // One code for both: a describe tells a field Salesforce sets itself, a case's
  // ClosedDate, no more apart from a field closed to this user than a query does.
  fls:
    'the user SandForge connects as may not write them, as Salesforce sets them itself or as that ' +
    'user has no edit access to them: Rewind won’t put them back',
  encrypted:
    'encrypted, and the user SandForge connects as can’t view encrypted data: Rewind won’t touch them',
  base64: 'the content of files and other binary values, which a checkpoint doesn’t hold',
  compound: 'compound fields, kept through the fields they are made of',
};

/** The fields left out of each object, one line per reason. */
function fieldsLeftOutLines(
  objects: ReadonlyArray<Pick<CheckpointObject, 'objectApiName' | 'leftOutFields'>>,
): string[] {
  const byReason = new Map<string, string[]>();
  for (const object of objects) {
    for (const { field, reason, unread } of object.leftOutFields) {
      const why =
        unread === undefined
          ? (FIELD_LEFT_OUT_WORDS[reason] ?? reason)
          : `encrypted, and ${encryptedViewWords(unread, 'the user SandForge connects as')}: Rewind won’t touch them`;
      byReason.set(why, [...(byReason.get(why) ?? []), `${object.objectApiName}.${field}`]);
    }
  }
  return [...byReason].map(
    ([why, fields]) => `  fields left out (${fields.length}): ${someOf(fields)} — ${why}`,
  );
}

/** The objects Salesforce undeletes only with their parent, said before a take. */
function withParentLine(objects: ReadonlyArray<{ objectApiName: string; undeletable: boolean }>) {
  const names = objects.filter((object) => !object.undeletable).map((o) => o.objectApiName);
  return names.length === 0
    ? []
    : [`  deleted ${someOf(names)} records come back from the recycle bin only with their parent`];
}

/** What a take, a preview or a rewind would cost, in one line. */
function estimateLine(estimate: Omit<CheckpointEstimate, 'requestsByPhase'>): string {
  return (
    `  about ${count(estimate.seconds)} s · about ${count(estimate.apiRequests)} API requests of ` +
    `the ${count(estimate.apiRequestsLeft)} left today` +
    (estimate.bytes > 0 ? ` · about ${megabytes(estimate.bytes)} on this machine` : '')
  );
}

/** Why a listed checkpoint cannot be previewed, in the list's words. */
const WHY_WORDS: Readonly<Record<string, string>> = {
  damaged: 'its file cannot be read: it can only be deleted',
  taking: 'being taken, or its take never ended: it can only be deleted unless it ends',
  failed: 'its take failed: it can only be deleted',
  refreshed: 'of the org before its refresh: it no longer rewinds, and replays into another org',
  scratchExpired: 'its scratch org has expired: it no longer rewinds, and replays into another org',
};

/**
 * The lines `list` prints, newest first.
 *
 * @param of - The org `--org` asked for, and how many checkpoints the store
 *   keeps in all: one that keeps none of the org but some of another said
 *   "No checkpoint is kept in", and `list` named one.
 */
export function listLines(
  entries: readonly CheckpointListEntry[],
  store: string,
  of?: { org: string; kept: number },
): string[] {
  if (entries.length === 0 && of !== undefined) {
    const others =
      of.kept === 0
        ? ''
        : `, which keeps ${of.kept === 1 ? '1 of another org' : `${of.kept} of other orgs`}: ` +
          `"${commandOf('checkpoint')} list" names ${of.kept === 1 ? 'it' : 'them'}`;
    return [`No checkpoint of ${of.org} is kept in ${store}${others}. ${ELSEWHERE_WORDS}`];
  }
  if (entries.length === 0) return [`No checkpoint is kept in ${store}.`];
  const lines: string[] = [];
  for (const entry of entries) {
    const c = entry.checkpoint;
    if (!c) {
      lines.push(`${entry.checkpointId}  ${WHY_WORDS.damaged}`);
      continue;
    }
    lines.push(
      `${entry.checkpointId}  '${c.name}'  ${orgOf(c)}  taken ${when(c.takenAt)}  ` +
        `${count(recordsOf(c))} records in ${c.objects.length} objects  ${megabytes(c.bytes)}  ` +
        keptWords(c.expiresAt),
    );
    if (!entry.valid) {
      const refreshed =
        entry.why === 'refreshed' && entry.refreshedAt
          ? `refreshed on ${when(entry.refreshedAt)}: `
          : '';
      lines.push(`  ${refreshed}${WHY_WORDS[entry.why ?? ''] ?? 'it cannot be previewed'}`);
      if (replaysOnly(entry)) {
        lines.push(`  replay it: ${replayCommandFor(entry)}`);
        // Deleted on its date as any checkpoint, its org no longer reached:
        // what keeps it longer, where a replay of it is still wanted.
        if (c.expiresAt !== null) {
          lines.push(
            `  deleted from this machine on ${when(c.expiresAt)}: to replay it after, Keep it in ` +
              'the editor, or export it and replay the file',
          );
        }
      }
    }
    if (entry.scratchExpiresSoon && c.org.scratchExpiresAt !== undefined) {
      lines.push(
        `  its scratch org expires on ${c.org.scratchExpiresAt.slice(0, 10)}: its checkpoints ` +
          'then no longer rewind it, whatever --keep-days said, and still replay into another org',
      );
    }
    if (entry.expiresSoon && c.expiresAt !== null) {
      lines.push(
        `  expires on ${when(c.expiresAt)}: take a new one, or keep this one in the editor`,
      );
    }
    if (entry.binReachSince) {
      lines.push(
        `  records deleted before ${when(entry.binReachSince)} can't come back with their ` +
          'Id (recycle bin), sooner if the bin fills: a rewind makes them again, with new Ids',
      );
    }
    if (entry.undo) {
      lines.push(`  rewound: the rewind can be undone until ${when(entry.undo.until)}`);
    }
  }
  return lines;
}

/** What `list --json` prints of one checkpoint: see the help. */
export function listEntryJson(entry: CheckpointListEntry): Record<string, unknown> {
  const c = entry.checkpoint;
  return {
    id: entry.checkpointId,
    name: c?.name ?? null,
    org: c ? orgOf(c) : null,
    organizationId: entry.organizationId,
    takenAt: c?.takenAt ?? null,
    records: c ? recordsOf(c) : null,
    bytes: c?.bytes ?? null,
    expiresAt: c ? c.expiresAt : null,
    expiresSoon: entry.expiresSoon === true,
    scratchExpiresSoon: entry.scratchExpiresSoon === true,
    binReachSince: entry.binReachSince ?? null,
    ...(c?.lastRewind
      ? { lastRewind: { ...c.lastRewind, undoable: entry.undo !== undefined } }
      : {}),
    valid: entry.valid,
    ...(entry.why !== undefined ? { why: entry.why } : {}),
    ...(entry.refreshedAt !== undefined ? { refreshedAt: entry.refreshedAt } : {}),
    ...(replaysOnly(entry) ? { replayWith: replayCommandFor(entry) } : {}),
  };
}

/** What a take's scope answers: what it would hold and cost, and what it would hold of the org's files. */
export interface ScopeAnswer {
  mode: CheckpointScopeMode;
  objects: CheckpointScopeObject[];
  leftOut: CheckpointLeftOutObject[];
  estimate: CommandTakeEstimate;
  refusal?: CheckpointRefusal;
  files?: CheckpointScopeFiles;
  customSettings?: CheckpointScopeCustomSetting[];
}

/**
 * Whether a take was refused before its scope was read: the org is a
 * production org, or the user lacks View All Data and Modify All Data. The
 * answer then holds no object, kept or left out, and an estimate of nothing.
 */
function refusedUnread(scope: ScopeAnswer): scope is ScopeAnswer & { refusal: CheckpointRefusal } {
  return scope.refusal !== undefined && scope.objects.length === 0 && scope.leftOut.length === 0;
}

/**
 * What `take --estimate --json` prints: the scope, or only its mode and the
 * refusal when the take was refused before its scope was read — an estimate
 * of nothing read as a take that would cost nothing.
 */
export function scopeJson(scope: ScopeAnswer): Record<string, unknown> {
  return refusedUnread(scope) ? { mode: scope.mode, refusal: scope.refusal } : { ...scope };
}

/**
 * A take's refusal in the command line's words: past its limit, the flag
 * that raises it, which the extension's words leave to each surface — a
 * run's checkpoint first has none. Exported so it can be tested.
 */
export function takeRefusalWords<T extends CheckpointRefusalLike>(refusal: T): T {
  if (refusal.code !== 'TOO_MANY_RECORDS') return refusal;
  // The limit the take, run again with it, is not refused at: "--max-total
  // <n>" left the reader to raise it to the records said, and the objects
  // left out for their size came back in past it.
  const fewer = 'pick fewer objects (--exclude-object <ApiName> leaves one out)';
  const unless = `(${count(DEFAULT_MAX_TOTAL)} unless given)`;
  const limit = refusal.holdingLimit;
  const words =
    limit === undefined
      ? `${fewer}, or raise the limit with --max-total <n> ${unless}`
      : limit > OBJECT_ROWS_MAX
        ? `${fewer}: no --max-total holds them all, ${count(OBJECT_ROWS_MAX)} at most`
        : `${fewer}, or raise the limit with --max-total ${limit} ${unless}`;
  return {
    ...refusal,
    message: refusal.message.replace(/: pick fewer objects\./, `: ${words}.`),
  };
}

/**
 * The lines `take --estimate` prints. A take refused before its scope was
 * read prints the refusal alone: run as a Standard User, it printed "would
 * keep 0 objects … about 0 API requests of the 0 left today" above it, an
 * estimate of nothing that read as one of a take costing nothing. A refusal
 * met once the scope was counted — too many records, past the API requests
 * left — keeps the estimate it is about.
 */
export function scopeLines(orgName: string, scope: ScopeAnswer): string[] {
  if (refusedUnread(scope)) return [`refused: ${scope.refusal.message}`];
  const holding = scope.objects.filter((object) => object.records > 0).length;
  const packages = new Map<string, number>();
  for (const { namespace } of scope.objects) {
    if (namespace !== undefined) packages.set(namespace, (packages.get(namespace) ?? 0) + 1);
  }
  return [
    `a checkpoint of ${orgName} would keep ${scope.objects.length} objects (${holding} hold ` +
      `records; ${scope.objects.length - holding} are empty — what is created there later is ` +
      `caught too), about ${count(scope.estimate.records)} records`,
    ...[...packages].map(([namespace, n]) => `  includes ${n} objects of the ${namespace} package`),
    estimateLine(scope.estimate),
    ...leftOutLines(
      scope.leftOut,
      scope.objects.map((object) => object.records),
    ),
    ...fieldsLeftOutLines(scope.objects),
    ...withParentLine(scope.objects),
    ...(scope.files ? scopeFilesLines(scope.files) : []),
    ...customSettingsLines(scope),
    ...(scope.refusal ? [`refused: ${takeRefusalWords(scope.refusal).message}`] : []),
  ];
}

/** A custom setting as a line names it: its name, kind and rows, as far as the org said them. */
function settingWords(setting: {
  objectApiName: string;
  kind?: CheckpointCustomSettingKind;
  records?: number;
}): string {
  const rows =
    setting.records === undefined
      ? undefined
      : `${count(setting.records)} ${setting.records === 1 ? 'row' : 'rows'}`;
  const said = [setting.kind, rows].filter((part) => part !== undefined);
  return said.length > 0 ? `${setting.objectApiName} (${said.join(', ')})` : setting.objectApiName;
}

/** A custom setting a take keeps, as a line names it. */
function keptSettingWords(
  object: Pick<CheckpointScopeObject, 'objectApiName' | 'customSetting' | 'records'>,
): string {
  return settingWords({
    objectApiName: object.objectApiName,
    ...(object.customSetting !== undefined ? { kind: object.customSetting } : {}),
    records: object.records,
  });
}

/**
 * The custom settings a take would keep, which a rewind sets back as it
 * holds them, and those of the org it leaves out, with the flag that keeps
 * them; nothing for an org that has none.
 */
function customSettingsLines(scope: ScopeAnswer): string[] {
  const kept = scope.objects.filter((object) => object.customSetting !== undefined);
  const held = new Set(kept.map((object) => object.objectApiName));
  const others = (scope.customSettings ?? []).filter((setting) => !held.has(setting.objectApiName));
  return [
    ...(kept.length > 0
      ? [
          `  custom settings kept: ${someOf(kept.map(keptSettingWords))} — a rewind sets their rows ` +
            'back as the checkpoint holds them, whoever changed them since',
        ]
      : []),
    ...(others.length > 0
      ? [
          `  custom settings not kept: ${someOf(others.map(settingWords))} — ` +
            '--custom-setting <ApiName|all> keeps them',
        ]
      : []),
  ];
}

/**
 * What a take would hold of the org's files, said before it reads a record:
 * the files attached to the records it holds, what it keeps of them and what
 * it leaves; the objects of files added to those picked; and, for a user
 * without Query All Files, what of other users' files it cannot see.
 */
function scopeFilesLines(files: CheckpointScopeFiles): string[] {
  if (!files.held) {
    return ['  files: not kept — a rewind leaves the files attached since as they are'];
  }
  return [
    '  files: it keeps which files are attached to its records (Salesforce Files, classic ' +
      "attachments) and each file's latest version, not its content; a rewind deletes the " +
      'files attached to them since and brings back those deleted since. A file attached to ' +
      "no record it holds, a user's own or a library's, is left as it is",
    ...addedToPickedLines(files.addedToPicked),
    ...(files.queryAllFiles ? [] : [BLIND_SPOT_LINE]),
  ];
}

/** The objects of files a scope of picked objects holds though they were not picked, said; nothing when there are none. */
function addedToPickedLines(added: readonly string[]): string[] {
  return added.length > 0
    ? [
        `  added to the objects picked: ${added.join(', ')} — without them a rewind would leave ` +
          'the files attached since as they are',
      ]
    : [];
}

/**
 * What a user without Query All Files does not see of the org's files, as
 * the take and the preview say it: another user's file is read only by its
 * id or through a record it is attached to.
 */
const BLIND_SPOT_LINE =
  "  the user the alias connects as doesn't have Query All Files: other users' files that no " +
  'record of the checkpoint is attached to (in a library the user is not a member of, say) ' +
  'are not seen, nor counted among the files left; files attached to its records are seen';

/**
 * The lines a take prints once its checkpoint is kept: of a checkpoint of
 * picked objects, `picked` names those the take was asked for.
 */
export function takeLines(
  checkpoint: OrgCheckpoint,
  folder: string,
  picked: readonly string[] = [],
): string[] {
  const moved = checkpoint.movedWhileTaken;
  const movedTotal = moved.changed + moved.deleted + moved.created;
  return [
    `taken '${checkpoint.name}' (${checkpoint.checkpointId}) of ${orgOf(checkpoint)}: ` +
      `${count(recordsOf(checkpoint))} records in ${checkpoint.objects.length} objects, ` +
      `${megabytes(checkpoint.bytes)} on this machine, ${keptWords(checkpoint.expiresAt)}`,
    `  of ${whenExactly(checkpoint.readFrom)}, read until ${whenExactly(checkpoint.takenAt)} on the org's clock`,
    ...(movedTotal > 0
      ? [
          `  ${count(movedTotal)} records changed while it was taken (${moved.changed} changed, ` +
            `${moved.deleted} deleted, ${moved.created} created): it holds them as they were ` +
            'read, and a rewind treats them as changed since. Take checkpoints when nobody works ' +
            'in the org.',
        ]
      : []),
    ...leftOutLines(
      checkpoint.scope.leftOut,
      checkpoint.objects.map((object) => object.records),
    ),
    ...fieldsLeftOutLines(checkpoint.objects),
    ...(checkpoint.ignoredFields.length > 0
      ? [`  not compared, nor written back (you chose): ${checkpoint.ignoredFields.join(', ')}`]
      : []),
    ...withParentLine(checkpoint.objects),
    ...takenSettingsLines(checkpoint.objects),
    ...(checkpoint.files ? takenFilesLines(checkpoint, checkpoint.files, picked) : []),
    `  it holds the records' values unencrypted, in files only you can read: ${folder}`,
  ];
}

/** The custom settings a take kept, each with its kind and rows; nothing when it kept none. */
function takenSettingsLines(objects: readonly CheckpointObject[]): string[] {
  const kept = objects.filter((object) => object.customSetting !== undefined);
  if (kept.length === 0) return [];
  return [
    `  custom settings kept: ${someOf(kept.map(keptSettingWords))} — a rewind sets their rows back ` +
      'as the checkpoint holds them',
  ];
}

/**
 * What a take kept of the files attached to its records, and how it read
 * their links; as its estimate said them, the objects of files added to
 * those picked, and, for a user without Query All Files, what of other
 * users' files it does not see.
 */
function takenFilesLines(
  checkpoint: OrgCheckpoint,
  files: NonNullable<OrgCheckpoint['files']>,
  picked: readonly string[],
): string[] {
  const readByIds = files.readByIds ?? [];
  const asked = new Set(picked.map((name) => name.toLowerCase()));
  const held = new Set(checkpoint.objects.map(({ objectApiName }) => objectApiName.toLowerCase()));
  const added =
    checkpoint.scope.mode === 'picked'
      ? HELD_WHEN_PICKED.filter(
          (name) => held.has(name.toLowerCase()) && !asked.has(name.toLowerCase()),
        )
      : [];
  return [
    `  files: ${count(files.anchored)} attached to its records by ${count(files.links)} link(s): ` +
      'a rewind undoes what is attached to them since',
    ...addedToPickedLines(added),
    ...(readByIds.length > 0
      ? [
          `  the links of ${someOf(readByIds)} were read by lists of record Ids: ` +
            `${orgOf(checkpoint)} refused one query, or answered too late`,
        ]
      : []),
    ...(checkpoint.takenBy.queryAllFiles === false ? [BLIND_SPOT_LINE] : []),
  ];
}

/** What a take from the command line sent the org: its phases, and what reached the org first. */
export interface CommandTakeRequests {
  total: number;
  byPhase: Partial<CheckpointTakeRequests['byPhase']> & { connection?: number };
}

/**
 * A take's requests with those that connected the org before it, which its
 * phases leave out: `sf` reads its session, then its limits and its record
 * say it answers.
 */
function withItsConnection(
  requests: CheckpointTakeRequests | undefined,
): CommandTakeRequests | undefined {
  if (requests === undefined) return undefined;
  const connection = commandRequests().sent() - requests.total;
  if (connection <= 0) return requests;
  return { total: requests.total + connection, byPhase: { connection, ...requests.byPhase } };
}

/** A take's estimate, as its command says it. */
type CommandTakeEstimate = Omit<CheckpointEstimate, 'requestsByPhase'> & {
  requestsByPhase?: CommandTakeRequests['byPhase'];
};

/**
 * A take's estimate with the requests that connected the org for it: the
 * line sends them too. Said without them, 44 requests were 50.
 */
function estimateWithItsConnection(
  estimate: CommandTakeEstimate,
  connection: number,
): CommandTakeEstimate {
  if (connection <= 0) return estimate;
  const { apiRequests, requestsByPhase } = estimate;
  return {
    ...estimate,
    apiRequests: apiRequests + connection,
    ...(requestsByPhase ? { requestsByPhase: { connection, ...requestsByPhase } } : {}),
  };
}

/**
 * The line a take prints of the API requests it sent the org, phase by phase,
 * each beside what its estimate said when they differ.
 */
export function requestsLine(
  requests: CommandTakeRequests,
  estimate: Pick<CommandTakeEstimate, 'apiRequests' | 'requestsByPhase'> | undefined,
): string {
  const phases = Object.entries(requests.byPhase).map(([phase, sent]) => {
    const said = estimate?.requestsByPhase?.[phase as keyof CommandTakeRequests['byPhase']];
    return said === undefined || said === sent ? `${phase} ${sent}` : `${phase} ${sent} (${said})`;
  });
  const said = estimate ? `, about ${count(estimate.apiRequests)} estimated` : '';
  return `  sent ${count(requests.total)} API requests to the org${said}: ${phases.join(', ')}`;
}

const toDeleteOf = (o: RewindDiffObject): number =>
  o.toDelete.createdSince + o.toDelete.broughtBackSince + o.toDelete.comesBackWithParent;
const toBringBackOf = (o: RewindDiffObject): number =>
  o.toBringBack.inBin + o.toBringBack.withParent + o.toBringBack.deletedWhileTaken;
const cannotUndoOf = (o: RewindDiffObject): number =>
  o.cannotUndo.reduce((total, line) => total + line.count, 0);
const toRecreateOf = (o: RewindDiffObject): number => o.toRecreate ?? 0;
/**
 * Records the checkpoint does not hold brought back for a moment, with the
 * records of it their delete took along, then deleted again: in none of the
 * three numbers, but written twice.
 */
const carriersOf = (o: RewindDiffObject): number => o.toBringBack.carriers ?? 0;

/**
 * The links between files and records a rewind writes: those added since it
 * removes, those removed since it puts back, those whose sharing it gives
 * back. None for a checkpoint that holds no files.
 */
export function linkWritesOf(diff: Partial<Pick<RewindDiff, 'files'>>): number {
  const files = diff.files;
  return files === undefined ? 0 : files.unlink + files.relink + files.updateLinks;
}

/** The files added or deleted since that no record of the checkpoint links to, which a rewind leaves. */
function filesLeftOf(diff: Partial<Pick<RewindDiff, 'files'>>): number {
  const files = diff.files;
  return files === undefined ? 0 : files.outsideAdded + files.outsideDeleted;
}

/** The fields of an object gone from what the org shows since: deleted, hidden, or either. */
function fieldsGoneOf(object: Pick<RewindDiff['objects'][number], 'schemaDrift'>): number {
  const drift = object.schemaDrift;
  if (drift === undefined) return 0;
  return drift.removed.length + (drift.hidden?.length ?? 0) + (drift.uncertain?.fields.length ?? 0);
}

/**
 * Whether the org differs from the checkpoint, among the objects and fields
 * it holds: records a rewind would delete, give back, bring back or make
 * again; links between its files and its records to remove, put back or give
 * their sharing back; records it cannot take back, or that the checkpoint does
 * not hold although they are dated before it; files added or deleted since
 * that no record of it links to, which a rewind leaves; a field deleted or
 * hidden since, which is not compared, so whether it holds its values is not
 * known; or an object that could not be read, which is never taken for one
 * that did not change. The panel's preview draws the same line: a field added
 * since, whose values a rewind leaves alone, does not make it differ, nor does
 * one whose type changed, which is compared still.
 *
 * Without the fields, `--fail-on-change` exited 0 and the preview read "as it
 * was" under the line that named a field deleted since.
 */
export function orgDiffers(
  diff: Pick<RewindDiff, 'objects' | 'unread'> & Partial<Pick<RewindDiff, 'files'>>,
): boolean {
  const totals = previewTotals(diff);
  return (
    totals.toDelete + totals.toGiveBack + totals.toBringBack + totals.toRecreate > 0 ||
    linkWritesOf(diff) + filesLeftOf(diff) > 0 ||
    diff.objects.some(
      (object) => cannotUndoOf(object) > 0 || object.unexplained > 0 || fieldsGoneOf(object) > 0,
    ) ||
    diff.unread.length > 0
  );
}

/** What a rewind cannot take back of an object, as the preview says it. */
const CANNOT_UNDO_WORDS: Readonly<Record<string, string>> = {
  goneForGood:
    'deleted since and no longer in the recycle bin, and not made again — a file, whose body ' +
    'the checkpoint does not hold, or a record deleted while it was taken: they can’t come back',
  convertedLead: 'leads converted since: Salesforce can’t unconvert a lead',
  activatedContract: 'contracts activated since: Salesforce won’t set them back to Draft',
  deletedWithCreatedParent:
    'deleted with a parent created since that Salesforce does not undelete on its own: they ' +
    'come back with that parent only',
  deletedWithParentOutside:
    'deleted with their parent, a record of an object the checkpoint does not hold: they come ' +
    'back with that parent only, which a checkpoint that holds its object brings back',
  newFileVersion:
    'files given a new version since: Salesforce deletes no version and won’t make an older ' +
    'one the latest again, so they keep their new content; the content each had is still in ' +
    'its version history, and their titles are given back',
  deletedByOther:
    'deleted since by another user: only View All Data and Modify All Data restore those; they ' +
    'stay in the recycle bin, never made again',
  outOfReach:
    'out of reach: without View All Data and Modify All Data, nothing shows what others deleted ' +
    'of an object held through the records it hangs from; they may be in the recycle bin out ' +
    'of sight, and are never made again',
  deletedBeforeMasking:
    'deleted before DataOps masked fields of their object since the checkpoint, or with such ' +
    'a record: brought back, they would hold the values the masking never read; they stay in ' +
    'the recycle bin, never made again, unless rewind --accept-unmask gives the masked fields ' +
    'back',
};

/**
 * Why Undo couldn't bring back records a rewind deletes, in the order the
 * lines say them: as the preview says it, and as the rewind's result does
 * once they went. A refusal for want of `--accept-no-undo` says it in the
 * words of `acceptanceRefusal` (`rewindBounds.ts`).
 */
const UNDO_CANNOT_WORDS: ReadonlyArray<{
  reason: RewindUndoCannotReason;
  preview: string;
  result: string;
}> = [
  {
    reason: 'onlyWithParent',
    preview: 'Salesforce undeletes them only with their parent, and their parent stays',
    result: 'Salesforce undeletes them only with their parent',
  },
  {
    reason: 'deletedBeforeParent',
    preview:
      'deleted before a record they point at, which the rewind deletes next: Salesforce ' +
      'cannot bring them back after that',
    result:
      'deleted before a record they point at, which the rewind deleted next: Salesforce ' +
      'cannot bring them back after that',
  },
];

/**
 * What Undo couldn't bring back, by reason, for the reasons that apply: an
 * entry that names none is of the first, as a diff or a result made before
 * the second was told says it.
 */
function undoCannotByReason(
  cannot: readonly RewindUndoCannot[],
): Array<{ words: (typeof UNDO_CANNOT_WORDS)[number]; of: RewindUndoCannot[] }> {
  return UNDO_CANNOT_WORDS.flatMap((words) => {
    const of = cannot.filter((u) => (u.reason ?? 'onlyWithParent') === words.reason);
    return of.length > 0 ? [{ words, of }] : [];
  });
}

/** What the preview answers: the diff, what the org runs, the cost, and a rewind's refusal. */
export interface PreviewAnswer {
  diff: RewindDiff;
  automation?: ForgeTargetAutomation;
  emails?: CheckpointEmails[];
  /** Why the emails of what fires as the rewind writes were not all counted. */
  emailsUncounted?: string;
  /**
   * What still runs as the rewind writes that may send an email, and whether
   * the org delivers them; absent when nothing sends, so it was not read.
   */
  deliverability?: RunDeliverability;
  estimate: CheckpointEstimate;
  refusal?: CheckpointRefusal;
}

/**
 * The line of a rewind's preview that says whether the org delivers the
 * emails of what still runs: nothing when nothing sends, which reads nothing.
 */
function deliverabilityLines(
  orgName: string,
  answer: Pick<PreviewAnswer, 'diff' | 'automation' | 'deliverability'>,
): string[] {
  const { automation, deliverability } = answer;
  if (!automation || !deliverability) return [];
  const steps = rewindStepsOf(answer.diff);
  const { line } = actEmailsGate({
    act: 'rewind',
    orgName,
    automation,
    steps,
    accepted: true,
    mayMute: false,
    ...actSendersOf({ automation, steps }),
    reading: deliverability.reading,
  }).gate;
  return line !== undefined ? [`  ${line}`] : [];
}

/**
 * One line per daily email limit the rewind's writes send against: about how
 * many, by what, and what the org has left of it today.
 */
function emailLines(orgName: string, emails: readonly CheckpointEmails[]): string[] {
  return emails.map((check) => {
    const senders = [...new Set(check.objects.flatMap((object) => object.sentBy))];
    const sent =
      `  emails: ${orgName}'s automation sends about ${emailsOfLimit(check.emails, check.limit)} ` +
      `as the rewind writes (${someOf(senders, 4)})` +
      (check.alertsCounted
        ? `, its email alerts among them: ${orgName} counts them against its single emails, ` +
          'as a Developer Edition does'
        : '');
    if (check.verdict === 'unread') {
      return `${sent}; what it has left today could not be read (${check.unread ?? ''})`;
    }
    if (check.verdict === 'fits') {
      return `${sent}; ${check.remaining ?? 0} of ${check.max ?? 0} left today`;
    }
    return (
      `${sent}, more than the ${check.remaining ?? 0} of ${check.max ?? 0} left today: a ` +
      'rewind is refused'
    );
  });
}

/**
 * What runs on the status a rewind gives back to the orders and contracts of
 * `objects` it makes as drafts — an update of each —, as "on which runs
 * Order: 'Flow'", or nothing when nothing read runs then. What a bypass the
 * user holds, or the mute would hold, keeps quiet does not run.
 */
function onStatusBack(
  automation: ForgeTargetAutomation | undefined,
  objects: readonly string[],
): string {
  if (!automation || objects.length === 0) return '';
  const fired = firedOnRemovalStepsOf(automation, { giveBack: objects }).map(
    (each) => `${each.objectApiName}: '${each.name}'`,
  );
  return fired.length > 0 ? `, on which runs ${someOf(fired, 4)}` : '';
}

/**
 * The orders and contracts a rewind makes as drafts before it gives them their
 * status back: those it counts to make again, and those to bring back, which
 * it makes again the same way once Salesforce answers the bin no longer holds
 * them. The platform refuses one made past Draft, and an order takes its
 * products only as a draft. Not said, a dry run left out the update a rewind
 * then made of an activated order, live. Those it leaves all the same
 * (`left`, {@link remakeLeftOf}) are not said made again.
 */
function madeAsDraftLines(
  diff: Pick<RewindDiff, 'objects'>,
  automation: ForgeTargetAutomation | undefined,
  left: readonly string[] = [],
): string[] {
  const lifecycled = diff.objects.filter((o) => STATUS_LIFECYCLES[o.objectApiName] !== undefined);
  const remade = lifecycled.filter((o) => toRecreateOf(o) > 0);
  const inBin = lifecycled.filter((o) => toBringBackOf(o) > 0 && !left.includes(o.objectApiName));
  const lines: string[] = [];
  if (remade.length > 0) {
    lines.push(
      `  made as drafts first: ${someOf(remade.map((o) => `${o.objectApiName} ${count(toRecreateOf(o))}`))} ` +
        '— Salesforce refuses an order or a contract made past Draft, and an order takes its ' +
        "products only as a draft: one past Draft at the checkpoint is made at the org's Draft " +
        'status, the records under it next, then given its status back, an update' +
        onStatusBack(
          automation,
          remade.map((o) => o.objectApiName),
        ),
    );
  }
  if (inBin.length > 0) {
    lines.push(
      '  if Salesforce answers that an order or a contract to bring back is no longer in the ' +
        'recycle bin, --accept-recreate makes it again as a draft, then gives it its status ' +
        `back, an update: ${someOf(inBin.map((o) => `${o.objectApiName} ${count(toBringBackOf(o))}`))}`,
    );
  }
  return lines;
}

/**
 * Of the objects a rewind brings back, those whose records it leaves all the
 * same once Salesforce answers the recycle bin no longer holds them, though
 * --accept-recreate is given, and what runs as they are made again: making
 * them again runs what its question does not ask about — what the org runs
 * as one is created, or as an order made as a draft is given its status back
 * — or what runs then could not all be read (`remakeUnasked`), as the rewind
 * judges it. Nothing without a read of the org's automation, which asks
 * about nothing.
 */
function remakeLeftOf(
  diff: Pick<RewindDiff, 'objects'> & Partial<Pick<RewindDiff, 'files'>>,
  automation: ForgeTargetAutomation | undefined,
  acceptAutomation = false,
): { objects: string[]; fired: string[] } {
  if (!automation) return { objects: [], fired: [] };
  const steps = rewindStepsOf(diff);
  const objects: string[] = [];
  const fired = new Set<string>();
  for (const object of diff.objects) {
    if (toBringBackOf(object) === 0) continue;
    const unasked = remakeUnasked(automation, steps, [object.objectApiName], acceptAutomation);
    if (unasked.fired.length === 0 && !unasked.blind) continue;
    objects.push(object.objectApiName);
    for (const each of unasked.fired) fired.add(`${each.objectApiName}: '${each.name}'`);
  }
  return { objects, fired: [...fired] };
}

/**
 * One line per object the org runs something on as a rewind writes, by its
 * own plan's steps (`rewindStepsOf`): what fires as it brings records back,
 * gives them their values back, makes them again or deletes them, each once.
 * Read for every object of the diff, a dry run without --accept-outside named
 * the flow of an order it kept, live, as the table counted it to delete; read
 * for every flow of the objects it writes, one that brought back an order and
 * made nothing again named the flow of an order's creation, which neither an
 * undelete nor an update runs.
 */
function automationLines(
  orgName: string,
  automation: ForgeTargetAutomation,
  steps: ForgeRemovalSteps,
): string[] {
  const fired = firedOnRemovalStepsOf(automation, steps);
  const lines: string[] = [];
  for (const object of automation.objects) {
    // What a bypass the user holds, or the mute would hold, keeps quiet does not fire.
    const of = fired.filter((each) => each.objectApiName === object.objectApiName);
    const flows = [
      ...new Set(of.filter((each) => each.kind !== 'trigger').map((each) => `'${each.name}'`)),
    ];
    const triggers = [
      ...new Set(of.filter((each) => each.kind === 'trigger').map((each) => each.name)),
    ];
    const parts = [
      ...(flows.length > 0 ? [`${flows.length} flow(s) or rule(s): ${someOf(flows, 4)}`] : []),
      ...(triggers.length > 0
        ? [`${triggers.length} Apex trigger(s): ${someOf(triggers, 4)}`]
        : []),
    ];
    if (parts.length > 0) lines.push(`    ${object.objectApiName}: ${parts.join('; ')}`);
  }
  const head =
    lines.length > 0
      ? [`  what ${orgName} runs as a rewind writes (updates, deletes, records brought back):`]
      : [];
  return [
    ...head,
    ...lines,
    ...automation.unread.map(
      (unread) => `  not read of its automation: ${unread.part} — ${unread.reason}`,
    ),
  ];
}

/**
 * What a preview says of what DataOps masked and erased in the org since the
 * checkpoint was taken (`dataChangeMarks.ts`): the fields masked since left
 * masked — or given back, the org unmasked —, those it writes on a record
 * made again alone, those the user stopped comparing, and the objects an
 * erasure wrote to, whose person the rewind brings back.
 */
export function changedSinceLines(diff: Pick<RewindDiff, 'maskedSince' | 'erasedSince'>): string[] {
  const lines: string[] = [];
  const masked = diff.maskedSince;
  /** When the last masking of the fields a line names ended: each its own. */
  const last = (fields: readonly string[]): string =>
    masked ? whenExactly(lastMaskedAt(masked, fields)) : '';
  if (masked && masked.fields.length > 0) {
    lines.push(
      masked.givenBack
        ? `  masked by DataOps since it was taken (${last(masked.fields)}), given back as ` +
            `--accept-unmask asks, the org unmasked: ${masked.fields.join(', ')}`
        : `  masked by DataOps since it was taken (${last(masked.fields)}), left masked, ` +
            'neither compared nor written back; rewind --accept-unmask gives back the values ' +
            `it holds from before: ${masked.fields.join(', ')}`,
    );
  }
  if (masked?.madeAgain) {
    const prices = masked.madeAgain.join(', ');
    lines.push(
      `  masked by DataOps since it was taken (${last(masked.madeAgain)}): ` +
        (masked.givenBack
          ? `${prices}; as --accept-unmask asks, a product made again gets its price from before ` +
            'the masking, one brought back from the recycle bin the price it was deleted with, ' +
            'and one still in the org keeps the price it has'
          : `${prices}, written only on a product made again: Salesforce refuses it without a ` +
            'price, and rewind --accept-unmask makes it with its price from before'),
    );
  }
  if (masked?.notCompared) {
    const notCompared = `${masked.notCompared.join(', ')}, not compared (you chose)`;
    lines.push(
      `  masked by DataOps since it was taken (${last(masked.notCompared)}): ${notCompared}; ` +
        (masked.givenBack
          ? 'as --accept-unmask asks, a record brought back from the recycle bin has the value it ' +
            'was deleted with, which may be from before the masking; one still in the org keeps ' +
            'the value it has, and one made again goes without it'
          : 'a record still in the org keeps the value it has, one made again goes without it, ' +
            'and one deleted before the masking stays in the recycle bin, which holds its value ' +
            'from before: rewind --accept-unmask brings it back'),
    );
  }
  // The store of the editor is not reached from here: the resume of a masking kept there takes
  // these records for masked.
  if (masked?.givenBack) {
    lines.push(
      `  a masking of these records ${commandOf('dataops')} left stopped is told of it, and masks ` +
        'them again once resumed; one stopped in VS Code is not told, and its resume would leave ' +
        'them unmasked: give it up there, and run it again',
    );
    if (masked.fields.length > 0) {
      lines.push(
        '  the values given back go into field history and the posts of the feed again, and an ' +
          'undo leaves them there: a masking deletes them, with --purge-history',
      );
    }
  }
  const erased = diff.erasedSince;
  if (erased) {
    lines.push(
      `  a person's records were erased by DataOps since it was taken ` +
        `(${whenExactly(erased.at)}): ${erased.objects.join(', ')}; a rewind brings them back, ` +
        'and is refused without --accept-erased',
    );
  }
  return lines;
}

/** What each question answered when the rewind it takes up began is about, as a preview says it. */
const ANSWERED_BEFORE_WORDS: Readonly<Record<RewindQuestion, string>> = {
  noUndo: "deleting what undo couldn't bring back (--accept-no-undo)",
  recreate: 'making records again with new Ids (--accept-recreate)',
  unseen: "deleting what its user can't see (--accept-unseen)",
  automation: 'the automation that runs as it writes (--accept-automation)',
  emails: 'the emails that sends (--accept-emails)',
  unmask: 'giving back the values from before a masking (--accept-unmask)',
  erased: 'bringing back a person erased since (--accept-erased)',
};

/** Whether a preview compared every field the checkpoint holds of an object: none masked since, nor set aside. */
const wholeCompared = (object: RewindDiffObject): boolean => object.notCompared.length === 0;

/** The line a preview says of what it does not ask again: none when it asks everything. */
export function answeredBeforeLines({
  acceptedBefore = [],
}: Pick<RewindDiff, 'acceptedBefore'>): string[] {
  return acceptedBefore.length === 0
    ? []
    : [
        '  it takes up a rewind stopped part way, and does not ask again what was accepted when ' +
          `that one began: ${acceptedBefore.map((each) => ANSWERED_BEFORE_WORDS[each]).join('; ')}`,
      ];
}

/**
 * The lines `preview` prints.
 *
 * @param user - The user the preview read the org as: who field-level
 *   security hides a field from.
 * @param acceptAutomation - Whether the rewind they come before was given
 *   --accept-automation: what could not be read of what runs as it makes a
 *   record again leaves none of them then, as the rewind judges it.
 */
export function previewLines(
  orgName: string,
  checkpoint: Pick<OrgCheckpoint, 'name' | 'takenAt'>,
  answer: PreviewAnswer,
  user = 'the user SandForge connects as',
  acceptAutomation = false,
  keptOutside?: KeptForOutside,
): string[] {
  const { diff } = answer;
  const totals = previewTotals(diff);
  const refusedRemakes = remadeRefused(diff.objects);
  const lines = [
    `Rewind ${orgName} to '${checkpoint.name}' (${when(checkpoint.takenAt)}), read at ${whenExactly(diff.readAt)}:`,
    `  ${count(totals.toDelete)} to delete · ${count(totals.toGiveBack)} to give back · ` +
      `${count(totals.toBringBack)} to bring back` +
      (totals.toRecreate > 0 ? ` · ${count(totals.toRecreate)} to make again` : '') +
      (refusedRemakes > 0 ? `, ${count(refusedRemakes)} of them Salesforce will refuse` : ''),
    ...(keptOutside ? [keptForOutsideLine(keptOutside)] : []),
    ...changedSinceLines(diff),
    ...answeredBeforeLines(diff),
  ];
  // What records outside the checkpoint hang from differs, though a rewind
  // that keeps it writes nothing there; so does what records outside the
  // objects named hang from.
  if (
    !orgDiffers(diff) &&
    !diff.objects.some((object) => object.outside.length > 0) &&
    keptOutside === undefined
  ) {
    lines.push(
      `  ${orgName} is as it was at '${checkpoint.name}' among the objects and fields ` +
        `${diff.objects.every(wholeCompared) ? 'it holds' : 'compared'}: ` +
        'nothing to rewind.',
    );
  }
  // What Undo couldn't bring back of what it deletes is counted where the
  // table says what can't be undone: left out, the column said 0 above the
  // line that named it.
  const undoCannotOf = (o: RewindDiffObject): number =>
    diff.undoCannot
      .filter((cannot) => cannot.objectApiName === o.objectApiName)
      .reduce((total, cannot) => total + cannot.count, 0);
  const shown = diff.objects.filter(
    (o) =>
      toDeleteOf(o) +
        o.toGiveBack.records +
        toBringBackOf(o) +
        toRecreateOf(o) +
        cannotUndoOf(o) +
        undoCannotOf(o) >
      0,
  );
  if (shown.length > 0) {
    const width = Math.max(6, ...shown.map((o) => o.objectApiName.length));
    lines.push(
      `  ${'Object'.padEnd(width)}  ${'Delete'.padStart(8)}  ${'Give back'.padStart(9)}  ` +
        `${'Bring back'.padStart(10)}  ${"Can't undo".padStart(10)}`,
    );
    for (const o of shown) {
      lines.push(
        `  ${o.objectApiName.padEnd(width)}  ${count(toDeleteOf(o)).padStart(8)}  ` +
          `${count(o.toGiveBack.records).padStart(9)}  ${count(toBringBackOf(o)).padStart(10)}  ` +
          `${count(cannotUndoOf(o) + undoCannotOf(o)).padStart(10)}`,
      );
    }
  }
  const by = new Map<string, number>();
  for (const object of diff.objects) {
    for (const [userId, n] of Object.entries(object.lastChangedBy)) {
      by.set(userId, (by.get(userId) ?? 0) + n);
    }
  }
  if (by.size > 0) {
    lines.push(
      `  last changed by: ${[...by]
        .sort((a, b) => b[1] - a[1])
        .map(([userId, n]) => `${diff.userNames[userId] ?? userId} ${count(n)}`)
        .join(' · ')}`,
    );
  }
  if (diff.activeLastHour.length > 0) {
    lines.push(
      `  people working in ${orgName} in the last hour: ${diff.activeLastHour
        .map((userId) => diff.userNames[userId] ?? userId)
        .join(', ')}`,
    );
  }
  // What a masking wrote over, or the user stopped comparing, may differ: said of the rest alone.
  for (const [compared, which] of [
    ['', wholeCompared],
    [' in the fields compared', (o: RewindDiffObject) => !wholeCompared(o)],
  ] as const) {
    const touched = diff.objects.filter((o) => o.touched > 0 && which(o));
    if (touched.length === 0) continue;
    lines.push(
      `  touched since but holding their checkpoint values${compared}: ${someOf(
        touched.map((o) => `${o.objectApiName} ${count(o.touched)}`),
      )}`,
    );
  }
  const carried = diff.objects.filter((o) => carriersOf(o) > 0);
  if (carried.length > 0) {
    lines.push(
      '  brought back for a moment: ' +
        `${someOf(carried.map((o) => `${o.objectApiName} ${count(carriersOf(o))}`))} ` +
        '— records the checkpoint does not hold whose delete since deleted records of it too: ' +
        'Salesforce gives those back with them only, so they come back, then go back to the ' +
        'recycle bin with what came back with them; what the org runs on them runs twice',
    );
  }
  const cannot = new Map<string, string[]>();
  for (const object of diff.objects) {
    for (const line of object.cannotUndo) {
      if (line.count === 0) continue;
      cannot.set(line.reason, [
        ...(cannot.get(line.reason) ?? []),
        `${object.objectApiName} ${count(line.count)}`,
      ]);
    }
  }
  for (const [reason, objects] of cannot) {
    lines.push(`  can't be undone: ${someOf(objects)} — ${CANNOT_UNDO_WORDS[reason] ?? reason}`);
  }
  const remade = diff.objects.filter((o) => toRecreateOf(o) > 0);
  if (remade.length > 0) {
    lines.push(
      `  to make again, with new Ids: ${someOf(
        remade.map((o) => `${o.objectApiName} ${count(toRecreateOf(o))}`),
      )} — deleted since and no longer in the recycle bin: made again from the checkpoint, the ` +
        'lookups it holds that named them naming the new Ids; anything outside Salesforce that ' +
        'names their old Ids no longer finds them',
    );
    lines.push(...remadeRequiredLines(diff, checkpoint.name));
  }
  // What it leaves all the same: making it again runs what it does not ask about.
  const left =
    totals.toBringBack > 0 ? remakeLeftOf(diff, answer.automation, acceptAutomation) : undefined;
  if (left) {
    const runs =
      left.fired.length > 0
        ? `making them again runs ${someOf(left.fired, 4)}`
        : 'what runs as they are made again could not all be read';
    lines.push(
      '  if Salesforce answers that a record to bring back is no longer in the recycle bin — it ' +
        'still lists one emptied from it as deleted —, --accept-recreate makes it again with a ' +
        'new Id, with what was to come back with it; without it, the rewind leaves them and ' +
        'names them' +
        (left.objects.length > 0
          ? `; ${someOf(left.objects)} records it leaves all the same, with what was to come ` +
            `back with them, and names them: ${runs}, which this rewind does not ask about — a ` +
            'rewind after it counts them to make again, and asks'
          : ''),
    );
  }
  lines.push(...madeAsDraftLines(diff, answer.automation, left?.objects));
  const unexplained = diff.objects.filter((o) => o.unexplained > 0);
  if (unexplained.length > 0) {
    lines.push(
      `  left as they are: ${someOf(unexplained.map((o) => `${o.objectApiName} ${count(o.unexplained)}`))} ` +
        "— records the checkpoint doesn't hold although they're dated before it (a load with " +
        'back-dated creation dates?); a rewind deletes nothing it cannot prove was created since',
    );
  }
  for (const { words, of } of undoCannotByReason(diff.undoCannot)) {
    lines.push(
      `  undo couldn't bring back: ${someOf(
        of.map((u) => `${u.objectApiName} ${count(u.count)}`),
      )} — ${words.preview}`,
    );
  }
  for (const { objectApiName, children, records } of diff.unseen ?? []) {
    lines.push(
      `  also deleted with them, out of sight: deleting ${count(records)} ${objectApiName} also ` +
        `deletes what ${user} can't see under them in ${someOf(children)}; Rewind can't ` +
        'count those, and deletes them only with --accept-unseen',
    );
  }
  for (const object of diff.objects) {
    for (const outside of object.outside) {
      // A file to delete attached outside the checkpoint too leaves it as
      // well: said as files, not as records created under them. Kept with
      // what they hang from, without --accept-outside, they stay.
      const kept = keptOutside !== undefined;
      lines.push(
        object.objectApiName === FILE_OBJECT && outside.objectApiName === FILE_LINK_OBJECT
          ? `  also attached outside the checkpoint: ${count(outside.parents)} file(s) it deletes, ` +
              `by ${count(outside.count)} link(s) to a library, a group or a record of another ` +
              'object — deleting them removes them from there as well'
          : kept
            ? `  kept with what they hang from, outside the checkpoint: ${count(outside.count)} ` +
              `${outside.objectApiName} created under ${count(outside.parents)} ` +
              `${object.objectApiName} — --accept-outside deletes them with what they hang from`
            : `  also deleted with them, outside the checkpoint: ${count(outside.count)} ` +
              `${outside.objectApiName} created under ${count(outside.parents)} ${object.objectApiName}`,
      );
    }
    lines.push(...platformRowLines(orgName, object, keptOutside !== undefined));
  }
  lines.push(...previewFilesLines(orgName, diff));
  // A field gone since is not compared either, and nobody chose that: the
  // lines below name it, with what brings it back. Nor did anybody choose a
  // field DataOps masked since, left masked: its own line above names it, and
  // this one said the user had left out fields no one had named.
  const maskedAside = new Set(
    diff.maskedSince && diff.maskedSince.givenBack !== true
      ? diff.maskedSince.fields.map((field) => field.toLowerCase())
      : [],
  );
  const notCompared = diff.objects.flatMap((o) => {
    const drift = o.schemaDrift;
    const gone = new Set([
      ...(drift?.removed ?? []),
      ...(drift?.hidden ?? []),
      ...(drift?.uncertain?.fields ?? []),
    ]);
    return o.notCompared
      .filter((f) => !gone.has(f))
      .map((f) => `${o.objectApiName}.${f}`)
      .filter((field) => !maskedAside.has(field.toLowerCase()));
  });
  if (notCompared.length > 0) {
    lines.push(`  not compared (you chose): ${someOf(notCompared)}`);
  }
  for (const object of diff.objects) {
    const drift = object.schemaDrift;
    if (!drift) continue;
    const named = (fields: string[]) => fields.map((f) => `${object.objectApiName}.${f}`);
    if (drift.removed.length > 0) {
      lines.push(
        `  fields deleted since: ${someOf(named(drift.removed))} — restore them from Deleted ` +
          'Fields, then rewind',
      );
    }
    // Gone from the describe as a deleted field is, but there still: no
    // Deleted Fields brings it back, an access given does.
    if ((drift.hidden ?? []).length > 0) {
      lines.push(
        `  fields hidden from ${user} by field-level security since: ` +
          `${someOf(named(drift.hidden ?? []))} — rewind does not put them back; give ${user} ` +
          'read and edit access to them, then rewind again',
      );
    }
    if (drift.uncertain !== undefined && drift.uncertain.fields.length > 0) {
      lines.push(
        `  fields gone from what ${orgName} shows ${user}: ${someOf(named(drift.uncertain.fields))} ` +
          '— deleted since (restore them from Deleted Fields within 15 days), or hidden by ' +
          `field-level security (give ${user} read and edit access); rewind does not put them ` +
          'back' +
          (drift.uncertain.reason !== undefined
            ? ` (which, ${orgName} would not say: ${drift.uncertain.reason})`
            : ''),
      );
    }
    if (drift.added.length > 0) {
      lines.push(`  fields added since, their values left alone: ${someOf(named(drift.added))}`);
    }
    if (drift.changed.length > 0) {
      lines.push(`  fields changed since, tried one by one: ${someOf(named(drift.changed))}`);
    }
  }
  // Their fields were not described: a field deleted or hidden there since
  // is not known, and a rewind, writing nothing there, does not need it.
  const notChecked = diff.fieldsNotChecked ?? 0;
  if (notChecked > 0) {
    lines.push(
      `  fields not checked for changes in ${count(notChecked)} objects nothing changed in: a ` +
        'rewind writes nothing there',
    );
  }
  for (const unread of diff.unread) {
    lines.push(
      `  could not be read: ${unread.objectApiName} — ${unread.reason} (never taken for unchanged)`,
    );
  }
  if (answer.automation) {
    lines.push(...automationLines(orgName, answer.automation, rewindStepsOf(diff)));
  }
  if (answer.emails) lines.push(...emailLines(orgName, answer.emails));
  if (answer.emailsUncounted !== undefined) {
    lines.push(
      `  emails: not counted, ${answer.emailsUncounted} could not be read — what they send as ` +
        'the rewind writes is not known; --accept-automation covers it',
    );
  }
  lines.push(...deliverabilityLines(orgName, answer));
  lines.push(estimateLine(answer.estimate));
  if (answer.refusal) {
    lines.push(
      `  a rewind now would be refused (${answer.refusal.code}): ${answer.refusal.message}`,
    );
  }
  return lines;
}

/** The object a Salesforce File is a record of, as a checkpoint that holds files holds it. */
const FILE_OBJECT = 'ContentDocument';

/** The link between a file and a record, which a checkpoint holds with its file. */
const FILE_LINK_OBJECT = 'ContentDocumentLink';

/**
 * What a rewind of a checkpoint that holds files does to the links between
 * its files and its records, and leaves of the org's files: the links it
 * removes, puts back and gives their sharing back, the files no record of the
 * checkpoint links to, the file storage what it brings back takes and what
 * Undo would take again, and what a user without Query All Files cannot see.
 * Nothing for a checkpoint that holds no files.
 */
function previewFilesLines(orgName: string, diff: Pick<RewindDiff, 'objects' | 'files'>): string[] {
  const files = diff.files;
  if (files === undefined) return [];
  const lines: string[] = [];
  if (files.unlink > 0) {
    lines.push(
      `  links to remove: ${count(files.unlink)} added since between a file and a record that ` +
        'both stay — the file stays, no longer attached to that record',
    );
  }
  if (files.relink > 0) {
    lines.push(
      `  links to put back: ${count(files.relink)} removed since between a file and a record ` +
        'that both stay, each under a new Id: Salesforce keeps no removed link in the recycle bin',
    );
  }
  if (files.updateLinks > 0) {
    lines.push(
      `  links to give their sharing back: ${count(files.updateLinks)} — who sees the file from ` +
        "the record, and with what access; a link to an account keeps its access, which Salesforce doesn't let change",
    );
  }
  if (files.outsideAdded > 0) {
    lines.push(
      `  kept: ${count(files.outsideAdded)} file(s) added since, as no record of this checkpoint ` +
        "links to them (a user's own, a library's)",
    );
  }
  if (files.outsideDeleted > 0) {
    lines.push(
      `  left in the recycle bin: ${count(files.outsideDeleted)} file(s) deleted since, as no ` +
        'record of this checkpoint linked to them',
    );
  }
  const fileRow = diff.objects.find((object) => object.objectApiName === FILE_OBJECT);
  const back = fileRow === undefined ? 0 : toBringBackOf(fileRow);
  const { storage } = files;
  if (back > 0 && storage.bringBack > 0) {
    lines.push(
      `  file storage: bringing back ${count(back)} file(s) takes ${megabytes(storage.bringBack)} ` +
        'again; ' +
        (storage.remaining === undefined
          ? `${orgName} did not say how much it has left`
          : `${orgName} has ${megabytes(storage.remaining)} left`),
    );
  }
  if (storage.undo > 0) {
    lines.push(
      `  undo would bring back the files this rewind deletes: ${megabytes(storage.undo)} of file ` +
        'storage again',
    );
  }
  if (files.blindSpot) lines.push(BLIND_SPOT_LINE);
  return lines;
}

/** What `preview --json` prints: see the help. */
export function previewJson(
  orgName: string,
  checkpoint: Pick<OrgCheckpoint, 'checkpointId' | 'name' | 'takenAt'>,
  answer: PreviewAnswer,
  selection?: Selection,
  kept?: Selection,
  staging = false,
): Record<string, unknown> {
  // Of a rewind limited to some objects, its numbers; the diff whole. Of one
  // that keeps what records outside the checkpoint hang from, what it
  // writes, the org differing all the same.
  const counted = selection?.diff ?? kept?.diff ?? answer.diff;
  return {
    checkpoint: {
      id: checkpoint.checkpointId,
      name: checkpoint.name,
      takenAt: checkpoint.takenAt,
      org: orgName,
    },
    // Asked about before it writes: `sandforge env` says it in its own question.
    ...(staging ? { staging: true } : {}),
    ...(selection ? { objects: [...selection.plan.objects] } : {}),
    ...previewTotals(counted),
    carriers: counted.objects.reduce((total, o) => total + carriersOf(o), 0),
    differs: orgDiffers(selection?.diff ?? answer.diff),
    ...(selection ? { selection: selection.plan } : {}),
    ...(kept ? { kept: kept.plan.left } : {}),
    diff: answer.diff,
    estimate: answer.estimate,
    ...(answer.automation ? { automation: answer.automation } : {}),
    ...(answer.emails ? { emails: answer.emails } : {}),
    ...(answer.emailsUncounted !== undefined ? { emailsUncounted: answer.emailsUncounted } : {}),
    ...(answer.deliverability ? { deliverability: answer.deliverability } : {}),
    ...(answer.refusal ? { refusal: answer.refusal } : {}),
    ...(answer.diff.maskedSince ? { maskedSince: answer.diff.maskedSince } : {}),
    ...(answer.diff.erasedSince ? { erasedSince: answer.diff.erasedSince } : {}),
  };
}

/**
 * The exit code of a preview: 3 with `--fail-on-change` when the org differs
 * from the checkpoint ({@link orgDiffers}), 0 otherwise — a preview answered
 * is a preview done, whatever it found.
 */
export function previewExitCode(
  diff: Pick<RewindDiff, 'objects' | 'unread'>,
  failOnChange: boolean,
): number {
  return failOnChange && orgDiffers(diff) ? PARTIAL_EXIT : DONE_EXIT;
}

// ─── A rewind of some objects ────────────────────────────────────────────────

/**
 * A rewind limited to some objects, as its preview and its plan say it
 * (`checkpoint:plan-selection`): the diff counted as that rewind writes, and
 * the plan itself.
 */
export interface Selection {
  plan: RewindSelectionPlan;
  diff: RewindDiff;
}

/** Why a rewind limited to some objects leaves records of them, as the lines say it. */
const SELECTION_LEFT_WORDS: Readonly<Record<RewindSelectionLeftReason, string>> = {
  needsUnpickedParent:
    'they come back only with a parent this rewind leaves deleted, or look up a record it ' +
    'leaves deleted, which Salesforce refuses: those lookups are left, the rest written',
  heldByUnpicked:
    'records of an object not named made since hang from them and hold some of their values ' +
    'in place: given back but for those',
  outsideNotAccepted:
    'records of an object not named made since hang from them, which deleting them would delete ' +
    'too: kept, unless --accept-outside',
  holdsLeft:
    'records this rewind leaves as they are hang from them, which deleting them would delete ' +
    'too, or for which Salesforce refuses it: kept',
  contactKept:
    'the relation of a contact made since to its own account, which Salesforce deletes only ' +
    'with the contact, and this rewind leaves the contact: kept with it',
  keyTaken:
    'rows of a custom setting whose owner or name a row made since holds: brought back once it ' +
    'is gone',
};

/**
 * What a preview of a rewind limited to some objects adds: what it deletes of
 * the others — what comes back with a record it brings back, deleted again,
 * and what goes with a record it deletes —, what it leaves of them and why,
 * and the objects to add.
 */
/**
 * What a rewind without `--accept-outside` keeps of what it would delete, for
 * records made since outside what it rewinds that hang from them, and what it
 * deletes once the flag is given.
 */
export interface KeptForOutside {
  /** The records it keeps for them, and those they hang from as far up as they go. */
  records: number;
  /** What it deletes with `--accept-outside`. */
  withFlag: number;
  /** Whether it is limited to some objects: what hangs from them is outside the objects named. */
  limited: boolean;
  /** Of what it deletes with `--accept-outside`, what Undo couldn't bring back. */
  undoCannot?: RewindUndoCannot[];
}

/** The reasons a rewind keeps a record it would delete for what hangs from it. */
const KEPT_FOR_OUTSIDE: ReadonlySet<RewindSelectionLeftReason> = new Set([
  'outsideNotAccepted',
  'holdsLeft',
  'contactKept',
]);

/**
 * The line under the three numbers of a rewind that keeps records for what
 * outside it hangs from them: how many, why, and the flag that deletes them.
 * Said only further down, the preview of a rewind of a run's own objects led
 * with "0 to delete" while a feed item its automation made held the contact,
 * and that the contact the account, live.
 */
export function keptForOutsideLine(kept: KeptForOutside): string {
  const lost = kept.undoCannot ?? [];
  return (
    `  ${count(kept.records)} kept of what it would delete: records made since outside ` +
    `${kept.limited ? 'the objects named' : 'the checkpoint'} hang from them, or from what they ` +
    `hold, which deleting them would delete too — with --accept-outside, ${count(kept.withFlag)} ` +
    'to delete, those records with them' +
    (lost.length > 0
      ? `, and undo couldn't bring back ` +
        `${someOf(lost.map((u) => `${u.objectApiName} ${count(u.count)}`))}: that rewind is ` +
        'refused without --accept-no-undo'
      : '')
  );
}

/**
 * What a rewind of `objects` — every object, none named — keeps for what
 * outside it hangs from its records, as `counted`, its plan without
 * `--accept-outside`, says, and what it deletes with the flag, as its plan
 * with it says: asked of the host, read from the preview's folder on this
 * machine, the org not read. Nothing when the flag is given, or when nothing
 * is kept for that.
 */
async function keptForOutsideOf(
  host: PanelHost,
  checkpoint: OrgCheckpoint,
  diff: RewindDiff,
  counted: Selection | undefined,
  objects: readonly string[] | undefined,
  acceptOutside: boolean,
): Promise<KeptForOutside | undefined> {
  if (acceptOutside || counted === undefined) return undefined;
  const left = counted.plan.left;
  if (!left.some((entry) => entry.reason === 'outsideNotAccepted')) return undefined;
  const records = left
    .filter((entry) => KEPT_FOR_OUTSIDE.has(entry.reason))
    .reduce((sum, entry) => sum + entry.count, 0);
  const every = checkpoint.objects.map(({ objectApiName }) => objectApiName);
  const accepted = await selectionOf(host, diff, objects ?? every, true);
  return {
    records,
    withFlag: previewTotals(accepted.diff).toDelete,
    limited: objects !== undefined,
    ...(accepted.plan.undoCannot.length > 0 ? { undoCannot: accepted.plan.undoCannot } : {}),
  };
}

export function selectionLines(plan: RewindSelectionPlan): string[] {
  const others = plan.acts.filter((act) => !act.picked);
  /** Of an object not picked, the records it deletes on their own, which Undo couldn't bring back. */
  const aloneOf = (objectApiName: string): number =>
    plan.undoCannot
      .filter((cannot) => cannot.objectApiName === objectApiName)
      .reduce((sum, cannot) => sum + cannot.count, 0);
  const again = others.flatMap((act) => {
    const records = act.toDelete - (act.withParent ?? 0) - aloneOf(act.objectApiName);
    return records > 0 ? [`${act.objectApiName} ${count(records)}`] : [];
  });
  const along = others.flatMap((act) =>
    (act.withParent ?? 0) > 0 ? [`${act.objectApiName} ${count(act.withParent ?? 0)}`] : [],
  );
  const alone = others.flatMap((act) => {
    const records = aloneOf(act.objectApiName);
    return records > 0 ? [`${act.objectApiName} ${count(records)}`] : [];
  });
  const lines = [
    `  limited to ${plan.objects.join(', ')}: the other objects are left as they are` +
      (again.length + along.length + alone.length > 0 ? ', but for the records said below' : '') +
      ', and what still differs in them is counted apart',
  ];
  if (again.length > 0) {
    lines.push(
      `  also deletes again ${someOf(again)} ` +
        '— made since, they come back with a record it brings back: leaving them would make a ' +
        'state that never existed',
    );
  }
  // Said as what goes outside the checkpoint is: deleted with the records the
  // rewind deletes, never sent, and brought back with them by its undo.
  if (along.length > 0) {
    lines.push(
      `  also deleted with them, outside the objects named: ${someOf(along)} — made since ` +
        'under the records it deletes, they go to the recycle bin with them, and an undo ' +
        'brings them back with them',
    );
  }
  // An order past Draft keeps the account it goes with from its delete: set
  // back to Draft first, which nothing said, and brought back a draft.
  const drafted = others.flatMap((act) =>
    (act.withParent ?? 0) > 0 && setBackToDraftOf([act.objectApiName]).length > 0
      ? [`${act.objectApiName} ${count(act.withParent ?? 0)}`]
      : [],
  );
  if (drafted.length > 0) {
    lines.push(
      `  set back to Draft first: ${someOf(drafted)} — past Draft, an order keeps the record it ` +
        'goes with from its delete; an undo brings it back a draft',
    );
  }
  // Gone with them, they would stay in the bin for good all the same: sent
  // first, they are said, and Undo says it as it tries them.
  if (alone.length > 0) {
    lines.push(
      `  also deleted on their own, outside the objects named: ${someOf(alone)} — made since ` +
        'under the records it deletes, they point at a record it deletes after them, and ' +
        "Salesforce keeps them in the recycle bin for good once it is deleted: Undo couldn't bring " +
        'them back',
    );
  }
  for (const left of plan.left) {
    lines.push(
      `  left: ${count(left.count)} ${left.objectApiName} record(s) — ${SELECTION_LEFT_WORDS[left.reason]}`,
    );
  }
  if (plan.needs.length > 0) {
    lines.push(
      `  to rewind those too, add ${plan.needs
        .map((n) => `--object ${n.objectApiName} (${count(n.records)} record(s) need it)`)
        .join(', ')}`,
    );
  }
  if (plan.acts.some((act) => act.picked && act.toDelete > 0)) {
    lines.push(
      '  a record of an object not named that looks up a record it deletes has that lookup ' +
        'emptied by Salesforce, and is dated that second',
    );
  }
  return lines;
}

/**
 * What Salesforce wrote of its own about the records of `object` the rewind
 * deletes, which goes with them and asks for nothing: each in its own words, a
 * post not created under a record nor a set under what it reports. When the
 * rewind keeps some records for what hangs from them, what was written about
 * those stays with them.
 */
function platformRowLines(
  orgName: string,
  object: Pick<RewindDiffObject, 'objectApiName' | 'platformRows'>,
  keeps: boolean,
): string[] {
  return (object.platformRows ?? []).map(({ objectApiName, count: rows, parents }) => {
    const about = `${count(parents)} ${object.objectApiName}`;
    const what =
      objectApiName === DUPLICATE_SET_OBJECT
        ? `in which ${orgName}'s duplicate rules reported ${about} since the checkpoint — an ` +
          `undo brings ${rows === 1 ? 'it back without its' : 'them back without their'} ` +
          'items, which Salesforce does not return'
        : objectApiName === POST_OBJECT
          ? `Salesforce wrote itself as ${about} were created or changed, that no one ` +
            'commented or liked'
          : `Salesforce wrote itself about ${about}`;
    return (
      `  also deleted with them, outside the checkpoint: ${count(rows)} ${objectApiName} ${what}` +
      (keeps ? '; those of a record it keeps stay with it' : '')
    );
  });
}

/**
 * Whether a rewind of every object of `checkpoint` keeps records it would
 * otherwise delete: a checkpoint of picked objects, records outside it made
 * since under records it deletes, and no `--accept-outside`. It then keeps
 * those records, and what they hang from.
 */
export function keepsOutside(
  checkpoint: Pick<OrgCheckpoint, 'scope'>,
  diff: Pick<RewindDiff, 'objects'>,
  acceptOutside: boolean,
): boolean {
  return (
    !acceptOutside &&
    checkpoint.scope.mode === 'picked' &&
    diff.objects.some((object) => object.outside.length > 0)
  );
}

/**
 * What a rewind of every object keeps without `--accept-outside`, by its own
 * plan: what records outside the checkpoint hang from, and what that holds.
 * The table and the refusals count what it then writes: counted on the whole
 * diff, a dry run said an order it kept would be deleted, and its flow on
 * the order refused it, live.
 */
export function keptLines(plan: Pick<RewindSelectionPlan, 'left'>): string[] {
  return plan.left.map(
    (left) =>
      `  kept: ${count(left.count)} ${left.objectApiName} record(s) — ` +
      (left.reason === 'outsideNotAccepted'
        ? 'records outside the checkpoint made since hang from them, which deleting them would ' +
          'delete too: kept, unless --accept-outside'
        : SELECTION_LEFT_WORDS[left.reason]),
  );
}

/**
 * The plan of a rewind of every object that keeps what records outside the
 * checkpoint hang from, asked of the host as a rewind of some objects is,
 * every object picked; nothing when it keeps none.
 */
async function keptOf(
  host: PanelHost,
  checkpoint: OrgCheckpoint,
  diff: RewindDiff,
  acceptOutside: boolean,
): Promise<Selection | undefined> {
  if (!keepsOutside(checkpoint, diff, acceptOutside)) return undefined;
  const every = checkpoint.objects.map(({ objectApiName }) => objectApiName);
  return selectionOf(host, diff, every, false);
}

/**
 * The objects `asked` names as `checkpoint` holds them, whatever their case,
 * or a stop, exit 2, naming those it does not hold: the line asks what
 * cannot be.
 */
export function heldObjectsOrStop(checkpoint: OrgCheckpoint, asked: readonly string[]): string[] {
  const byName = new Map(
    checkpoint.objects.map(({ objectApiName }) => [objectApiName.toLowerCase(), objectApiName]),
  );
  const unknown = asked.filter((name) => !byName.has(name.toLowerCase()));
  if (unknown.length > 0) {
    throw new Stop(
      {
        code: 'NOT_HELD',
        message:
          `--object: '${checkpoint.name}' holds no ${unknown.join(', ')}. It holds ` +
          `${someOf(checkpoint.objects.map((o) => o.objectApiName))}. Nothing was run.`,
      },
      2,
    );
  }
  return asked.flatMap((name) => byName.get(name.toLowerCase()) ?? []);
}

/**
 * The plan of the rewind of `objects` the preview `diff` would make, asked of
 * the host: read from the preview's folder on this machine, the org not read.
 */
async function selectionOf(
  host: PanelHost,
  diff: RewindDiff,
  objects: readonly string[],
  acceptOutside: boolean,
): Promise<Selection> {
  const answer = await host.request({
    type: 'checkpoint:plan-selection',
    payload: {
      checkpointId: diff.checkpointId,
      previewId: diff.previewId,
      objects: [...objects],
      acceptOutside,
    },
    timeoutMs: LOCAL_TIMEOUT_MS,
  });
  if (answer.outcome !== 'answered') {
    throw new Stop(refusalOfAnswer(answer, 'The plan of the objects named'));
  }
  const plan = payloadOf(answer).plan as RewindSelectionPlan;
  return { plan, diff: selectionDiff(diff, plan) };
}

// ─── What a rewind and an undo say, and how they end the command ─────────────

/**
 * What the command line says lifts each refusal of a rewind held to bounds
 * or for want of an acceptance: its flags.
 */
const COMMAND_LINE_WORDS: BoundWords = {
  // As the flag is given: a number with no separator.
  limit: (max) => `--max-records ${max}`,
  mutes: true,
  lift: {
    acceptAutomation: 'give --accept-automation to rewind all the same',
    acceptEmails: 'add --accept-emails to rewind all the same',
    acceptNoUndo: 'give --accept-no-undo to rewind all the same',
    acceptRecreate: 'give --accept-recreate to rewind all the same',
    acceptUnseen: 'give --accept-unseen to rewind all the same',
    maxRecords: 'read its preview (--dry-run), then give a --max-records that holds it',
    refuseWhenActive: 'rewind once they are done, or without --refuse-when-active',
  },
};

/**
 * A rewind's own refusal in the command's words: refused for the org's
 * automation found between its preview and its first write — a flow
 * activated meanwhile —, it names the flag that lifts it, as the refusal its
 * preview would give does (`COMMAND_LINE_WORDS`), where the rewind says it as
 * the panel does.
 */
function rewindRefusalWords(refusal: CheckpointRefusalLike): CheckpointRefusalLike {
  return refusal.code === 'AUTOMATION'
    ? {
        ...refusal,
        message: refusal.message.replace(
          REWIND_AUTOMATION_LIFTED_BY,
          COMMAND_LINE_WORDS.lift.acceptAutomation,
        ),
      }
    : refusal;
}

/**
 * An undo's refusal in the command's words: refused for the org's
 * automation, it names the flag that lifts it, as a rewind's refusal does,
 * where the undo says it as the panel does.
 */
function undoRefusalWords(refusal: CheckpointRefusalLike): CheckpointRefusalLike {
  return refusal.code === 'AUTOMATION'
    ? {
        ...refusal,
        message: refusal.message.replace(
          UNDO_AUTOMATION_LIFTED_BY,
          'give --accept-automation to undo the rewind all the same',
        ),
      }
    : refusal;
}

/**
 * The refusal a rewind of what `answer` previewed would meet before it
 * writes, for want of a flag: deletions Undo couldn't bring back without
 * `--accept-no-undo`, records to make again with new Ids without
 * `--accept-recreate`, deletions that take along records `user` is not
 * proven to see without `--accept-unseen`, automation its writes fire — or
 * that could not all be read — without `--accept-automation`, the emails of
 * what still runs, which the org delivers or would not say it withholds,
 * without `--accept-emails`. Said before the question, as the page holds its
 * button until the box is ticked; the rewind itself refuses the same,
 * whatever this says. A pipeline's Rewind step is refused the same, naming
 * its settings (`rewindBounds.ts`).
 */
export function acceptanceRefusal(
  orgName: string,
  answer: Pick<PreviewAnswer, 'diff' | 'automation' | 'emailsUncounted' | 'deliverability'>,
  accepted: RewindAccepted,
  user = 'the user SandForge connects as',
): CheckpointRefusalLike | undefined {
  return acceptanceOf(
    orgName,
    answer,
    accepted,
    COMMAND_LINE_WORDS.lift,
    user,
    COMMAND_LINE_WORDS.mutes,
  );
}

/** What a rewind given none of the flags accepts: the rewind a preview previews. */
const NOTHING_ACCEPTED: RewindAccepted = {
  acceptAutomation: false,
  acceptNoUndo: false,
  acceptRecreate: false,
};

/**
 * Every refusal a rewind of what a preview read meets before it writes, in
 * order: the preview's own first — the org's lock, a run writing, its mute,
 * the day's requests and emails, file storage —, then each bound and
 * acceptance of `gates` ({@link boundsRefusals}) under another code. What
 * `rewind --dry-run` says for its flags, and `preview` for a rewind given
 * none.
 */
function refusalsOf(
  own: CheckpointRefusal | undefined,
  gates: readonly CheckpointRefusal[],
): CheckpointRefusal[] {
  return [...(own ? [own] : []), ...gates.filter((each) => each.code !== own?.code)];
}

/**
 * Whether a rewind or an undo that writes `writes` is one Production Guard
 * asks about in the extension: of a sandbox marked Staging there, or as its
 * checkpoint was taken (`stagingMarks.ts`).
 */
async function stagingAsks(
  checkpoint: OrgCheckpoint,
  storeRoot: string,
  writes: ActWrites | undefined,
): Promise<boolean> {
  return asksOnStaging(writes) && (await markedStaging(checkpoint, storeRoot));
}

/**
 * The line of a refusal a rewind meets now, under the numbers of its dry run.
 * The one of a sandbox marked Staging holds with `--yes` alone: at a terminal
 * the question says it.
 */
function wouldBeRefused({ code, message }: CheckpointRefusal): string {
  const which = code === 'STAGING_UNCONFIRMED' ? 'a rewind with --yes' : 'a rewind now';
  return `  ${which} would be refused (${code}): ${message}`;
}

/** The question a rewind asks before it writes: what it does, typed as the page asks it. */
export function rewindQuestion(
  orgName: string,
  checkpoint: Pick<OrgCheckpoint, 'name' | 'takenAt'>,
  diff: Pick<RewindDiff, 'objects'> & Partial<Pick<RewindDiff, 'files'>>,
  objects?: readonly string[],
): string {
  const what =
    objects !== undefined && objects.length > 0 ? `${objects.join(', ')} of ${orgName}` : orgName;
  const totals = previewTotals(diff);
  const remakes = totals.toRecreate - remadeRefused(diff.objects);
  const remade =
    remakes > 0
      ? `, and makes ${count(remakes)} record(s) the recycle bin no longer holds again, ` +
        'with new Ids'
      : '';
  const carriers = diff.objects.reduce((total, o) => total + carriersOf(o), 0);
  const carried =
    carriers > 0
      ? `, with ${count(carriers)} record(s) brought back for a moment, whose delete had deleted ` +
        'records of the checkpoint too, then deleted again'
      : '';
  const links = linkWritesOf(diff);
  const linked =
    links > 0
      ? `, and puts ${count(links)} link(s) between files and records back as they were`
      : '';
  return (
    `Rewind ${what} to '${checkpoint.name}': it deletes the ${count(totals.toDelete)} ` +
    `record(s) created since ${when(checkpoint.takenAt)}, gives ${count(totals.toGiveBack)} ` +
    `record(s) their values from then back, and brings back ${count(totals.toBringBack)} ` +
    `record(s) from the recycle bin${carried}${remade}${linked} — whoever made these changes. What it changes is ` +
    `kept, so it can be undone. Type ${orgName} to rewind it:`
  );
}

/** Planned, done and left of one brick's work, summed over its objects. */
interface Tally {
  planned: number;
  done: number;
  left: number;
}

const sumOf = <T>(rows: readonly T[], of: (row: T) => number): number =>
  rows.reduce((total, row) => total + of(row), 0);

/** What a rewind or an undo deleted, gave back and brought back, all objects together. */
function talliesOf(result: Pick<RewindResult, 'deleted' | 'restored' | 'undeleted'>): {
  deleted: Tally;
  givenBack: Tally;
  broughtBack: Tally;
} {
  const deletedDone = sumOf(result.deleted, (o) => o.deleted);
  const deletedPlanned = sumOf(result.deleted, (o) => o.planned);
  const givenDone = sumOf(result.restored, (o) => o.restored + (o.restoredWithout ?? 0));
  const givenPlanned = sumOf(result.restored, (o) => o.planned);
  const backDone = sumOf(result.undeleted, (o) => o.undeleted + o.alreadyBack);
  const backPlanned = sumOf(result.undeleted, (o) => o.planned);
  return {
    deleted: {
      planned: deletedPlanned,
      done: deletedDone,
      left: Math.max(0, deletedPlanned - deletedDone - sumOf(result.deleted, (o) => o.alreadyGone)),
    },
    givenBack: {
      planned: givenPlanned,
      done: givenDone,
      left: Math.max(0, givenPlanned - givenDone - sumOf(result.restored, (o) => o.alreadyGone)),
    },
    broughtBack: {
      planned: backPlanned,
      done: backDone,
      left: Math.max(0, backPlanned - backDone),
    },
  };
}

/** What a rewind made again with new Ids, all objects together. */
function recreatedTally(result: Pick<RewindResult, 'recreated'>): Tally {
  const made = result.recreated ?? [];
  const planned = sumOf(made, (o) => o.planned);
  const done = sumOf(made, (o) => o.created);
  return { planned, done, left: Math.max(0, planned - done) };
}

/**
 * Of what an undo sent to the recycle bin, the records the rewind had made
 * again: per object, as many of those it deleted as were made again and are
 * no longer in the org — the others went with a record it deleted.
 */
function remadeDeleted(result: Pick<RewindResult, 'deleted' | 'remade'>): number {
  return (result.remade ?? []).reduce((total, made) => {
    const deleted = sumOf(
      result.deleted.filter((o) => o.objectApiName === made.objectApiName),
      (o) => o.deleted,
    );
    return total + Math.min(deleted, made.count);
  }, 0);
}

/**
 * A user who changed records, by the name the run read for them, else by the
 * one the preview read, else by their id.
 */
function userOf(
  { by, byName }: Pick<RewindResidual, 'by' | 'byName'>,
  names: Readonly<Record<string, string>>,
): string {
  if (by === undefined) return 'another user';
  return byName ?? names[by] ?? by;
}

/** Why a record still differs once a rewind or an undo read the org again, as a person reads it. */
function residualWords(
  act: 'rewind' | 'undo',
  residual: RewindResidual,
  names: Readonly<Record<string, string>>,
): string {
  switch (residual.reason) {
    case 'automation':
      return act === 'rewind'
        ? 'kept by your automation, which sets them again on save: rewind --ignore-field ' +
            '<Object.Field> stops comparing such a field'
        : 'set again on save by your automation, since the undo gave them back their values';
    case 'changedDuringRewind':
      return `changed during the ${act} by ${userOf(residual, names)}: left as they made them`;
    case 'changedSincePreview':
      return 'changed since the preview: rewind again to include them';
    case 'refused':
      return (
        `refused: ${residual.message ?? 'the org gave no reason'}` +
        // Every later rewind meets the same refusal of the same value.
        (act === 'rewind' && residual.message?.includes(CHECKPOINT_VALUE_NOT_TAKEN) === true
          ? '; rewind --ignore-field <Object.Field> stops comparing such a field'
          : '')
      );
    case 'notInBin':
      return (
        'no longer in the recycle bin — emptied from it, or kept there for good —: Salesforce ' +
        'still lists them as deleted but will not bring them back; --accept-recreate makes them ' +
        'again with new Ids'
      );
    case 'goneForGood':
      return (
        'deleted since and no longer in the recycle bin, and not made again (a file, whose body ' +
        "the checkpoint does not hold, or a record deleted while it was taken): they can't come back"
      );
    case 'kept':
      return residual.message ?? 'kept as they are';
    case 'notBack':
      return (
        'brought back without their items, gone for good' +
        (residual.message !== undefined ? ` (${residual.message})` : '') +
        ': Salesforce brings a deleted duplicate record set back without its items'
      );
    case 'relationGone':
      return (
        'not brought back, gone for good: Salesforce brings back no relation between a contact ' +
        'and another account once both were deleted'
      );
  }
}

/**
 * What a rewind stopped before its first write says, as the page says it,
 * whether it was stopped before its operation was listed, answered
 * `CANCELLED`, or after, answered with its result.
 */
function stoppedBeforeWritingWords(orgName: string, checkpointName: string): string {
  return (
    `Stopped before it wrote anything: ${orgName} is as it was before this rewind. Rewind ` +
    `again to rewind it to '${checkpointName}'.`
  );
}

/**
 * The lines a rewind prints once it answered, stopped part way included.
 *
 * @param store - The folder the checkpoints were read in, when it is not the
 *   one a command reads unless told: the undo's line names it.
 */
export function rewindLines(
  orgName: string,
  checkpoint: Pick<OrgCheckpoint, 'checkpointId' | 'name' | 'ignoredFields'>,
  result: CommandResult,
  names: Readonly<Record<string, string>> = {},
  store?: string,
): string[] {
  const differing = sumOf(result.residual, (r) => r.count);
  const others = result.residual.filter((r) => r.reason === 'changedDuringRewind');
  const head: Record<RewindStatus, string> = {
    success:
      `${orgName} is back at '${checkpoint.name}': read again, nothing differs among the ` +
      'objects and fields it holds.',
    partial:
      `${orgName} is back at '${checkpoint.name}' but for ${count(differing)} record(s) that ` +
      'still differ, each said with why:',
    unstable:
      others.length > 0
        ? `Someone kept writing to ${orgName} during the rewind: ` +
          `${[...new Set(others.map((r) => userOf(r, names)))].join(', ')} changed ` +
          `${count(sumOf(others, (r) => r.count))} record(s), left as they made them. Rewind again ` +
          'once they have stopped.'
        : `Someone changed records of ${orgName} just as the rewind wrote them, and what they ` +
          'changed may have been written over, as said below.' +
          (differing > 0 ? ` ${count(differing)} record(s) still differ, each said with why.` : ''),
    failure:
      `Nothing of the rewind of ${orgName} to '${checkpoint.name}' went through: what still ` +
      'differs is said with why:',
    // Stopped before it sent anything, it has no undo: nothing to take back,
    // nothing between the org and the rewind before it.
    cancelled:
      result.undo === undefined
        ? stoppedBeforeWritingWords(orgName, checkpoint.name)
        : `Stopped part way: ${orgName} is between '${checkpoint.name}' and now. Rewind again to ` +
          `finish: it takes up from what still differs, and undo still returns ${orgName} to how ` +
          'it was before the rewind.',
  };
  const scope = result.scope;
  if (scope !== undefined && result.status === 'success') {
    head.success =
      `${scope.objects.join(', ')} of ${orgName} ${scope.objects.length > 1 ? 'are' : 'is'} back ` +
      `at '${checkpoint.name}': read again, nothing differs among them.`;
  }
  const tallies = talliesOf(result);
  // Back with a record it brought back, or back already: never sent themselves.
  const cameBack =
    sumOf(result.undeleted, (o) => o.alreadyBack) +
    sumOf(result.cameBackAlong ?? [], (o) => o.count);
  const lines = [head[result.status]];
  if (scope !== undefined) {
    const { objects, records } = scope.notRewound;
    lines.push(
      records > 0
        ? `  not rewound: ${count(records)} record(s) of ${someOf(objects)} still differ, left as ` +
            'they are — the rewind was limited to the objects named; add them with --object'
        : '  the objects not named match the checkpoint too',
    );
  }
  if (tallies.deleted.done > 0) {
    // What went with the record it hangs from was never sent: counted apart,
    // a rewind that sent 24 deletes says why 1,024 records are in the bin.
    const along = sumOf(result.wentAlong ?? [], (o) => o.count);
    lines.push(
      `  deleted ${count(tallies.deleted.done)} record(s) added since the checkpoint — created, ` +
        'or brought back from the recycle bin they were in when it was taken —' +
        (along > 0 ? `, ${count(along)} of them with the record they hang from` : '') +
        ' (in the recycle bin for up to 15 days)',
    );
  }
  const outside = Object.entries(result.outsideWent ?? {});
  if (outside.length > 0) {
    lines.push(
      `  deleted with them, outside the checkpoint: ${someOf(
        outside.map(([objectApiName, records]) => `${objectApiName} ${count(records)}`),
      )}`,
    );
  }
  if (tallies.givenBack.done > 0) {
    lines.push(`  gave ${count(tallies.givenBack.done)} record(s) back their checkpoint values`);
  }
  if (tallies.broughtBack.done > 0) {
    lines.push(
      `  brought back ${count(tallies.broughtBack.done - cameBack)} record(s) deleted since the ` +
        'checkpoint, with their original Ids' +
        (cameBack > 0 ? `, and ${count(cameBack)} that came back with them` : ''),
    );
  }
  // A rewind that wrote nothing brought nothing back for a moment.
  const carriers = result.status === 'failure' ? [] : (result.carriers ?? []);
  if (carriers.length > 0) {
    const which = someOf(carriers.map((o) => `${o.objectApiName} ${count(o.count)}`));
    lines.push(
      result.status === 'cancelled'
        ? `  of them, brought back for a moment: ${which} — records the checkpoint does not hold ` +
            'whose delete had deleted records of it too; stopped before it was through, those it ' +
            'had not deleted again yet are still in the org: rewind again deletes them, with ' +
            'what came back with them'
        : `  of them, brought back for a moment and deleted again: ${which} — records the ` +
            'checkpoint does not hold whose delete had deleted records of it too, back in the ' +
            'recycle bin with what came back with them',
    );
  }
  const remade = recreatedTally(result);
  if (remade.done > 0) {
    lines.push(
      `  made again ${count(remade.done)} record(s) the recycle bin no longer held, with new Ids`,
    );
  }
  const without = (result.recreated ?? []).flatMap((o) =>
    (o.without ?? []).map((field) => ({
      field: `${o.objectApiName}.${field}`,
      masked: o.withoutMasked?.includes(field) === true,
    })),
  );
  const chosen = without.filter(({ masked }) => !masked).map(({ field }) => field);
  if (chosen.length > 0) {
    lines.push(
      `  made again without ${someOf(chosen)}, not compared (you chose): to write ` +
        `${chosen.length === 1 ? 'it, untick it' : 'them, untick them'} in Stop comparing fields… ` +
        `of '${checkpoint.name}' in the Checkpoint panel, then rewind again`,
    );
  }
  const ignored = new Set(checkpoint.ignoredFields.map((field) => field.toLowerCase()));
  const maskedSince = without.filter((entry) => entry.masked).map(({ field }) => field);
  const both = maskedSince.filter((field) => ignored.has(field.toLowerCase()));
  if (both.length > 0) {
    const them = both.length === 1 ? 'it' : 'them';
    lines.push(
      `  made again without ${someOf(both)}, not compared (you chose) and masked since the ` +
        `checkpoint: to write what ${both.length === 1 ? 'it' : 'they'} held before the masking, ` +
        `untick ${them} in Stop comparing fields… of '${checkpoint.name}' in the Checkpoint ` +
        'panel, then rewind again with --accept-unmask, which unmasks the org',
    );
  }
  const masked = maskedSince.filter((field) => !ignored.has(field.toLowerCase()));
  if (masked.length > 0) {
    lines.push(
      `  made again without ${someOf(masked)}, masked since the checkpoint: rewind again with ` +
        `--accept-unmask to write what ${masked.length === 1 ? 'it' : 'they'} held before the ` +
        'masking, which unmasks the org',
    );
  }
  lines.push(...madeUpLines(result.recreated ?? [], checkpoint));
  // Stopped between their insert and their status: drafts, named by their new Ids.
  for (const drafts of result.draftsLeft ?? []) {
    lines.push(
      `  left as drafts: ${drafts.objectApiName} ${count(drafts.count)} (${someOf(drafts.ids, 3)}) ` +
        '— made again as drafts, the rewind stopped before it gave them back the status the ' +
        'checkpoint holds: rewind again gives it back to them, an update',
    );
  }
  for (const over of result.writtenOver ?? []) {
    lines.push(
      `  maybe written over: ${over.objectApiName} ${count(over.count)} (${someOf(over.ids, 3)}) — ` +
        `changed by ${userOf(over, names)} in the second before the rewind wrote them: their ` +
        'field history in Salesforce shows what was changed',
    );
  }
  lines.push(...typedLines('rewind', result));
  lines.push(...linksLines('rewind', orgName, result));
  lines.push(...followingLines('rewind', result, names));
  if (result.undo) {
    // The command whole, as a line runs it, and the folder it was read in:
    // "undo --org …" ran nowhere.
    lines.push(
      `  undo it until ${when(result.undo.until)}, sooner if the recycle bin fills: ` +
        `${commandOf('checkpoint')} undo --org ${orgName} --checkpoint ${checkpoint.checkpointId}` +
        (store !== undefined ? ` --store ${typedWord(store)}` : ''),
    );
    for (const { words, of } of undoCannotByReason(result.undo.cannot)) {
      lines.push(
        `  undo couldn't bring back: ${someOf(
          of.map((u) => `${u.objectApiName} ${count(u.count)}`),
        )} — ${words.result}`,
      );
    }
  }
  for (const gone of result.removedJournals ?? []) {
    lines.push(
      `  deleted the journal of rewind ${gone.rewindId} of '${gone.name}': undo reaches the last ` +
        'rewind of the org alone',
    );
  }
  lines.push(requestsUsedLine(result.apiRequests, count));
  return lines;
}

/** What someone typed on records a stopped rewind had given back, before it was taken up: kept, then given back. */
function typedLines(act: 'rewind' | 'undo', { typedSinceStop = [] }: CommandResult): string[] {
  if (typedSinceStop.length === 0) return [];
  const on = `${count(sumOf(typedSinceStop, (o) => o.count))} record(s) (${someOf(
    typedSinceStop.map((o) => `${o.objectApiName} ${count(o.count)}`),
  )})`;
  return [
    act === 'rewind'
      ? `  kept what someone typed on ${on} it had given back, before it was taken up: undo gives ` +
        'that back, not the values from before the rewind'
      : `  gave back what someone typed on ${on} while the rewind was stopped, not the values ` +
        'from before the rewind',
  ];
}

/**
 * What an undo stopped before its first write says, as the page says it,
 * whether it was stopped before its operation was listed, answered
 * `CANCELLED`, or after, answered with its result.
 */
function undoStoppedBeforeWritingWords(orgName: string): string {
  return (
    `Stopped before it wrote anything: ${orgName} is as the rewind left it, and the rewind ` +
    'can still be undone.'
  );
}

/** The lines an undo prints once it answered, stopped part way included. */
export function undoLines(
  orgName: string,
  checkpoint: Pick<OrgCheckpoint, 'name'>,
  result: CommandResult,
): string[] {
  const wrote = [...result.deleted, ...result.restored];
  const kept = sumOf(wrote, (o) => o.keptChanged);
  /** Of those, the ones someone else changed while the rewind was still writing. */
  const during = sumOf(wrote, (o) => o.keptChangedDuring ?? 0);
  const refused = sumOf(
    [...result.deleted, ...result.restored, ...result.undeleted],
    (o) => o.refused,
  );
  const differing = sumOf(result.residual, (r) => r.count) + refused;
  const back = `${orgName} is back as it was before its rewind to '${checkpoint.name}'`;
  const head: Record<RewindStatus, string> = {
    success: `${back}.`,
    partial:
      kept > 0 && differing === 0
        ? `${back}, except ${count(kept)} record(s) changed since the rewind` +
          `${during > 0 ? ', or by someone else while it was still writing' : ''}, left as they are now.`
        : `${back}, except ${count(differing + kept)} record(s), each said with why:`,
    unstable:
      `Someone changed records of ${orgName} during the undo: left as they made them, each said ` +
      'below.',
    failure: `Nothing of the undo of ${orgName}'s rewind went through: its reasons are said below.`,
    // Stopped before its first write, the org is not between: as the rewind left it.
    cancelled: rewindWroteNothing(result)
      ? undoStoppedBeforeWritingWords(orgName)
      : `Stopped part way: ${orgName} is between the rewind and how it was before it. Undo ` +
        'again to finish: it takes up what this one left.',
  };
  const tallies = talliesOf(result);
  const lines = [head[result.status]];
  // What the rewind made again is deleted again, never sent back; what came
  // back with a record goes with it, never sent on its own: counted, the
  // feeds and histories that went with their records read as sends the undo
  // never made.
  const remade = remadeDeleted(result);
  const along = sumOf(result.wentAlong ?? [], (o) => o.count);
  const sentBack = tallies.deleted.done - remade - along;
  if (sentBack > 0) {
    lines.push(
      `  sent back to the recycle bin ${count(sentBack)} record(s) the rewind brought back` +
        (along > 0 ? ', with what came back with them' : ''),
    );
  }
  if (remade > 0) {
    lines.push(
      `  deleted again ${count(remade)} record(s) the rewind made again, with what was deleted with them`,
    );
  }
  const alone = result.carriedAlone ?? [];
  if (alone.length > 0) {
    lines.push(
      `  of them, back in the recycle bin on their own: ${someOf(
        alone.map((o) => `${o.objectApiName} ${count(o.count)}`),
      )} — they had gone there with a record the rewind brought back for a moment, which stays ` +
        'there; they come back alone, under the parent the checkpoint gave them',
    );
  }
  if (tallies.broughtBack.done > 0) {
    // What went with a record it brought back came back with it, never sent:
    // a rewind that sent one account of six said the undo brought back one.
    const cameBack = sumOf(result.cameBackAlong ?? [], (o) => o.count);
    lines.push(
      `  brought back ${count(tallies.broughtBack.done)} record(s) the rewind deleted` +
        (cameBack > 0 ? `, ${count(cameBack)} of them with the record they hang from` : ''),
    );
  }
  if (tallies.givenBack.done > 0) {
    lines.push(
      `  gave ${count(tallies.givenBack.done)} record(s) back the values they had before the rewind`,
    );
  }
  if (kept > during) {
    lines.push(
      `  kept ${count(kept - during)} record(s) changed since the rewind: undo leaves them as ` +
        'they are now',
    );
  }
  if (during > 0) {
    lines.push(
      `  kept ${count(during)} record(s) changed by someone else while the rewind was still ` +
        'writing: undo leaves them as they are now',
    );
  }
  // Named, as an undo takes none of them: who to ask, and what to look at.
  for (const { objectApiName, by, ids } of keptByUser(result.keptAsChanged ?? [])) {
    lines.push(
      `    ${objectApiName}${by === undefined ? '' : `, last changed by ${result.userNames?.[by] ?? by}`}: ` +
        someOf(ids),
    );
  }
  for (const { objectApiName, count: of, records } of result.keptAsChanged ?? []) {
    if (of > records.length) {
      lines.push(`    ${objectApiName}: ${count(of - records.length)} more, not named here`);
    }
  }
  // Read as the org's automation's, and taken back with the rest: only the
  // reader knows the user it names for a colleague.
  const redated = wrote.reduce<ForgeRedatedByAutomation | undefined>(
    (sum, { redatedByAutomation: one }) => (one ? redatedMerged(sum, one) : sum),
    undefined,
  );
  for (const line of redatedByAutomationLines(redated, namedIn(result.userNames), 'rewind')) {
    lines.push(`  ${line.trim()}`);
  }
  lines.push(...typedLines('undo', result));
  lines.push(...linksLines('undo', orgName, result));
  lines.push(...followingLines('undo', result, {}));
  lines.push(requestsUsedLine(result.apiRequests, count));
  return lines;
}

/**
 * What a rewind, or its undo, did to the links between files and records,
 * the parts that apply: an undo removed again what the rewind put back, put
 * back what it removed and gave back the sharing from before it.
 */
function linksLines(
  act: 'rewind' | 'undo',
  orgName: string,
  result: Pick<RewindResult, 'files'>,
): string[] {
  const files = result.files;
  if (files === undefined) return [];
  const said =
    act === 'rewind'
      ? {
          unlinked: 'removed {n} link(s) added since between files and records: the files stay',
          relinked: 'put back {n} link(s) removed since between files and records, under new Ids',
          linksUpdated: 'gave {n} link(s) between files and records their sharing back',
        }
      : {
          unlinked: 'removed again {n} link(s) between files and records the rewind put back',
          relinked:
            'put back {n} link(s) between files and records the rewind removed, under new Ids',
          linksUpdated:
            'gave {n} link(s) between files and records back the sharing they had before the rewind',
        };
  const lines = (['unlinked', 'relinked', 'linksUpdated'] as const)
    .filter((part) => files[part] > 0)
    .map((part) => `  ${said[part].replace('{n}', count(files[part]))}`);
  if (files.linksRefused > 0) {
    lines.push(
      `  ${orgName} refused to write ${count(files.linksRefused)} link(s) between files and records`,
    );
  }
  return lines;
}

/** What still differs and why, what was refused, and what could not be read again. */
function followingLines(
  act: 'rewind' | 'undo',
  result: RewindResult,
  names: Readonly<Record<string, string>>,
): string[] {
  const lines = result.residual.map(
    (r) =>
      `  ${r.objectApiName} ${count(r.count)}` +
      (act === 'rewind' && r.reason === 'refused' && r.ids.length > 0
        ? ` [${idsNamed(r.ids, r.count)}]`
        : '') +
      ` — ${residualWords(act, r, names)}`,
  );
  // A duplicate record set its preview named among what goes along is no
  // object of the checkpoint: no read again compares it, and what the rewind
  // left of them is said from what it answered, each reason.
  if (act === 'rewind') {
    for (const object of result.deleted) {
      if (object.objectApiName !== DUPLICATE_SET_OBJECT) continue;
      const left = object.refused + object.keptChanged + object.keptDependents;
      if (left === 0) continue;
      lines.push(
        `  left: ${count(left)} ${DUPLICATE_SET_OBJECT} its preview named among what is deleted along` +
          (object.reasons.length > 0 ? ` — ${object.reasons.join('; ')}` : ''),
      );
    }
    lines.push(...rewindLeftLines(result));
  }
  // An undo names no residual for what the org refused it, nor for what it did
  // not reach or could not see: its bricks say why.
  if (act === 'undo') {
    lines.push(...undoLeftLines(result));
    for (const value of result.restored.flatMap((object) => object.valuesRefused ?? [])) {
      lines.push(`  not taken — ${valueRefusedOn(value)}`);
    }
  }
  for (const unread of result.unread ?? []) {
    lines.push(
      `  could not be read again: ${unread.objectApiName} — ${unread.reason} (never taken for ` +
        'unchanged)',
    );
  }
  return lines;
}

/** A rewind's or an undo's result, its requests those the whole command sent, part by part. */
type CommandResult = Omit<RewindResult, 'apiRequests'> & { apiRequests: ActRequests };

/** `result` with the requests of its command: see {@link requestsOfTheCommand}. */
function asCounted(
  result: RewindResult,
  before: SentBeforeTheAct,
  estimated?: number,
): CommandResult {
  const sent = commandRequests().sent();
  return {
    ...result,
    apiRequests: requestsOfTheCommand(result.apiRequests, sent, before, estimated),
  };
}

/** What `rewind --json` and `undo --json` print: see the help. */
export function resultJson(
  act: 'rewind' | 'undo',
  orgName: string,
  checkpoint: Pick<OrgCheckpoint, 'checkpointId' | 'name' | 'takenAt' | 'ignoredFields'>,
  result: CommandResult,
  diff?: Pick<RewindDiff, 'objects' | 'maskedSince' | 'erasedSince'>,
): Record<string, unknown> {
  const objects = new Map<
    string,
    { object: string; deleted: number; givenBack: number; broughtBack: number; refused: number }
  >();
  const of = (name: string) => {
    let row = objects.get(name);
    if (!row) {
      row = { object: name, deleted: 0, givenBack: 0, broughtBack: 0, refused: 0 };
      objects.set(name, row);
    }
    return row;
  };
  for (const o of result.deleted) {
    of(o.objectApiName).deleted += o.deleted;
    of(o.objectApiName).refused += o.refused;
  }
  for (const o of result.restored) {
    of(o.objectApiName).givenBack += o.restored + (o.restoredWithout ?? 0);
    of(o.objectApiName).refused += o.refused;
  }
  for (const o of result.undeleted) {
    of(o.objectApiName).broughtBack += o.undeleted + o.alreadyBack;
    of(o.objectApiName).refused += o.refused;
  }
  for (const o of result.recreated ?? []) of(o.objectApiName).refused += o.refused;
  const unread = (result.unread ?? []).map((u) => ({ object: u.objectApiName, reason: u.reason }));
  return {
    checkpoint: {
      id: checkpoint.checkpointId,
      name: checkpoint.name,
      takenAt: checkpoint.takenAt,
      org: orgName,
    },
    rewindId: result.rewindId,
    status: result.status,
    ...(result.scope
      ? { limitedTo: [...result.scope.objects], notRewound: { ...result.scope.notRewound } }
      : {}),
    ...talliesOf(result),
    ...(act === 'rewind'
      ? {
          recreated: recreatedTally(result),
          cannotUndo: (diff?.objects ?? []).flatMap((o) =>
            o.cannotUndo
              .filter((line) => line.count > 0)
              .map((line) => ({ object: o.objectApiName, reason: line.reason, count: line.count })),
          ),
        }
      : {}),
    ...(act === 'rewind' && (result.carriers ?? []).length > 0
      ? {
          carriers: (result.carriers ?? []).map((o) => ({
            object: o.objectApiName,
            count: o.count,
          })),
        }
      : {}),
    ...(act === 'rewind' && (result.draftsLeft ?? []).length > 0
      ? {
          draftsLeft: (result.draftsLeft ?? []).map((o) => ({
            object: o.objectApiName,
            count: o.count,
            ids: [...o.ids],
          })),
        }
      : {}),
    ...((result.typedSinceStop ?? []).length > 0
      ? {
          typedSinceStop: (result.typedSinceStop ?? []).map((o) => ({
            object: o.objectApiName,
            count: o.count,
          })),
        }
      : {}),
    ...(act === 'undo' && (result.keptAsChanged ?? []).length > 0
      ? {
          keptAsChanged: (result.keptAsChanged ?? []).map((o) => ({
            object: o.objectApiName,
            count: o.count,
            records: o.records.map((record) => ({ ...record })),
          })),
        }
      : {}),
    ...(act === 'undo' && (result.carriedAlone ?? []).length > 0
      ? {
          carriedAlone: (result.carriedAlone ?? []).map((o) => ({
            object: o.objectApiName,
            count: o.count,
          })),
        }
      : {}),
    ...(result.files ? { files: { ...result.files } } : {}),
    ...(result.undo
      ? {
          undo: {
            until: result.undo.until,
            cannot: result.undo.cannot.map((u) => ({
              object: u.objectApiName,
              count: u.count,
              ...(u.reason !== undefined ? { reason: u.reason } : {}),
            })),
          },
        }
      : {}),
    verify: {
      differences: sumOf(result.residual, (r) => r.count) + unread.length,
      stable: result.status !== 'unstable',
      passes: result.passes,
      notCompared: [
        ...checkpoint.ignoredFields,
        ...(diff?.maskedSince && diff.maskedSince.givenBack !== true
          ? diff.maskedSince.fields
          : []),
      ],
    },
    ...(diff?.maskedSince ? { maskedSince: diff.maskedSince } : {}),
    ...(diff?.erasedSince ? { erasedSince: diff.erasedSince } : {}),
    residual: result.residual.map((r) => ({
      object: r.objectApiName,
      reason: r.reason,
      ...(r.by !== undefined ? { by: r.by } : {}),
      ...(r.byName !== undefined ? { byName: r.byName } : {}),
      count: r.count,
      ids: [...r.ids],
      ...(r.message !== undefined ? { message: r.message } : {}),
    })),
    ...((result.writtenOver ?? []).length > 0
      ? {
          writtenOver: (result.writtenOver ?? []).map(({ objectApiName, ...over }) => ({
            object: objectApiName,
            ...over,
          })),
        }
      : {}),
    ...((result.historyUnread ?? []).length > 0 ? { historyUnread: result.historyUnread } : {}),
    unread,
    objects: [...objects.values()],
    apiRequests: result.apiRequests,
    result,
  };
}

/**
 * The exit code of a rewind or an undo, from how it ended: 0 when the org
 * reads as the checkpoint — or as before the rewind — among what it compares,
 * 3 when records still differ, those an undo kept as someone changed them
 * before it wrote them among them, 4 when someone else changed records during
 * a rewind, or what an undo had given back, 1 when nothing it set out to write
 * went through; stopped part way, the code of the signal that stopped it.
 */
export function resultExitCode(status: RewindStatus, stoppedBy?: StopSignal): number {
  switch (status) {
    case 'success':
      return DONE_EXIT;
    case 'partial':
      return PARTIAL_EXIT;
    case 'unstable':
      return UNSTABLE_EXIT;
    case 'failure':
      return FAILED_EXIT;
    case 'cancelled':
      return stoppedBy !== undefined ? stopExitCode(stoppedBy) : FAILED_EXIT;
  }
}

// ─── Running it ──────────────────────────────────────────────────────────────

/** How long the page waits for what a take would hold and cost. */
const SCOPE_TIMEOUT_MS = 10 * 60_000;

/** How long the page waits for a take it started: as long as a write run. */
const TAKE_TIMEOUT_MS = 12 * 60 * 60_000;

/** How long a preview may read the org for. */
const PREVIEW_TIMEOUT_MS = 60 * 60_000;

/** How long a request that reads this machine alone may take. */
const LOCAL_TIMEOUT_MS = 5 * 60_000;

/** The most checkpoints one delete names. */
const DELETE_BATCH = 200;

/** What the command runs with, beside its line; tests give their own. */
export interface CheckpointCliDeps {
  /** Stands the host up: the product's own unless a test gives another. */
  createHost?: (options: PanelHostOptions) => PanelHost;
  /** Where the orgs' locks are; `~/.sandforge/locks` unless a test names another. */
  locksDir?: string;
}

/** A refusal, said on the log and, with --json, as the answer on stdout. */
class Stop extends Error {
  constructor(
    readonly refusal: CheckpointRefusalLike,
    readonly code: number = FAILED_EXIT,
    /**
     * What else refused it before it wrote, each under its own code: said
     * each on its line, and with the first under `wouldBeRefused`.
     */
    readonly also: readonly CheckpointRefusalLike[] = [],
  ) {
    super(refusal.message);
    this.name = 'Stop';
  }
}

/**
 * The answer of a command refused: its refusal, and, refused for more than
 * one reason, every one of them as `rewind --dry-run` lists them, the first
 * among them, under the keys a script already reads there.
 */
function refusalJson(stop: Stop): Record<string, unknown> {
  const all = [stop.refusal, ...stop.also];
  return {
    refusal: stop.refusal,
    ...(stop.also.length > 0
      ? {
          wouldBeRefused: all.map(({ code, message }) => `refused (${code}): ${message}`),
          wouldBeRefusedCodes: all.map((each) => each.code),
        }
      : {}),
  };
}

/** `stop`, the session an org stopped taking before what else refused it (`lostSessionFirst`). */
function withTheLostSession(stop: Stop): Stop {
  if (stop.code !== FAILED_EXIT) return stop;
  const [refusal, ...also] = lostSessionFirst([stop.refusal, ...stop.also]);
  return refusal === stop.refusal ? stop : new Stop(refusal, stop.code, also);
}

/** The payload of an answer, as an object. */
function payloadOf(answer: PanelAnswer): Record<string, unknown> {
  return (answer.message?.payload ?? {}) as Record<string, unknown>;
}

/** An answer that is not the response, as the refusal it stands for. */
function refusalOfAnswer(answer: PanelAnswer, what: string): CheckpointRefusalLike {
  const payload = payloadOf(answer);
  if (answer.outcome === 'unanswered') {
    return { code: 'UNANSWERED', message: `${what}: no answer came in time.` };
  }
  const message = typeof payload.message === 'string' ? payload.message : JSON.stringify(payload);
  const code = typeof payload.code === 'string' ? payload.code : answer.outcome.toUpperCase();
  const { holdingLimit: limit, retryAt, reasons } = payload;
  return withUnreadJobFlag({
    code,
    message,
    ...(typeof limit === 'number' ? { holdingLimit: limit } : {}),
    ...(typeof retryAt === 'string' ? { retryAt } : {}),
    ...(Array.isArray(reasons) ? { reasons: reasons as CheckpointRefusalReason[] } : {}),
    ...jobsNamedIn(payload),
  });
}

/** The Bulk API jobs a refusal says the org cannot be asked about. */
function jobsNamedIn({ unreadJobs }: Record<string, unknown>): { unreadJobs?: string[] } {
  return Array.isArray(unreadJobs) ? { unreadJobs: unreadJobs.map(String) } : {};
}

/** A preview as answered, the refusal its rewind would meet in the command line's words. */
function previewOf(answer: PanelAnswer): PreviewAnswer {
  const preview = payloadOf(answer) as unknown as PreviewAnswer;
  const { refusal } = preview;
  return refusal ? { ...preview, refusal: withUnreadJobFlag(refusal) } : preview;
}

/**
 * What else refused an act whose answer is a refusal, as the extension
 * names them beside it (`alsoRefused`): an undo refused for its automation
 * and for the emails the org delivers says both.
 */
function alsoRefusedOfAnswer(answer: PanelAnswer): CheckpointRefusalLike[] {
  const also = payloadOf(answer).alsoRefused;
  if (answer.outcome !== 'failed' || !Array.isArray(also)) return [];
  return also.flatMap((each: unknown) => {
    const said = (each ?? {}) as Record<string, unknown>;
    const { code, message } = said;
    return typeof code === 'string' && typeof message === 'string'
      ? [withUnreadJobFlag({ code, message, ...jobsNamedIn(said) })]
      : [];
  });
}

/** Run the command, what it sends the org counted; exported so it can be run on the memory org. */
export async function main(
  argv: string[] = process.argv,
  deps: CheckpointCliDeps = {},
): Promise<void> {
  await countedCommand(() => checkpointMain(argv, deps));
}

async function checkpointMain(argv: string[], deps: CheckpointCliDeps): Promise<void> {
  const args = parseArgs(argv);
  // On stderr with --json, where stdout carries the JSON alone.
  const say = (line: string): void => {
    process[args.json ? 'stderr' : 'stdout'].write(`${saidLine(line)}\n`);
  };
  const answerJson = (value: unknown): void => {
    if (args.json) process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  };

  const opened = openCheckpointStore({
    root: args.storeRoot,
    ...(deps.locksDir !== undefined ? { locksDir: deps.locksDir } : {}),
  });
  if ('refusal' in opened) {
    const message =
      `The checkpoints cannot be kept in ${opened.refusal.path}: ` +
      storeRefusalWords(opened.refusal, args.storeRoot, '--store <folder>');
    process.stderr.write(`${saidLine(message)}\n`);
    answerJson({ refusal: { code: 'STORE_REFUSED', message } });
    endWith(FAILED_EXIT);
    return;
  }
  const store = opened.store;

  // The host's own state: its config store, made for this run and removed
  // with it. Every org is connected afresh by the command that reaches it.
  const hostDir = mkdtempSync(join(tmpdir(), 'sandforge-checkpoint-'));
  const registry = new BackgroundOperationRegistry();
  let sweeping = false;
  let lastStep: string | undefined;
  let sweep: () => Promise<void> = () => Promise.resolve();
  let transfers: Transfers | undefined;
  /** The maskings left stopped the last write told, in the DataOps store of the command lines. */
  let maskings: MaskingsTold | undefined;
  const maskingStores = new MaskingStores('maskingStores' in args ? args : {});
  const warn = (line: string): void => say(`warning: ${line}`);
  let orgs: Pick<PanelHostWiring, 'orgRegistry' | 'orgManager'> | undefined;
  try {
    const host = (deps.createHost ?? createPanelHost)({
      storeDir: hostDir,
      log: (line) => {
        // What the sweep removed, each named; the extension's warnings. Its
        // failures come back as the answers this command says itself.
        if (sweeping && line.startsWith('[INFO] ')) say(line.slice('[INFO] '.length));
        else if (line.startsWith('[WARN] ')) say(`warning: ${line.slice('[WARN] '.length)}`);
      },
      compose: (wiring) => {
        wiring.handlers.setCheckpointStore(store);
        // The maskings `sandforge dataops` left stopped, which this host's own store does not hold.
        wiring.handlers.setMaskingsElsewhere((orgId) => {
          const org = wiring.orgManager.getOrg(orgId);
          if (!org) return undefined;
          return (maskings = maskingStores.on(
            { alias: org.alias, organizationId: org.orgId },
            warn,
          ));
        });
        // The rewind acts on the preview this command shows, as it read the org.
        wiring.handlers.rewindCheckpointsFromPreviewsAnswered();
        // The registry alone: the take is listed in it, and Ctrl-C stops it
        // through it as Live Operations' Cancel does. Nothing else the
        // handlers this command sends to reads the rest of these services.
        wiring.handlers.setInfraServices({
          backgroundRegistry: registry,
        } as Partial<InfraServices> as InfraServices);
        sweep = () => wiring.handlers.sweepCheckpoints();
        transfers = wiring.handlers;
        orgs = wiring;
      },
      onPost: (message: PostedMessage) => {
        if (message.type !== 'operation:progress') return;
        const step = (message.payload as { currentStep?: unknown } | undefined)?.currentStep;
        if (typeof step !== 'string' || step === lastStep) return;
        lastStep = step;
        say(`  ${step}`);
      },
    });

    sweeping = true;
    try {
      await sweep();
    } finally {
      sweeping = false;
    }

    const listAll = async (): Promise<CheckpointListEntry[]> => {
      const answer = await host.request({ type: 'checkpoint:list', timeoutMs: LOCAL_TIMEOUT_MS });
      if (answer.outcome !== 'answered') {
        throw new Stop(refusalOfAnswer(answer, 'The list of checkpoints'));
      }
      return (payloadOf(answer).checkpoints ?? []) as CheckpointListEntry[];
    };
    const connect = async (alias: string): Promise<SalesforceOrg> => {
      try {
        return await host.connect(alias);
      } catch (err: unknown) {
        if (err instanceof OrgUntypedError) {
          throw new Stop({ code: err.code, message: err.message });
        }
        throw new Stop({
          code: 'NOT_CONNECTED',
          // What sf said of the alias says what to do; "could not be reached"
          // sent the reader to the network.
          message:
            err instanceof SfSessionError
              ? err.message
              : `${alias} could not be reached: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    };

    // Through the connection the handlers open, from what `connect` registered.
    const userIdOf = async (org: SalesforceOrg): Promise<string> => {
      if (orgs === undefined) throw new Error('The host composed no handlers.');
      return takeOrgOf(
        await getJsforceConnection(org.id, orgs.orgRegistry, orgs.orgManager),
      ).userId();
    };

    switch (args.command) {
      case 'list': {
        const all = await listAll();
        const entries = args.org !== undefined ? checkpointsOf(all, args.org) : all;
        const of = args.org !== undefined ? { org: args.org, kept: all.length } : undefined;
        for (const line of listLines(entries, store.root, of)) say(line);
        answerJson(entries.map(listEntryJson));
        return;
      }
      case 'take':
        await take(args, host, await connect(args.org), store, registry, say, answerJson);
        return;
      case 'preview': {
        const all = await listAll();
        const entry = chosen(
          resolveCheckpoint(all, checkpointsOf(all, args.org), args.checkpoint, args.org),
        );
        const invalid = invalidRefusal(entry);
        if (invalid) throw new Stop(invalid);
        const checkpoint = entry.checkpoint as OrgCheckpoint;
        const objects =
          args.objects.length > 0 ? heldObjectsOrStop(checkpoint, args.objects) : undefined;
        const org = await connect(args.org);
        sameOrgOrStop(org, entry, checkpoint, args.org, 'preview');
        // The preview of the rewind its line runs, which has no --accept-outside:
        // its emails are those of what that rewind writes, as its plan of
        // some objects already was. Counted on every record, the Draft update
        // of an order the rewind keeps was among its emails, live.
        const answer = await host.request({
          type: 'checkpoint:preview',
          payload: {
            checkpointId: entry.checkpointId,
            ...(objects ? { objects } : {}),
            acceptOutside: false,
            ...jobsAccepted(args),
          },
          timeoutMs: PREVIEW_TIMEOUT_MS,
        });
        if (answer.outcome !== 'answered') {
          throw new Stop(refusalOfAnswer(answer, 'The preview'));
        }
        const preview = previewOf(answer);
        const selection = objects
          ? await selectionOf(host, preview.diff, objects, false)
          : undefined;
        const kept = objects ? undefined : await keptOf(host, checkpoint, preview.diff, false);
        const counted = selection ?? kept;
        const shown = counted ? { ...preview, diff: counted.diff } : preview;
        const keptOutside = await keptForOutsideOf(
          host,
          checkpoint,
          preview.diff,
          counted,
          objects,
          false,
        );
        // What a rewind given no flag meets, as rewind --dry-run says it: the
        // preview's own refusal, then each acceptance it needs. A preview of a
        // contact the recycle bin no longer gave back said "1 to make again"
        // and no refusal, and its rewind was refused RECREATE, live.
        const staging = await stagingAsks(checkpoint, args.storeRoot, rewindWrites(shown.diff));
        const refused = refusalsOf(preview.refusal, [
          ...(await boundsRefusals({
            orgName: args.org,
            preview: shown,
            bounds: { refuseWhenActive: false },
            accepted: NOTHING_ACCEPTED,
            writers: () => Promise.resolve([]),
            words: COMMAND_LINE_WORDS,
            user: org.username,
          })),
          ...(staging ? [stagingRefusal(args.org, 'rewind')] : []),
        ]);
        const [first] = refused;
        for (const line of previewLines(
          args.org,
          checkpoint,
          shown,
          org.username,
          false,
          keptOutside,
        )) {
          say(line);
        }
        for (const line of selection ? selectionLines(selection.plan) : []) say(line);
        for (const line of kept ? keptLines(kept.plan) : []) say(line);
        for (const each of refused.slice(preview.refusal ? 1 : 0)) {
          say(wouldBeRefused(each));
        }
        // Its refusal, the first of them: the one a rewind would meet now.
        answerJson(
          previewJson(
            args.org,
            checkpoint,
            { ...preview, ...(first ? { refusal: first } : {}) },
            selection,
            kept,
            staging,
          ),
        );
        // Whether the org differs is the whole diff's, whatever the rewind keeps.
        endWith(previewExitCode(selection?.diff ?? preview.diff, args.failOnChange));
        return;
      }
      case 'rewind':
      case 'undo': {
        const context: WriteContext = {
          host,
          registry,
          store,
          listAll,
          connect,
          userIdOf,
          typed: argv.slice(2),
          say,
          answerJson,
          maskingsTold: () => maskingsSaid(maskings, undefined, true),
          maskingStores,
          askCaller: callerAsked(),
        };
        // What it writes over is kept beside the checkpoint, to undo it.
        sayCommittedWithHome(args.storeRoot);
        if (args.command === 'rewind') await rewind(args, context);
        else await undo(args, context);
        return;
      }
      case 'delete':
        await remove(args, host, listAll, say, answerJson);
        return;
      case 'export':
        await exportTo(args, { transfers: transfersOf(transfers), listAll, say, answerJson });
        return;
      case 'import':
        await importFrom(args, { transfers: transfersOf(transfers), connect, say, answerJson });
        return;
      case 'replay':
        // The Frozen handler's load says it all, its answer with --json among it.
        await runReplay(args.replay, {
          storeRoot: args.storeRoot,
          storeNamed: args.storeNamed === true,
          store,
          ...(deps.locksDir !== undefined ? { locksDir: deps.locksDir } : {}),
          listAll,
          checkpointsOf,
          resolve: resolveCheckpoint,
          say,
          json: args.json,
        });
        return;
      case 'replays':
        await runReplays(args.target, {
          storeRoot: args.storeRoot,
          storeNamed: args.storeNamed === true,
          say,
          answerJson,
        });
        return;
    }
  } catch (err: unknown) {
    const stop = withTheLostSession(
      err instanceof Stop
        ? err
        : err instanceof ReplayStop
          ? new Stop(err.refusal, err.code)
          : new Stop({
              code: 'FAILED',
              message: err instanceof Error ? err.message : String(err),
            }),
    );
    // A replay's, with its code, as the refusals of the Frozen load it runs say theirs.
    process.stderr.write(
      `${err instanceof ReplayStop ? refusedLine(stop.refusal) : saidLine(stop.message)}\n`,
    );
    // Each other refusal on a line of its own, its code named, as a clone
    // refused for several says them.
    for (const each of stop.also) process.stderr.write(`${refusedLine(each)}\n`);
    // A line refused, as a bad one is, prints no answer of its own: it is
    // answered as it exits, as every script's bad line is (`jsonFailure.ts`).
    if (stop.code !== 2) answerJson(refusalJson(stop));
    endWith(stop.code);
  } finally {
    registry.dispose();
    rmSync(hostDir, { recursive: true, force: true });
  }
}

/** What the host's handlers do of a checkpoint that leaves the machine, or comes from another. */
type Transfers = Pick<
  ExtensionHandlers,
  'exportCheckpoint' | 'readCheckpointImport' | 'importCheckpoint'
>;

/** The handlers the host composed, which every host this command stands up does. */
function transfersOf(transfers: Transfers | undefined): Transfers {
  if (transfers === undefined) throw new Error('The host composed no handlers.');
  return transfers;
}

/** This SandForge's version, which an export names. */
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

/**
 * The key the variable `name` holds, as SandForge shows one, or the stop of
 * the line, exit 2: a variable unset, or that holds no such key. What it
 * holds is never repeated.
 */
function keyFromEnvironment(name: string): Buffer {
  const text = process.env[name];
  if (text === undefined || text.trim() === '') {
    throw new Stop(
      { code: 'NO_KEY', message: `${name} is not set: it holds no key. Nothing was run.` },
      2,
    );
  }
  const key = parseArchiveKey(text);
  if (key === undefined) {
    throw new Stop(
      {
        code: 'NO_KEY',
        message:
          `${name} holds no key SandForge reads: 52 letters and digits, in groups of four as an ` +
          'export shows one. Nothing was run.',
      },
      2,
    );
  }
  return key;
}

/** A checkpoint as the JSON of an export and an import names it. */
function checkpointJson(checkpoint: OrgCheckpoint, org: string): Record<string, unknown> {
  return {
    id: checkpoint.checkpointId,
    name: checkpoint.name,
    takenAt: checkpoint.takenAt,
    org,
  };
}

/**
 * `export`: a checkpoint of this machine, never the org, to a `.sfcheckpoint`
 * file, encrypted; a new key shown once on stderr — never on stdout, where
 * a CI step's log or a pipe would keep it — unless `--key-env` gave one.
 */
async function exportTo(
  args: Extract<CliArgs, { command: 'export' }>,
  context: {
    transfers: Transfers;
    listAll: () => Promise<CheckpointListEntry[]>;
    say: (line: string) => void;
    answerJson: (value: unknown) => void;
  },
): Promise<void> {
  const { say, answerJson } = context;
  const key = args.keyEnv !== undefined ? keyFromEnvironment(args.keyEnv) : undefined;
  const all = await context.listAll();
  const entry = chosen(
    resolveCheckpoint(all, checkpointsOf(all, args.org), args.checkpoint, args.org),
  );
  const answer = await context.transfers.exportCheckpoint({
    checkpointId: entry.checkpointId,
    out: args.out,
    ...(key !== undefined ? { key } : {}),
    sandforgeVersion: sandforgeVersion(),
  });
  if (!answer.exported) throw new Stop(answer.refusal);
  const { checkpoint, header } = answer;
  say(
    `exported '${checkpoint.name}' (${checkpoint.checkpointId}) of ${args.org}, taken ` +
      `${when(checkpoint.takenAt)}: ${count(header.records)} record(s) of ` +
      `${count(header.objects)} object(s), ${megabytes(answer.bytes)}, to ${args.out}`,
  );
  say(`  sha256 ${answer.sha256}`);
  if (answer.key !== undefined) {
    process.stderr.write(`  key, shown this once and kept nowhere: ${answer.key}\n`);
  }
  say(
    `  Anyone who has this file and its key can read the ${count(header.records)} records it ` +
      `holds of ${args.org}, personal data among them. Send the key another way than the file, ` +
      `and only to people who already see all data in ${args.org}.`,
  );
  say('  The file does not expire: delete it once it has served.');
  answerJson({
    checkpoint: checkpointJson(checkpoint, args.org),
    file: args.out,
    bytes: answer.bytes,
    sha256: answer.sha256,
    records: header.records,
    objects: header.objects,
    keyShown: answer.key !== undefined,
  });
}

/**
 * `import`: the file's header said, the org asked whether it is the file's
 * and its user sees all data — before the key is asked — then the key, from
 * `--key-env` or typed without echo, and the checkpoint kept here.
 */
async function importFrom(
  args: Extract<CliArgs, { command: 'import' }>,
  context: {
    transfers: Transfers;
    connect: (alias: string) => Promise<SalesforceOrg>;
    say: (line: string) => void;
    answerJson: (value: unknown) => void;
  },
): Promise<void> {
  const { say, answerJson } = context;
  const fromEnvironment = args.keyEnv !== undefined ? keyFromEnvironment(args.keyEnv) : undefined;
  const org = await context.connect(args.org);
  const check = await context.transfers.readCheckpointImport({ orgId: org.id, file: args.file });
  if (check.header !== undefined) {
    const { header } = check;
    say(
      `the file holds checkpoint ${header.checkpointId}, taken ${when(header.takenAt)}: ` +
        `${count(header.records)} record(s) of ${count(header.objects)} object(s), ` +
        `${megabytes(header.bytes)}, exported by SandForge ${header.sandforgeVersion}`,
    );
  }
  if (!check.allowed) {
    // Another org's file goes into this one as a replay, which is named here
    // as a command: the guard's words are the editor's too, which has none.
    throw new Stop(
      check.refusal.code === 'OTHER_ORG'
        ? {
            ...check.refusal,
            message:
              `${check.refusal.message} Its replay into ${args.org}: ` +
              `${replayFileCommandOf(args.file, args.org)} --dry-run`,
          }
        : check.refusal,
    );
  }
  const key = fromEnvironment ?? (await typedKey());
  const answer = await context.transfers.importCheckpoint({
    orgId: org.id,
    file: args.file,
    key,
    keepDays: args.keepDays,
  });
  if (!answer.imported) throw new Stop(answer.refusal);
  const { checkpoint } = answer;
  const kept = sayCommittedWithHome(args.storeRoot);
  say(
    answer.outcome === 'imported'
      ? `imported '${checkpoint.name}' (${checkpoint.checkpointId}) of ${args.org}: ` +
          `${count(recordsOf(checkpoint))} record(s) of ${count(checkpoint.objects.length)} ` +
          `object(s), ${keptWords(checkpoint.expiresAt)}`
      : `'${checkpoint.name}' (${checkpoint.checkpointId}) is kept on this machine already, the ` +
          'same: left as it is',
  );
  for (const warning of answer.warnings) say(`  ${warning}`);
  answerJson({
    outcome: answer.outcome,
    checkpoint: checkpointJson(checkpoint, args.org),
    records: recordsOf(checkpoint),
    objects: checkpoint.objects.length,
    expiresAt: checkpoint.expiresAt,
    warnings: answer.warnings,
    ...(kept !== undefined ? { notes: [kept] } : {}),
  });
}

/** The key typed on the terminal, never echoed, or the stop of the import. */
async function typedKey(): Promise<Buffer> {
  const text = await hidden(
    'Key of the file (not shown as you type it):',
    'give --key-env VAR, the name of an environment variable that holds the key',
  );
  if (text === undefined || text.trim() === '') {
    throw new Stop({ code: 'DECLINED', message: 'No key was typed. Nothing was imported.' });
  }
  const key = parseArchiveKey(text);
  if (key === undefined) {
    throw new Stop({
      code: 'IMPORT_KEY',
      message:
        'That is not a key SandForge draws: 52 letters and digits, in groups of four as the ' +
        'export showed it. Nothing was imported.',
    });
  }
  return key;
}

/** The checkpoint a resolution names, or the stop it ends the command with. */
function chosen(resolution: Resolution): CheckpointListEntry {
  if ('entry' in resolution) return resolution.entry;
  if ('ambiguous' in resolution) {
    throw new Stop({ code: 'AMBIGUOUS', message: resolution.ambiguous }, 2);
  }
  throw new Stop({ code: 'NOT_FOUND', message: resolution.none });
}

/** `take`, and `take --estimate`. */
async function take(
  args: Extract<CliArgs, { command: 'take' }>,
  host: PanelHost,
  org: SalesforceOrg,
  store: OrgCheckpointStore,
  registry: BackgroundOperationRegistry,
  say: (line: string) => void,
  answerJson: (value: unknown) => void,
): Promise<void> {
  const { take: asked } = args;
  const loaded = commandRequests().sent();
  const checksBefore = connectionCheckRequests();
  // The connection the take reads through is checked as it is handed to it:
  // of what connects the org, its phases leave that check out as well.
  const connection = (): number => loaded + connectionCheckRequests() - checksBefore;
  if (args.estimate) {
    const payload = {
      orgId: org.id,
      mode: asked.mode,
      ...(asked.objects ? { objects: asked.objects } : {}),
      ...(asked.excluded ? { excluded: asked.excluded } : {}),
      ...(asked.customSettings ? { customSettings: asked.customSettings } : {}),
      ...(asked.maxTotal !== undefined ? { maxTotal: asked.maxTotal } : {}),
    };
    const answer = await host.request({
      type: 'checkpoint:scope',
      payload,
      timeoutMs: SCOPE_TIMEOUT_MS,
    });
    if (answer.outcome !== 'answered') {
      throw new Stop(refusalOfAnswer(answer, 'The estimate'));
    }
    const answered = payloadOf(answer) as unknown as ScopeAnswer;
    const scope: ScopeAnswer = {
      mode: answered.mode,
      objects: answered.objects,
      leftOut: answered.leftOut,
      estimate: estimateWithItsConnection(answered.estimate, connection()),
      ...(answered.refusal ? { refusal: takeRefusalWords(answered.refusal) } : {}),
      ...(answered.files ? { files: answered.files } : {}),
      ...(answered.customSettings ? { customSettings: answered.customSettings } : {}),
    };
    for (const line of scopeLines(args.org, scope)) say(line);
    answerJson(scopeJson(scope));
    endWith(dryRunExit([scope.refusal]));
    return;
  }

  say(
    `taking a checkpoint of ${args.org}: it reads every record of its objects (Ctrl-C stops it, ` +
      'and nothing of it is kept)',
  );
  const kept = sayCommittedWithHome(store.root);
  // Ctrl-C stops the take as Live Operations' Cancel does, between two reads,
  // and nothing of it is kept.
  const { answer, stoppedBy } = await stoppable(
    registry,
    'the take stops after the read under way, and keeps nothing',
    () =>
      host.request({
        type: 'checkpoint:take',
        payload: { orgId: org.id, ...asked },
        timeoutMs: TAKE_TIMEOUT_MS,
      }),
  );
  if (answer.outcome !== 'answered') {
    const refusal = takeRefusalWords(refusalOfAnswer(answer, 'The take'));
    if (stoppedBy !== undefined && refusal.code === 'CANCELLED') {
      throw new Stop(refusal, stopExitCode(stoppedBy));
    }
    throw new Stop(refusal);
  }
  const taken = payloadOf(answer);
  const checkpoint = taken.checkpoint as OrgCheckpoint;
  const requests = withItsConnection(taken.requests as CheckpointTakeRequests | undefined);
  const estimated = taken.estimate as CheckpointEstimate | undefined;
  const estimate = estimated && estimateWithItsConnection(estimated, connection());
  const folder = store.folderOf(checkpoint.org.organizationId, checkpoint.checkpointId).dir;
  for (const line of takeLines(checkpoint, folder, asked.objects ?? [])) say(line);
  const untold = ((taken.notices ?? []) as RunNotice[]).map(({ message }) => message);
  for (const note of untold) say(`  ${note}`);
  if (requests) say(requestsLine(requests, estimate));
  answerJson({
    checkpoint,
    ...(requests ? { requests } : {}),
    ...(estimate ? { estimate } : {}),
    ...(kept !== undefined || untold.length > 0
      ? { notes: [...(kept ? [kept] : []), ...untold] }
      : {}),
  });
}

/** `delete`: from this machine alone, after the question unless --yes. */
async function remove(
  args: Extract<CliArgs, { command: 'delete' }>,
  host: PanelHost,
  listAll: () => Promise<CheckpointListEntry[]>,
  say: (line: string) => void,
  answerJson: (value: unknown) => void,
): Promise<void> {
  const all = await listAll();
  const ofOrg = checkpointsOf(all, args.org);
  const targets =
    args.checkpoint === undefined
      ? ofOrg
      : [chosen(resolveCheckpoint(all, ofOrg, args.checkpoint, args.org))];
  if (targets.length === 0) {
    throw new Stop({
      code: 'NOT_FOUND',
      message:
        `No checkpoint of ${args.org} is kept in the folder read. ${notKeptWords(args.org)} ` +
        'Nothing was deleted.',
    });
  }
  const named = (entry: CheckpointListEntry): string =>
    entry.checkpoint ? `'${entry.checkpoint.name}' (${entry.checkpointId})` : entry.checkpointId;
  if (!args.yes) {
    const undone = targets.filter((entry) => entry.undo !== undefined);
    const what =
      targets.length === 1
        ? `Delete ${named(targets[0])}${targets[0].checkpoint ? `, taken ${when(targets[0].checkpoint.takenAt)},` : ''} from this machine? ${args.org} can no longer be rewound to it`
        : `Delete the ${targets.length} checkpoints of ${args.org} from this machine (${someOf(
            targets.map(named),
            4,
          )})? ${args.org} can no longer be rewound to them`;
    // What it replayed into other orgs stays there: said before it is asked.
    const replayed = (
      await replaysLeftBy(targets, {
        storeRoot: args.storeRoot,
        storeNamed: args.storeNamed === true,
      })
    ).entries;
    const question =
      `${what}${undone.length > 0 ? ', and its last rewind can no longer be undone' : ''}. ` +
      'The org is not touched' +
      (replayed.length > 0
        ? `, nor the ${replayed.length === 1 ? 'org it was' : 'orgs they were'} replayed into ` +
          `(${someOf(
            replayed.map((entry) => entry.target.name ?? entry.target.organizationId),
            4,
          )}), ` +
          '--remove still deleting what each replay created'
        : '') +
      '.';
    if (!(await confirm(question))) {
      throw new Stop({ code: 'DECLINED', message: 'Nothing was deleted.' });
    }
  }
  const asked = targets.map((entry) => entry.checkpointId);
  for (let at = 0; at < asked.length; at += DELETE_BATCH) {
    const answer = await host.request({
      type: 'checkpoint:delete',
      payload: { checkpointIds: asked.slice(at, at + DELETE_BATCH) },
      timeoutMs: LOCAL_TIMEOUT_MS,
    });
    if (answer.outcome !== 'answered') {
      const refusal = refusalOfAnswer(answer, 'The delete');
      // What the batches before it deleted is said by the list below.
      if (at === 0) throw new Stop(refusal);
      say(`refused: ${refusal.message}`);
      break;
    }
  }
  // What is gone is what the store no longer lists: one deleted meanwhile by
  // another window counts as deleted, one a run's lock kept does not.
  const left = new Set((await listAll()).map((entry) => entry.checkpointId));
  const deleted = targets.filter((entry) => !left.has(entry.checkpointId));
  const kept = targets.filter((entry) => left.has(entry.checkpointId));
  for (const entry of deleted) say(`deleted ${named(entry)}`);
  for (const entry of kept) {
    say(
      `kept ${named(entry)}: a take, a rewind or an undo of its org is running; delete it once ` +
        'it has ended',
    );
  }
  // Its replays stay in the orgs they went into, and are still taken back
  // from their own folder: said, as nothing of them is deleted.
  const replays = await replaysLeftBy(deleted, {
    storeRoot: args.storeRoot,
    storeNamed: args.storeNamed === true,
  });
  for (const line of replays.lines) say(line);
  const store = args.storeNamed ? args.storeRoot : undefined;
  answerJson({
    deleted: deleted.map((entry) => entry.checkpointId),
    kept: kept.map((entry) => entry.checkpointId),
    ...(replays.entries.length > 0
      ? { replaysInPlace: replays.entries.map((entry) => replayEntryJson(entry, store)) }
      : {}),
  });
  if (kept.length > 0) endWith(deleted.length > 0 ? PARTIAL_EXIT : FAILED_EXIT);
}

/**
 * Refuse a checkpoint the org `alias` reaches did not take, before any record
 * is read: a sandbox refreshed since is another org, and one of another alias
 * is to be named by that alias.
 */
function sameOrgOrStop(
  org: SalesforceOrg,
  entry: CheckpointListEntry,
  checkpoint: OrgCheckpoint,
  alias: string,
  act: 'preview' | 'rewind' | 'undo',
): void {
  if (sameOrganization(org.orgId, entry.organizationId)) return;
  const takenUnder = checkpointsOf([entry], alias).length > 0;
  const verb = act === 'preview' ? 'preview it' : act === 'rewind' ? 'rewind to it' : 'undo it';
  throw new Stop({
    code: 'OTHER_ORG',
    message: takenUnder
      ? `${alias} answers as another org than the one '${checkpoint.name}' was taken of: a ` +
        'sandbox refreshed since is another org, and this checkpoint no longer rewinds it. ' +
        `${CHECKPOINT_REPLAY_FOR_ANOTHER_ORG.replace(/\.$/, '')}: ` +
        `${replayCommandOf(entry.checkpointId, alias)} --dry-run. No record was read.`
      : `'${checkpoint.name}' is a checkpoint of ${orgOf(checkpoint)}, not of ${alias}: ` +
        `${verb} with --org ${orgOf(checkpoint)}. No record was read.`,
  });
}

/**
 * Send `request` as a stop signal stops a take, a rewind or an undo: the
 * first Ctrl-C, SIGTERM or SIGHUP aborts it through the registry, as Live
 * Operations' Cancel does, and one that comes before it is listed stops it as
 * it is listed; a second one ends the process at once.
 *
 * @param interrupted - What the stop does, said on stderr.
 * @returns The answer, and the signal that stopped it, if one did.
 */
async function stoppable(
  registry: BackgroundOperationRegistry,
  interrupted: string,
  request: () => Promise<PanelAnswer>,
): Promise<{ answer: PanelAnswer; stoppedBy?: StopSignal }> {
  let stopped: StopSignal | undefined;
  const unlisten = registry.onEvent((operationId, type, operation) => {
    if (stopped !== undefined && type === 'started' && operation.module === 'checkpoint') {
      registry.abort(operationId);
    }
  });
  const release = onStopSignal((signal) => {
    stopped = signal;
    sayInterrupted(interrupted, signal);
    for (const operation of registry.getRunning()) {
      if (operation.module === 'checkpoint') registry.abort(operation.operationId);
    }
  });
  try {
    const answer = await request();
    return stopped !== undefined ? { answer, stoppedBy: stopped } : { answer };
  } finally {
    release();
    unlisten();
  }
}

/** How long the page waits for a rewind or an undo it started: as long as a write run. */
const WRITE_TIMEOUT_MS = 12 * 60 * 60_000;

/** What a rewind and an undo are run with, beside their line. */
interface WriteContext {
  /** The line as typed, after the program and the script: what a dry run gives back to run. */
  typed: readonly string[];
  host: PanelHost;
  registry: BackgroundOperationRegistry;
  store: OrgCheckpointStore;
  listAll: () => Promise<CheckpointListEntry[]>;
  connect: (alias: string) => Promise<SalesforceOrg>;
  /** The Id of the user SandForge connects to a connected org as: a call to the org. */
  userIdOf: (org: SalesforceOrg) => Promise<string>;
  say: (line: string) => void;
  answerJson: (value: unknown) => void;
  /** What the maskings left stopped that were told of the records put back mask again, a sentence each. */
  maskingsTold: () => string[];
  /** The folders those are looked for in. */
  maskingStores: MaskingStores;
  /** Asks the command that runs this one, in place of a terminal; none when a person runs it. */
  askCaller?: AskCaller | undefined;
}

/** The answer a rewind or an undo came back with, as its result, or the stop it ends the command with. */
function resultOfAnswer(
  sent: { answer: PanelAnswer; stoppedBy?: StopSignal },
  what: string,
  words: (refusal: CheckpointRefusalLike) => CheckpointRefusalLike = (refusal) => refusal,
): RewindResult {
  const { answer, stoppedBy } = sent;
  if (answer.outcome !== 'answered') {
    const refusal = words(refusalOfAnswer(answer, what));
    if (stoppedBy !== undefined && refusal.code === 'CANCELLED') {
      throw new Stop(refusal, stopExitCode(stoppedBy));
    }
    throw new Stop(refusal, FAILED_EXIT, alsoRefusedOfAnswer(answer).map(words));
  }
  return payloadOf(answer).result as RewindResult;
}

/**
 * `rewind`: the preview, said; the refusal it would meet for want of a flag;
 * the question, unless --yes; then the rewind, from that preview as it read
 * the org, and what still differs, said. Run by a command that asks for it
 * (`askedByCaller.ts`), what its dry run would answer is handed to that one,
 * which asks.
 */
async function rewind(
  args: Extract<CliArgs, { command: 'rewind' }>,
  context: WriteContext,
): Promise<void> {
  const { host, say, answerJson } = context;
  const all = await context.listAll();
  const entry = chosen(
    resolveCheckpoint(all, checkpointsOf(all, args.org), args.checkpoint, args.org),
  );
  const invalid = invalidRefusal(entry);
  if (invalid) throw new Stop(invalid);
  let checkpoint = entry.checkpoint as OrgCheckpoint;

  // Kept in the checkpoint before the preview, which then compares them no more.
  const added = args.ignoreFields.filter((field) => !checkpoint.ignoredFields.includes(field));
  if (added.length > 0) {
    const answer = await host.request({
      type: 'checkpoint:ignore-fields',
      payload: {
        checkpointId: entry.checkpointId,
        fields: [...checkpoint.ignoredFields, ...added],
      },
      timeoutMs: LOCAL_TIMEOUT_MS,
    });
    if (answer.outcome !== 'answered') {
      throw new Stop(refusalOfAnswer(answer, 'The fields not to compare'));
    }
    checkpoint = payloadOf(answer).checkpoint as OrgCheckpoint;
    say(
      `not compared from now on, nor written back: ${added.join(', ')} (kept in ` +
        `'${checkpoint.name}')`,
    );
  }

  const objects = args.objects.length > 0 ? heldObjectsOrStop(checkpoint, args.objects) : undefined;
  const org = await context.connect(args.org);
  sameOrgOrStop(org, entry, checkpoint, args.org, 'rewind');
  const connection = commandRequests().sent();
  const previewed = await host.request({
    type: 'checkpoint:preview',
    payload: {
      checkpointId: entry.checkpointId,
      ...(objects ? { objects } : {}),
      ...(args.muteAutomation ? { muteAutomation: true } : {}),
      // Its emails are those of what this rewind writes: without the flag, it
      // keeps what the records outside the checkpoint hang from.
      acceptOutside: args.acceptOutside,
      // What it compares and refuses are this rewind's: the fields masked
      // since given back, an erasure since accepted, as the flags say.
      ...(args.acceptUnmask ? { acceptUnmask: true } : {}),
      ...(args.acceptErased ? { acceptErased: true } : {}),
      ...jobsAccepted(args),
    },
    timeoutMs: PREVIEW_TIMEOUT_MS,
  });
  if (previewed.outcome !== 'answered') throw new Stop(refusalOfAnswer(previewed, 'The preview'));
  const whole = previewOf(previewed);
  // Of a rewind limited to some objects, its own plan: what the gate, the
  // question and the lines count.
  const selection = objects
    ? await selectionOf(host, whole.diff, objects, args.acceptOutside)
    : undefined;
  // Of a rewind of every object without --accept-outside, its own plan too:
  // it keeps what records outside the checkpoint hang from, and writes
  // nothing there, which the table and the gate count.
  const kept = objects ? undefined : await keptOf(host, checkpoint, whole.diff, args.acceptOutside);
  const counted = selection ?? kept;
  const shown = counted ? { ...whole, diff: counted.diff } : whole;
  const keptOutside = await keptForOutsideOf(
    host,
    checkpoint,
    whole.diff,
    counted,
    objects,
    args.acceptOutside,
  );
  // Asked to mute, what it would assign and what still runs is said before
  // the question, and the lines and the gate read what still runs: a preview
  // that named the flows and emails its mute keeps quiet contradicted the
  // mute's own lines. The extension assigns as the rewind starts, and a dry
  // run assigns nothing.
  const muted =
    args.muteAutomation && shown.automation
      ? planMute(shown.automation, removalStepsWrites(rewindStepsOf(shown.diff)))
      : undefined;
  const preview = muted ? { ...shown, automation: muted.automation } : shown;
  for (const line of previewLines(
    args.org,
    checkpoint,
    preview,
    org.username,
    withAnsweredBefore(args, preview.diff).acceptAutomation,
    keptOutside,
  )) {
    say(line);
  }
  for (const line of selection ? selectionLines(selection.plan) : []) say(line);
  for (const line of kept ? keptLines(kept.plan) : []) say(line);
  const totals = previewTotals(preview.diff);
  const givesBack = totals.toGiveBack + totals.toBringBack + totals.toRecreate > 0;
  for (const line of context.maskingStores.lines(givesBack)) say(line);
  for (const line of muted ? muteLines(muted.planned, args.org) : []) say(`  ${line}`);
  const writes = objectsWrittenBy(preview.diff).length > 0;
  // What stands in for reading the preview in a cron job or a CI step: the
  // bounds the flags give, then the acceptances it needs, as a pipeline's
  // Rewind step is held to them.
  const gates = await boundsRefusals({
    orgName: args.org,
    preview,
    bounds: {
      ...(args.maxRecords !== undefined ? { maxRecords: args.maxRecords } : {}),
      refuseWhenActive: args.refuseWhenActive,
    },
    accepted: args,
    writers: async () => rewindWriters(checkpoint.takenBy, await context.userIdOf(org)),
    words: COMMAND_LINE_WORDS,
    user: org.username,
  });
  // Answered when the rewind it takes up began, neither is asked again.
  const { maskedSince, erasedSince, acceptedBefore = [] } = preview.diff;
  const acceptErased = args.acceptErased || acceptedBefore.includes('erased');
  const unmasks = args.acceptUnmask || maskedSince?.givenBack === true;
  // Every refusal a rewind with these flags meets, the preview's own first,
  // which its lines say; an erasure since among them, which the preview says
  // only once nothing else refuses it.
  const erased =
    preview.diff.erasedSince !== undefined && !acceptErased
      ? [erasedSinceRefusal(args.org, preview.diff.erasedSince, 'No record was written.')]
      : [];
  // A sandbox marked Staging: said in the question, and answered by its flag
  // where none is asked.
  const staging = await stagingAsks(checkpoint, args.storeRoot, rewindWrites(preview.diff));
  const unanswered =
    staging && !args.acceptStaging && (args.yes || args.dryRun)
      ? [stagingRefusal(args.org, 'rewind')]
      : [];
  const refused = refusalsOf(preview.refusal, [...gates, ...erased, ...unanswered]);
  const outsideStays = keepsOutside(checkpoint, preview.diff, args.acceptOutside);
  if (outsideStays) {
    say(
      '  without --accept-outside, the records they hang from stay, and so do they: each is said ' +
        'once the rewind is through',
    );
  }
  // What its dry run answers, which a command that asks for it is handed too.
  // Said in the summary as in the lines: a script read what a rewind's flags
  // would be refused for from no key, its code from nowhere. Not under
  // `refusal`, the preview's own: `reset` stops on that before its question.
  // What a rewind's mute would assign, silence, leave running and lift
  // beside, in the summary as in the lines.
  const found = (): Record<string, unknown> => ({
    ...previewJson(args.org, checkpoint, whole, selection, kept, staging),
    ...(muted ? { mutedAutomation: muted.planned, mutePlan: muted.plan } : {}),
    // Each code beside it too, under the key every dry run gives them.
    ...(refused.length > 0
      ? {
          wouldBeRefused: refused.map(({ code, message }) => `refused (${code}): ${message}`),
          wouldBeRefusedCodes: refused.map((each) => each.code),
        }
      : {}),
  });
  if (args.dryRun) {
    // Said one at a time, a rewind on All email whose flow sends one was said
    // refused for its automation, and for its emails only once
    // --accept-automation was given, live.
    for (const each of refused.slice(preview.refusal ? 1 : 0)) say(wouldBeRefused(each));
    // Ended as the rewind would, by what it is known to leave differing: said
    // whole in the lines above, it ended 0 where the rewind ends partial.
    const read = { diff: preview.diff, ...(counted ? { plan: counted.plan } : {}), writes };
    const wouldEnd = foretoldRewindStatus(read);
    const leaves = rewindStaysLine(wouldEnd, rewindStaysOf(read));
    answerJson({ ...found(), ...(wouldEnd !== 'success' ? { wouldEnd } : {}) });
    const verdict = rewindVerdict(
      context.typed,
      args.org,
      checkpoint,
      previewTotals(preview.diff),
      writes,
      preview.diff.unread.map((each) => each.objectApiName),
      refused,
      remadeRefused(preview.diff.objects),
    );
    sayDryRunVerdict({ ...verdict, ...(leaves !== undefined ? { leaves } : {}) }, say);
    // Relayed, the verdict is not said: its reader runs another line.
    if (leaves !== undefined && refused.length === 0 && relayedBy() !== undefined) say(leaves);
    endWith(dryRunExit(refused, resultExitCode(wouldEnd)));
    return;
  }
  // Asked whatever it found, refused or with nothing to write too: the
  // command that runs it says what it read before it says how it ends.
  const callerSaid = args.yes ? undefined : await context.askCaller?.(found());
  // Refused, it names every one, as its dry run does, the first its refusal:
  // refused for the first alone, a rewind through MCP named one parameter,
  // and a client that gave it would have been refused next for the second,
  // then the third, where its preview had named all three, live.
  const [first, ...also] = refused;
  if (first) throw new Stop(first, FAILED_EXIT, also);
  if (callerSaid !== undefined || (writes && !args.yes)) {
    const question = rewindQuestion(args.org, checkpoint, preview.diff, objects);
    // Asked by the command that runs it, its own question said the mark.
    const answer =
      callerSaid ?? (await typed(staging ? `${stagingWords(args.org)} ${question}` : question));
    if (answer !== args.org) throw new Stop({ code: 'DECLINED', message: 'Nothing was written.' });
  }

  const before = { connection, preview: commandRequests().sent() };
  const sent = await stoppable(
    context.registry,
    'the rewind stops before its next call to the org, and leaves its journal: rewind again ' +
      'takes up from what still differs',
    () =>
      host.request({
        type: 'checkpoint:rewind',
        payload: {
          checkpointId: entry.checkpointId,
          previewId: preview.diff.previewId,
          ...(objects ? { objects } : {}),
          acceptAutomation: args.acceptAutomation,
          ...(args.acceptEmails ? { acceptEmails: true } : {}),
          ...(args.muteAutomation ? { muteAutomation: true } : {}),
          acceptNoUndo: args.acceptNoUndo,
          acceptRecreate: args.acceptRecreate,
          acceptOutside: args.acceptOutside,
          acceptUnseen: args.acceptUnseen,
          ...(unmasks ? { acceptUnmask: true } : {}),
          ...(acceptErased ? { acceptErased: true } : {}),
          ...jobsAccepted(args),
          // On that word alone, up to the list it was said to.
          ...(unmasks && !args.acceptUnmask && maskedSince
            ? { maskedShownAt: maskedSince.at }
            : {}),
          ...(acceptErased && !args.acceptErased && erasedSince
            ? { erasedShownAt: erasedSince.at }
            : {}),
        },
        timeoutMs: WRITE_TIMEOUT_MS,
      }),
  );
  // Said first, of a rewind that then failed too: what it put back is in clear.
  const told = context.maskingsTold();
  for (const line of told) say(`  ${line}`);
  // Stopped as it read the org again, a rewind said "The rewind was stopped
  // before it wrote anything to the org.", and one stopped a moment later
  // "Stopped before it wrote anything: … is as it was before this rewind":
  // two sentences for one stop.
  const result = asCounted(
    resultOfAnswer(sent, 'The rewind', (refusal) =>
      refusal.code === 'CANCELLED'
        ? { ...refusal, message: stoppedBeforeWritingWords(args.org, checkpoint.name) }
        : rewindRefusalWords(refusal),
    ),
    before,
    preview.estimate.apiRequests,
  );
  const store = args.storeRoot !== defaultCheckpointStoreRoot() ? args.storeRoot : undefined;
  for (const line of rewindLines(args.org, checkpoint, result, preview.diff.userNames, store)) {
    say(line);
  }
  // Not compared, the fields masked since read as nothing that differs: said
  // after the verify, as what the rewind left as it found it.
  const masked = preview.diff.maskedSince;
  const leftMasked = [...(masked?.fields ?? []), ...(masked?.notCompared ?? [])];
  if (leftMasked.length > 0 && masked?.givenBack !== true && result.status !== 'cancelled') {
    say(
      `  left masked, as DataOps masked them since '${checkpoint.name}': ${leftMasked.join(', ')}`,
    );
  }
  for (const line of result.mutedAutomation ? muteLines(result.mutedAutomation, args.org) : []) {
    say(line);
  }
  answerJson({
    ...resultJson('rewind', args.org, checkpoint, result, preview.diff),
    ...(told.length > 0 ? { maskingsTold: told } : {}),
    ...context.maskingStores.json(givesBack),
  });
  endWith(resultExitCode(result.status, sent.stoppedBy));
}

/**
 * The line an undo says before its question: the rewind it takes back, until
 * when, and what it does, as its journal counts it.
 */
export function undoLine(
  orgName: string,
  checkpoint: Pick<OrgCheckpoint, 'name'>,
  rewindId: string,
  until: string,
  counts: UndoCounts | undefined,
): string {
  return (
    `undo the rewind ${rewindId} of ${orgName} to '${checkpoint.name}' (open until ` +
    `${when(until)}, sooner if the recycle bin fills)` +
    (counts
      ? `: it brings back ${count(counts.bringBack - (counts.cannot ?? 0))} record(s) the ` +
        'rewind deleted' +
        ((counts.bringBackAlong ?? 0) > 0
          ? `, with the ${count(counts.bringBackAlong ?? 0)} deleted with them`
          : '') +
        // Said beside what it brings back, as the rewind said it: announced
        // whole, an undo said it brought back 3 records, then 2 and the loss.
        ((counts.cannot ?? 0) > 0
          ? ` — and tries ${count(counts.cannot ?? 0)} more, which the rewind said Undo ` +
            "couldn't bring back —"
          : '') +
        ', gives ' +
        `${count(counts.giveBack)} record(s) back the values they had before it, and sends ` +
        `${count(counts.remove - counts.remade)} record(s) it brought back to the recycle bin` +
        (counts.along > 0 ? ', with what came back with them' : '') +
        (counts.remade > 0
          ? `, deleting again the ${count(counts.remade)} record(s) it made again`
          : '') +
        // Said: an order the rewind made again activated is updated before it goes.
        (counts.drafted > 0
          ? ` — of them, ${count(counts.drafted)} order(s) set back to Draft first if past it, ` +
            "the one way Salesforce deletes one: an update, which what runs on an order's " +
            'update fires on'
          : '') +
        '; what anyone changed since the rewind, or someone else while it was still writing, stays, ' +
        'but for a change made just before its record is deleted, which goes with it'
      : '')
  );
}

/**
 * What an undo reads of what someone changed as the rewind wrote, said before
 * its question: whom it takes for the org's automation, and what keeps a
 * record it would.
 */
export const UNDO_AUTOMATION_RULE =
  '  what a user changed who changed nearly all the rewind wrote, or nearly all of one object as ' +
  "the rewind wrote it, is read as the org's automation, and undone with the rest: " +
  keptOnceChangedAgain('rewind', 'undo');

/**
 * The lines an undo says, before its question, of what DataOps masked or
 * erased since the rewind that it brings back: what it was accepted for. What
 * was not is its refusal's to say.
 */
export function undoChangedSinceLines(
  since: ChangedSince,
  accepted: { acceptUnmask: boolean; acceptErased: boolean },
): string[] {
  const { maskedSince, erasedSince } = since;
  return [
    ...(accepted.acceptUnmask ? undoMaskedParts(maskedSince) : []).map(({ fields, at, may }) =>
      may
        ? `  masked by DataOps since the rewind (${whenExactly(at)}), of records outside the ` +
          `checkpoint it may bring back, as --accept-unmask asks: ${fields.join(', ')}`
        : `  masked by DataOps since the rewind (${whenExactly(at)}), brought back as ` +
          `--accept-unmask asks: ${fields.join(', ')}`,
    ),
    ...(erasedSince && accepted.acceptErased
      ? [
          `  a person's records were erased by DataOps since the rewind ` +
            `(${whenExactly(erasedSince.at)}): ${erasedSince.objects.join(', ')}; it may bring ` +
            'them back, as --accept-erased asks',
        ]
      : []),
  ];
}

/**
 * `undo`: the org's last rewind, by the checkpoint it went back to unless
 * one is named; what it takes back, said from its journal; the question,
 * unless --yes; then the undo, and what still differs, said.
 */
async function undo(
  args: Extract<CliArgs, { command: 'undo' }>,
  context: WriteContext,
): Promise<void> {
  const { host, say, answerJson } = context;
  const all = await context.listAll();
  const ofOrg = checkpointsOf(all, args.org);
  const entry =
    args.checkpoint === undefined
      ? ofOrg.find((candidate) => candidate.undo !== undefined)
      : chosen(resolveCheckpoint(all, ofOrg, args.checkpoint, args.org));
  if (!entry) {
    throw new Stop({
      code: 'NOT_FOUND',
      message:
        `No rewind of ${args.org} can be undone from this machine: Undo is offered for the last ` +
        'rewind of an org, for 15 days after it, until it is undone. Nothing was written.',
    });
  }
  const invalid = invalidRefusal(entry);
  if (invalid) throw new Stop(invalid);
  const checkpoint = entry.checkpoint as OrgCheckpoint;
  if (!entry.undo) {
    throw new Stop({
      code: 'UNDO_CLOSED',
      message:
        `'${checkpoint.name}' has no rewind that can be undone: Undo is offered for the last ` +
        'rewind of an org only, for 15 days after it, until it is undone. Nothing was written.',
    });
  }
  const { rewindId, until } = entry.undo;
  const folder = context.store.folderOf(entry.organizationId, entry.checkpointId);
  const counts = await undoCounts(folder, checkpoint, rewindId);
  say(undoLine(args.org, checkpoint, rewindId, until, counts));
  say(UNDO_AUTOMATION_RULE);
  // One that cannot be read is the undo's own to refuse, in its words.
  const since: ChangedSince = await undoChangedSince(folder, rewindId, checkpoint.objects).catch(
    () => ({}),
  );
  for (const line of undoChangedSinceLines(since, args)) say(line);
  const givesBack = counts === undefined || counts.giveBack + counts.bringBack > 0;
  for (const line of context.maskingStores.lines(givesBack)) say(line);
  // Asked, a person would type the org's name for an undo then refused: the
  // refusal comes first, of what is sure alone. What it only may bring back is
  // the undo's to say, once the recycle bin told. With --yes, it says them all.
  const predates = args.yes
    ? undefined
    : undoPredatesRefusal(args.org, sureOf(since), args, 'No record was written.');
  if (predates) throw new Stop(predates);
  const staging = await stagingAsks(checkpoint, args.storeRoot, undoWrites(counts));
  if (staging && args.yes && !args.acceptStaging) throw new Stop(stagingRefusal(args.org, 'undo'));
  const org = await context.connect(args.org);
  sameOrgOrStop(org, entry, checkpoint, args.org, 'undo');
  const connection = commandRequests().sent();
  if (!args.yes) {
    const question = `Type ${args.org} to undo its rewind:`;
    const answer = await typed(staging ? `${stagingWords(args.org)} ${question}` : question);
    if (answer !== args.org) throw new Stop({ code: 'DECLINED', message: 'Nothing was written.' });
  }

  const sent = await stoppable(
    context.registry,
    'the undo stops before its next call to the org: undo again takes up what it left',
    () =>
      host.request({
        type: 'checkpoint:undo',
        payload: {
          checkpointId: entry.checkpointId,
          rewindId,
          acceptAutomation: args.acceptAutomation,
          ...(args.acceptEmails ? { acceptEmails: true } : {}),
          ...(args.muteAutomation ? { muteAutomation: true } : {}),
          ...(args.acceptUnmask ? { acceptUnmask: true } : {}),
          ...(args.acceptErased ? { acceptErased: true } : {}),
          ...jobsAccepted(args),
        },
        timeoutMs: WRITE_TIMEOUT_MS,
      }),
  );
  const told = context.maskingsTold();
  for (const line of told) say(`  ${line}`);
  // Stopped before its first write, an undo said "The undo was stopped
  // before it wrote anything to the org." where its result's lines said
  // nothing of it: one sentence for both.
  const result = asCounted(
    resultOfAnswer(sent, 'The undo', (refusal) =>
      refusal.code === 'CANCELLED'
        ? { ...refusal, message: undoStoppedBeforeWritingWords(args.org) }
        : undoRefusalWords(refusal),
    ),
    { connection },
  );
  for (const line of undoLines(args.org, checkpoint, result)) say(line);
  for (const line of result.mutedAutomation ? muteLines(result.mutedAutomation, args.org) : []) {
    say(line);
  }
  answerJson({
    ...resultJson('undo', args.org, checkpoint, result),
    ...(told.length > 0 ? { maskingsTold: told } : {}),
    ...context.maskingStores.json(givesBack),
  });
  endWith(resultExitCode(result.status, sent.stoppedBy));
}

// `tsx` runs this file directly; the check keeps it silent under test.
if (process.argv[1]?.includes('sandforge-checkpoint')) {
  holdOutputWhole();
  main()
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((err: unknown) => {
      process.stderr.write(`${saidThrown(err)}\n`);
      process.exit(1);
    });
}

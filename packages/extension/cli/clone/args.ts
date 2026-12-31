/**
 * How `sandforge clone` reads its command line: the flags of a clone, of a
 * sample of the whole org, of its roots and of its tables, of `--remove` and
 * of `--verify`, each refused on 2 with what to give instead, and the help
 * that `--help` prints.
 *
 * In a module of its own so that a change to what the command reads does not
 * touch the clone itself; `sandforge-clone.ts` gives on what it exported.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve as resolvePath, sep } from 'node:path';
import { z } from 'zod';
import { fileConfigStore } from '../fileConfigStore.js';
import { StoreUnread } from '../storeUnread.js';
import { refuseTwoValues, refuseUnreadArguments, type CommandFlags } from '../commandLine.js';
import { lineRunMode } from '../anonymizationSetting.js';
import { askedHelp, shortHelp } from '../shortHelp.js';
import { maxRequestsOf, outOf } from '../dataopsVerify.js';
import type {
  ForgeConfig,
  ForgeConfigInput,
  ForgeDepth,
  ForgeOwnersChoice,
  ForgeSampleDraw,
  ForgeSampleOptions,
  ForgeSampleWindow,
  ForgeTemplateFields,
  ForgeTemplateInput,
  ForgeRootsQuery,
} from '@sandforge/shared';
import {
  FORGE_ROOTS_DEFAULT,
  FORGE_ROOTS_MAX,
  FORGE_SAMPLE_MAX_LAST_DAYS,
  FORGE_SAMPLE_MAX_ROOT_WHERE,
  FORGE_SAMPLE_MAX_STRATA,
  FORGE_SAMPLE_STRATUM_PATTERN,
  FORGE_MAX_RECORDS_PER_OBJECT_BOUND,
  FORGE_READ_CEILING_PER_OBJECT,
  FILE_COPY_CEILING_MB,
  FILE_COPY_DEFAULT_MAX_MB,
  fileCopyRefusal,
  forgeConfigSchema,
  forgeConfigSchemaStrict,
  forgeDepthSchema,
  forgeSampleStrataSchema,
  forgeSampleWindowBound,
  forgeTemplateFieldsAsRead,
  forgeTemplateNamesNone,
  forgeTemplateObjectsSetAside,
  forgeTemplateKeyIssues,
  forgeTemplateSchema,
  soqlRootIssueWords,
  soqlRootQuery,
  soqlRootQueryIssue,
  soqlWhereFragmentSchema,
  ANONYMIZE_EVERYTHING_FLAG,
  ANONYMIZATION_ENV,
  type RunAnonymizationMode,
  filterInWords,
  valuesToType,
} from '@sandforge/shared';
import type { ForgeAnonymizationMethods } from '../../src/modules/forge/ForgeAnonymizer.js';
import {
  runDecisionsOf,
  type ForgeRunDecisions,
} from '../../src/modules/forge/stages/RunDecisions.js';
import { orgReactionHelp } from '../../src/modules/audit/orgReaction.js';
import { DEFAULT_MAX_TOTAL } from '../../src/modules/forge/ForgeRunGate.js';
import {
  CHECKPOINT_FIRST_FLAGS,
  checkpointFirstArgs,
  checkpointFirstHelp,
} from '../beforeRunCheckpoint.js';
import { valueShown } from '../filterFlags.js';
import { extractErrorMessage } from '../../src/core/common/extractErrorMessage.js';
import {
  FORGE_ANONYMIZATION_CHOICES_KEY,
  FORGE_CHOICES_FILE_KEYS,
  forgeAnonymizationChoicesSchema,
} from '@sandforge/shared';
import type { RunCheckpointRequest } from '@sandforge/shared';
import type { FieldsSetAside } from '../anonymizationWords.js';
import { ownOptionWords } from '../relayWords.js';
import { PLANNED_ORGS_FLAG, plannedOrgsOf, type PlannedOrgs } from './plannedOrgs.js';
import { refusedLine } from '../runRefused.js';
import { ACCEPT_UNREAD_JOB } from '../../src/modules/sync/settledJobs.js';
import { acceptedJobArgsOf, type AcceptedJobArgs } from '../unreadJobs.js';
import { commandOf } from '../invocation.js';
import { ACCEPT_NOT_VISIBLE } from '../removal/removalCounts.js';
import { saidLine, saidLines } from '../saidLine.js';
import {
  ACCEPT_STAGING,
  REMOVAL_STAGING_HELP,
  runStagingHelp,
  stagingArgsOf,
  type StagingArgs,
} from '../stagingGate.js';
import { ACCEPT_UNREAD_CLASSIFICATION } from '../../src/core/precheck/unreadClassification.js';
import {
  ACCEPT_UNREAD_CLASSIFICATION_HELP,
  acceptUnreadClassificationOf,
  type AcceptUnreadClassificationArgs,
} from '../acceptUnreadClassification.js';
import {
  ACCEPT_SECOND_COPY,
  secondCopyArgsOf,
  secondCopyHelp,
  type SecondCopyArgs,
} from '../secondCopyAsk.js';
import { SF_ID_RE, API_NAME_RE, SWEEP_CLASS_FLAGS, sweepClassArgsOf } from '../removal/sweepCli.js';

export interface CliArgs extends StagingArgs, SecondCopyArgs, AcceptUnreadClassificationArgs {
  /**
   * The record a clone of one record starts from, the first of those named
   * of a clone of several (`roots.ids`); undefined for a clone of whole
   * tables, of the records a query chooses, or of the whole org.
   */
  record: string | undefined;
  /**
   * Of a clone from records, the records it takes as its roots, each cloned
   * with what the clone of that record copies: those a query chooses
   * (`--query`), or several named one by one (`--record` given more than
   * once). undefined for any other clone.
   */
  roots?: CliRoots;
  /**
   * The tables a clone of whole tables reads (`--object`, each with its
   * `--where`), the first the one discovery starts from; undefined for a
   * clone of one record.
   */
  tables: TableArg[] | undefined;
  source: string;
  target: string;
  /**
   * How far discovery walks from the record or the first table, or `all`:
   * the whole org, every object the target can take, from no record and no
   * table (`--depth all`).
   */
  depth: ForgeDepth;
  customDepth: number;
  /** Discovery node cap; undefined leaves the service default in place. */
  maxNodes: number | undefined;
  maxRecordsPerObject: number | undefined;
  anonymize: boolean;
  /**
   * What the run anonymizes when it does: `everything` with
   * `--anonymize-everything` or `SANDFORGE_ANONYMIZATION=everything`, the
   * names, addresses, birthdates and long texts too; `standard` otherwise.
   */
  anonymizationMode: RunAnonymizationMode;
  /**
   * Whether `--anonymize`, `--no-anonymize` or the mode everything said it. A
   * clone that none says, nor a template that anonymizes, anonymizes when its
   * source is a production org, as its Organization record says it once read
   * (`productionSource.ts`).
   */
  anonymizeGiven: boolean;
  /**
   * Write without the question a clone of the whole org asks before its
   * first write (`--yes`). Without it and with no terminal to answer, the
   * clone is refused at its gate, nothing written.
   */
  yes: boolean;
  /**
   * Write email addresses and phone numbers as the source holds them
   * (`--keep-contact-points`). Off, every row has them neutralized first.
   */
  keepContactPoints: boolean;
  dryRun: boolean;
  /** Print the objects discovery reached and stop, without reading a row. */
  listObjects: boolean;
  /** Enable upsert path on objects with externalId fields (skips DUPLICATE_VALUE on re-runs). */
  upsert: boolean;
  /** Single-hop orphan parent expansion when a required FK is out-of-graph. */
  expandOrphans: boolean;
  /**
   * The most parents from outside the run `--expand-orphans` copies
   * (`--max-orphans`); undefined leaves the executor's 20. Past it, the rows
   * that cannot be written without one are refused, and the summary says how
   * many parents were left and of which objects.
   */
  maxOrphans?: number;
  /** Let the target's assignment rules apply to the records the run writes (`Sforce-Auto-Assign: TRUE`). */
  applyAssignmentRules: boolean;
  /** Skip the pre-execute target preflight (counts existing rows on target). */
  skipPreflight: boolean;
  /** Emit JSON summary on stdout (machine-readable for CI integration). */
  json: boolean;
  /** Exit 3, not 0, when the run was partial (`--fail-on-partial`), as Sync and Seed do. */
  failOnPartial: boolean;
  /**
   * Where the run writes its summary as it goes (`--summary`): after each
   * object, then whole once it ends, or once Ctrl-C stopped it. undefined =
   * no file.
   */
  summary: string | undefined;
  /** Per-object field exclusions: { Account: ['Description', 'NumberOfEmployees'] }. */
  fieldExclusions: Record<string, string[]>;
  /** Objects the clone leaves out, whether discovery reaches them or the run would add them. */
  excludedObjects: string[];
  /** Source User Id → target User Id remap for OwnerId. */
  ownerMappings: Record<string, string>;
  /**
   * Whose the records go in as past `--owner-map` (`--owners same|me`), the
   * flag's or the file's; undefined = each kind of clone's own default.
   */
  owners?: ForgeOwnersChoice;
  /** Per-object SOQL WHERE filter: { Case: "Status = 'Open' AND CreatedDate > LAST_N_DAYS:30" }. */
  objectSoqlFilters: Record<string, string>;
  /** Per-object source→target field rename: { Account: { 'Region__c': 'Region__pc' } }. */
  fieldMappings: Record<string, Record<string, string>>;
  /** Output path for the remap-table CSV (sourceId,targetId). undefined = no export. */
  remapCsv: string | undefined;
  /**
   * Copy the files attached to the cloned records (`--files`): the largest
   * file copied, and whether the files were accepted as they are
   * (`--files-as-is`). undefined = no file is read.
   */
  files: { maxFileSizeMB: number; acceptedAsIs: boolean } | undefined;
  /**
   * Write although the target runs automation as the clone inserts its
   * records, or could not say what it runs (`--accept-automation`).
   */
  acceptAutomation: boolean;
  /**
   * Write although the target delivers every email what still runs sends, or
   * would not say whether it does (`--accept-emails`). `--accept-automation`
   * never stands for it: it is the flag a CI script passes on every run.
   */
  acceptEmails: boolean;
  /**
   * Mute the target's automation for the run through its own bypass
   * (`--mute-automation`): the permission sets holding it assigned to the
   * user the run writes as for the run alone, taken back as it ends.
   */
  muteAutomation: boolean;
  /**
   * Take a checkpoint of what the run writes before its first write
   * (`--checkpoint-first`): the days it is kept and the objects left out of
   * it. undefined = none.
   */
  checkpointFirst?: RunCheckpointRequest;
  /** The most records a run may write in all; past it, nothing is written (`--max-total`). */
  maxTotal: number;
  /** The two orgs it was planned between; none when any the aliases name will do (`--planned-orgs`). */
  plannedOrgs?: PlannedOrgs;
  /**
   * The most rows of one object a read takes; past it, the object is said
   * truncated (`--max-records-per-object`).
   */
  readCeiling: number;
  /**
   * Rows a page of a read holds (`SANDFORGE_FORGE_PAGE_SIZE`): a diagnostic,
   * which reads every statement through the org's cursor in pages of it.
   */
  pageSize?: number;
  /**
   * Rehearse the clone instead of writing it (`--rehearse`): a sample of its
   * rows created in the target in calls each rolled back whole, for the
   * platform's verdict on every one. Nothing stays in the target.
   */
  rehearse: boolean;
  /**
   * The decisions taken in Review's Gaps row, from `--config` or `--template`:
   * picklist values mapped, defaults, cuts, record types mapped, rows held
   * back, gaps ignored. undefined = none.
   */
  decisions: ForgeRunDecisions | undefined;
  /** The method of each personal-data category, from `--config` or `--template`; none given takes the defaults. */
  anonymizationRules: ForgeAnonymizationMethods;
  /** The personal fields `--template` anonymizes on each object; undefined = discovery's choice. */
  anonymizeFields: ForgeTemplateFields[] | undefined;
  /** The name of that template, for a clone that sets its lists aside once the objects are described. */
  anonymizeFieldsOf?: string;
  /** The personal fields `--config` has the run copy as they are, by object; undefined = none. */
  fieldsAsRead?: Record<string, string[]>;
  /** The template whose lists of fields the run sets aside: `forgeTemplateObjectsSetAside`. */
  fieldsSetAside?: FieldsSetAside;
  /** The file the run's choices were read from, as its output names it. */
  choicesFrom: { flag: ChoicesFlag; path: string } | undefined;
  /**
   * The file the run's entry in the audit trail goes to (`--audit`), the
   * store the panel keeps its trail in; undefined = no entry.
   */
  audit: string | undefined;
  /**
   * The run to take up where it stopped (`--resume`): its journal's file, or
   * its run id in the journal directory. undefined = a run of its own.
   */
  resume: string | undefined;
  /**
   * With `--resume`, write the rows of the calls the run had under way when
   * it stopped that the target may already hold (`--write-uncertain`): each
   * may then be there twice. Without it, such a resume is refused.
   */
  writeUncertain: boolean;
  /**
   * A sample of the whole org that fits the target rather than every record
   * (`--fit share` and its `--fit-*` flags); undefined copies every record.
   */
  sample?: CliSample;
}

/** A sample of the whole org as the line asks it: see {@link sampleArgsOf}. */
export interface CliSample {
  /**
   * The options as the line gives them, `--max-total` among them — its
   * default too, which bounds the sample as it bounds any run — and the
   * folder of the plan `--fit-plan` replays, resolved.
   */
  options: ForgeSampleOptions;
  /**
   * Whether `--max-total` was given rather than left at its default: a
   * target that would not say its storage is drawn against the records
   * asked, never against a default nobody asked for.
   */
  maxTotalGiven: boolean;
}

/** A clone from records as the line asks it: see {@link rootsArgsOf}. */
export interface CliRoots {
  /**
   * The query that chooses the records (`--query`): as typed, its object,
   * and its WHERE, ORDER BY and LIMIT as the run reads them. Absent of
   * records named one by one.
   */
  query?: { soql: string; objectApiName: string; roots: ForgeRootsQuery };
  /** The records named one by one, each once, of one object. Absent of a query. */
  ids?: string[];
  /** The most records the run takes as its roots: `--max-roots`, or {@link FORGE_ROOTS_DEFAULT}. */
  cap: number;
  /**
   * The plan of the roots (`--roots-plan`), resolved: where a dry run keeps
   * the records it chose, and where a run takes them from.
   */
  plan?: string;
  /** The most records the run reads in all before it writes (`--max-read-total`). */
  readTotal?: number;
}

/** The flags that read a run's choices from a file. */
type ChoicesFlag = '--config' | '--template';

/** What `--help` prints, `--as-apex` included. */
export const HELP = `sandforge clone — Forge a clone of one record, or of whole tables, from a source org
to a target sandbox, or delete what a run of it created.

Examples (SRC and DEV stand for the sf aliases of your orgs):
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts --record RECORD_ID --source SRC --target DEV --dry-run
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts --record RECORD_ID --source SRC --target DEV --summary clone-summary.json
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts --remove clone-summary.json --target DEV

Usage:
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts \\
    --record <id> --source <alias> --target <alias> [options]
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts \\
    --query "<SOQL>" | --record <id> --record <id>... \\
    --source <alias> --target <alias> [--max-roots <n>] [--roots-plan <file>]
    [--max-read-total <n>] [options]
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts \\
    --object <ApiName> [--where <condition>] [--object <ApiName> [--where <condition>]]... \\
    --source <alias> --target <alias> [options]
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts \\
    --depth all --source <alias> --target <alias> [--fit share] [--dry-run] [--yes]
    [options]
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts \\
    --record <id> --source <alias> --as-apex <dir> [--depth direct|full|custom]
      [--custom-depth <n>] [--max <n>] [--accept-unread-classification <Object,...>]
      [--json]
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts \\
    --remove <summary.json> --target <alias> [--include-changed] [--accept-automation]
      [--mute-automation] [--leave-undeletable] [--accept-staging] [--accept-not-visible]
      [--json] [--preview] [--sweep | --sweep-list] [--sweep-late] [--sweep-untied] [--sweep-user <id>]
      [--audit <file>]
  pnpm exec tsx packages/extension/cli/sandforge-clone.ts \\
    --verify <summary.json> --target <alias> [--source <alias>]
      [--values [--out <file>] [--max-requests <n>]] [--json] [--audit <file>]

  Run from the repository root of a checkout, after pnpm install and
  pnpm build:shared.

  The target must be a sandbox or a Developer Edition org (a Trailhead
  playground is one). Its Organization record says which, and any other
  org, an org whose edition it does not say included, is refused as a
  production org before anything is written or deleted. --dry-run and
  --list-objects only read, and run against any org.

  Before it reads a row, the clone says what the target runs on the objects
  it writes: its active record-triggered flows, Apex triggers, Process
  Builder processes and workflow rules, per object and write, with what of
  them sends messages (SENDS MESSAGES) or runs after commit; its assignment
  and duplicate rules; and what keeps a flow from starting for the user the
  run writes as, and whether that user holds it (with --json, under
  targetAutomation). When any of them fires as the clone inserts its
  records, or as it updates those it writes a second time — a lookup
  filled in once its record exists, an order or a contract given back its
  status — or the target would not say what it runs, nothing is written
  unless --accept-automation is given. What fires on objects the clone may
  hold no record of alone — the contacts of a lead that has none — is judged
  once its rows are read, and refuses it only when they hold one, or when
  --expand-orphans may copy one as a missing parent. So is what fires on an
  object it did not reach, when a row cannot be written without a record of
  it: read then, said, muted and accepted as the rest. A bypass the user does
  not hold is given with the permission set of the target that holds it,
  which --mute-automation assigns for the run alone, under a lease.

  It then says what the target holds against the rows, read from its
  metadata: its active validation rules and what keeps them quiet, its
  active duplicate rules and whether each blocks an insert or lets it
  through, the fields only the target requires that the clone does not
  write, the lookup filters of the lookups it writes, and the daily API
  requests the target has left against those the run takes (with --json,
  under targetGaps). A gap a decision of --config or --template answers —
  a default given to a field only the target requires — is said answered
  by it, as Review shows it decided, and no longer BLOCKING (answeredBy,
  with --json). None of it stops the clone. With --dry-run --json,
  adminChanges lists, for whoever administers the target, the changes to its
  metadata that would let the rows go in as they are — a picklist value to
  add to a record type, a field to lengthen, a rule to turn off — grouped by
  object and record type, each with its step in Setup; the clone makes none.

  Once every row is read and before the first is written, the clone counts
  the records it is about to write, per object, and the data storage they
  take by the sizes Salesforce documents, and the daily API requests they
  take, with those of a checkpoint taken first and of the record types read
  back after. It writes nothing past --max-total, nor more than the target's
  data storage or its daily API requests have left. It says the emails the
  target's flows send as the records go in, against the daily limits it has
  left — a Developer Edition's email alerts counted against its single emails
  too — and writes nothing past them: a record whose flow fails in the save
  is refused there, and the org's own emails stop for the day. What sends
  and could not be read — a flow's definition refused or past the read's
  bound, one a managed package hides — is said not counted (with --dry-run
  --json, under writePlan.emailsUncounted), and refuses nothing:
  --accept-automation already covers it.

Required:
  --record <id>          Source record ID (any object a clone writes — prefix detected automatically);
                         may come from --template instead; --query (below)
                         clones the records a query chooses, --object whole
                         tables. A record no clone starts from — users and
                         their access, setup, a file —, or of an object no
                         user can create in the target, is refused before a
                         row is read (ROOT_NEVER_CREATED), exit 1, with what
                         to start from
  --source <alias>       sf CLI alias of the source org
  --target <alias>       sf CLI alias of the target sandbox

Clone records and what each reaches, in place of one --record:
  --query "<SOQL>"       the records a query chooses, each cloned with what the
                         clone of that record copies: a record they share is
                         read and written once, and a record of the query's
                         object they name comes as a parent, as a clone of one
                         record brings it. The query is SELECT Id FROM <Object>
                         [WHERE …] [ORDER BY …] [LIMIT n]; its WHERE chooses
                         the records and filters no other read. They are read
                         by their ids first, ORDER BY Id unless the query
                         orders them: a LIMIT without an order would choose
                         other records each time. A GROUP BY, HAVING, OFFSET,
                         FOR, WITH, USING SCOPE, UPDATE or an aggregate would
                         have the clone read other records than the query
                         returns, and is refused (ROOTS_QUERY_REFUSED), exit 2.
                         Not with --record, --object, --where, --depth all, or
                         --fit and the flags a sample is drawn by.
  --record <id> --record <id>...
                         records named one by one, of one object, each cloned
                         with what the clone of that record copies. One that is
                         not in the source org, or that a --filter on its
                         object leaves out, is said, and nothing under it is
                         cloned; the run is refused when none is left
                         (NO_ROOTS), exit 1, as the clone of one --record is
  --max-roots <n>        the most records a run takes this way, 1 to 2000
                                                          (default: 200)
                         A query that chooses more, without a LIMIT, is refused
                         before anything else is read (ROOTS_EXCEEDED), exit 1:
                         add ORDER BY CreatedDate DESC, Id DESC LIMIT <n> to
                         take the newest, narrow its WHERE, or raise
                         --max-roots; past
                         2000, copy a sample of the whole org (--depth all
                         --fit share) with a filter on its roots. A query that
                         chooses none is refused too (NO_ROOTS), exit 1.
  --roots-plan <file>    a dry run keeps there the records its query chose, in
                         place of what a dry run before it kept; a run given it
                         writes those records and no other: one the query
                         chooses after the dry run is not written, and one
                         deleted since is said gone. A plan of another org,
                         another query or records, or whose ids changed, is
                         refused (ROOTS_PLAN_MISMATCH), and one that is not
                         there (ROOTS_PLAN_GONE), exit 2; a plan a day old or
                         more has the query read again, and the run says so.
                         Not with --resume: a run taken up writes the records
                         its journal names.
  --max-read-total <n>   the most records the run reads in all before it
                         writes                                (default: 50000)
                         It holds every record it reads until it writes. Past
                         it, refused with nothing written
                         (READ_BOUND_EXCEEDED), exit 1: fewer records, a
                         shallower --depth, --exclude-object, or a higher bound.
                         The read of what the records reach is held besides to
                         a tenth of the requests the source has left today
                         (API_BUDGET_EXCEEDED), exit 1.
                         The run says where its records came from, what its
                         read came to in records and requests of the source,
                         per object how its rows came in — the records, those
                         read under them, those they name —, and the records
                         written of those chosen; with --json, under roots,
                         reads and each object of readByObject (origin,
                         readUnder). --verify says how many of them the target
                         holds.

Clone whole tables, in place of --record:
  --object <ApiName>     a table to clone; repeat for more. The first is where
                         discovery starts, and each other must be in its graph
                         (--depth, --max-nodes): a parent one of them points at,
                         or a child that hangs from one. Every other object
                         discovery reaches is left out. A table no clone
                         writes — users and their access, setup, a record's
                         history, feed or sharing rows, a file — is refused
                         before a row is read (TABLE_NEVER_CLONED), exit 2.
  --where <condition>    the rows of the --object before it: a SOQL condition,
                         written without WHERE         (default: every row)
                         It narrows that table alone: every other --object is
                         read whole, whatever rows the first keeps. For records
                         with what each of them reaches — the accounts of an
                         industry with their contacts, opportunities and cases
                         — give --query "SELECT Id FROM Account WHERE Industry
                         = 'Energy'" instead.
                         The run is the panel's run of a query: each table read
                         with the org's cursor in the order of its ids and
                         written a page at a time, so the run holds a page of
                         rows whatever a table holds, and keeps what it wrote in
                         its journal as it goes; --resume reads each table after
                         the last row the run wrote. Parents go before the tables
                         that point at them, their lookups given the records the
                         run created. With --upsert, every page of a table goes
                         by one external id, the first whose value each row
                         the run reads of it holds and no two share. A run that
                         copies files (--files) reads each table whole. Not
                         with --record, --expand-orphans or --rehearse. With
                         --template, the template's choices go with the
                         tables, its record or query aside.

Clone the whole org, in place of --record:
  --depth all            every object of the source the target can take, from
                         no record and no table, each read a page at a time in
                         the order of its ids and written ten thousand records
                         at a time: as a Bulk API job from 2000 of them, by REST
                         under that and for an object no job writes (an active
                         duplicate rule watches it, the Bulk API refuses it).
                         What it leaves out is said with why: setup, metadata,
                         what only the platform writes, what the target cannot
                         take, an empty table. Past 1950 objects or 20000 pairs
                         of related objects, discovery refuses it, never cuts it.
                         Its dry run stops at the write gate once the source is
                         counted, and reads no row: per object the records it
                         would insert and how many go in jobs, the API requests
                         of both orgs, the Bulk API batches, the data and file
                         storage, what it leaves out and why, the personal
                         fields it copies as they are, and each refusal a real
                         run would meet, exit 1 when there is one (with --json,
                         under wholeOrg and wouldBeRefused).
                         A real run asks before its first write, naming the
                         records and objects, the requests and batches, the
                         objects of managed packages (the mute reaches none of
                         what they run), the phone numbers it writes empty and
                         the personal fields it copies as they are: --yes writes
                         without the question; with no terminal to answer it,
                         the run is refused (CONFIRMATION_UNAVAILABLE). It keeps
                         its journal, which --resume takes it up from and
                         --remove reads to delete its records, and exits 3 when
                         the target refused part of it. --max-total holds it as
                         any run: give it what the dry run counted.
                         --exclude-object leaves an object out, --filter
                         narrows one; --files, off unless given, copies the
                         org's files. Not with --record, --object, --where,
                         --template, --custom-depth, --max-nodes, --max,
                         --expand-orphans, --rehearse or --upsert.
  --yes                  with --depth all, write without the question

Copy a sample of the whole org that fits the target, with --depth all:
  --fit share            rather than every record, a sample: roots drawn of
                         each object, each with its children and the records
                         it names, none without a record it cannot be written
                         without; the largest share of the roots that fits
                         what the target has left — 80 % of the data storage
                         its /limits say, half a MB off for their rounding,
                         less what its automation still running creates
                         under the records — and --max-total, its default
                         of 10000 too: raise it to take more. The reference
                         data go whole. Small parents and the price catalog
                         go whole while they fit a quarter of the room the
                         target has, 80 % of what it has left once half a MB
                         is off, whatever --fit-within and --max-total ask;
                         a root that would bring in more than a tenth of that
                         room by itself is set aside and named (heavy roots
                         set aside:). Drawn before the gate, from ids,
                         lookups and the few values that decide what it
                         keeps — record types, creation dates —, the plan
                         is kept on disk, the ids of each object and no
                         value: a dry run's in forge-samples/ under the
                         journal directory for a day, a run's beside its
                         journal. The gate counts the plan, and the run
                         writes its records and no other: a lookup to a
                         record outside it is written empty and said, a
                         record gone from the source since is said apart,
                         one whose parent changed since is held back and
                         failed. The dry run says the sample
                         (sample:), per object what it keeps and how, what
                         goes whole (whole:), the roots set aside (heavy
                         roots set aside:), what it leaves out and why (not
                         in the sample:), the lookups left empty (left
                         empty:) and its plan (sample plan: <folder>); with
                         --json under wholeOrg.sample, a run's under sample,
                         and what it wrote of the plan under result.sample.
                         Not with --files or --list-objects.
  --fit-within <MB>      take no more than this many MB of the target
  --fit-seed <n>         the seed the roots are drawn by        (default: 1)
                         The same seed and setup draw the same records.
  --fit-draw uniform|recent|oldest
                         uniform spreads the roots over each object, reading
                         the id of every root; recent takes the newest and
                         oldest the oldest by creation date, reading only
                         those it keeps                    (default: uniform)
  --fit-window created|modified:<from>..<to> | created|modified:<n>d
                         draw only the roots made (or last modified) in the
                         window, UTC: a date alone starts at 00:00Z and, as
                         the end, takes the whole day; either end may be left
                         out; <n>d is the last n days, fixed when the sample
                         is drawn. The records under or above a root come
                         whatever their date.
  --fit-where <Object>=<WHERE>
                         draw the roots of Object only among the records
                         that match (repeatable, one per object). Unlike
                         --filter, the records under or above the roots come
                         whatever it says, and no lookup is written empty for
                         it.
  --fit-strata <Field>|<Object>.<Field>
                         keep the same share of the roots of each value of a
                         picklist, checkbox or lookup (RecordTypeId, OwnerId),
                         at least --fit-floor of each value (repeatable; Field
                         alone: every object that has it)
                         A draw told which roots to take names them under
                         its sample: line — roots:, per object the roots in
                         the draw of those of the source; strata:, the roots
                         and those kept of each value — and its share is of
                         the roots in the draw: all of them taken, it is
                         limited by the draw; widen them to take more.
                         Refused before any id is read, nothing written,
                         every problem named with its way out, exit 2: a
                         field that cannot stratify the roots, a condition
                         the source refuses, an object with no root of its
                         own or copied whole, more than two semi-joins with
                         its --filter (SAMPLE_DRAW_INVALID); exit 1, only
                         the counts read: no root left in the draw
                         (SAMPLE_DRAW_EMPTY).
  --fit-parents all|required
                         all copies a record outside the sample that an
                         optional lookup names, without its children;
                         required writes such a lookup empty  (default: all)
  --fit-children <n>|all most children a record brings through each relation,
                         the newest; a master record brings every detail
                                                              (default: 100)
  --fit-whole <Object>   copy this object whole (repeatable)
  --fit-floor <n>        roots kept of each object whatever the share
                                                                (default: 1)
  --fit-plan <folder>    write the records of the plan a dry run drew, as its
                         line sample plan: printed it, within a day: refused
                         when drawn of another org or with other flags,
                         changed since, or of an object the run can no longer
                         copy (SAMPLE_PLAN_MISMATCH), or not there
                         (SAMPLE_PLAN_GONE), exit 2. A table emptied or
                         filled since is said, sourceSince with --json, and
                         refuses nothing. The run moves it beside its
                         journal; one that writes nothing puts it back.
                         Not with --resume, which writes the plan its journal
                         names: gone, SAMPLE_PLAN_GONE, exit 2.
                         Refused, exit 1: a target that would not say its
                         storage, with neither --fit-within nor --max-total
                         (SAMPLE_STORAGE_UNREAD); the objects copied whole
                         and the floors alone past what it may take, the
                         heaviest named (SAMPLE_CANNOT_FIT; with --json,
                         refused.sample names what held it, limitedBy, and
                         of a bound in MB the needMB and budgetMB); more
                         than a million records to hold (SAMPLE_TOO_LARGE); the
                         roots' ids past a tenth of the source's requests
                         left today (API_BUDGET_EXCEEDED); a target that has
                         less room than the plan was fitted to: simulate
                         again (STORAGE_EXCEEDED).

Options:
  --depth <mode>         direct | full | custom | all    (default: custom)
  --custom-depth <n>     traversal depth when --depth is custom (default: 5)
  --max <n>              max records cloned per object          (default: unlimited)
  --list-objects         print the objects discovery reached, then stop
                         Answers "why was my object not cloned?" — an object
                         absent from this list was never in the graph. With
                         --json, stdout carries them as JSON: each object's
                         record count, depth and whether it is included, and
                         whether the graph was truncated.
  --max-nodes <n>        objects discovery may reach            (default: 50)
                         Raise it when the summary says TRUNCATED and an
                         object you expected is missing, e.g. the lines of an
                         Opportunity's quotes. The prices, products, price
                         books and selling models the lines use come whatever
                         the cap, as do the items of an activated order and
                         the schedules of an opportunity's products. Each
                         parent a record reached cannot be written without
                         takes the cap one object further, up to twice it.
                         An empty table takes no place under it, and nothing
                         is reached through it; discovery reads four times
                         the cap in objects at most.
  --anonymize            anonymize PII fields         (default: off; production: on)
                         On unless --no-anonymize when the source's
                         Organization record says a production org, whatever
                         the clone takes of it: a record, a query, tables or
                         the whole org; on too when that record cannot be
                         read, but of the whole org, which stops. The line
                         before the run says why.
  --no-anonymize         copy the personal data as the source holds it, a
                         production org's too, whatever a template says
  --anonymize-everything anonymize, besides the fields the detector names (the
                         first and last names of people among them) and those
                         the org classifies, account and company names, an
                         assistant's name, a name in a field such as
                         Spouse_Name__c, the Name of a custom object whose own
                         fields say its records are people, websites, the rest of
                         most addresses, a person's number in a Number field such
                         as Mobile__c and a birthdate under a name such as
                         Born_On__c, and the texts, redacted where they stand,
                         the full names of the run's other people and of those
                         its records point at among them. In a text, the first or last name alone
                         of someone the record is not about, but for a last
                         name after a title such as Mrs, the name of someone
                         whose record the run does not read, one it does not
                         copy and none of its records points at, or a user
                         where it keeps the same owners (see --owners), and a
                         postal address stay; a field SandForge does not
                         recognize is copied.
                         ${ANONYMIZATION_ENV}=everything does the same unless
                         --no-anonymize is given; a value other than everything
                         and standard is refused, exit 2
  --keep-contact-points  write emails and phone numbers as read (default: off)
                         Off, every record is written with its email addresses
                         under .invalid and its phone numbers in a fictional
                         range, anonymized or not, so what the target's flows
                         and email alerts send to them reaches no one. On,
                         they may reach the real people the records name.
  --dry-run              skip writes, surface scoped queries    (default: off)
                         It reads the automation and counts the records as a
                         real run does, and says what would stop that run,
                         each under the code that run is refused with: a real
                         run would be refused (CODE): ... With --json, under
                         wouldBeRefused, and the codes under wouldBeRefusedCodes.
                         It exits 1 as soon as there is one, and 0 when the
                         run would go.
  --rehearse             have the target judge the rows, keep none (default: off)
                         Reads and prepares every row as a real run would,
                         then creates a sample of them in the target — every
                         row up to 200, one per object, record type and set of
                         fields given a value past it, with the records they
                         name — in composite calls that each fail on purpose,
                         so that every write is rolled back. Prints each
                         refusal (status code, field, rows) and what could not
                         be judged (with --json, under rehearsal). The target's
                         automation runs inside each call: emails, @future and
                         Queueable jobs, platform events published after
                         commit and the asynchronous paths of Flows never
                         leave it; platform events published immediately and
                         callouts do. Refused against a production org, and,
                         like a real run, without --accept-automation when the
                         target runs automation on insert. Not with --dry-run,
                         --upsert, --files, --remap-csv or --list-objects.
  --accept-automation    write although the target runs flows or Apex
                         triggers as the clone inserts, or as it updates the
                         records it inserted, or could not say what it runs
                                                                (default: off)
${ACCEPT_UNREAD_CLASSIFICATION_HELP}  --accept-emails        write although the target delivers every email of
                         what still runs as the clone writes, or would not say
                         whether it does; --accept-automation never stands for
                         it. Asked only when what still runs sends one: flows,
                         processes and workflow rules with an email action,
                         those whose definition was not read, and the
                         assignment rules --apply-assignment-rules applies,
                         whatever --mute-automation leaves. Whether the org
                         delivers them is read with one line of anonymous Apex
                         that sends nothing,
                         Messaging.reserveSingleEmailCapacity(1), as the user
                         the run writes as, never in a production org; on
                         System email only or No access, none of them goes
                         out, the org still counts them against its daily
                         limits, and nothing is asked. What an Apex trigger
                         sends is read nowhere                  (default: off)
${runStagingHelp()}${secondCopyHelp('clone')}  --mute-automation      mute the target's automation for the run through its
                         own bypass: assign the user the run writes as, for the
                         run alone, the permission sets holding the custom
                         permissions its flows, processes and workflow rules
                         test to stay quiet, and take them back as it ends.
                         What no bypass keeps quiet (an Apex trigger, a managed
                         package's flow) still runs, and still needs
                         --accept-automation. Refused on a production org and
                         for a user who cannot assign permission sets, exit 1;
                         a dry run says what would be muted and assigns nothing
                                                                (default: off)
${checkpointFirstHelp({ run: 'the run', simulation: '--dry-run' })}
  --max-total <n>        most records the run may write in all  (default: 10000)
                         Counted once every row is read: past it, nothing is
                         written. --max caps each object, this the whole run.
  --planned-orgs <source>,<target>
                         the Organization Ids --source and --target must answer
                         with, as the --json of a dry run of the whole org
                         gives them (sourceOrgId, targetOrgId): another org
                         behind either alias, and nothing is read or written
                         (ORG_MOVED, exit 1). For a run that comes well after
                         its dry run, a sandbox being refreshed meanwhile. A
                         dry run given it reads the orgs the aliases name now,
                         and says its run would be refused, exit 1.
  --max-records-per-object <n>
                         most records one read of an object takes
                                                                (default: 50000)
                         An object with more is read to it and said
                         TRUNCATED. A clone of a record holds what it reads,
                         so a higher number takes more memory; 1000000 at most.
  --upsert               use external Id upsert when available  (default: insert)
                         Skips DUPLICATE_VALUE on re-runs of the same source records.
  --expand-orphans       single-hop expand orphan parent FKs    (default: off)
                         Clones missing parents (out-of-graph) so child FKs resolve.
                         They are counted before the first write, --max-total
                         and --dry-run included, and named as the run ends:
                         one may be a person, a contact a relation names.
  --max-orphans <n>      with --expand-orphans, most parents from outside the
                         run it copies, 1 to 1000                (default: 20)
                         Past it, the rows that cannot be written without one
                         are refused, and the summary says how many parents
                         were left and of which objects.
  --apply-assignment-rules
                         apply the target's assignment rules    (default: off)
                         Off, every write says Sforce-Auto-Assign: FALSE and
                         keeps the owner the run sets. On, the target's active
                         assignment rules may give the Cases, Leads and
                         Accounts the run writes another owner, and mail them.
  --skip-preflight       skip pre-execute target row count      (default: off)
                         The preflight queries each object on target so the user
                         can see existing volume before pressing through.
  --json                 emit JSON summary on stdout (CI mode)  (default: off)
                         stdout then carries the JSON alone, and every other
                         line goes to stderr. Saved to a file, the summary is
                         what --remove reads to delete its records. With
                         --list-objects, the JSON is the objects of the graph. A
                         run refused before its first write prints "refused":
                         {"code", "message"} instead, the code its line names:
                         refused (MAX_TOTAL_EXCEEDED): ..., each other reason
                         under "alsoRefused", on a line of its own. How a run
                         ended is under result.status: success, partial or
                         failure, as its status: line says it. One you stop is
                         partial, or failure when it had only failures, with
                         "interrupted": true.
  --fail-on-partial      exit 3, not 0, when the run wrote some records and
                         the target refused others        (default: off)
  --summary <file>       write the summary to <file> as the run goes
                         The JSON --json prints, written after each object
                         with what the run has created so far ("running":
                         true), then whole once it ends. Ctrl-C stops the run
                         between two calls to the org and writes what it had
                         created by then ("interrupted": true), as --json then
                         prints it: --remove reads either to delete its
                         records. A file already there is not overwritten. Not
                         with --list-objects or --rehearse.
  --resume <journal|id>  take up where it stopped a run that did not end — a
                         Ctrl-C, a failure, a process killed — from its journal:
                         its file, or its run id in the journal directory, or
                         the summary that run wrote (--summary, or --json saved
                         to a file), which names what the journal could not
                         take. Each record that run wrote is linked to and
                         never written again, the lookups and statuses it still
                         owed are given, and the rest is written. The same record, orgs,
                         depth, choices and flags as the run it takes up, or it
                         is refused; a run that ended is refused too. It goes on
                         with the objects it began with, whatever moved in the
                         source since: a table filled since is read too, an
                         object made since is left out, and each is said, by
                         name, before anything is written. The record a clone
                         starts from, or one it was still to write, deleted from
                         the source since is named by its Id and not copied, and
                         the run ends partial, exit 3: once it is restored from
                         the recycle bin there, the same line copies it. A run begun
                         before 1.96.0 that anonymizes replaces, in what it has
                         left to write, the personal fields it had copied as
                         read, and names by object, before it writes, those the
                         records already written hold. Every run
                         that writes keeps its journal there (see
                         SANDFORGE_JOURNAL_DIR), and says where as it starts.
                         A run whose journal the disk refuses stops before its
                         next call, partial (RUN_FILE_UNWRITTEN), and is taken
                         up, or its records deleted, once the disk has room.
                         The calls the run had under way when it stopped are
                         looked for in the target first: a row found there is
                         kept as written by the run, never sent again; one the
                         target may hold already stops the resume before it
                         writes (see --write-uncertain). Of a call the target
                         may still be running, ten minutes at most after it
                         went, it waits for the rows on a terminal, and
                         otherwise stops and says from when to run it again
                         (refused.retryAt with --json).
                         Not with --dry-run, --rehearse or --list-objects.
  --write-uncertain      with --resume: write all the same the rows of a call
                         under way when the run stopped that the target may
                         already hold, records the resume cannot tell from
                         them being there — each may then be there twice. Not
                         those of a call the target may still be running: they
                         are told apart once it is over.
  --exclude <obj.field>  skip a field on an object during clone (repeatable)
                         e.g. --exclude Account.Description --exclude Account.NumberOfEmployees
                         Matched whatever its case. One that names no object
                         or field of the source refuses the run before a row
                         is read, exit 2, naming the field nearest it
                         (FIELD_EXCLUSION_UNMATCHED); a dry run says it, as
                         the summary's result.fieldExclusionsUnmatched does.
  --exclude-object <obj> leave an object out of the clone (repeatable)
                         e.g. --exclude-object PricebookEntry
                         Out whether discovery reaches it or the run would
                         add it past the cap. What it costs is said, not
                         written: the records that cannot be written without
                         one of its records, and the orders left drafts.
                         Matched whatever its case, as the object of a
                         --filter and of a --map is. A name that is no object
                         of the source refuses the run before a row is read,
                         exit 2, naming the object nearest it
                         (OBJECT_NAME_UNMATCHED); a dry run says it.
  --owner-map <src=tgt>  remap OwnerId from source User Id to target User Id (repeatable)
                         e.g. --owner-map 005AB...=005XY...
                         Useful when source records were authored by users
                         that don't exist on the target sandbox (ex-employees).
                         The member of a case team and the invitee of an event
                         who are that user go for the one it is mapped to,
                         where the target has nobody the same.
                         A target user the target holds inactive is refused
                         before anything is read (OWNER_MAP_INACTIVE), unless
                         the user the clone writes as has Update Records with
                         Inactive Owners there; so is one it holds no user of
                         (OWNER_MAP_UNKNOWN).
  --owners <same|me>     whose the records go in as, past --owner-map, which
                         comes first. same: each keeps its owner where the
                         target holds the same active user — by Id, else by
                         username once a sandbox's name is taken off — or a
                         queue of the same Id, else of the same developer
                         name, that takes the object; a team member and any
                         other lookup at a user go for the same user, or a
                         member is held back, the lookup left empty. me:
                         every record goes to the user the clone writes as.
                         By default me for a clone of a record or from
                         --query, same for whole tables and --depth all.
                         The summary counts them: owners kept, and given to
                         the user the clone writes as, with why; a dry run
                         of --depth all reads no record, and counts none.
  --filter <obj=where>   per-object SOQL WHERE filter (repeatable, once an object)
                         e.g. --filter "Case=Status = 'Open' AND CreatedDate > LAST_N_DAYS:30"
                         Lets BAs narrow a clone to a subset without changing
                         graph topology. Filter is appended via AND (...) to
                         the scope-derived clause. Max 512 chars per filter,
                         max 50 filters total. What cannot be written
                         without a record it keeps out is left out too,
                         and counted in the summary.
  --map <obj.src=tgt>    per-object source→target field rename (repeatable)
                         e.g. --map Account.Region__c=Region__pc
                         Handles schema drift between source and target
                         (managed-package re-key, namespace change). The
                         source field is dropped and the value written to
                         the target field name on insert. Onto a name the
                         object already has, the mapped value is the one
                         written; a record it is empty on keeps the name's
                         own value, but for a key --upsert may match by,
                         which it goes without.
  --config <file.json>   the run's choices from a JSON file: the decisions
                         taken in Review's Gaps row (picklistValueMappings,
                         recordTypeMappings, defaultValues, truncateFields,
                         skippedRows, ignoredGaps), the fields and objects
                         left out (fieldExclusions, excludedObjects), the
                         filters (objectSoqlFilters), the mappings
                         (ownerMappings, fieldMappings) and whose the records
                         go in as (owners), as a Forge config names them; and
                         how it anonymizes (anonymization: rules, the method
                         of each category, and fieldsAsRead, the personal
                         fields copied as they are, by object), which asks
                         for --anonymize.
                         Checked as the panel checks a run's config; any
                         other key is refused. The flags above win over the
                         file: their exclusions are added, their filters and
                         mappings replace the file's for the same object,
                         user or field, and --owners the file's owners.
  --template <file.json> a template the Template tab exported: its decisions,
                         exclusions, filters and mappings, as --config takes
                         them, and its depth, caps, anonymization — the mode
                         of --anonymize-everything when saved from a run in
                         it —, contact points and orphan parents, each unless
                         its flag is given. The personal fields it lists are
                         the ones anonymized on their objects. Its list is
                         set aside, and a line says so, when it names none,
                         and in a run asked for everything unless the template
                         says what its own run in that mode left as it was,
                         as those saved since 1.96.0 do: the run then names
                         the fields it anonymizes that the list does not
                         hold. Its record is cloned when --record is not
                         given; a template of a query needs --record, or
                         --object. Not with --config.
  --remap-csv <file>     write the source→target ID remap table to a CSV
                         file (header: sourceId,targetId). BA reconciliation:
                         "where did source X go on the target sandbox?"
                         A dry run gives no id, and writes none.
  --files                copy the files of the cloned records   (default: off)
                         Salesforce Files (the latest version of each) and
                         attachments, after the records they hang on. The
                         total is checked against the target's file storage
                         before anything is written: past it, refused
                         (FILE_STORAGE_EXCEEDED), as when that storage could
                         not be read (FILE_STORAGE_UNREAD) or the files not
                         all looked up (FILES_UNREAD).
  --max-file-size <MB>   largest file --files copies, 1 to 35   (default: 10)
                         A larger file is left out and listed, never cut.
  --files-as-is          accept that files are copied as they are: their
                         content cannot be anonymized. Required with --files
                         when the run anonymizes: --anonymize, a template that
                         does, or a production source.
  --audit <file>         keep a copy of the run's entry in <file>: every run
                         adds it to this machine's audit trail, flag or not
                         (sandforge audit). The entry the panel keeps in
                         Reports -> Audit trail:
                         per object the records created, updated and lost,
                         the orgs, the outcome, the user as a hash of the
                         username, and, for a run refused before it wrote,
                         the code of what refused it. Counts only, never a
                         value of a record. Each run adds its entry to the
                         file; a dry run, --list-objects and --rehearse write
                         nothing, and add none.
  --help                 this text

${orgReactionHelp()}

Write an Apex test class of a record, in place of --target:
  --as-apex <dir>        write <dir>/<Object>TestSetup.cls and its -meta.xml,
                         or the class of a file named, <dir>/MyCase.cls: a
                         @TestSetup method that creates the record and what its
                         clone takes, parents first, and a test method that
                         checks they are there. --source is read, no org is
                         written to. Every field told as personal holds a
                         made-up value or none, every text area and web address
                         a fixed one, and a one-line text a personal value of
                         the records read is found in a fixed one too. A
                         number, a date or a picklist that holds one is left
                         out; one the record cannot go without holds a fixed
                         value, and such a picklist keeps its own. The other
                         one-line texts, picklists, numbers, dates and
                         checkboxes are as the org holds them, personal or not,
                         and named at the top of the class and under --json
                         (textsAsRead, valuesAsRead): read them before you
                         commit it. A personal field not anonymized, no class
                         is written (APEX_NOT_ANONYMIZED), exit 1, nor while
                         the org does not say how it classifies the fields of an
                         object of the record (CLASSIFICATION_UNREAD), exit 2,
                         unless --accept-unread-classification names it. A lookup to
                         a record the class does not create is left out and
                         named at the top of the class, as are the records left
                         out or not read. A member of a case team and a split of
                         an opportunity are left out too: each must name a role
                         or a type of the org's setup, which no class creates.
                         Another field that must name a record not created, no
                         class is written (APEX_REQUIRED_RECORD), exit 1, nor
                         past 200 records (APEX_TOO_MANY_RECORDS), exit 2. --depth
                         is direct by default, and custom with --custom-depth
                         <n>, 10 at most. No file is written over. Prints the
                         sf line that checks the class in the org, nothing
                         saved

Delete what a run created:
  --remove <file>        the summary a run printed with --json, saved to a file,
                         or the journal of a run: every part of it, the run it
                         took up and each time it was taken up
                         The summary of one part of a run stopped and taken up
                         deletes what that part created, alone. While another
                         part holds records, the removal says how many, and the
                         --remove line of the journal, which deletes them all,
                         and exits 3
                         Deletes from --target the records that run created,
                         as the wizard deletes them from History: children
                         first, never a record the target already held, and a
                         record kept while records that stay depend on it. The
                         target must be the org the run wrote to. A dry run's
                         summary is refused: it created nothing. So is a run
                         that still writes its journal, from a terminal or
                         from VS Code, and the preview of its removal
                         (RUN_WRITING), the run named: stop it, or let it end.
                         The removal holds the journal while it deletes: a
                         --resume of it meanwhile is refused (RUN_WRITING).
                         What a removal wrote to the records it left is kept
                         beside the summary, clone-summary.removals.json for
                         clone-summary.json, and the next --remove of that
                         summary reads it: what a removal wrote is no change
                         since the run. Keep that file with the summary.
                         A summary of a run past 50 000 records keeps their ids
                         in its journal, which the removal reads them from.
                         Of a run stopped and taken up with --resume, one
                         summary per part, it is kept beside the journal too:
                         the removal of any part, or of the journal, reads what
                         the others wrote, and once a part's own records are
                         gone, deletes what an earlier removal of another part
                         left. What the run wrote to a record of another part
                         is no change since the run. The journal's removal
                         deletes the parts in one go, a part's records
                         before those of another they hang from, each read
                         against the span of the part that wrote it: what
                         someone changed, or made, between two parts stays.
  --include-changed      delete also the records changed since the run, or by
                         someone else while it was still writing, and what was
                         added to them since                    (default: kept)
                         Each is looked at again right before its delete, and
                         before that of a record under it: one someone changes
                         as the removal goes stays too.
                         Deleted without it, read as the target's automation:
                         what a user changed as the run wrote, or within 10 s
                         of being created once it had ended, who changed nearly
                         all it wrote, or nearly all of one object as it wrote
                         it. --preview names that user; to keep one of those
                         records, change any field of it before the removal.
                         A change made as the user the run wrote as, before
                         its last write, reads as the run's.
  --accept-automation    delete although the target runs flows, Apex triggers,
                         processes or workflow rules as it deletes, those
                         --sweep deletes included — before or after a delete,
                         or as an activated order is set back to Draft for
                         its delete — or could not say what it runs
                                                                (default: off)
  --mute-automation      mute the target's automation for the removal through
                         its own bypass, as for a run: the permission sets
                         holding the bypasses of what fires as it deletes,
                         those --sweep deletes included, assigned to the user
                         it deletes as, for the removal alone, and taken back
                         as it ends; what no bypass keeps quiet still needs
                         --accept-automation                    (default: off)
  --leave-undeletable    delete the rest when the user the removal runs as may
                         not delete the records of some objects of the run,
                         leaving those with what they hang from; without it the
                         removal stops before its first delete and names
                         them                             (default: off)
${REMOVAL_STAGING_HELP}  --accept-not-visible   settle as gone, at your word, the records of the run
                         found neither in the org nor in its recycle bin: they
                         count as left otherwise, exit 3 at each removal, and
                         sandforge audit goes on naming them. Give it once you
                         are sure they are: deleted for good, or of an object
                         whose records skip the bin. Refused, nothing
                         deleted, to a user without View All Data, who may not
                         see a record that is there (NOT_VISIBLE_UNPROVEN);
                         without effect while the bin cannot be read. Not with
                         --preview or --sweep-list             (default: off)
  --accept-unread-job <id>  say that a Bulk API job of the run has ended, one
                         the org would not let be read back, which the removal
                         names ("unreadJobs" with --json), once Bulk Data Load
                         Jobs in the org's Setup shows it ended. Waited for
                         otherwise as long as the org keeps a job, the removal
                         partial, exit 3. What it wrote is left to --sweep.
                         Of a job the journal of the run, here, does not wait
                         for, exit 2, those it waits for named. Repeated for
                         each job. Not with --preview or --sweep-list
  --preview              say what the removal would do, and do nothing: per
                         object the records it would delete, those gone
                         already, those changed since the run, or by someone
                         else while it was still writing, and who changed
                         them, those it would keep for records that stay and
                         which, those it could not see, and what a removal run
                         now would be refused for, each under the code it is
                         refused with: a removal would be refused (CODE): ...,
                         on stderr with --json, which gives the codes under
                         "refusalCodes", in the order of "refusals". It reads the records and what
                         hangs from them, as the removal reads them, and
                         writes nothing: not to the org, not beside the
                         summary. It exits as the removal would: 1 as soon as
                         it would be refused, 3 when it would leave records,
                         or a call of the run the target may still be running
                         ("underway", "callsUnderway" with --json), its last
                         line saying how many and why, and 0 when nothing
                         would stay. With --sweep, it
                         lists what the sweep would delete, and reads what
                         fires on it with the run's own.
                         Not with --sweep-list or --audit.
                         A removal takes no --dry-run: one that did not read
                         it would delete for real.
  --sweep                before the run's records, delete too what the
                         target's automation made for the run, that the run's
                         id map does not hold: what the run's user created
                         under the run's records, what they point at, or what
                         hangs from those, three links at most, at most a
                         minute after the record it is tied to — in the
                         objects the run wrote and their children, tasks,
                         events, feed, email messages, notes, case comments,
                         and the objects the target's flows create. What a
                         record of the run points at by a lookup the org
                         refuses the delete for (an asset its case names)
                         goes once that record is gone. Listed and kept: what
                         is tied to the run but came later, up to 15 minutes,
                         or as the org's Automated Process user; and what the
                         run's user created in the run's window, a second
                         before its first write to a minute after its last,
                         tied to nothing of it.
                         What anyone changed more than 2 s after the run's
                         last write, and after its own creation, stays — the
                         run's user and its automation too — unless
                         --include-changed, and the sweep then ends partial,
                         exit 3. So does what someone else changed before
                         the run's last write; a change made before it as the
                         run's user reads as unchanged. Runs alone when an
                         earlier --remove deleted every record of the run. Of a
                         clone of the whole org, the removal says the sweep is
                         off unless given: the run's window spans hours, and a
                         sweep looks at 300 objects at most
                                                                (default: off)
  --sweep-late           with --sweep, delete too what it lists as made late;
                         with --sweep-list, say what it would delete; refused
                         when a run whose records nothing names (Autopilot,
                         Frozen, a restore, a rewind, a replay, any run of
                         the extension) wrote by then
  --sweep-untied         with --sweep, delete too what it lists as tied to
                         nothing of the run; with --sweep-list, say what it
                         would delete; refused when another run of this
                         machine wrote to the target in the run's window, or
                         when that user created records there on objects
                         people fill by hand (hand work, likely)
  --sweep-user <id>      with --sweep or --sweep-list, the user the run wrote as,
                         for a run whose summary does not keep it: the sweep
                         reads it otherwise from the run's records, and is
                         refused when none is left or several users made them
  --sweep-list           list what --sweep would delete, per object with a few
                         names and how many it ties to the run, and delete
                         nothing, the run's records included; exit 3, as that
                         sweep would, when it is refused or leaves any
                         What a sweep leaves, and why: what another user
                         created, a colleague's or an integration's; what is
                         tied to nothing, unless --sweep-untied; what came
                         more than 15 minutes after its record, or after the
                         removal began, which cannot be told from work done
                         by hand; what anyone changed after the run's last
                         write, the run's own user included, or someone else
                         before it, unless --include-changed; what the
                         automation changed or deleted rather than created,
                         which a rewind to a checkpoint taken before the run
                         undoes; what left the org (emails, outbound messages);
                         more than 10 000 records of one object; and what the
                         panel, another machine or a CI wrote meanwhile, which
                         a sweep does not see
  --json                 print what became of the records as JSON on stdout,
                         every other line on stderr; refused before its first
                         delete, "refused": {"code", "message"}, the code its
                         line names: refused (CODE): ... — a production org
                         (PRODUCTION_TARGET), what fires as it deletes
                         (AUTOMATION_NOT_ACCEPTED), its mute (MUTE_PRODUCTION,
                         MUTE_NO_RIGHT, MUTE_FAILED), objects its user may not
                         delete (UNDELETABLE_NOT_LEFT), an org that is not the
                         one the run wrote to (OTHER_ORG, its --preview too)
  --audit <file>         keep a copy of the removal's entry, and the sweep's,
                         in <file>, beside this machine's audit trail

Verify what a run created:
  --verify <file>        the summary a run printed with --json, saved to a file,
                         or the journal of a run, every part of it
                         Reads back from --target every record the run created,
                         after a pause and again until two readings agree (three
                         at most, two seconds apart): those there, those in the
                         recycle bin, those neither, out of the user's sight;
                         checks on twenty records of each object that the
                         lookups the run set point at the ids their parents got,
                         reading the source records in --source; lists the
                         records changed since the run, which --remove keeps
                         unless --include-changed; and counts, per object, what
                         the run's user created during the run beside what it
                         wrote. Only reads, from either org.
                         Exits 0 when VERIFIED, 3 when PARTIAL (a record not
                         there, a lookup that does not hold, a part that could
                         not be checked, or more records created by the run's
                         user during the run than the run wrote: a flow of the
                         target's, another session of that user, a call written
                         twice) and 4 when UNSTABLE (no two readings agreed:
                         something still writes to the records).
  --source <alias>       the org the run read from      (default: the summary's)
                         A lookup the clone was told to leave out or to
                         rename is not judged; of a run that does not say
                         them all, those found empty are named.
  --values               of a run that anonymized, read the values too: each
                         copy of an object it anonymized fields of, read in
                         --target and set against its source record, read
                         again in --source by Id. Names per object and field
                         a value of the source left in an anonymized field, one
                         found in another text field (an address, a number by
                         its last 8 digits, a full name), and an address or a
                         number of a copy that still reaches someone; counts
                         apart the copies whose source is gone or changed since
                         the run. A field --map renamed is compared under the
                         name the run wrote it. Exits 1 when any is found, a
                         copy's source is gone or changed since the run, a copy
                         was not read or a field not compared, as sandforge
                         dataops verify does; refused, exit 2, for a run that
                         did not anonymize or a summary that does not name
                         what it anonymized (anonymizedFields). Of a clone of a
                         version before 1.96.0, which did not say who had left
                         them, the personal fields it copied are read too when
                         it was to anonymize everything (personalFieldsCopied),
                         and in either mode those 1.96.0 recognizes and that
                         version did not, all named apart: one that still holds
                         the source's value is left, exit 1. Of a clone that
                         anonymized everything, it lists too, to read again,
                         the texts that hold a name given on a web form or by
                         an email's sender, that no address given with it says
                         is theirs, on records that are not about that message:
                         a person's or a tool's. The exit code does not count
                         them
  --out <file.md|.json>  with --values, write its attestation there: counts,
                         objects and fields, no value and no record id; the
                         Markdown quotes the SHA-256 of the JSON
  --max-requests <n>     with --values, the most requests both orgs are sent,
                         connecting to them and the records' own verification
                         among them: the values take what is left, half each.
                         Refused when nothing would be left (exit 1,
                         MAX_REQUESTS_TOO_LOW). Without it, the values take 1000
                         at most
  --json                 print the verification as JSON on stdout, every other
                         line on stderr; refused for an org that is not the
                         one the run wrote to, exit 1, "refused": {"code",
                         "message"}, the code its line names: refused
                         (OTHER_ORG): ...
  --audit <file>         keep a copy of the verification's entry in <file>,
                         beside this machine's audit trail

Environment:
  SANDFORGE_FORGE_PAGE_SIZE=<n>
                         a diagnostic: read every statement through the org's
                         cursor and hand it on in pages of <n> rows, as a run of
                         whole tables reads, to see a clone's paged read against
                         a real org. Not a setting: an org answers in pages of
                         200 to 2000 rows, and a page of <n> is cut from them.
  SANDFORGE_JOURNAL_DIR=<dir>
                         where every run that writes keeps its journal, in
                         <dir>/forge-runs/        (default: ~/.sandforge)
                         What the run wrote, read and still owes, line by line
                         as it goes, ids only: what --resume takes a run up
                         from, and what --remove reads to delete its records,
                         however it ended.

Exit codes:
  0  the clone ran, a run the target refused some records of too unless
     --fail-on-partial; the rehearsal ran, whatever it found refused; the removal
     deleted every record it set out to; the removal previewed would go
     and delete every one
  1  the clone or the removal could not run, or a dry run or a preview
     says it would be refused; the clone produced only failures,
     or its files were refused; the disk would not take the journal of a run
     that had sent nothing, or of one to resume or remove
     (RUN_FILE_UNWRITTEN); --resume could not take the run up
     (RESUME_UNAVAILABLE, RESUME_TARGET_CHANGED, RESUME_CHANGED,
     RESUME_UNCERTAIN); an alias names another org than --planned-orgs says
     (ORG_MOVED); the target is a production org; the target
     runs automation on insert or on the updates the clone makes after its
     inserts, or the removal's deletes fire automation, and
     --accept-automation was not given; the clone would write more than 10,000
     records in a sandbox marked Staging, or the removal is of a run there, and
     --accept-staging was not given (STAGING_UNCONFIRMED) or the question was
     answered no (DECLINED); the last clone between the two orgs copied these
     records, still in the target, and --accept-second-copy was not given
     (SECOND_COPY_UNCONFIRMED); the target delivers the emails of
     what still runs, or would not say whether it does, and --accept-emails
     was not given (EMAILS_NOT_ACCEPTED); the checkpoint asked first was
     refused or could not be taken (CHECKPOINT_REFUSED); the run would write
     more than --max-total records, more than the target's data storage
     has left or more emails than it has left today, or would take more API
     requests than it has left today (nothing is written or deleted then);
     a clone of the whole org nobody answered the question of
     (CONFIRMATION_UNAVAILABLE) or that was declined (WRITE_DECLINED), or
     whose dry run says a real run would be refused; a sample of it that
     could not be drawn (SAMPLE_STORAGE_UNREAD, SAMPLE_CANNOT_FIT,
     SAMPLE_TOO_LARGE), or whose draw leaves no root (SAMPLE_DRAW_EMPTY);
     a query that chooses no record, or a --record that is not in the source
     org or that a --filter on its object leaves out (NO_ROOTS), a query that
     chooses more than --max-roots (ROOTS_EXCEEDED), a --record or a --query no clone starts from
     (ROOT_NEVER_CREATED), records that reach more than --max-read-total
     (READ_BOUND_EXCEEDED); a removal of a run that still
     writes its journal, or its preview, and a --resume of it, or of a run
     whose removal is under way (RUN_WRITING)
  2  a bad command line, an --exclude that names no field of the source
     (FIELD_EXCLUSION_UNMATCHED), an --exclude-object, a --filter or a --map
     of no object of the source (OBJECT_NAME_UNMATCHED), an --object no clone
     writes (TABLE_NEVER_CLONED), or a summary --remove cannot read the records of a
     run from, or a file beside it that is not what a removal kept there; the plan of a
     sample --fit-plan gives or --resume takes up gone, or drawn of another
     org or setup (SAMPLE_PLAN_GONE, SAMPLE_PLAN_MISMATCH); a draw whose
     --fit-window, --fit-where or --fit-strata the source cannot take
     (SAMPLE_DRAW_INVALID); a query that cannot choose the records it
     clones (ROOTS_QUERY_REFUSED); objects it anonymizes whose
     classification the source org did not give, not accepted by name with
     --accept-unread-classification (CLASSIFICATION_UNREAD); the plan of
     roots --roots-plan gives gone, or of another org, query or records
     (ROOTS_PLAN_GONE, ROOTS_PLAN_MISMATCH), and a run taken up whose journal
     names none of the roots it read (ROOTS_PLAN_GONE)
  3  the run was partial and --fail-on-partial was given, or was a clone of
     the whole org, or took one up whose source no longer holds the record it
     starts from, or one it was still to write (goneFromSource); the removal left
     records of the run in the org: kept, or refused, or found neither in the
     org nor in its recycle bin, as the user it ran as sees them, or of another
     part of a run stopped and taken up, whose journal deletes them; or a Bulk
     API job of the run had not ended, or a call of it may still be running,
     which the removal names, its preview included: run the line again once
     the job has ended, or from the time it says, and it deletes what they
     wrote; or the preview says the removal would leave some of these, or
     --sweep-list that the sweep would; or the sweep was refused, or did not delete all it was asked to (a
     --sweep-untied refused included); or --verify found the run partial
  4  --verify found no two readings that agreed
  130  Ctrl-C stopped the clone: the summary says what it created by then
  143  a SIGTERM stopped it — a CI job cancelled or timed out —, 129 a SIGHUP:
       as Ctrl-C does, the summary and the journal say what it created.
       One that comes once the clone wrote all it had to cuts nothing: the
       clone says so, and ends with the code of its work. A removal one stops
       exits 3, and says last what is left and the line that deletes it
`;

/** The flag each ForgeConfig field is read from, to name it in an error. */
const FLAG_OF_FIELD: Readonly<Record<string, string>> = {
  inputMode: '--record',
  recordId: '--record',
  depth: '--depth',
  customDepth: '--custom-depth',
  maxRecordsPerObject: '--max',
  sourceOrgId: '--source',
  targetOrgId: '--target',
  fieldExclusions: '--exclude',
  ownerMappings: '--owner-map',
  owners: '--owners',
  objectSoqlFilters: '--filter',
  fieldMappings: '--map',
  soqlQuery: '--object',
  sample: '--fit',
};

/**
 * The keys of a Forge config `--config` takes: what decides, leaves out,
 * filters and maps. The panel writes the choices of a clone of the whole org
 * it copies as a line under the same keys.
 */
const CONFIG_FILE_KEYS = FORGE_CHOICES_FILE_KEYS;

/**
 * What `--config` reads: those keys of a Forge config, checked as the schema
 * checks them, how the run anonymizes, and nothing else. A key it does not take is refused rather
 * than dropped: a depth or a cap written there and ignored would read, in the
 * file, as one the run used.
 */
const configFileSchema = z.strictObject({
  ...forgeConfigSchema.pick(
    Object.fromEntries(CONFIG_FILE_KEYS.map((key) => [key, true])) as {
      [K in (typeof CONFIG_FILE_KEYS)[number]]: true;
    },
  ).shape,
  [FORGE_ANONYMIZATION_CHOICES_KEY]: forgeAnonymizationChoicesSchema.optional(),
});

/**
 * The object a query reads from: the name after its FROM, its subqueries set
 * aside. Exported so it can be tested.
 */
export function queryRootOf(soql: string): string | undefined {
  let flat = soql;
  for (let before = ''; before !== flat;) {
    before = flat;
    flat = flat.replace(/\([^()]*\)/g, ' ');
  }
  return /\bFROM\s+([A-Za-z][A-Za-z0-9_]*)/i.exec(flat)?.[1];
}

/** A table a clone of whole tables reads: its object, and the condition its rows are read under. */
export interface TableArg {
  objectApiName: string;
  /** The SOQL condition given with `--where`, written without WHERE; every row when absent. */
  where?: string;
}

/**
 * The tables `--object` names, each with the `--where` that follows it, in
 * the order given; undefined when none is named. Exits 2 on a name that is
 * not an API name, an object named twice, and a `--where` with no object
 * before it, a second one for the same object, or no condition.
 */
function tableArgs(args: readonly string[]): TableArg[] | undefined {
  const tables: TableArg[] = [];
  function refuse(line: string): never {
    process.stderr.write(`${saidLines(line)}\n`);
    process.exit(2);
  }
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag !== '--object' && flag !== '--where') continue;
    const value = args[i + 1];
    if (value === undefined || value.startsWith('--')) {
      refuse(
        flag === '--object'
          ? '--object takes the API name of a table to clone.'
          : '--where takes a SOQL condition, written without WHERE.',
      );
    }
    i++;
    if (flag === '--object') {
      if (!API_NAME_RE.test(value)) {
        refuse(`Invalid --object value "${value}" (must match SObject API name pattern)`);
      }
      if (tables.some((table) => table.objectApiName.toLowerCase() === value.toLowerCase())) {
        refuse(`--object ${value} is named twice.`);
      }
      tables.push({ objectApiName: value });
      continue;
    }
    const last = tables.at(-1);
    if (!last) refuse('--where filters the --object before it: name the table first.');
    else if (last.where !== undefined) {
      refuse(`--object ${last.objectApiName} is given two --where: join them with AND.`);
    } else if (value.trim() === '') {
      refuse(`--where for ${last.objectApiName} is empty.`);
    } else last.where = value.trim();
  }
  return tables.length > 0 ? tables : undefined;
}

/**
 * The query a clone of whole tables is discovered from, as the panel's query
 * mode sends one: the first table, under its condition. Exported so it can be
 * tested.
 */
export function tablesQueryOf(tables: readonly TableArg[]): string {
  const [root] = tables;
  return `SELECT Id FROM ${root.objectApiName}${root.where ? ` WHERE ${root.where}` : ''}`;
}

/**
 * Why a template the line gives clones nothing the line can run, and what
 * does: a template of a record that names none takes `--record`; one of a
 * query is run as tables, its root under its condition, which the line gives
 * with `--object` and `--where`. It said "give --record" of a query too.
 * Exported so it can be tested.
 */
export function templateWithoutInputWords(
  inputMode: string,
  queryRoot: string | undefined,
  queryWhere: string | undefined,
): string {
  if (inputMode === 'record') {
    return '--template: the template clones from a record it does not name: give --record.';
  }
  const table =
    queryRoot !== undefined
      ? `--object ${queryRoot}` +
        (queryWhere !== undefined
          ? ` --where "${filterInWords(queryWhere)}"${valuesToType(queryWhere)},`
          : '')
      : '--object <ApiName> --where <condition>';
  return (
    '--template: the template clones from a query, which the command runs as whole tables: ' +
    `give ${table} with --template, its root under the query's condition, and an --object ` +
    'for each other table to clone; or --record to clone one record with its choices.'
  );
}

/**
 * What a line that lacks a flag a clone needs is told: which of them, and
 * the three things a clone starts from. It said "Missing required flag",
 * none named. Exported so it can be tested.
 *
 * @param missing - `what to clone`, `--source`, `--target`: those the line lacks.
 */
export function missingFlagsWords(missing: readonly string[]): string {
  const said = [
    ...(missing.includes('what to clone')
      ? [
          'what to clone: --record <id> for one record, --object <ApiName> for whole tables, ' +
            'or --depth all for the whole org',
        ]
      : []),
    ...missing.filter((what) => what.startsWith('--')).map((flag) => `${flag} <alias>`),
  ];
  return `Missing ${said.join('; ')}. Run with --help for usage.`;
}

/** The most parents from outside a run `--max-orphans` lets `--expand-orphans` copy. */
const MAX_ORPHANS_MOST = 1_000;

/**
 * The most parents `--expand-orphans` copies from outside the run
 * (`--max-orphans`), or nothing when the line does not give it; exits 2 on
 * one given without `--expand-orphans`, which copies none, and on a value
 * that is not a whole number from 1 to {@link MAX_ORPHANS_MOST}. The cap
 * was 20 with nothing to raise it, and said nowhere when reached.
 */
function maxOrphansArg(
  value: string | undefined,
  line: { given: boolean; expands: boolean },
): number | undefined {
  if (!line.given) return undefined;
  if (!line.expands) {
    process.stderr.write(
      '--max-orphans goes with --expand-orphans: it bounds the parents from outside the run ' +
        'that one copies.\n',
    );
    process.exit(2);
  }
  const n = Number(value);
  if (value === undefined || !/^\d{1,4}$/.test(value) || n < 1 || n > MAX_ORPHANS_MOST) {
    process.stderr.write(
      `--max-orphans takes a whole number of parents, 1 to ${MAX_ORPHANS_MOST}, not ` +
        `"${value ?? ''}".\n`,
    );
    process.exit(2);
  }
  return n;
}

/**
 * What reads a repeatable flag that names a key and its value, and stops the
 * line, exit 2 with `refusal`, once it gives one key two values: the last one
 * was kept, and the first dropped without a word.
 */
function oneValueEach(): (key: string, value: string, refusal: string) => void {
  const given = new Map<string, string>();
  return (key, value, refusal) => {
    const first = given.get(key);
    if (first !== undefined && first !== value) {
      process.stderr.write(`${saidLine(refusal)}\n`);
      process.exit(2);
    }
    given.set(key, value);
  };
}

/**
 * The input of a run, as a Forge config holds it: the record a clone of one
 * record starts from — the first named, of a clone of several —, the query
 * a clone of whole tables is discovered from, or the query whose records a
 * clone takes as its roots (`queryScope: 'records'`, at most `maxRoots`).
 * Exported so it can be tested.
 */
export function cloneInputOf(
  args: Pick<CliArgs, 'record' | 'tables'> & Partial<Pick<CliArgs, 'depth' | 'roots'>>,
): Pick<ForgeConfig, 'inputMode' | 'recordId' | 'soqlQuery' | 'queryScope' | 'maxRoots'> {
  if (args.depth === 'all') return { inputMode: 'org' };
  if (args.roots?.query) {
    return {
      inputMode: 'soql',
      soqlQuery: args.roots.query.soql,
      queryScope: 'records',
      maxRoots: args.roots.cap,
    };
  }
  return args.tables
    ? { inputMode: 'soql', soqlQuery: tablesQueryOf(args.tables) }
    : { inputMode: 'record', recordId: args.record };
}

/** The largest file read as a run's choices: a template with every decision a graph holds stays well under it. */
const CHOICES_FILE_MAX_BYTES = 1_000_000;

/** What a choices file holds, read and checked. */
export type ChoicesFile =
  | {
      kind: 'config';
      config: Pick<ForgeConfigInput, (typeof CONFIG_FILE_KEYS)[number]>;
      anonymization?: z.infer<typeof forgeAnonymizationChoicesSchema>;
    }
  | { kind: 'template'; template: ForgeTemplateInput };

/**
 * Read a run's choices from `text`, the content of the file `flag` names:
 * a config subset for `--config`, a template the Template tab exported for
 * `--template`. Returns the reasons the file is refused, one per line, when
 * it is. Exported so it can be tested.
 */
export function readChoicesFile(
  flag: ChoicesFlag,
  text: string,
): { file: ChoicesFile } | { refusal: string[] } {
  if (text.length > CHOICES_FILE_MAX_BYTES) {
    return { refusal: [`${flag}: the file is larger than ${CHOICES_FILE_MAX_BYTES} bytes`] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { refusal: [`${flag}: the file is not JSON`] };
  }
  const issues = (found: ReadonlyArray<Pick<z.core.$ZodIssue, 'path' | 'message'>>): string[] =>
    found.map((issue) => {
      const at = issue.path.map(String).join('.');
      return `${flag}${at ? ` (${at})` : ''}: ${issue.message}`;
    });
  if (flag === '--template') {
    const checked = forgeTemplateSchema.safeParse(parsed);
    const unread = forgeTemplateKeyIssues(parsed);
    return checked.success && unread.length === 0
      ? { file: { kind: 'template', template: checked.data } }
      : { refusal: issues([...unread, ...(checked.error?.issues ?? [])]) };
  }
  const checked = configFileSchema.safeParse(parsed);
  if (checked.success) {
    const { [FORGE_ANONYMIZATION_CHOICES_KEY]: anonymization, ...config } = checked.data;
    return { file: { kind: 'config', config, ...(anonymization ? { anonymization } : {}) } };
  }
  return {
    refusal: [
      ...issues(checked.error.issues),
      `${flag} takes ${[...CONFIG_FILE_KEYS, FORGE_ANONYMIZATION_CHOICES_KEY].join(', ')}; ` +
        'the other choices have flags of their own.',
    ],
  };
}

/**
 * The flags that set how a sample of the whole org is drawn, beside
 * `--fit share` itself, which asks for one: each goes with it alone.
 */
const SAMPLE_FLAGS = [
  '--fit-within',
  '--fit-seed',
  '--fit-draw',
  '--fit-window',
  '--fit-where',
  '--fit-strata',
  '--fit-parents',
  '--fit-children',
  '--fit-whole',
  '--fit-floor',
  '--fit-plan',
] as const;

/**
 * What the line of a clone reads; a removal's and a verification's read their
 * own (`REMOVE_FLAGS`, `VERIFY_FLAGS`).
 */
const CLONE_FLAGS: CommandFlags = {
  switches: [
    '--list-objects',
    '--anonymize',
    ANONYMIZE_EVERYTHING_FLAG,
    '--keep-contact-points',
    '--dry-run',
    '--rehearse',
    '--accept-automation',
    '--accept-emails',
    ACCEPT_STAGING,
    ACCEPT_SECOND_COPY,
    '--mute-automation',
    '--upsert',
    '--expand-orphans',
    '--apply-assignment-rules',
    '--skip-preflight',
    '--json',
    '--fail-on-partial',
    '--write-uncertain',
    '--files',
    '--files-as-is',
    // Read by every clone: a production source is anonymized unless given.
    '--no-anonymize',
    // A clone of the whole org's own, refused with any other depth below.
    '--yes',
    ...CHECKPOINT_FIRST_FLAGS.switches,
    // A removal's, refused with its own words below.
    '--include-changed',
  ],
  values: [
    '--record',
    '--source',
    '--target',
    '--object',
    '--where',
    '--depth',
    '--custom-depth',
    '--max',
    '--max-nodes',
    '--max-total',
    PLANNED_ORGS_FLAG,
    '--max-records-per-object',
    '--max-orphans',
    '--summary',
    '--resume',
    ACCEPT_UNREAD_CLASSIFICATION,
    '--exclude',
    '--exclude-object',
    '--owner-map',
    '--owners',
    '--filter',
    '--map',
    '--config',
    '--template',
    '--remap-csv',
    '--max-file-size',
    '--audit',
    // A sample of the whole org's own, refused with any other depth below.
    '--fit',
    ...SAMPLE_FLAGS,
    // A clone from records' own, refused on any other line below.
    '--query',
    '--max-roots',
    '--roots-plan',
    '--max-read-total',
    ...CHECKPOINT_FIRST_FLAGS.values,
  ],
};

/**
 * Why a flag does not go with a clone of the whole org (`--depth all`), by
 * flag: what walks from a root, cuts a table, or holds every row.
 */
const NOT_WITH_THE_WHOLE_ORG: ReadonlyArray<readonly [string, string]> = [
  ['--record', 'it starts from no record'],
  ['--object', 'it starts from no table: --exclude-object leaves one out'],
  [
    '--where',
    'it starts from no table: --filter narrows an object, and --fit-where, with --fit share, ' +
      'draws the roots of a sample among the records that match',
  ],
  [
    '--template',
    'a template holds the choices of a walk from its record or query: give them with --config',
  ],
  ['--custom-depth', 'it walks no depth'],
  ['--max-nodes', 'it takes every object it can, and is refused past 1950 rather than cut'],
  [
    '--max',
    'it copies every row of what it takes: --filter narrows an object, and --fit share copies ' +
      'a sample of the org that fits the target, none of its records without those they name',
  ],
  ['--expand-orphans', 'every parent it reaches is in the org it copies'],
  ['--max-orphans', 'every parent it reaches is in the org it copies'],
  [
    '--rehearse',
    'a rehearsal holds every row it prepares: --dry-run counts what a real run would write ' +
      'and says what would refuse it, writing nothing',
  ],
  [
    '--upsert',
    'its writes go as Bulk API jobs that insert. To copy the org again without its records ' +
      'twice: --resume <journal> takes up a run that stopped, writing nothing it wrote; --remove ' +
      '<summary> deletes the records of a run that ended before the copy is made again; or ' +
      `${commandOf('empty')} --target <alias> --objects <A,B> --dry-run says what emptying the ` +
      "target's objects would delete, every record of them",
  ],
];

/**
 * Exit 2 on a flag that does not go with the depth the line gives: one of a
 * walk from a root with `--depth all`, said each in its words, and the one
 * only a clone of the whole org reads (`--yes`) with any other.
 * `--no-anonymize` goes with every depth: a production source is anonymized
 * at each unless it is given.
 */
function wholeOrgArgs(has: (flag: string) => boolean, wholeOrg: boolean): void {
  if (!wholeOrg) {
    if (!has('--yes')) return;
    process.stderr.write('--yes goes with --depth all: no other clone asks before it writes.\n');
    process.exit(2);
  }
  const refused = NOT_WITH_THE_WHOLE_ORG.filter(([flag]) => has(flag));
  if (has('--anonymize') && has('--no-anonymize')) {
    refused.push(['--anonymize', 'it is given --no-anonymize too: give one of them']);
  }
  if (refused.length === 0) return;
  for (const [flag, why] of refused) {
    process.stderr.write(
      `--depth all clones the whole org, and does not go with ${flag}: ${saidLine(why)}.\n`,
    );
  }
  process.exit(2);
}

/** The flags of a sample that each name one object or field, and are given once for each. */
const SAMPLE_FLAGS_REPEATED: readonly string[] = ['--fit-whole', '--fit-where', '--fit-strata'];

/** The flags of a sample given once at most: each sets one option. */
const SAMPLE_FLAGS_ONCE: readonly string[] = SAMPLE_FLAGS.filter(
  (flag) => !SAMPLE_FLAGS_REPEATED.includes(flag),
);

/** The fields of a window, as `--fit-window` names them. */
const WINDOW_FIELDS: Readonly<Record<string, ForgeSampleWindow['field']>> = {
  created: 'CreatedDate',
  modified: 'LastModifiedDate',
};

/** What `--fit-window` takes, as its refusals say it. */
const FIT_WINDOW_WORDS =
  '--fit-window takes created or modified, a colon, then <from>..<to>, each a date, as ' +
  '2025-06-30, or an instant in UTC, as 2025-06-30T12:00:00Z, either left out but not both; ' +
  `or <n>d, the last n days, 1 to ${FORGE_SAMPLE_MAX_LAST_DAYS}`;

/**
 * The window `--fit-window` gives, as a sample takes it: its field, and its
 * bounds as instants in UTC — a date alone at 00:00Z, and as the end the
 * next day's, which the window leaves out — or its last days, fixed when the
 * sample is drawn. A refusal in its words for anything else.
 */
function sampleWindowOf(raw: string): ForgeSampleWindow | { refusal: string } {
  const colon = raw.indexOf(':');
  const field = colon > 0 ? WINDOW_FIELDS[raw.slice(0, colon)] : undefined;
  const span = raw.slice(colon + 1);
  const refused = (why: string): { refusal: string } => ({
    refusal: `${FIT_WINDOW_WORDS}, not "${raw}"${why}.`,
  });
  if (field === undefined) return refused('');
  const days = /^(\d{1,6})d$/.exec(span);
  if (days) {
    const lastDays = Number(days[1]);
    if (lastDays < 1 || lastDays > FORGE_SAMPLE_MAX_LAST_DAYS) {
      return refused(`: ${lastDays} days is out of 1 to ${FORGE_SAMPLE_MAX_LAST_DAYS}`);
    }
    return { field, lastDays };
  }
  const dots = span.indexOf('..');
  if (dots < 0) return refused('');
  const fromRaw = span.slice(0, dots);
  const toRaw = span.slice(dots + 2);
  if (fromRaw === '' && toRaw === '') return refused(': give a start, an end or both');
  const from = fromRaw === '' ? undefined : forgeSampleWindowBound(fromRaw, false);
  const to = toRaw === '' ? undefined : forgeSampleWindowBound(toRaw, true);
  if (fromRaw !== '' && from === undefined) return refused(`: "${fromRaw}" is no such date`);
  if (toRaw !== '' && to === undefined) return refused(`: "${toRaw}" is no such date`);
  if (from !== undefined && to !== undefined && from >= to) {
    return refused(
      `: it starts at ${from} and ends before ${to}, so no root is made in it; ` +
        'the end is left out of the window, a date there taking the whole day',
    );
  }
  return {
    field,
    ...(from !== undefined ? { from } : {}),
    ...(to !== undefined ? { to } : {}),
  };
}

/**
 * The condition each `--fit-where Object=WHERE` draws that object's roots
 * among, cut at the first `=` as `--filter` is, and held to what a filter
 * takes: 512 characters, no comment marker, no semicolon at its end. A
 * refusal in its words for one that does not read, an object named twice
 * — two conditions of its roots are one, joined with AND or OR —, more
 * objects than a sample filters the roots of, or an object the sample
 * copies whole (`--fit-whole`), every record of which comes whatever the
 * condition, or one the run leaves out (`--exclude-object`).
 */
function sampleRootWhereOf(
  raws: readonly string[],
  run: { whole: readonly string[]; excludedObjects: readonly string[] },
): { where: Record<string, string> } | { refusal: string } {
  const where: Record<string, string> = {};
  const named = new Set<string>();
  for (const raw of raws) {
    const eq = raw.indexOf('=');
    const object = eq > 0 ? raw.slice(0, eq) : '';
    const condition = eq > 0 ? raw.slice(eq + 1) : '';
    if (!API_NAME_RE.test(object) || condition.trim() === '') {
      return {
        refusal:
          `Invalid --fit-where value "${valueShown('--fit-where', raw)}": it takes <Object>=<WHERE>, the condition the ` +
          "roots of Object are drawn among, as Account=BillingCountry = 'France'.",
      };
    }
    if (!soqlWhereFragmentSchema.safeParse(condition).success) {
      return {
        refusal:
          condition.length > 512
            ? `--fit-where condition for "${object}" exceeds 512 chars`
            : `--fit-where condition for "${object}" contains forbidden tokens (--, /*, */, trailing ;)`,
      };
    }
    if (named.has(object.toLowerCase())) {
      return {
        refusal:
          `--fit-where names ${object} twice: give one condition of its roots, the two joined ` +
          'with AND or OR.',
      };
    }
    named.add(object.toLowerCase());
    where[object] = condition;
  }
  const objects = Object.keys(where);
  if (objects.length > FORGE_SAMPLE_MAX_ROOT_WHERE) {
    return {
      refusal: `--fit-where filters the roots of ${FORGE_SAMPLE_MAX_ROOT_WHERE} objects at most, not ${objects.length}.`,
    };
  }
  const among = (names: readonly string[]): string[] => {
    const lower = new Set(names.map((name) => name.toLowerCase()));
    return objects.filter((object) => lower.has(object.toLowerCase()));
  };
  const copiedWhole = among(run.whole);
  if (copiedWhole.length > 0) {
    return {
      refusal:
        `--fit-where filters the roots of ${copiedWhole.join(', ')}, which --fit-whole copies ` +
        'whole: every record of it comes, whatever the condition. Leave it out of --fit-whole, ' +
        'or narrow the object itself with --filter, which leaves records out of the copy.',
    };
  }
  const leftOut = among(run.excludedObjects);
  if (leftOut.length > 0) {
    return {
      refusal:
        `--fit-where and --exclude-object both name ${leftOut.join(', ')}: the run would leave ` +
        'out an object whose roots it draws. Give each to one of them.',
    };
  }
  return { where };
}

/**
 * The fields `--fit-strata` stratifies the roots by, each `Field`, of every
 * object drawn that has it, or `Object.Field`, of that object. A refusal in
 * its words for one that does not read as a field, one given twice, two
 * fields of one object or of every object — the roots of an object are
 * stratified by one field at most —, or more than a sample takes.
 */
function sampleStrataOf(raws: readonly string[]): { strata: string[] } | { refusal: string } {
  const strata: string[] = [];
  for (const raw of raws) {
    if (!FORGE_SAMPLE_STRATUM_PATTERN.test(raw)) {
      return {
        refusal:
          `Invalid --fit-strata value "${raw}": it takes a field, as RecordTypeId, of every ` +
          'object drawn that has it, or an object and its field, as Account.RecordTypeId.',
      };
    }
    if (strata.some((stratum) => stratum.toLowerCase() === raw.toLowerCase())) {
      return { refusal: `--fit-strata ${raw} is given twice: give it once.` };
    }
    strata.push(raw);
  }
  if (strata.length > FORGE_SAMPLE_MAX_STRATA) {
    return {
      refusal: `--fit-strata stratifies the roots by ${FORGE_SAMPLE_MAX_STRATA} fields at most, not ${strata.length}.`,
    };
  }
  const checked = forgeSampleStrataSchema.safeParse(strata);
  if (!checked.success) {
    return {
      refusal:
        `--fit-strata ${checked.error.issues.map((issue) => issue.message).join('; ')}: give ` +
        'each object one field, its own (Object.Field) or the one every object takes (Field).',
    };
  }
  return { strata };
}

/** The most records a sample takes of each object whatever its share (`--fit-floor`), as a config takes it. */
const SAMPLE_FLOOR_MOST = 10_000;

/** The most children a record brings through a relation (`--fit-children`), as a config takes it. */
const SAMPLE_CHILDREN_MOST = 1_000_000;

/** The most MB a sample may be asked to take (`--fit-within`), as a config takes it. */
const SAMPLE_WITHIN_MOST_MB = 1_000_000;

/** The file of a plan's folder that says what it holds: what `--fit-plan` may name besides the folder. */
const SAMPLE_MANIFEST = 'sample.json';

/**
 * The sample of the whole org the line asks (`--fit share` and its `--fit-*`
 * flags), or nothing when it asks none; exits 2, nothing reached, on a line
 * that does not read: a `--fit-*` flag without `--fit share`, `--fit share`
 * without `--depth all` — a walk reads what it reaches —, with `--files`,
 * whose files no sample copies yet, or with `--list-objects`, which draws
 * nothing; `--fit-plan` with `--resume`, which writes the plan its journal
 * names; an object asked whole and left out at once; a flag given twice, or
 * a value out of its range; a window that does not read or holds no instant
 * (`--fit-window`); a filter of the roots that does not read, given twice
 * for an object, or of an object copied whole or left out (`--fit-where`);
 * a field the roots are stratified by twice, or two of one object
 * (`--fit-strata`). Each in its words. Exported so it can be tested.
 *
 * What only the source can say — a field it does not hold or cannot group
 * by, a condition it refuses, an object with no root — is refused as the
 * sample is drawn, before any id is read (`SAMPLE_DRAW_INVALID`, exit 2).
 *
 * `--max-total` is a bound of the sample as of any run, its default too: a
 * sample past it would be refused at its gate, so none is drawn past it.
 */
export function sampleArgsOf(
  args: readonly string[],
  run: {
    wholeOrg: boolean;
    maxTotal: number;
    maxTotalGiven: boolean;
    excludedObjects: readonly string[];
  },
): CliSample | undefined {
  const refuse = (line: string): never => {
    process.stderr.write(`${saidLines(line)}\n`);
    return process.exit(2);
  };
  const values = (flag: string): string[] =>
    args.flatMap((arg, i) => (arg === flag && i + 1 < args.length ? [args[i + 1]] : []));
  const asked = (flag: string): boolean => args.includes(flag);
  const fitted = SAMPLE_FLAGS.filter((flag) => asked(flag));
  if (!asked('--fit')) {
    if (fitted.length === 0) return undefined;
    return refuse(
      `${fitted.join(', ')} ${fitted.length === 1 ? 'goes' : 'go'} with --depth all --fit share: ` +
        `${fitted.length === 1 ? 'it sets' : 'they set'} how a sample of the whole org is drawn, ` +
        'and the line asks for none.',
    );
  }
  const share = values('--fit');
  if (share.length !== 1 || share[0] !== 'share') {
    return refuse(`--fit takes share, once, not "${share.join(' ')}".`);
  }
  if (!run.wholeOrg) {
    return refuse(
      '--fit share goes with --depth all: it copies a sample of the whole org that fits the ' +
        'target. A clone of a record or of tables reads what it reaches: --max caps each object.',
    );
  }
  // A sample is asked where the whole org does not fit the target: a copy of
  // every record with its files, named here as the other way, met there the
  // refusal of the data storage the sample was asked to stay under.
  if (asked('--files')) {
    return refuse(
      '--fit share copies no files: the sample goes without the files of its records, and ' +
        '--files does not go with it. Leave out --files.',
    );
  }
  if (asked('--list-objects')) {
    return refuse(
      '--list-objects lists the objects of the graph and draws no sample: leave out --fit share.',
    );
  }
  if (asked('--fit-plan') && asked('--resume')) {
    return refuse(
      '--fit-plan does not go with --resume: a run taken up writes the plan its journal names, ' +
        'the one it began with.',
    );
  }
  for (const flag of SAMPLE_FLAGS_ONCE) {
    if (values(flag).length > 1) refuse(`${flag} is given twice: give it once.`);
  }
  const one = (flag: string): string | undefined => values(flag)[0];
  const options: ForgeSampleOptions = { maxTotal: run.maxTotal };
  const within = one('--fit-within');
  if (within !== undefined) {
    const mb = Number(within);
    if (!/^\d+(?:\.\d+)?$/.test(within) || mb <= 0 || mb > SAMPLE_WITHIN_MOST_MB) {
      refuse(
        `--fit-within takes a number of MB above 0, up to ${SAMPLE_WITHIN_MOST_MB}, not "${within}".`,
      );
    }
    options.withinMB = mb;
  }
  const seed = one('--fit-seed');
  if (seed !== undefined) {
    if (!/^\d{1,15}$/.test(seed)) {
      refuse(`--fit-seed takes a whole number, 0 or more, not "${seed}".`);
    }
    options.seed = Number(seed);
  }
  const draw = one('--fit-draw');
  if (draw !== undefined) {
    if (draw !== 'uniform' && draw !== 'recent' && draw !== 'oldest') {
      refuse(
        `--fit-draw takes uniform, the roots spread over each object by the seed, recent, ` +
          `the newest by their creation date, or oldest, the oldest by it, not "${draw}".`,
      );
    }
    options.draw = draw as ForgeSampleDraw;
  }
  const windowRaw = one('--fit-window');
  if (windowRaw !== undefined) {
    const window = sampleWindowOf(windowRaw);
    if ('refusal' in window) refuse(window.refusal);
    else options.window = window;
  }
  const parents = one('--fit-parents');
  if (parents !== undefined) {
    if (parents !== 'all' && parents !== 'required') {
      refuse(
        `--fit-parents takes all, the records an optional lookup names copied without their ` +
          `children, or required, such a lookup left empty, not "${parents}".`,
      );
    }
    options.parents = parents as 'all' | 'required';
  }
  const children = one('--fit-children');
  if (children !== undefined) {
    const n = Number(children);
    if (children === 'all') options.children = 'all';
    else if (/^\d{1,7}$/.test(children) && n >= 1 && n <= SAMPLE_CHILDREN_MOST) {
      options.children = n;
    } else {
      refuse(
        `--fit-children takes a whole number of children from 1 to ${SAMPLE_CHILDREN_MOST}, or ` +
          `all, not "${children}".`,
      );
    }
  }
  const whole: string[] = [];
  for (const name of values('--fit-whole')) {
    if (!API_NAME_RE.test(name)) {
      refuse(`Invalid --fit-whole value "${name}" (must match SObject API name pattern)`);
    }
    if (!whole.includes(name)) whole.push(name);
  }
  const both = whole.filter((name) => run.excludedObjects.includes(name));
  if (both.length > 0) {
    refuse(
      `--fit-whole and --exclude-object both name ${both.join(', ')}: the sample would copy ` +
        'whole an object the run leaves out. Give each to one of them.',
    );
  }
  if (whole.length > 0) options.whole = whole;
  const rootWhere = sampleRootWhereOf(values('--fit-where'), {
    whole,
    excludedObjects: run.excludedObjects,
  });
  if ('refusal' in rootWhere) refuse(rootWhere.refusal);
  else if (Object.keys(rootWhere.where).length > 0) options.rootWhere = rootWhere.where;
  const strata = sampleStrataOf(values('--fit-strata'));
  if ('refusal' in strata) refuse(strata.refusal);
  else if (strata.strata.length > 0) options.strata = strata.strata;
  const floor = one('--fit-floor');
  if (floor !== undefined) {
    const n = Number(floor);
    if (!/^\d{1,5}$/.test(floor) || n > SAMPLE_FLOOR_MOST) {
      refuse(
        `--fit-floor takes a whole number of records from 0 to ${SAMPLE_FLOOR_MOST}, not "${floor}".`,
      );
    }
    options.floor = n;
  }
  const plan = one('--fit-plan');
  if (plan !== undefined) {
    // The folder its dry run printed, or the manifest in it.
    const given = resolvePath(plan);
    options.plan = basename(given) === SAMPLE_MANIFEST ? dirname(given) : given;
  }
  return { options, maxTotalGiven: run.maxTotalGiven };
}

/** The flags of a clone from records, besides `--record` given more than once. */
const ROOTS_FLAGS = ['--query', '--max-roots', '--roots-plan', '--max-read-total'] as const;

/**
 * What `--query` does not go with: what reads a record, whole tables, or the
 * whole org and the sample of it — `--fit` and every flag a sample is drawn
 * by (`SAMPLE_FLAGS`), those to come with it.
 */
const NOT_WITH_A_QUERY: readonly string[] = [
  '--record',
  '--object',
  '--where',
  '--fit',
  ...SAMPLE_FLAGS,
];

/**
 * The records a clone from records takes as its roots, as the line asks
 * them, or nothing for any other clone: the records a query chooses
 * (`--query`), or several named one by one (`--record` given more than
 * once); the most it takes (`--max-roots`); the plan of them a dry run keeps
 * and a run takes (`--roots-plan`); and the most records it reads in all
 * before it writes (`--max-read-total`).
 *
 * Exits 2, nothing reached, on a line that does not read, each in its words:
 * `--query` with a flag of another clone, or a query that cannot choose the
 * records it clones (`ROOTS_QUERY_REFUSED`); a LIMIT past the most the run
 * takes; records named of two objects, or more of them than it takes;
 * `--roots-plan` with `--resume`, which takes its roots from its journal, or
 * with a line that reads no record; a flag of a clone from records on any
 * other line. Exported so it can be tested.
 */
export function rootsArgsOf(args: readonly string[]): CliRoots | undefined {
  const has = (flag: string): boolean => args.includes(flag);
  const valuesOf = (flag: string): Array<string | undefined> =>
    args.flatMap((arg, i) => (arg === flag ? [args[i + 1]] : []));
  const refuse = (line: string): never => {
    process.stderr.write(`${saidLines(line)}\n`);
    return process.exit(2);
  };
  const queries = valuesOf('--query');
  const records = valuesOf('--record');
  if (queries.length === 0 && records.length < 2) {
    const given = ROOTS_FLAGS.filter((flag) => has(flag));
    if (given.length > 0) {
      refuse(
        `${given.join(', ')} ${given.length === 1 ? 'goes' : 'go'} with --query, or with ` +
          '--record given more than once: a clone of one record, of tables or of the whole ' +
          'org takes no roots of its own.',
      );
    }
    return undefined;
  }
  const whole = (flag: string, raw: string | undefined, most: number): number => {
    const n = Number(raw);
    if (raw === undefined || raw.startsWith('--') || !Number.isInteger(n) || n < 1 || n > most) {
      return refuse(`${flag} takes a whole number, 1 to ${most.toLocaleString('en-US')}.`);
    }
    return n;
  };
  const once = (flag: string): string | undefined => {
    const given = valuesOf(flag);
    if (given.length > 1) refuse(`${flag} is given ${given.length} times: give it once.`);
    return given[0];
  };
  const capRaw = once('--max-roots');
  const cap =
    capRaw === undefined && !has('--max-roots')
      ? FORGE_ROOTS_DEFAULT
      : whole('--max-roots', capRaw, FORGE_ROOTS_MAX);
  const totalRaw = once('--max-read-total');
  const readTotal =
    totalRaw === undefined && !has('--max-read-total')
      ? undefined
      : whole('--max-read-total', totalRaw, Number.MAX_SAFE_INTEGER);
  const planRaw = once('--roots-plan');
  if (has('--roots-plan')) {
    if (planRaw === undefined || planRaw.startsWith('--')) {
      refuse('--roots-plan takes the file a dry run keeps the records it chooses in.');
    }
    const without: Array<[string, string]> = [
      ['--resume', 'a run taken up writes the roots its journal names'],
      ['--list-objects', 'it reads no record'],
      ['--rehearse', 'a rehearsal keeps nothing of what it reads'],
    ];
    const refused = without.filter(([flag]) => has(flag));
    if (refused.length > 0) {
      refuse(
        `--roots-plan does not go with ${refused.map(([flag, why]) => `${flag}: ${why}`).join('; ')}.`,
      );
    }
  }
  const plan = planRaw !== undefined ? resolvePath(planRaw) : undefined;
  const bounds = {
    cap,
    ...(plan !== undefined ? { plan } : {}),
    ...(readTotal ? { readTotal } : {}),
  };

  if (queries.length > 0) {
    const others = [
      ...NOT_WITH_A_QUERY.filter((flag) => has(flag)),
      ...(valuesOf('--depth').includes('all') ? ['--depth all'] : []),
    ];
    if (others.length > 0) {
      refuse(
        `--query clones the records a query chooses, each with what the clone of that record ` +
          `copies: it does not go with ${others.join(', ')} (--record names records one by one, ` +
          '--object reads whole tables, --depth all copies the whole org or a sample of it).',
      );
    }
    const soql = once('--query');
    if (soql === undefined || soql.trim() === '' || soql.startsWith('--')) {
      return refuse('--query takes a SOQL query, as SELECT Id FROM Account WHERE …');
    }
    const issue = soqlRootQueryIssue(soql);
    const read = soqlRootQuery(soql);
    if (issue !== undefined || !read) {
      return refuse(
        refusedLine({
          code: 'ROOTS_QUERY_REFUSED',
          message: `${soqlRootIssueWords(issue ?? { kind: 'noObject' })}. Nothing was read or written.`,
        }),
      );
    }
    if (read.limit !== null && read.limit > cap) {
      refuse(
        `--query: its LIMIT ${read.limit} is past the ${cap} records a run clones: give ` +
          `--max-roots ${read.limit} (up to ${FORGE_ROOTS_MAX.toLocaleString('en-US')}), or a ` +
          'lower LIMIT.',
      );
    }
    return {
      query: {
        soql: soql.trim(),
        objectApiName: read.objectApiName,
        roots: {
          ...(read.where !== null ? { where: read.where } : {}),
          ...(read.orderBy !== null ? { orderBy: read.orderBy } : {}),
          ...(read.limit !== null ? { limit: read.limit } : {}),
        },
      },
      ...bounds,
    };
  }

  // Several records named one by one: one object's, each once, no more than
  // the run takes. The line says it all, and is refused before any org is
  // reached.
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const id of records) {
    if (id === undefined || !SF_ID_RE.test(id)) {
      refuse(`--record takes the 15- or 18-character id of a record: "${id ?? ''}" is none.`);
    }
    const key = (id ?? '').slice(0, 15);
    if (seen.has(key)) continue;
    seen.add(key);
    ids.push(id ?? '');
  }
  const prefixes = [...new Set(ids.map((id) => id.slice(0, 3)))];
  if (prefixes.length > 1) {
    refuse(
      `--record names records of ${prefixes.length} objects (${prefixes.map((p) => `${p}…`).join(', ')}): ` +
        'a clone from records takes the records of one object; clone each object’s apart, or ' +
        'choose them with --query.',
    );
  }
  if (ids.length > cap) {
    refuse(
      `--record names ${ids.length} records, past the ${cap} a run clones: give --max-roots ` +
        `${Math.min(ids.length, FORGE_ROOTS_MAX)} (up to ${FORGE_ROOTS_MAX.toLocaleString('en-US')}), ` +
        'or name fewer.',
    );
  }
  return { ids, ...bounds };
}

/** The command line read and checked; exits on `--help` or a bad flag. Exported so it can be tested. */
export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): CliArgs {
  const args = argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    process.stdout.write(askedHelp(args, HELP, 'clone'));
    process.exit(0);
  }
  // `--dry-run=true`, the way a pipeline writes `--dry-run=$DRY_RUN`, or a
  // misspelt `--dryrun`, was dropped without a word, and the clone wrote.
  refuseUnreadArguments(args, CLONE_FLAGS);
  const get = (flag: string, fallback?: string): string | undefined => {
    const i = args.indexOf(flag);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
  };
  const has = (flag: string): boolean => args.includes(flag);

  // The choices a file brings, read before anything else is checked: a
  // template may name the record to clone.
  if (has('--config') && has('--template')) {
    process.stderr.write('--config and --template: give one of them.\n');
    process.exit(2);
  }
  const choicesFlag: ChoicesFlag | undefined = has('--template')
    ? '--template'
    : has('--config')
      ? '--config'
      : undefined;
  const choicesPath = choicesFlag ? get(choicesFlag) : undefined;
  let choices: ChoicesFile | undefined;
  if (choicesFlag) {
    if (!choicesPath || choicesPath.startsWith('--')) {
      process.stderr.write(`${choicesFlag} takes the path of a JSON file.\n`);
      process.exit(2);
    }
    let text: string;
    try {
      text = readFileSync(choicesPath, 'utf8');
    } catch (err: unknown) {
      process.stderr.write(
        `${choicesFlag}: cannot read ${choicesPath}: ${saidLine(extractErrorMessage(err))}\n`,
      );
      process.exit(2);
    }
    const read = readChoicesFile(choicesFlag, text);
    if ('refusal' in read) {
      for (const line of read.refusal) process.stderr.write(`${saidLines(line)}\n`);
      process.exit(2);
    }
    choices = read.file;
  }
  const template = choices?.kind === 'template' ? choices.template : undefined;
  // The records a query chooses, or several named one by one: what goes with
  // neither is refused before anything else is read.
  const roots = rootsArgsOf(args);
  // The whole org instead of a record or tables: what goes with a walk from
  // a root is refused before anything else is read, each flag in its words.
  const wholeOrg = get('--depth') === 'all';
  wholeOrgArgs(has, wholeOrg);
  /** What the file decides, leaves out, filters and maps: the template's config, or the config. */
  const fileChoices: Partial<ForgeConfigInput> =
    choices?.kind === 'template' ? { ...choices.template.config } : (choices?.config ?? {});
  // A template of a query holds the query's WHERE clause as its root's filter:
  // the command clones a record, and held to that clause, the record's own
  // object could read nothing. The panel leaves it to the query too.
  const queryRoot =
    template?.config.soqlQuery !== undefined ? queryRootOf(template.config.soqlQuery) : undefined;
  /** The condition of a template's query, the filter of its root: what `--where` gives it. */
  const queryWhere =
    queryRoot !== undefined ? fileChoices.objectSoqlFilters?.[queryRoot] : undefined;
  if (queryRoot !== undefined && fileChoices.objectSoqlFilters?.[queryRoot] !== undefined) {
    const filters = { ...fileChoices.objectSoqlFilters };
    delete filters[queryRoot];
    fileChoices.objectSoqlFilters = filters;
  }

  // Whole tables instead of a record: the objects named, each through its
  // filter, read and written as the panel runs a query.
  const tables = tableArgs(args);
  if (tables) {
    const refused = ['--record', '--expand-orphans', '--max-orphans', '--rehearse'].filter((flag) =>
      has(flag),
    );
    if (refused.length > 0) {
      // A rehearsal is asked to know what the target would refuse: the dry
      // run of the tables says what a real run would be refused for.
      const instead = refused.includes('--rehearse')
        ? ' --dry-run reads the tables and counts what a real run would write, and says what ' +
          'would refuse it, writing nothing.'
        : '';
      process.stderr.write(
        `--object clones whole tables, as the panel runs a query: it does not go with ` +
          `${refused.join(', ')}, which ${refused.length === 1 ? 'goes' : 'go'} with a clone ` +
          `of one record (--record).${instead}\n`,
      );
      process.exit(2);
    }
    // A template's choices go with the tables, its record or query aside: the
    // tables are the line's. Its orphan parents are refused as the flag is.
    if (template?.config.expandOrphanParents === true) {
      process.stderr.write(
        '--template: the template brings orphan parents (expandOrphanParents), which go with ' +
          'a clone of one record (--record), not with --object.\n',
      );
      process.exit(2);
    }
  }
  const templateRecord =
    template?.config.inputMode === 'record' ? template.config.recordId : undefined;
  if (template && !tables && !roots?.query && !has('--record') && !templateRecord) {
    process.stderr.write(
      `${saidLine(templateWithoutInputWords(template.config.inputMode, queryRoot, queryWhere))}\n`,
    );
    process.exit(2);
  }
  const record =
    tables || wholeOrg || roots?.query ? undefined : (get('--record') ?? templateRecord);
  const source = get('--source');
  const target = get('--target');
  const missing = [
    ...(!record && !tables && !wholeOrg && !roots ? ['what to clone'] : []),
    ...(!source ? ['--source'] : []),
    ...(!target ? ['--target'] : []),
  ];
  if (missing.length > 0 || !source || !target) {
    // With --json the reason alone, which the answer of the exit reads from the last line.
    const said = missingFlagsWords(missing);
    process.stderr.write(
      has('--json')
        ? `${saidLine(said)}\n`
        : `${said.replace(/ Run with --help for usage\.$/, '')}\n\n${shortHelp(HELP, 'clone')}`,
    );
    process.exit(2);
  }
  // The flag says what a removal takes; on a clone it would do nothing, and is
  // refused rather than ignored.
  if (has('--include-changed')) {
    process.stderr.write('--include-changed goes with --remove.\n');
    process.exit(2);
  }
  // A rehearsal creates rows and keeps none: a dry run writes none to judge,
  // an upsert writes over records a rehearsal cannot judge, and there is no
  // file copied nor id kept to export.
  const withRehearse = ['--dry-run', '--upsert', '--files', '--remap-csv', '--list-objects'].filter(
    (flag) => has(flag),
  );
  if (has('--rehearse') && withRehearse.length > 0) {
    process.stderr.write(`--rehearse does not go with ${withRehearse.join(', ')}.\n`);
    process.exit(2);
  }
  const summary = summaryArg(args);
  // A checkpoint of what the run writes, taken before its first write: of a
  // run that writes, and keeps, what it writes.
  const checkpointFirst = checkpointFirstArgs(args, [
    {
      flag: '--rehearse',
      why: 'a rehearsal keeps nothing it creates in the target, and there is nothing to undo.',
    },
    { flag: '--list-objects', why: 'it lists the objects of the graph, and writes nothing.' },
    {
      flag: '--resume',
      why:
        'a run taken up is the run its first part began, and a checkpoint taken now would hold ' +
        'what that part wrote: rewind to the one it took, if it took one.',
    },
  ]);

  // Given empty, as an unset variable of a pipeline gives it, a cap read as
  // no cap at all.
  for (const [flag, counted] of [
    ['--custom-depth', 'levels'],
    ['--max', 'records'],
    ['--max-nodes', 'objects'],
  ] as const) {
    if (get(flag)?.trim() !== '') continue;
    process.stderr.write(`${flag} takes a whole number of ${counted}, 1 or more.\n`);
    process.exit(2);
  }
  // A template's depth and caps, each unless its flag is given.
  const depthRaw = get('--depth') ?? template?.config.depth ?? 'custom';
  const customDepthRaw =
    get('--custom-depth') ??
    (template?.config.customDepth !== undefined ? String(template.config.customDepth) : '5');
  const maxRaw =
    get('--max') ??
    (template?.config.maxRecordsPerObject !== undefined
      ? String(template.config.maxRecordsPerObject)
      : undefined);
  const maxNodesRaw =
    get('--max-nodes') ??
    (template?.config.maxNodes !== undefined ? String(template.config.maxNodes) : undefined);
  const maxTotalRaw = get('--max-total');
  const readCeilingRaw = get('--max-records-per-object');
  // Repeatable flags: scan all positions for matches.
  const collectRepeated = (flag: string): string[] => {
    const out: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === flag && i + 1 < args.length) out.push(args[i + 1]);
    }
    return out;
  };
  // The file's exclusions, filters and mappings first; the flags' are added
  // to them, or put in place of theirs for the same object, user or field.
  const fieldExclusions: Record<string, string[]> = Object.fromEntries(
    Object.entries(fileChoices.fieldExclusions ?? {}).map(([obj, fields]) => [obj, [...fields]]),
  );
  for (const raw of collectRepeated('--exclude')) {
    const dotIdx = raw.indexOf('.');
    if (dotIdx <= 0 || dotIdx === raw.length - 1) {
      process.stderr.write(`Invalid --exclude value "${raw}" (expected Object.field)\n`);
      process.exit(2);
    }
    const obj = raw.slice(0, dotIdx);
    const field = raw.slice(dotIdx + 1);
    if (!API_NAME_RE.test(obj) || !API_NAME_RE.test(field)) {
      process.stderr.write(
        `Invalid --exclude name in "${raw}" (must match SObject API name pattern)\n`,
      );
      process.exit(2);
    }
    const fields = (fieldExclusions[obj] ??= []);
    if (!fields.includes(field)) fields.push(field);
  }
  const excludedObjects: string[] = [...(fileChoices.excludedObjects ?? [])];
  for (const obj of collectRepeated('--exclude-object')) {
    if (!API_NAME_RE.test(obj)) {
      process.stderr.write(
        `Invalid --exclude-object value "${obj}" (must match SObject API name pattern)\n`,
      );
      process.exit(2);
    }
    if (!excludedObjects.includes(obj)) excludedObjects.push(obj);
  }
  const ownerMappings: Record<string, string> = { ...fileChoices.ownerMappings };
  const oneOwner = oneValueEach();
  for (const raw of collectRepeated('--owner-map')) {
    const eqIdx = raw.indexOf('=');
    if (eqIdx <= 0 || eqIdx === raw.length - 1) {
      process.stderr.write(`Invalid --owner-map value "${raw}" (expected sourceId=targetId)\n`);
      process.exit(2);
    }
    const src = raw.slice(0, eqIdx);
    const tgt = raw.slice(eqIdx + 1);
    if (!SF_ID_RE.test(src) || !SF_ID_RE.test(tgt)) {
      process.stderr.write(
        `Invalid --owner-map IDs in "${raw}" (must be 15 or 18 char Salesforce IDs)\n`,
      );
      process.exit(2);
    }
    oneOwner(
      src.slice(0, 15),
      tgt.slice(0, 15),
      `--owner-map gives the records of ${src} to two users: give one of them.`,
    );
    ownerMappings[src] = tgt;
  }
  // Whose the records go in as past the owners mapped: the flag's, else the
  // file's, else each kind of clone's own default, the line saying nothing.
  const ownersRaw = get('--owners') ?? fileChoices.owners;
  if (ownersRaw !== undefined && ownersRaw !== 'same' && ownersRaw !== 'me') {
    process.stderr.write(
      `--owners takes same, each record keeping its owner where the target holds the same ` +
        `active user or queue, or me, the user the clone writes as: not "${ownersRaw}".\n`,
    );
    process.exit(2);
  }
  const owners: ForgeOwnersChoice | undefined = ownersRaw;
  const objectSoqlFilters: Record<string, string> = { ...fileChoices.objectSoqlFilters };
  const oneFilter = oneValueEach();
  for (const raw of collectRepeated('--filter')) {
    const eqIdx = raw.indexOf('=');
    if (eqIdx <= 0 || eqIdx === raw.length - 1) {
      process.stderr.write(
        `Invalid --filter value "${valueShown('--filter', raw)}" (expected Object=where-clause)\n`,
      );
      process.exit(2);
    }
    const obj = raw.slice(0, eqIdx);
    const where = raw.slice(eqIdx + 1);
    if (where.length > 512) {
      process.stderr.write(`--filter where-clause for "${obj}" exceeds 512 chars\n`);
      process.exit(2);
    }
    if (/--|\/\*|\*\/|;\s*$/.test(where)) {
      process.stderr.write(
        `--filter where-clause for "${obj}" contains forbidden tokens (--, /*, */, trailing ;)\n`,
      );
      process.exit(2);
    }
    oneFilter(
      obj.toLowerCase(),
      where,
      `--filter names ${obj} twice: join the two conditions with AND, in one --filter.`,
    );
    objectSoqlFilters[obj] = where;
  }
  // The condition given with an --object is that table's filter, over the
  // file's; given with --filter too, the run could not say which one it read.
  const filtered = new Set(
    collectRepeated('--filter').map((raw) => raw.slice(0, raw.indexOf('=')).toLowerCase()),
  );
  for (const table of tables ?? []) {
    if (table.where === undefined) continue;
    if (filtered.has(table.objectApiName.toLowerCase())) {
      process.stderr.write(
        `--where and --filter both filter ${table.objectApiName}: give one of them.\n`,
      );
      process.exit(2);
    }
    if (table.where.length > 512) {
      process.stderr.write(`--where for "${table.objectApiName}" exceeds 512 chars\n`);
      process.exit(2);
    }
    if (/--|\/\*|\*\/|;\s*$/.test(table.where)) {
      process.stderr.write(
        `--where for "${table.objectApiName}" contains forbidden tokens (--, /*, */, trailing ;)\n`,
      );
      process.exit(2);
    }
    objectSoqlFilters[table.objectApiName] = table.where;
  }
  const fieldMappings: Record<string, Record<string, string>> = Object.fromEntries(
    Object.entries(fileChoices.fieldMappings ?? {}).map(([obj, renames]) => [obj, { ...renames }]),
  );
  const oneRename = oneValueEach();
  for (const raw of collectRepeated('--map')) {
    const dotIdx = raw.indexOf('.');
    const eqIdx = raw.indexOf('=');
    if (dotIdx <= 0 || eqIdx <= dotIdx + 1 || eqIdx === raw.length - 1) {
      process.stderr.write(
        `Invalid --map value "${raw}" (expected Object.sourceField=targetField)\n`,
      );
      process.exit(2);
    }
    const obj = raw.slice(0, dotIdx);
    const src = raw.slice(dotIdx + 1, eqIdx);
    const tgt = raw.slice(eqIdx + 1);
    if (!API_NAME_RE.test(src) || !API_NAME_RE.test(tgt)) {
      process.stderr.write(
        `Invalid --map field name in "${raw}" (must match SObject API name pattern)\n`,
      );
      process.exit(2);
    }
    oneRename(
      `${obj}.${src}`.toLowerCase(),
      tgt.toLowerCase(),
      `--map renames ${obj}.${src} twice: give the one field it is written to.`,
    );
    (fieldMappings[obj] ??= {})[src] = tgt;
  }
  const customDepth = customDepthRaw ? Number(customDepthRaw) : 5;
  const maxRecordsPerObject = maxRaw ? Number(maxRaw) : undefined;
  // Discovery stops at fifty objects by default, which a CRM graph exceeds
  // long before it has reached everything the clone could hold: an
  // Opportunity's fifty-odd children fill it before its quotes' lines are
  // reached. The catalog the lines price from comes whatever the cap.
  const maxNodes = maxNodesRaw ? Number(maxNodesRaw) : undefined;
  if (maxNodes !== undefined && (!Number.isInteger(maxNodes) || maxNodes < 1)) {
    process.stderr.write('--max-nodes takes a whole number of objects, 1 or more.\n');
    process.exit(2);
  }
  const maxOrphans = maxOrphansArg(get('--max-orphans'), {
    given: has('--max-orphans'),
    expands: has('--expand-orphans') || template?.config.expandOrphanParents === true,
  });
  // A run of one record whose scope widened wrote 34 216 records into a
  // sandbox where its dry run had said 37: no run writes past this many.
  const maxTotal = maxTotalRaw === undefined ? DEFAULT_MAX_TOTAL : Number(maxTotalRaw);
  if (!Number.isInteger(maxTotal) || maxTotal < 1) {
    process.stderr.write('--max-total takes a whole number of records, 1 or more.\n');
    process.exit(2);
  }
  const plannedRaw = get(PLANNED_ORGS_FLAG);
  const plannedOrgs = plannedRaw === undefined ? undefined : plannedOrgsOf(plannedRaw);
  if (has(PLANNED_ORGS_FLAG) && plannedOrgs === undefined) {
    process.stderr.write(
      `${PLANNED_ORGS_FLAG} takes two Organization Ids, the source's and the target's, with a ` +
        'comma between.\n',
    );
    process.exit(2);
  }
  const readCeiling =
    readCeilingRaw === undefined ? FORGE_READ_CEILING_PER_OBJECT : Number(readCeilingRaw);
  if (
    !Number.isInteger(readCeiling) ||
    readCeiling < 1 ||
    readCeiling > FORGE_MAX_RECORDS_PER_OBJECT_BOUND
  ) {
    process.stderr.write(
      `--max-records-per-object takes a whole number of records, 1 to ` +
        `${FORGE_MAX_RECORDS_PER_OBJECT_BOUND}.\n`,
    );
    process.exit(2);
  }
  const pageSizeRaw = env['SANDFORGE_FORGE_PAGE_SIZE'];
  const pageSize =
    pageSizeRaw === undefined || pageSizeRaw === '' ? undefined : Number(pageSizeRaw);
  if (pageSize !== undefined && (!Number.isInteger(pageSize) || pageSize < 1)) {
    process.stderr.write('SANDFORGE_FORGE_PAGE_SIZE takes a whole number of rows, 1 or more.\n');
    process.exit(2);
  }
  // A template that anonymizes or keeps contact points does so unless told
  // otherwise: --no-anonymize turns its anonymization off, the run copying
  // the personal data as the source holds it; no flag turns its contact
  // points off, and the flag adds to it.
  if (has(ANONYMIZE_EVERYTHING_FLAG) && has('--no-anonymize')) {
    process.stderr.write(
      `${ANONYMIZE_EVERYTHING_FLAG} anonymizes all SandForge recognizes as personal, --no-anonymize none of it: ` +
        'give one of them.\n',
    );
    process.exit(2);
  }
  // Both given to a clone of the whole org are refused in its own words, by
  // wholeOrgArgs, before this.
  if (has('--anonymize') && has('--no-anonymize')) {
    process.stderr.write(
      '--anonymize anonymizes the personal data, and --no-anonymize copies it as the source ' +
        'holds it: give one of them.\n',
    );
    process.exit(2);
  }
  // The flag, the variable, or a template saved from a run in the mode, its
  // switch on: the panel copies the line of such a run with the template
  // alone, and read without its mode, it anonymized every field the mode adds
  // as read. --no-anonymize still copies the personal data as the source
  // holds it, over the variable and over a template that anonymizes.
  const templateEverything =
    template?.config.anonymizePII === true && template.config.anonymizationMode === 'everything';
  // Read whatever else the line says: a value the variable does not take is
  // refused of every clone, not of those alone that would have gone by it.
  const asked = lineRunMode(has(ANONYMIZE_EVERYTHING_FLAG) || templateEverything, env);
  const anonymizationMode: RunAnonymizationMode = has('--no-anonymize') ? 'standard' : asked;
  const anonymization = choices?.kind === 'config' ? choices.anonymization : undefined;
  const anonymize =
    !has('--no-anonymize') &&
    (has('--anonymize') ||
      anonymizationMode === 'everything' ||
      anonymization !== undefined ||
      template?.config.anonymizePII === true);
  // The list of a template saved in `standard`, or of one that does not say
  // what its run in everything left, would have the other personal fields of
  // its objects copied as read: set aside, as an environment does. So is one
  // that names none.
  const setAside =
    template && anonymize ? forgeTemplateObjectsSetAside(template, anonymizationMode) : [];
  const fieldsSetAside: FieldsSetAside | undefined =
    template && setAside.length > 0
      ? {
          template: template.name,
          fields: template.anonymization?.fields ?? [],
          ...(forgeTemplateNamesNone(template.anonymization?.fields)
            ? { namesNone: true as const }
            : {}),
          askedBy: templateEverything
            ? []
            : [
                ...(has(ANONYMIZE_EVERYTHING_FLAG)
                  ? [ownOptionWords(ANONYMIZE_EVERYTHING_FLAG)]
                  : []),
                ...(lineRunMode(false, env) === 'everything'
                  ? [`${ANONYMIZATION_ENV}=everything`]
                  : []),
              ],
        }
      : undefined;
  const fieldsAsRead =
    anonymization?.fieldsAsRead ??
    (fieldsSetAside ? undefined : forgeTemplateFieldsAsRead(template?.anonymization?.fields));
  // A file that says how to anonymize asks for it: read and not used, its
  // methods would read as those of the run.
  if (anonymization && has('--no-anonymize')) {
    process.stderr.write(
      `--no-anonymize and the ${FORGE_ANONYMIZATION_CHOICES_KEY} of --config do not go together: ` +
        'take one of them out.\n',
    );
    process.exit(2);
  }
  const keepContactPoints =
    has('--keep-contact-points') || template?.config.keepContactPoints === true;
  const files = fileCopyArgs(args, anonymize);
  const decisions = runDecisionsOf(fileChoices);
  // A sample of the whole org rather than every record, read once the bound
  // on the records and the objects left out are.
  const sample = sampleArgsOf(args, {
    wholeOrg,
    maxTotal,
    maxTotalGiven: maxTotalRaw !== undefined,
    excludedObjects,
  });

  // The schema the wizard's ForgeConfig goes through, run on the same fields.
  // Without it `--depth deep` was cast into the union, and a malformed record
  // ID or object name was only refused after both orgs had been authenticated.
  // A walk from a record or from tables takes a walk's depths; `all`, the
  // clone of a whole org, goes with the `org` input and nothing of a walk.
  const schema = wholeOrg
    ? forgeConfigSchemaStrict
    : forgeConfigSchemaStrict.safeExtend({ depth: forgeDepthSchema });
  const checked = schema.safeParse({
    ...cloneInputOf({ record, tables, depth: wholeOrg ? 'all' : undefined, roots }),
    depth: depthRaw,
    customDepth: depthRaw === 'custom' ? customDepth : undefined,
    sourceOrgId: source,
    targetOrgId: target,
    anonymizePII: anonymize,
    ...(anonymizationMode === 'everything' ? { anonymizationMode } : {}),
    keepContactPoints,
    skipEmpty: true,
    batchSize: 'auto',
    maxRecordsPerObject,
    fieldExclusions,
    excludedObjects,
    ownerMappings,
    ...(owners !== undefined ? { owners } : {}),
    objectSoqlFilters,
    fieldMappings,
    ...decisions,
    ...(sample ? { sample: sample.options } : {}),
  });
  if (!checked.success) {
    for (const issue of checked.error.issues) {
      const [field, ...rest] = issue.path.map(String);
      const flag =
        FLAG_OF_FIELD[field ?? ''] ??
        (choicesFlag && field ? `${choicesFlag} ${field}` : (field ?? 'arguments'));
      const at = rest.length > 0 ? ` (${rest.join('.')})` : '';
      process.stderr.write(`Invalid ${flag}${at}: ${saidLine(issue.message)}\n`);
    }
    process.exit(2);
  }

  return {
    record,
    ...(roots ? { roots } : {}),
    tables,
    source,
    target,
    depth: checked.data.depth,
    customDepth,
    maxNodes,
    maxRecordsPerObject,
    anonymize,
    anonymizationMode,
    anonymizeGiven:
      has('--anonymize') ||
      has('--no-anonymize') ||
      anonymization !== undefined ||
      anonymizationMode === 'everything',
    yes: has('--yes'),
    keepContactPoints: checked.data.keepContactPoints === true,
    dryRun: has('--dry-run'),
    listObjects: has('--list-objects'),
    upsert: has('--upsert'),
    expandOrphans: has('--expand-orphans') || template?.config.expandOrphanParents === true,
    ...(maxOrphans !== undefined ? { maxOrphans } : {}),
    applyAssignmentRules:
      has('--apply-assignment-rules') || template?.config.applyAssignmentRules === true,
    skipPreflight: has('--skip-preflight'),
    json: has('--json'),
    failOnPartial: has('--fail-on-partial'),
    summary,
    fieldExclusions,
    excludedObjects,
    ownerMappings,
    ...(owners !== undefined ? { owners } : {}),
    objectSoqlFilters,
    fieldMappings,
    remapCsv: remapCsvArg(args),
    files,
    acceptAutomation: has('--accept-automation'),
    acceptEmails: has('--accept-emails'),
    ...stagingArgsOf(args),
    ...secondCopyArgsOf(args),
    ...acceptUnreadClassificationOf(args),
    muteAutomation: has('--mute-automation'),
    ...(checkpointFirst !== undefined ? { checkpointFirst } : {}),
    maxTotal,
    ...(plannedOrgs ? { plannedOrgs } : {}),
    readCeiling,
    ...(pageSize !== undefined ? { pageSize } : {}),
    rehearse: has('--rehearse'),
    decisions,
    anonymizationRules: { ...template?.anonymization?.rules, ...anonymization?.rules },
    anonymizeFields: fieldsSetAside ? undefined : template?.anonymization?.fields,
    ...(template && anonymize && !fieldsSetAside ? { anonymizeFieldsOf: template.name } : {}),
    ...(fieldsAsRead ? { fieldsAsRead } : {}),
    ...(fieldsSetAside ? { fieldsSetAside } : {}),
    choicesFrom: choicesFlag && choicesPath ? { flag: choicesFlag, path: choicesPath } : undefined,
    audit: auditArg(args),
    resume: resumeArg(args),
    writeUncertain: writeUncertainArg(args),
    ...(sample ? { sample } : {}),
  };
}

/** Whether `--write-uncertain` was given; exits 2 on one given without `--resume`. */
function writeUncertainArg(args: readonly string[]): boolean {
  if (!args.includes('--write-uncertain')) return false;
  if (!args.includes('--resume')) {
    process.stderr.write(
      '--write-uncertain goes with --resume: it writes the rows of a call under way when the ' +
        'run stopped that the target may already hold.\n',
    );
    process.exit(2);
  }
  return true;
}

/**
 * What `--resume` names, read and checked; exits 2 on a flag given nothing,
 * and with a flag of a run that writes nothing to take up.
 */
function resumeArg(args: readonly string[]): string | undefined {
  const at = args.indexOf('--resume');
  if (at < 0) return undefined;
  const value = args[at + 1];
  if (value === undefined || value.startsWith('--')) {
    process.stderr.write(
      '--resume takes the journal of the run to take up, its run id or its summary.\n',
    );
    process.exit(2);
  }
  const without = ['--dry-run', '--rehearse', '--list-objects'].filter((flag) =>
    args.includes(flag),
  );
  if (without.length > 0) {
    process.stderr.write(
      `--resume takes a run up and writes: it does not go with ${without.join(', ')}.\n`,
    );
    process.exit(2);
  }
  return value;
}

/**
 * Where `--audit` keeps the audit trail, read and checked; exits 2 on a flag
 * given no file, and on a file there that is not a store the command can add
 * to — refused before any org is contacted, where it would otherwise lose the
 * run's entry once the run had written.
 */
function auditArg(args: readonly string[]): string | undefined {
  const at = args.indexOf('--audit');
  if (at < 0) return undefined;
  const path = args[at + 1];
  if (path === undefined || path.startsWith('--')) {
    process.stderr.write('--audit takes the file the audit trail is kept in.\n');
    process.exit(2);
  }
  try {
    fileConfigStore(path);
  } catch (err: unknown) {
    process.stderr.write(
      `--audit ${path} is not an audit trail the command can add to ` +
        `(${saidLine(err instanceof StoreUnread ? err.reason : extractErrorMessage(err))}): ` +
        (err instanceof StoreUnread && err.notOpened
          ? 'give yourself read and write access to it, or give another file.\n'
          : 'give another file, or move it.\n'),
    );
    process.exit(2);
  }
  return path;
}

/**
 * Where `--summary` writes the run's summary, read and checked; exits 2 on a
 * flag given no file, one that goes with a run that creates nothing to take
 * back, and a file already there: it may be the summary of an earlier run,
 * the only way --remove takes that one back.
 */
function summaryArg(args: readonly string[]): string | undefined {
  const at = args.indexOf('--summary');
  if (at < 0) return undefined;
  const path = args[at + 1];
  if (path === undefined || path.startsWith('--')) {
    process.stderr.write('--summary takes the file to write the summary to.\n');
    process.exit(2);
  }
  const without = ['--list-objects', '--rehearse'].filter((flag) => args.includes(flag));
  if (without.length > 0) {
    process.stderr.write(`--summary does not go with ${without.join(', ')}.\n`);
    process.exit(2);
  }
  if (existsSync(path)) {
    process.stderr.write(
      `--summary ${path} exists, and is not overwritten: it may be the summary of an earlier ` +
        'run, which --remove reads to delete its records. Give another file, or move it.\n',
    );
    process.exit(2);
  }
  return path;
}

/**
 * Where `--remap-csv` writes the table of the ids the run gave, read and
 * checked; exits 2 on a flag given no file, a file outside the working
 * directory or without the `.csv` extension, and one already there. Checked
 * once every record was written, the three refused the run after it had
 * written, and its summary was never printed. The containment and the
 * extension keep a misuse from clobbering a file that matters (an
 * authorized_keys, a profile script, a scheduled task's XML).
 *
 * @returns The file, resolved against the working directory.
 */
function remapCsvArg(args: readonly string[]): string | undefined {
  const at = args.indexOf('--remap-csv');
  if (at < 0) return undefined;
  const given = args[at + 1];
  if (given === undefined || given.startsWith('--')) {
    process.stderr.write('--remap-csv takes the .csv file to write the id table to.\n');
    process.exit(2);
  }
  const resolved = resolvePath(process.cwd(), given);
  const cwdResolved = resolvePath(process.cwd());
  const inside = resolved === cwdResolved || resolved.startsWith(cwdResolved + sep);
  if (!inside) {
    process.stderr.write(
      `--remap-csv must stay inside cwd: "${given}" resolves outside ${cwdResolved}\n`,
    );
    process.exit(2);
  }
  if (!resolved.toLowerCase().endsWith('.csv')) {
    process.stderr.write(`--remap-csv must use a .csv extension: "${given}"\n`);
    process.exit(2);
  }
  if (existsSync(resolved)) {
    process.stderr.write(
      `--remap-csv refuses to overwrite existing file: "${resolved}". Give another file, or ` +
        'move it.\n',
    );
    process.exit(2);
  }
  return resolved;
}

/**
 * The file flags read and checked; exits 2 on a combination that cannot run.
 *
 * `--anonymize` covers the records and never the files, whose content cannot
 * be anonymized: with it, `--files` copies nothing unless `--files-as-is`
 * says the files may go as they are. The other two flags only mean something
 * with `--files`, and are refused without it rather than ignored.
 */
function fileCopyArgs(args: readonly string[], anonymize: boolean): CliArgs['files'] {
  const wanted = args.includes('--files');
  const acceptedAsIs = args.includes('--files-as-is');
  const sizeAt = args.indexOf('--max-file-size');
  const sizeRaw = sizeAt >= 0 ? args[sizeAt + 1] : undefined;
  if (!wanted) {
    if (acceptedAsIs || sizeAt >= 0) {
      process.stderr.write('--files-as-is and --max-file-size go with --files.\n');
      process.exit(2);
    }
    return undefined;
  }
  const maxFileSizeMB = sizeAt >= 0 ? Number(sizeRaw) : FILE_COPY_DEFAULT_MAX_MB;
  if (
    !Number.isInteger(maxFileSizeMB) ||
    maxFileSizeMB < 1 ||
    maxFileSizeMB > FILE_COPY_CEILING_MB
  ) {
    process.stderr.write(
      `--max-file-size takes a whole number of MB from 1 to ${FILE_COPY_CEILING_MB}, ` +
        'the most one call to Salesforce carries.\n',
    );
    process.exit(2);
  }
  const refusal = fileCopyRefusal(anonymize, acceptedAsIs);
  if (refusal) {
    process.stderr.write(
      '--anonymize anonymizes the records, and the content of a file cannot be anonymized: ' +
        'add --files-as-is to accept that files are copied as they are, or leave out --files.\n',
    );
    process.exit(2);
  }
  return { maxFileSizeMB, acceptedAsIs };
}

/** What `--remove` was given. */
export interface RemoveArgs extends StagingArgs, AcceptedJobArgs {
  /** The summary a run printed with `--json`, saved to a file. */
  summaryPath: string;
  /** sf CLI alias of the org the run wrote to. */
  target: string;
  /** Remove also the records changed since the run, or by someone else as it wrote, and what was added to them since. */
  includeChanged: boolean;
  /** Print the outcome as JSON on stdout, and every other line on stderr. */
  json: boolean;
  /** Delete although the target runs automation as the records go, or could not say what it runs. */
  acceptAutomation: boolean;
  /** Mute the target's automation for the removal, through its own bypass (`--mute-automation`). */
  muteAutomation: boolean;
  /**
   * Remove the rest when the user may not delete the records of some objects
   * of the run, leaving those; without it the removal stops before its first
   * delete and names them.
   */
  leaveUndeletable: boolean;
  /**
   * Settle as gone the records of the run found neither in the org nor in its
   * recycle bin (`--accept-not-visible`), at the word of who gives it. Absent
   * unless given.
   */
  acceptNotVisible?: true;
  /** Before the run's records go, sweep what the target's automation created during the run. */
  sweep: boolean;
  /** List what a sweep would delete, and delete nothing. */
  sweepList: boolean;
  /** With the sweep, take too what it lists as made late (`--sweep-late`). Absent unless given. */
  sweepLate?: true;
  /**
   * With the sweep, take too what it lists as tied to nothing of the run
   * (`--sweep-untied`), unless that is refused. Absent unless given.
   */
  sweepUntied?: true;
  /** The file the removal's entry in the audit trail goes to; undefined = no entry. */
  audit: string | undefined;
  /** Say what the removal would do, and do nothing. Absent unless given. */
  preview?: true;
  /**
   * The user the run wrote as, for a sweep of a run whose summary does not
   * keep it (`--sweep-user`): read otherwise from the run's records, which a
   * removal may have taken. Absent unless given.
   */
  sweepUser?: string;
}

/** The flag that settles as gone the records of the run found nowhere. */
export { ACCEPT_NOT_VISIBLE };

/** The flags a removal reads. */
const REMOVE_FLAGS: ReadonlySet<string> = new Set([
  '--remove',
  '--target',
  '--preview',
  '--include-changed',
  '--json',
  '--accept-automation',
  '--leave-undeletable',
  ACCEPT_STAGING,
  ACCEPT_NOT_VISIBLE,
  ACCEPT_UNREAD_JOB,
  '--sweep',
  '--sweep-list',
  // Named here, not through SWEEP_CLASS_FLAGS, which is set further down.
  '--sweep-late',
  '--sweep-untied',
  '--audit',
  '--mute-automation',
  '--sweep-user',
]);

/** The flags of a removal that take a value. */
const REMOVE_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--remove',
  '--target',
  '--audit',
  '--sweep-user',
]);

/**
 * The command line of a removal read and checked; exits on `--help` or a bad
 * flag. A flag of the clone is refused rather than ignored: `--dry-run` read
 * as a preview would delete for real. Exported so it can be tested.
 */
export function parseRemoveArgs(argv: string[]): RemoveArgs {
  const args = argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    process.stdout.write(askedHelp(args, HELP, 'clone'));
    process.exit(0);
  }
  const get = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    const value = i >= 0 ? args[i + 1] : undefined;
    return value !== undefined && !value.startsWith('--') ? value : undefined;
  };
  const has = (flag: string): boolean => args.includes(flag);

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (REMOVE_VALUE_FLAGS.has(arg)) {
      // Its value, unless the flag was given none and the next is a flag.
      if (args[i + 1] !== undefined && !args[i + 1].startsWith('--')) i++;
      continue;
    }
    // Its value is read, and it may be given again, by `acceptedJobArgsOf`.
    if (args[i - 1] === ACCEPT_UNREAD_JOB) continue;
    if (arg === '--dry-run') {
      // A removal that ignored it would delete for real: the word for a
      // removal that writes nothing is --preview.
      process.stderr.write(
        '--remove does not take --dry-run: a removal that did not read it would delete for ' +
          'real. --preview says what the removal would do, and writes nothing. Run with --help ' +
          'for usage.\n',
      );
      process.exit(2);
    }
    if (!REMOVE_FLAGS.has(arg)) {
      process.stderr.write(
        `--remove takes --target, --preview, --include-changed, --accept-automation, --mute-automation, --leave-undeletable, --accept-staging, --accept-not-visible, --accept-unread-job, --sweep, --sweep-late, --sweep-untied, --sweep-list, --sweep-user, --json and --audit, not "${arg}". ` +
          'Run with --help for usage.\n',
      );
      process.exit(2);
    }
  }
  refuseTwoValues(args, REMOVE_VALUE_FLAGS);
  const summaryPath = get('--remove');
  const target = get('--target');
  if (!summaryPath || !target) {
    process.stderr.write(
      '--remove takes the file a run printed its --json summary to, and --target the org ' +
        'the run wrote to. Run with --help for usage.\n',
    );
    process.exit(2);
  }
  if (has('--sweep') && has('--sweep-list')) {
    process.stderr.write(
      '--sweep deletes and --sweep-list only lists: give one of them. Run with --help for usage.\n',
    );
    process.exit(2);
  }
  // A preview writes nothing, so it has nothing to record; with --sweep, it
  // reads what the sweep would take, as the removal reads it before asking.
  const withPreview = [
    '--sweep-list',
    ...(has('--sweep') ? [] : SWEEP_CLASS_FLAGS),
    '--audit',
  ].filter((flag) => has(flag));
  if (has('--preview') && withPreview.length > 0) {
    process.stderr.write(
      `--preview writes nothing: give it without ${withPreview.join(', ')}. Run with --help for usage.\n`,
    );
    process.exit(2);
  }
  // Both only read: settled before they are, the records would be named by neither.
  const reads = ['--preview', '--sweep-list'].find((flag) => has(flag));
  if (has(ACCEPT_NOT_VISIBLE) && reads !== undefined) {
    process.stderr.write(
      `${reads} settles nothing, and ${ACCEPT_NOT_VISIBLE} settles as gone the records of the ` +
        `run found nowhere: read first, then give ${ACCEPT_NOT_VISIBLE} to the removal. Run ` +
        'with --help for usage.\n',
    );
    process.exit(2);
  }
  const classes = sweepClassArgsOf(args);
  if ('refusal' in classes) {
    process.stderr.write(`${classes.refusal} Run with --help for usage.\n`);
    process.exit(2);
  }
  const sweepUser = sweepUserArg(get('--sweep-user'), has('--sweep-user'), {
    sweeps: has('--sweep') || has('--sweep-list'),
  });
  return {
    summaryPath,
    target,
    includeChanged: has('--include-changed'),
    json: has('--json'),
    acceptAutomation: has('--accept-automation'),
    muteAutomation: has('--mute-automation'),
    leaveUndeletable: has('--leave-undeletable'),
    ...stagingArgsOf(args),
    ...(has(ACCEPT_NOT_VISIBLE) ? { acceptNotVisible: true as const } : {}),
    ...acceptedJobArgsOf(args),
    sweep: has('--sweep'),
    sweepList: has('--sweep-list'),
    ...classes,
    audit: auditArg(args),
    ...(has('--preview') ? { preview: true as const } : {}),
    ...(sweepUser !== undefined ? { sweepUser } : {}),
  };
}

/**
 * The user `--sweep-user` names, checked: a user's id, given with `--sweep`
 * or `--sweep-list`, whose queries it goes into; exits 2 otherwise. Nothing
 * when the line does not give it.
 */
function sweepUserArg(
  value: string | undefined,
  given: boolean,
  line: { sweeps: boolean },
): string | undefined {
  if (!given) return undefined;
  if (!line.sweeps) {
    process.stderr.write(
      '--sweep-user goes with --sweep or --sweep-list: it names the user the run wrote as, ' +
        'whose records the sweep looks for. Run with --help for usage.\n',
    );
    process.exit(2);
  }
  if (value === undefined || !SF_ID_RE.test(value) || !value.startsWith('005')) {
    process.stderr.write(
      `--sweep-user takes the id of a user, 005 and 12 or 15 more letters and digits, not ` +
        `"${value ?? ''}". Run with --help for usage.\n`,
    );
    process.exit(2);
  }
  return value;
}

/** What `--verify` was given. */
export interface VerifyArgs {
  /** The summary a run printed with `--json`, saved to a file. */
  summaryPath: string;
  /** sf CLI alias of the org the run wrote to. */
  target: string;
  /** sf CLI alias of the org the run read from; absent, the summary's. */
  source: string | undefined;
  /** Print the verification as JSON on stdout, and every other line on stderr. */
  json: boolean;
  /** The file the verification's entry in the audit trail goes to; undefined = no entry. */
  audit: string | undefined;
  /** Read the values of a run that anonymized too (`--values`). */
  values: boolean;
  /** With `--values`, the file its attestation is written to. */
  out?: string;
  /** With `--values`, the most requests both orgs are sent, from their connection on. */
  maxRequests?: number;
}

/** The flags a verification reads. */
const VERIFY_FLAGS: ReadonlySet<string> = new Set([
  '--verify',
  '--target',
  '--source',
  '--values',
  '--out',
  '--max-requests',
  '--json',
  '--audit',
]);

/** The flags of a verification that take a value. */
const VERIFY_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--verify',
  '--target',
  '--source',
  '--out',
  '--max-requests',
  '--audit',
]);

/**
 * The command line of a verification read and checked; exits on `--help` or
 * a bad flag. A flag of the clone or of a removal is refused rather than
 * ignored: `--include-changed` beside `--verify` would read as a removal.
 * Exported so it can be tested.
 */
export function parseVerifyArgs(argv: string[]): VerifyArgs {
  const args = argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    process.stdout.write(askedHelp(args, HELP, 'clone'));
    process.exit(0);
  }
  const get = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    const value = i >= 0 ? args[i + 1] : undefined;
    return value !== undefined && !value.startsWith('--') ? value : undefined;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (VERIFY_VALUE_FLAGS.has(arg)) {
      if (args[i + 1] !== undefined && !args[i + 1].startsWith('--')) i++;
      continue;
    }
    if (!VERIFY_FLAGS.has(arg)) {
      process.stderr.write(
        `--verify takes --target, --source, --values, --out, --max-requests, --json and --audit, ` +
          `not "${arg}". Run with --help for usage.\n`,
      );
      process.exit(2);
    }
  }
  refuseTwoValues(args, VERIFY_VALUE_FLAGS);
  const summaryPath = get('--verify');
  const target = get('--target');
  if (!summaryPath || !target || (args.includes('--source') && !get('--source'))) {
    process.stderr.write(
      '--verify takes the file a run printed its --json summary to, --target the org the run ' +
        'wrote to, and --source, when given, the org it read from. Run with --help for usage.\n',
    );
    process.exit(2);
  }
  const values = args.includes('--values');
  const apart = ['--out', '--max-requests'].filter((flag) => args.includes(flag));
  if (!values && apart.length > 0) {
    process.stderr.write(
      `${apart.join(' and ')} go with --values: they write and bound the reading of the run's ` +
        'values. Run with --help for usage.\n',
    );
    process.exit(2);
  }
  const out = values ? outOf(get('--out')) : undefined;
  const maxRequests = values ? maxRequestsOf(get('--max-requests')) : undefined;
  return {
    summaryPath,
    target,
    source: get('--source'),
    json: args.includes('--json'),
    audit: auditArg(args),
    values,
    ...(out !== undefined ? { out } : {}),
    ...(maxRequests !== undefined ? { maxRequests } : {}),
  };
}

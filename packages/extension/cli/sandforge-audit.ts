#!/usr/bin/env tsx
/**
 * sandforge-audit — the runs this machine's command line, MCP tools and
 * pipelines wrote to an org, as its audit trail keeps them; and with
 * `--left`, what they left there, as the stores of this machine keep it.
 *
 * Every command that writes adds its entry to the trail kept in `audit/` of
 * the journal folder (`auditTrail.ts`): what Reports lists in the editor,
 * beside the runs of the panel, which are kept in the editor's storage and
 * which this command cannot read. Without `--left` it reads that file and
 * nothing else: no org is contacted, nothing is written.
 *
 * An entry keeps what a run wrote, never what is still there. `--left` reads
 * the stores each module keeps of what its runs created — the run files of
 * the seeds and syncs, the journals of the clones, the Frozen loads, the
 * runs of `sandforge users`, the environments, the mutes —, joined by org
 * (`orgInventory.ts`), with the line that takes each run back. It asks sf
 * for the org's Organization Id, which those stores are filed under, and the
 * org whether it is a production one, where no removal goes, when a run left
 * something there; only `--recount` reads records, by their Ids, within
 * `--max-requests`.
 * `--release-mute` is the one that writes to the org: once asked, it deletes
 * the permission set assignments the mutes of this machine's runs that
 * ended left there, as the user the session signs in as.
 *
 * Usage:
 *   pnpm exec tsx packages/extension/cli/sandforge-audit.ts --org TGT
 *   pnpm exec tsx packages/extension/cli/sandforge-audit.ts --org TGT --left --json
 *
 * Run from the repository root of a checkout, after pnpm install and
 * pnpm build:shared.
 */

import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Connection } from 'jsforce';
import type {
  AuditLogEntry,
  InventoryRow,
  InventoryTakeBack,
  OrgInventory,
} from '@sandforge/shared';
import { refuseUnreadArguments, type CommandFlags } from './commandLine.js';
import { holdOutputWhole } from './wholeOutput.js';
import { endWith, FAILED_EXIT, PARTIAL_EXIT } from './exitCodes.js';
import { commandOf, typedWord } from './invocation.js';
import { cloneCallWords, isCloneCall } from './cloneOpenCall.js';
import { isLoadCallAlone, loadCallAloneWords } from './loadCallAlone.js';
import { journalDirOf } from './journalDir.js';
import { ACCEPT_UNREAD_JOB } from './jobLines.js';
import { maxRequestsOf } from './dataopsVerify.js';
import { commandRequests, countedCommandReadingOnce } from './commandRequests.js';
import { boundTooLowToRead } from './readBound.js';
import type { Tool } from './sandforge.js';
import type { SfOrg } from './sfSession.js';
import { isProductionTarget, typeTarget } from '../src/core/precheck/orgKindLive.js';
import {
  auditTrailFileOf,
  auditTrailFolderOf,
  diskAuditTrail,
} from '../src/modules/audit/diskAuditTrail.js';
import { withComeBack } from '../src/core/common/callStillRunning.js';
import { pageOf } from '../src/modules/audit/auditTrail.js';
import { orgReactionAuditWords } from '../src/modules/audit/orgReaction.js';
import { loadsElsewhereWords } from '../src/modules/audit/loadsElsewhere.js';
import {
  inProductionOrg,
  leavesSome,
  linesRefusedInProduction,
  NOTHING_DELETED_IN_PRODUCTION,
  publicInventoryOf,
  readOrgInventory,
  runningApartWords,
  type HeldInventory,
  type InventoryOrg,
} from '../src/modules/audit/orgInventory.js';
import {
  RECOUNT_DEFAULT_REQUESTS,
  recountInventory,
  recountRequestsOf,
} from '../src/modules/audit/inventoryRecount.js';
import { inventoryMarkdownOf } from '../src/modules/audit/inventoryMarkdown.js';
import { isScratchHost, myDomainHostOf, sandboxMyDomainOf } from '../src/modules/audit/orgHost.js';
import { readLocalCopies } from '../src/modules/dataops/localCopies.js';
import type { OrgSession } from '../src/modules/dataops/RecordRemoval.js';
import {
  defaultMuteLeasesDir,
  endedMutesRefusal,
  foundWords,
  muteOrgOf as leaseOrgOf,
  peekMuteLeases,
  releaseEndedMutes,
  type EndedMuteReleased,
  type MuteOrg,
  type MuteRefusal,
} from '../src/modules/forge/AutomationMuteLease.js';
import { auditCliRun } from './auditTrail.js';
import { typed } from './prompt.js';
import { refusedLine } from './runRefused.js';
import { saidLine, saidThrown } from './saidLine.js';
import { INCLUDE_CHANGED_WORDS } from '../src/modules/forge/cloneRunRemovals.js';
import { STORE_TO_NAME } from '../src/modules/sync/runConfigStore.js';
import type { RunWriterChecks } from '../src/modules/sync/runWriter.js';

const HELP = `sandforge audit — list the runs that wrote to an org from this machine's command line, and with --left what they left there.

Examples (DEV stands for the sf alias of your org):
  pnpm exec tsx packages/extension/cli/sandforge-audit.ts --org DEV
  pnpm exec tsx packages/extension/cli/sandforge-audit.ts --org DEV --left
  pnpm exec tsx packages/extension/cli/sandforge-audit.ts --org DEV --left --recount --out left.md

Usage:
  pnpm exec tsx packages/extension/cli/sandforge-audit.ts [--org <alias>] [options]

Options:
  --org <alias>          the runs of that org alone: the alias its entries name,
                         or its own id, 15 or 18 characters
  --module <name>        the runs of that module alone: seed, sync, forge,
                         autopilot, dataops, frozen, checkpoint…
  --limit <n>            the newest n runs                      (default: 20)
  --left                 what the runs left in the org --org names, as the stores
                         of this machine keep it, each run with the line that
                         deletes or gives back what it left (needs --org;
                         --limit is not taken)
  --recount              with --left, read in the org the records it names, by
                         their Ids: present, changed since the run, or not found
  --max-requests <n>     with --recount, the most requests it sends, its
                         connection among them; 8 at least            (default: ${RECOUNT_DEFAULT_REQUESTS})
  --out <file.md>        with --left, write the attestation there too, in Markdown,
                         its owner's alone: runs, objects, counts and dates, never an
                         Id, a path, a username or a value
  --sas-dir <folder>     with --left, read the Frozen loads of that sas too,
                         beside those of ~/.sandforge-sas, or the replays of the
                         checkpoints kept in that store; given once a folder
  --release-mute         with --left, take back from the org the permission set
                         assignments that the mute of a run of this machine
                         that ended left there: only those its lease created,
                         never one a run of this machine that mutes the org now
                         needs; asks for the alias to be typed first, and
                         refuses a production org
  --yes                  with --release-mute, take them back without the question
  --json                 print the entries as JSON on stdout
  -h, --help             this text

Every command of sandforge that writes to an org adds its entry to this
machine's audit trail, in audit/ of the folder SANDFORGE_JOURNAL_DIR names, or
of .sandforge in the home directory: a seed, a sync, an Autopilot copy, a
clone, an emptying, a cleanup, a Frozen Dataset load, a masking, a rewind, a
run of the users and its removal, the steps of a pipeline. Each says where it was
started: a command line (cli), a tool of sandforge mcp (mcp) or sandforge
pipeline run (pipeline). An entry holds counts, the orgs, the outcome and the
user as a hash: never a value of a record. The runs of the VS Code panel are
kept in its own storage: Reports -> Audit trail lists them with these.

Verifications, rehearsals, takes of a checkpoint and runs stopped before
they wrote are listed too, each by its action: Home and the launcher of the
panel count only the runs that wrote.

Without --left it reads the trail on disk and nothing else: no org is
contacted, nothing is written.

--left reads what each module keeps of what its runs created, in that folder:
the seeds, syncs and Autopilot copies by their run files, the clones by their
journals, the Frozen loads in ~/.sandforge-sas and the --sas-dir given, the
replays of checkpoints, the runs of sandforge users, the environments not
destroyed, with the runs they applied under them, and the permission set
assignments a mute made that no release took back, which --release-mute takes
back. The replays of a checkpoint kept in another store are in it, read when
--sas-dir names it.
The removal of a sync of a saved configuration is given the store folder its
file names while that folder still holds the configuration, for it to be told
what the removal deleted. A run of a seed or a sync stopped during a call names
the call, whose records no file names, with the listing its removal makes of
what the run's user created then; each Bulk API job its file names that no line
of it answers is named by its id and counted, its removal reading it back
first. A clone stopped during a call, its first one included, names the call
too, and its removal looks for the rows of it in the org. One that filled empty
fields of relations of contacts the org held before it says how many hold them
still, which its removal empties again. A run at work now is said so, and
counted apart: with nothing else left, it ends on 3, never 0, as
what it leaves is known only once it ends. A Frozen load killed during its first call,
before it named a record it created, or all it created deleted since, is listed by
the call nothing settled: nothing of the load dates its window, which no sweep
can check; once what the org took of it is dealt with, the word of its removal
settles it, deleting nothing. A lease whose run stopped as it assigned a set,
or is assigning one that instant, and that names no assignment of it, is listed
with its count unknown. It asks sf for the org's Organization Id, which those
stores are filed under, and reads no record; without it the runs are looked for
under the alias alone, which it says, and nothing found so ends on 3, never 0:
--org with that Id, 15 or 18 characters, looks for them all. A Frozen load this
machine recorded in a sas that is not read is said so, and ends on 3 too when
nothing else is left: --sas-dir with its folder reads it. The line of an
Autopilot copy is the removal of a sync, which reads its file. A production org
refuses every removal: what a run left there is named with no line but a listing
that deletes nothing, and is deleted in the org itself (takeBack.none is
production with --json). The org is asked what it is, two requests at most, only
when a run left something there with a line and its address names no sandbox and
no scratch org. An Autopilot copy made before 1.96.0, or whose file is gone, kept
no Id of what it created: it is listed apart, with the dry run of a cleanup of
its day. It is this machine's word: the runs of the VS Code panel, of another
machine, of a CI job or a teammate are not here, and a record deleted by hand
since, or a clone whose records were deleted from its summary before 1.89.0 or
once its journal was gone from this machine, still reads as left. Only --recount
reads records, at most --max-requests requests, the newest runs first; what it
does not reach is said not recounted. Without --release-mute it writes nothing
to the org, and nothing on this machine but --out.

--release-mute takes back what the mutes of this machine's runs that ended
left assigned: a lease past its end, whose process is gone, or that never
finished assigning its sets, by the rules each run's mute keeps — an
assignment its lease created goes, one a lease of this machine that holds
needs stays for that run, which takes it back as it ends, and a lease that
holds is never touched. A run that mutes the org from another machine, a CI
job or another SANDFORGE_MUTE_LEASES_DIR is not seen from here: one that
counts on such an assignment loses it. Only the mutes made as the user the
session signs in as are taken back; another user's are named, for the alias
that signs in as that user. It says them first, types the org, refuses a
production org, and deletes nothing until the alias is typed, or --yes; a
lease that ends while the question waits is not taken, and said. A set a run
was assigning as its process ended is looked up by user and set, and said:
had an admin assigned it to that user since, theirs goes with it.

Exit codes: 0 the trail was read, whatever it holds — with --left, nothing is
left; with --release-mute, nothing that ended is left assigned; 1 a file of the
trail is there and could not be read, named on stderr — with --left, something
is left; with --release-mute, refused or not confirmed, nothing deleted; 2 a
bad command line, or no terminal to ask on without --yes; 3 with --left, a
store could not be read, sf could not give the org's Organization Id,
--recount stopped at its budget, or a run is at work now, and nothing left was
found in what was read;
with --release-mute, something that ended is still assigned: an assignment the
org would not delete or look up, another user's, one that ended while the
question waited, or a journal that could not be used.
`;

/** Everything the command line settled. */
export interface CliArgs {
  org?: string;
  module?: string;
  limit: number;
  json: boolean;
  /** What the runs left in the org (`--left`). */
  left?: true;
  /** Read the records in the org (`--recount`), at most `maxRequests` requests. */
  recount?: true;
  maxRequests?: number;
  /** The Markdown attestation's file (`--out`). */
  out?: string;
  /** The Frozen sas folders read beside the default one (`--sas-dir`). */
  sasDirs?: string[];
  /** Take back what the mutes of ended runs left assigned (`--release-mute`). */
  releaseMute?: true;
  /** Without its question (`--yes`). */
  yes?: true;
}

const FLAGS: CommandFlags = {
  switches: ['--json', '--left', '--recount', '--release-mute', '--yes'],
  values: ['--org', '--module', '--limit', '--max-requests', '--out', '--sas-dir'],
};

/** Read the command line, or stop, exit 2, on one that cannot be read. */
export function parseArgs(argv: readonly string[]): CliArgs {
  const args = argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(HELP);
    process.exit(0);
  }
  refuseUnreadArguments(args, FLAGS);
  const refuse = (line: string): never => {
    process.stderr.write(`${line} Run with --help.\n`);
    process.exit(2);
  };
  const get = (flag: string): string | undefined => {
    const at = args.indexOf(flag);
    if (at < 0) return undefined;
    const value = args[at + 1];
    if (value === undefined || value.startsWith('--')) refuse(`${flag} wants a value.`);
    if (args.indexOf(flag, at + 1) >= 0) refuse(`${flag} is given once.`);
    return value;
  };
  const left = args.includes('--left');
  const recount = args.includes('--recount');
  const limitWord = get('--limit');
  const maxWord = get('--max-requests');
  const out = get('--out');
  if (left && limitWord !== undefined) {
    refuse('--left lists every run that left something: --limit is not taken with it.');
  }
  if (recount && !left) refuse('--recount reads what --left lists: give --left with it.');
  if (maxWord !== undefined && !recount)
    refuse('--max-requests is the budget of --recount: give --recount.');
  if (out !== undefined && !left) refuse('--out writes what --left lists: give --left with it.');
  if (out !== undefined && !/\.md$/i.test(out))
    refuse(`--out writes the attestation in Markdown: name a .md file, not "${out}".`);
  const sasDirs = args.flatMap((arg, at) => {
    if (arg !== '--sas-dir') return [];
    const dir = args[at + 1];
    return dir === undefined || dir.startsWith('--') ? refuse('--sas-dir wants a value.') : [dir];
  });
  if (sasDirs.length > 0 && !left)
    refuse('--sas-dir names a sas --left reads the loads of: give --left with it.');
  const limit = Number(limitWord ?? '20');
  if (!Number.isInteger(limit) || limit < 1) refuse('--limit takes a whole number from 1.');
  const org = get('--org');
  if (left && org === undefined)
    refuse('--left lists what was left in one org: give --org <alias>.');
  const module = get('--module');
  const releaseMute = args.includes('--release-mute');
  const yes = args.includes('--yes');
  if (releaseMute && !left)
    refuse('--release-mute takes back what --left lists: give --left with it.');
  if (releaseMute && (recount || out !== undefined || module !== undefined))
    refuse(
      '--release-mute takes back the mutes alone: --recount, --out and --module are not taken with it.',
    );
  if (releaseMute && sasDirs.length > 0)
    refuse('--release-mute takes back the mutes alone: --sas-dir is not taken with it.');
  // Its deletes go through a session sf gives for an alias: an Organization Id names none.
  if (releaseMute && org !== undefined && ORG_ID.test(org))
    refuse(
      '--release-mute deletes in the org: give --org the alias sf signs in to it with, not its Organization Id.',
    );
  if (yes && !releaseMute)
    refuse('--yes answers the question of --release-mute: give --release-mute with it.');
  const maxRequests = maxRequestsOf(maxWord);
  const tooLow = boundTooLowToRead(maxRequests);
  if (tooLow !== undefined) refuse(tooLow);
  return {
    ...(org !== undefined ? { org } : {}),
    ...(module !== undefined ? { module } : {}),
    limit,
    json: args.includes('--json'),
    ...(left ? { left: true as const } : {}),
    ...(recount ? { recount: true as const } : {}),
    ...(maxRequests !== undefined ? { maxRequests } : {}),
    ...(out !== undefined ? { out } : {}),
    ...(sasDirs.length > 0 ? { sasDirs } : {}),
    ...(releaseMute ? { releaseMute: true as const } : {}),
    ...(yes ? { yes: true as const } : {}),
  };
}

/** An org's own id, as Salesforce gives it: 15 or 18 letters and digits. */
const ORG_ID = /^00D[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;

/**
 * Whether an entry is of the org a line names: by the alias the entry named
 * it with, or by its own id, its fifteen first letters enough. One filed under
 * an alias alone is also of the org that alias has named at another time, and
 * its line says so ({@link runLine}).
 */
export function namesOrg(entry: AuditLogEntry, org: string): boolean {
  if (entry.orgAlias === org) return true;
  return (
    ORG_ID.test(org) &&
    [entry.orgId, entry.likelyOrgId].some((id) => id?.slice(0, 15) === org.slice(0, 15))
  );
}

/**
 * What a run did, summed over its objects: "3 created · 1 failed, 2 object(s)".
 * A deployment writes no record: named by its id, where the org says what it
 * did. One the org had taken and was still running read "nothing written".
 */
export function countsLine(entry: AuditLogEntry): string {
  if (entry.action !== 'metadata_deploy') return recordCountsLine(entry);
  const { deployId } = entry.details;
  const named = typeof deployId === 'string' ? `deployment ${deployId}` : 'deployment, no Id kept';
  const where = `${named}, in Setup > Deployment Status`;
  // Left running: its end is the org's to say.
  if (entry.outcome === 'unsettled') return where;
  if (deployId === undefined && entry.outcome === 'stopped') return 'nothing deployed';
  return (entry.objects ?? []).length > 0 ? `${recordCountsLine(entry)} · ${where}` : where;
}

/** The records a run wrote, summed over its objects. */
function recordCountsLine(entry: AuditLogEntry): string {
  const objects = entry.objects ?? [];
  const sum = (pick: (o: (typeof objects)[number]) => number | undefined): number =>
    objects.reduce((total, o) => total + (pick(o) ?? 0), 0);
  const said = (
    [
      ['created', sum((o) => o.created)],
      ['updated', sum((o) => o.updated)],
      ['upserted', sum((o) => o.upserted)],
      ['deleted', sum((o) => o.deleted)],
      // A permission set license Salesforce took back with the set the run deleted.
      ['taken back by the org with them', sum((o) => o.goneWithTheRun)],
      // By a restore, which had nothing to write on those that came back as they were backed up.
      ['brought back from the recycle bin', sum((o) => o.broughtBack)],
      ['failed', sum((o) => o.failed)],
    ] as const
  )
    .filter(([, count]) => count > 0)
    .map(([word, count]) =>
      word === 'brought back from the recycle bin' && entry.details.broughtBackAtLeast === true
        ? `at least ${count} ${word}`
        : `${count} ${word}`,
    );
  if (objects.length === 0) return 'nothing written';
  return `${said.length > 0 ? said.join(' · ') : 'nothing written'}, ${objects.length} object(s)`;
}

/**
 * The line of one run: when, from where, what, how it ended, the org and its
 * counts, what the target did after it when its entry keeps that, and that its
 * org is deduced when it was filed under an alias alone.
 */
export function runLine(entry: AuditLogEntry): string {
  const when = `${entry.timestamp.slice(0, 19).replace('T', ' ')} UTC`;
  const code = typeof entry.details['code'] === 'string' ? ` (${entry.details['code']})` : '';
  return [
    when,
    (entry.surface ?? 'panel').padEnd(8),
    entry.action.padEnd(18),
    `${entry.outcome ?? 'unknown'}${code}`.padEnd(10),
    entry.orgAlias ?? entry.orgId ?? '-',
    // What the target did after a command-line run, as its entry keeps it.
    `  ${countsLine(entry)}${orgReactionAuditWords(entry.orgReaction)}` +
      (entry.likelyOrgId !== undefined
        ? ` · filed under its alias alone, which has named ${entry.likelyOrgId}, maybe not then`
        : ''),
  ].join(' ');
}

// ─── --left ──────────────────────────────────────────────────────────────────

/** What `--left` asks of the org and of this machine, a test's own in place of sf and the home folder. */
export interface LeftDeps {
  /** The Organization Id sf gives the alias or username: `sf org display`. */
  organizationIdOf: (org: string) => Promise<string | undefined>;
  /**
   * Whether the org is a production one, where every removal is refused: asked
   * only when a run left something there with the line of one.
   */
  productionOf?: (org: string) => Promise<boolean>;
  /** A session on the org, for a recount. */
  sessionOf: (org: string) => Promise<Pick<OrgSession, 'query'>>;
  /** The Frozen sas folders read: `~/.sandforge-sas`. */
  sasDirs: () => string[];
  /** The folder of the mute leases' journals. */
  muteLeasesDir: () => string;
  /** The org as a mute's lease reaches it, and the user sf signs in as: for `--release-mute`. */
  muteOrgOf?: (org: string) => Promise<{ org: MuteOrg; username: string }>;
  /** The question of `--release-mute`, answered: the terminal's when not told. */
  ask?: (question: string) => Promise<string>;
  /** Tests: how a process is told alive, and the clock. */
  checks?: RunWriterChecks;
}

/**
 * sf, and this user's folders. sf is asked for the session of the org once,
 * whatever reads it after: each time took it seconds.
 */
function sfDeps(): LeftDeps {
  const loaded = new Map<string, SfOrg>();
  const sessionFor = async (org: string): Promise<SfOrg> => {
    const held = loaded.get(org) ?? (await (await import('./sfSession.js')).loadOrg(org));
    loaded.set(org, held);
    return held;
  };
  const connect = async (session: SfOrg): Promise<Connection> => {
    const conn = (await import('./sfSession.js')).makeConn(session);
    commandRequests().count(conn);
    return conn;
  };
  return {
    organizationIdOf: async (org) => (await sessionFor(org)).orgId,
    productionOf: async (org) => {
      const session = await sessionFor(org);
      const host = myDomainHostOf(session.instanceUrl);
      if (session.scratch || isScratchHost(host) || sandboxMyDomainOf(host) !== undefined) {
        return false;
      }
      return isProductionTarget(await typeTarget(await connect(session)));
    },
    sessionOf: async (org) => {
      const { orgSession } = await import('../src/modules/dataops/RecordRemoval.js');
      return orgSession(await connect(await sessionFor(org)), 'inventory recount');
    },
    sasDirs: () => [join(homedir(), '.sandforge-sas')],
    muteLeasesDir: () => defaultMuteLeasesDir(),
    muteOrgOf: async (org) => {
      const { makeConn } = await import('./sfSession.js');
      const session = await sessionFor(org);
      return { org: leaseOrgOf(makeConn(session)), username: session.username };
    },
  };
}

/** A placeholder of a line, `<alias>`, typed as it is. */
const PLACEHOLDER = /^<[^<>\s]+>$/;

/** The line a command takes a run back with, as this machine runs it. */
export function takeBackLine(command: NonNullable<InventoryTakeBack['command']>): string {
  const words = command.words.map((word) => (PLACEHOLDER.test(word) ? word : typedWord(word)));
  return `${commandOf(command.tool as Tool)} ${words.join(' ')}`;
}

/** What takes a run back does of it, by the tool or the page that does: it deletes, but for these. */
const TAKE_BACK_WORDS: Readonly<Record<string, string>> = {
  sync: 'delete or give back',
  users: 'undo',
  audit: 'take back',
};

/** What `--left` says of a run cut short in a production org, where no removal looks for its records. */
const LOOKED_FOR_BY_HAND =
  "look for it among what the run's user created from then, and delete it in the org itself";

/** What a row's state says, in words. */
const STATE_WORDS: Readonly<Record<InventoryRow['state'], string>> = {
  ended: 'ended',
  unfinished: 'stopped as it wrote',
  running: 'running now: nothing of it is deleted while it runs',
  beforeRefresh: 'written before the refresh of the sandbox, which deleted its records',
};

/** A date to the minute, in UTC, which it says. */
function minute(at: string | undefined): string {
  return at !== undefined ? `${at.slice(0, 16).replace('T', ' ')} UTC` : '-';
}

/** What a row left, object by object, and what a recount found. */
function leftWords(row: Pick<InventoryRow, 'objects'>): string {
  return row.objects
    .map((object) => {
      const found = [
        object.present !== undefined ? `${object.present} present` : '',
        object.changedSince ? `${object.changedSince} changed since` : '',
        object.notFound ? `${object.notFound} not found` : '',
        object.notRecounted ? `${object.notRecounted} not recounted` : '',
      ].filter((word) => word !== '');
      return `${object.objectApiName} ${object.left}${found.length > 0 ? ` (${found.join(', ')})` : ''}`;
    })
    .join(', ');
}

/** The lines of one row, an environment's runs under it. */
function rowLines(row: InventoryRow, org: string, indent = ''): string[] {
  const lines = [
    `${indent}${row.module.padEnd(7)} ${(row.surface ?? '-').padEnd(8)} ${row.runId}  ${minute(row.startedAt)}${row.endedAt ? ` → ${minute(row.endedAt)}` : ''}  ${STATE_WORDS[row.state]}`,
  ];
  const pad = `${indent}        `;
  /** Nothing of SandForge deletes there: no removal is named, nor what one would do. */
  const inProduction = row.takeBack.none === 'production';
  if (row.objects.length > 0) lines.push(`${pad}left: ${leftWords(row)}`);
  if (row.leftUncounted?.length) {
    lines.push(
      `${pad}left, count unknown: ${row.leftUncounted.join(', ')}` +
        (row.kind === 'mute'
          ? ' — its run stopped as it assigned a permission set, made or not, or is assigning one this instant'
          : ''),
    );
  }
  if (row.restoreLeft) lines.push(`${pad}written over, values not given back: ${row.restoreLeft}`);
  if (row.undeleteLeft)
    lines.push(`${pad}deleted, not brought back from the recycle bin: ${row.undeleteLeft}`);
  if (row.relationsLeft)
    lines.push(
      `${pad}relations of contacts it did not make, still holding what it filled: ${row.relationsLeft}`,
    );
  if (row.lastRemoval) {
    lines.push(
      `${pad}its last removal ended ${row.lastRemoval.status}, ${row.lastRemoval.kept} change(s) kept`,
    );
  }
  if (row.inFlightCall && isLoadCallAlone(row)) {
    // Nothing of the load is left but its call: the words of a run's named a
    // --sweep-list its removal does not read of that load unless it is named.
    lines.push(
      `${pad}${loadCallAloneWords(
        row.inFlightCall,
        row.endedAt !== undefined,
        row.settle && takeBackLine(row.settle),
      )}`,
    );
  } else if (row.inFlightCall && isCloneCall(row)) {
    lines.push(`${pad}${cloneCallWords(row.inFlightCall)}`);
  } else if (row.inFlightCall) {
    const call = row.inFlightCall;
    const what = call.broke
      ? `a call of ${call.rows} ${call.objectApiName} row(s) broke once it was out`
      : `stopped during a call of ${call.rows} ${call.objectApiName} row(s)`;
    lines.push(
      `${pad}${what}, ${minute(call.at)}: what the org took of it is in no file; ` +
        (inProduction
          ? LOOKED_FOR_BY_HAND
          : "--sweep-list of its removal shows what the run's user created then, and --sweep " +
            'deletes what it ties to the run'),
    );
  }
  for (const job of row.jobsUnanswered ?? []) {
    // A job the org can no longer be asked about is settled at the person's
    // word alone, by a seed's or a sync's removal: no sweep sees all a job may write.
    lines.push(
      `${pad}Bulk API job ${job.job} of ${job.rows} ${job.objectApiName} row(s), ` +
        `${minute(job.at)}, not read back: what it wrote is in no file; ` +
        (inProduction
          ? LOOKED_FOR_BY_HAND
          : 'its removal reads it back by its id first, and deletes what it created') +
        (row.module === 'seed' || row.module === 'sync'
          ? `; one the org can no longer be asked about is settled by ${ACCEPT_UNREAD_JOB} ` +
            `${job.job} of the removal alone, once you are sure nothing of it is left: its ` +
            `--sweep-list looks at ${job.objectApiName} ` +
            // A Seed run that ended is swept through its records alone; a
            // Sync run through its writes, ended or not.
            (row.state === 'ended' && row.module === 'seed'
              ? "in the window of the run's records alone, which may end before the job went, " +
                'or be none,'
              : "in the run's window, from its first write to a minute after its last,") +
            ' and sees no record the job dated later, nor one created since a removal began'
          : row.module === 'frozen'
            ? `; one the org can no longer be asked about is settled by ${ACCEPT_UNREAD_JOB} ` +
              `${job.job} of the removal, once you are sure nothing of it is left`
            : ''),
    );
  }
  if (row.resources) {
    lines.push(
      `${pad}resources: ${row.resources.map((resource) => `${resource.name} (${resource.kind}, ${resource.status})`).join(', ')}`,
    );
  }
  for (const run of row.runs ?? []) lines.push(...rowLines(run, org, `${pad}↳ `));
  const take = row.takeBack;
  if (inProduction) {
    if (take.command)
      lines.push(
        `${pad}list what the run's user created then, deleting nothing: ${takeBackLine(take.command)}`,
      );
    lines.push(`${pad}${NOTHING_DELETED_IN_PRODUCTION}`);
  } else if (take.command) {
    lines.push(
      // An Autopilot run only creates: its line is a Sync's, and gives nothing back.
      `${pad}${row.module === 'autopilot' ? 'delete' : (TAKE_BACK_WORDS[take.command.tool] ?? 'delete')}: ` +
        takeBackLine(take.command),
    );
    // Run as given, it removed nothing, and no line said what does.
    if (take.command.words.includes('--preview'))
      lines.push(
        `${pad}  --preview: this line only previews the removal, writing nothing; the same line without --preview runs it`,
      );
    if (row.configurationUntold) lines.push(`${pad}  --store <folder>: add it, ${STORE_TO_NAME}`);
    if (take.command.tool === 'env')
      lines.push(`${pad}  from the folder of the sandforge.yaml of ${row.runId}`);
    if (take.command.tool === 'frozen')
      lines.push(`${pad}  --config naming the Frozen configuration the load was made from`);
    if (take.command.tool === 'users')
      lines.push(`${pad}  a removal of users reads the org itself: never recounted here`);
    if (take.command.tool === 'clone' && take.command.words.includes('--include-changed'))
      lines.push(`${pad}  --include-changed: ${INCLUDE_CHANGED_WORDS}`);
    if (take.command.tool === 'audit')
      lines.push(
        `${pad}  it says them and asks first, and leaves assigned what a run of this machine that mutes ${org} now needs`,
      );
  } else if (take.page) {
    lines.push(
      `${pad}${TAKE_BACK_WORDS[take.page] ?? 'delete'}: in the VS Code panel, its ${take.page} page`,
    );
  } else if (take.none === 'nextMute') {
    lines.push(
      `${pad}no command takes them back: the next run that mutes ${org}'s automation does`,
    );
  }
  return lines;
}

/** The lines `--left` prints. */
export function leftLines(inventory: OrgInventory, org: string, journal: string): string[] {
  const leaving = inventory.rows.filter(leavesSome);
  const records = leaving.reduce(
    (sum, row) => sum + row.objects.reduce((all, object) => all + object.left, 0),
    0,
  );
  const jobs = leaving.reduce((sum, row) => sum + (row.jobsUnanswered?.length ?? 0), 0);
  const lines = [
    `What SandForge left in ${org}, as this machine keeps it in ${journal}, newest first.`,
    'The runs of the VS Code panel are kept in its own storage: Reports -> In this org lists them with these.',
  ];
  if (!inventory.organizationIdKnown) {
    lines.push(
      `sf could not give the Organization Id of ${org}: the runs filed under it are not looked for, only those filed under ${org}.`,
    );
  }
  lines.push('');
  for (const row of inventory.rows) lines.push(...rowLines(row, org), '');
  const running = inventory.rows.filter((row) => row.state === 'running').length;
  // What a run at work leaves is not known yet: never said to be nothing.
  const apartFromRunning = leaving.length === 0 && inventory.organizationIdKnown && running > 0;
  lines.push(
    leaving.length === 0
      ? inventory.organizationIdKnown
        ? running > 0
          ? runningApartWords(org, running)
          : inventory.unread.length > 0
            ? `Nothing left in ${org} was found in what was read; what was not is below.`
            : `Nothing left in ${org}, as this machine keeps it.`
        : `Nothing found under the name ${org} alone: what is filed under its Organization Id was ` +
          'not looked for. --org with that Id, 15 or 18 characters, looks for it, as this line ' +
          'does once sf signs in to the org again.'
      : `Left: ${leaving.length} run(s), ${records} record(s)` +
          `${jobs > 0 ? `, ${jobs} job(s) not read back` : ''}.`,
  );
  if (running > 0 && !apartFromRunning) {
    lines.push(`${running} run(s) running now: what they leave is known once they end.`);
  }
  const before = inventory.rows.filter((row) => row.state === 'beforeRefresh').length;
  if (before > 0) {
    lines.push(
      `${before} run(s) wrote to the org before its refresh, which deleted their records: nothing of them is left.`,
    );
  }
  for (const run of inventory.notTracked) {
    lines.push(
      `Not tracked: ${run.module} (${run.surface}) ${minute(run.at)} created ${run.objects
        .map((object) => `${object.objectApiName} ${object.created}`)
        .join(
          ', ',
        )}; their ids are not kept here. ${takeBackLine(run.hint)} names what was created since that day.`,
    );
  }
  const copies = inventory.localCopies;
  if (copies) {
    const total =
      copies.checkpoints + copies.rewinds + copies.snapshots + copies.backups + copies.environments;
    if (total > 0) {
      lines.push(
        `Copies of ${org} kept on this machine: ${copies.checkpoints} checkpoint(s), ${copies.rewinds} rewind journal(s), ` +
          `${copies.snapshots} snapshot(s), ${copies.environments} environment snapshot(s); ` +
          `${commandOf('dataops')} copies --org ${PLACEHOLDER.test(org) ? org : typedWord(org)} lists them.`,
      );
    }
  }
  for (const store of inventory.unread) {
    lines.push(
      store.loads
        ? `Not read: ${loadsElsewhereWords(store.loads, minute(store.loads.lastAt))}: ` +
            '--sas-dir <folder> reads the loads of one, or, of the replays of a checkpoint kept ' +
            'with --store, that store; given once a folder.'
        : `Not read: ${store.store} in ${store.folder} (${store.reason}): what it holds is not listed.`,
    );
  }
  const recount = inventory.recount;
  if (recount) {
    lines.push(
      `Recounted in the org: ${recount.requests} request(s) of ${recount.maxRequests}.` +
        (recount.stoppedByBudget
          ? ' The budget ran out: what it did not read is said not recounted; a higher --max-requests reads more.'
          : '') +
        (recount.failedObjects?.length
          ? ` The org would not read back ${recount.failedObjects.join(', ')}.`
          : '') +
        ' Not found is a record deleted, or out of the sight of the user sf signs in as: no recycle bin is read.',
    );
  }
  return lines;
}

/** A row as `--json` prints it: its take-back, and what settles its call, as a line, never as words. */
function jsonRow(row: InventoryRow): Record<string, unknown> {
  const { takeBack, runs, settle, ...rest } = row;
  return {
    ...rest,
    ...(settle ? { settle: { line: takeBackLine(settle) } } : {}),
    ...(runs ? { runs: runs.map(jsonRow) } : {}),
    takeBack: takeBack.command
      ? {
          line: takeBackLine(takeBack.command),
          ...(takeBack.none ? { none: takeBack.none } : {}),
        }
      : takeBack.page
        ? { panel: takeBack.page }
        : takeBack.none
          ? { none: takeBack.none }
          : {},
  };
}

/** What `--left --json` prints: never a record Id, a username or an Organization Id. */
export function leftJson(inventory: OrgInventory, org: string): Record<string, unknown> {
  return {
    tool: 'sandforge-audit',
    mode: 'left',
    org,
    readAt: inventory.readAt,
    rows: inventory.rows.map(jsonRow),
    ...(inventory.localCopies ? { localCopies: inventory.localCopies } : {}),
    notTracked: inventory.notTracked.map(({ hint, ...run }) => ({
      ...run,
      hint: takeBackLine(hint),
    })),
    unread: inventory.unread,
    panelRead: inventory.panelRead,
    organizationIdKnown: inventory.organizationIdKnown,
    ...(inventory.recount ? { recount: inventory.recount } : {}),
  };
}

/**
 * The exit code of `--left`: 1 something left; 3 nothing left was found in
 * what was read, and something was not — a store, or what is filed under an
 * Organization Id sf did not give — or a run at work now, whose records are
 * not all written yet; 0 nothing left.
 */
export function leftExitCode(inventory: OrgInventory): number {
  if (inventory.rows.some(leavesSome)) return FAILED_EXIT;
  if (
    !inventory.organizationIdKnown ||
    inventory.unread.length > 0 ||
    inventory.recount?.stoppedByBudget ||
    inventory.rows.some((row) => row.state === 'running')
  )
    return PARTIAL_EXIT;
  return 0;
}

/** `--left`: see {@link HELP}. */
export function leftMain(args: CliArgs, deps: LeftDeps = sfDeps()): Promise<void> {
  return countedCommandReadingOnce(() => leftListed(args, deps));
}

/** {@link leftMain}, what it sends the org counted from the `sf` that loads it. */
async function leftListed(args: CliArgs, deps: LeftDeps): Promise<void> {
  const given = args.org as string;
  const named = ORG_ID.test(given) ? undefined : given;
  // A username is never printed: the lines name the org <alias>.
  const alias = named !== undefined && !named.includes('@') ? named : '<alias>';
  let organizationId: string | undefined = named === undefined ? given : undefined;
  if (named !== undefined) {
    try {
      organizationId = await deps.organizationIdOf(named);
    } catch (err: unknown) {
      process.stderr.write(
        `sf could not give the Organization Id of ${alias} (${saidThrown(err)}).\n`,
      );
    }
  }
  const org: InventoryOrg = {
    panelIds: [],
    ...(organizationId !== undefined ? { organizationId } : {}),
    formerOrganizationIds: [],
    names: named !== undefined ? [named] : [],
    lineAlias: alias,
  };
  const journal = journalDirOf();
  // Read as a sas with no load, a folder mistyped would say nothing was left in it.
  const missing = (args.sasDirs ?? []).find((dir) => !existsSync(dir));
  if (missing !== undefined) {
    process.stderr.write(`--sas-dir ${missing}: no such folder. Nothing was read.\n`);
    process.exit(2);
  }
  const trail = diskAuditTrail(auditTrailFolderOf(), () => undefined);
  const localCopies = await readLocalCopies(
    { names: org.names, organizationIds: organizationId !== undefined ? [organizationId] : [] },
    { journalRoot: journal },
  );
  let held: HeldInventory = await readOrgInventory(org, {
    journalRoot: journal,
    sasDirs: [...deps.sasDirs(), ...(args.sasDirs ?? []).map((dir) => resolve(dir))],
    muteLeasesDir: deps.muteLeasesDir(),
    trail: [...trail.read()].reverse(),
    localCopies,
  });
  if (args.module !== undefined)
    held = { ...held, rows: held.rows.filter((row) => row.module === args.module) };
  // An org that does not say what it is keeps its lines: the removal asks it
  // again, and says why it is refused.
  if (
    named !== undefined &&
    organizationId !== undefined &&
    linesRefusedInProduction(held) &&
    (await deps.productionOf?.(named).catch(() => false))
  ) {
    held = inProductionOrg(held);
  }
  if (args.recount) {
    const maxRequests = args.maxRequests ?? RECOUNT_DEFAULT_REQUESTS;
    const session = await deps.sessionOf(named ?? given);
    // The org loaded through sf is counted with what reads it.
    const sent = (): number => commandRequests().sent();
    const needed = sent() + recountRequestsOf(held);
    process.stderr.write(
      `Recounting in ${alias}: about ${Math.min(needed, maxRequests)} request(s)${needed > maxRequests ? ` of the ${needed} it would take` : ''}, read only.\n`,
    );
    held = await recountInventory(held, session, { maxRequests, sent });
  }
  const inventory = publicInventoryOf(held);
  const label = alias === '<alias>' ? 'the org' : alias;
  if (args.out !== undefined) {
    writeFileSync(args.out, inventoryMarkdownOf(inventory, label), {
      encoding: 'utf8',
      mode: 0o600,
    });
    // A file there before keeps its mode through a write: shut it too.
    if (process.platform !== 'win32') chmodSync(args.out, 0o600);
  }
  if (args.json) {
    process.stdout.write(`${JSON.stringify(leftJson(inventory, alias), null, 2)}\n`);
  } else {
    for (const line of leftLines(inventory, label, journal))
      process.stdout.write(`${saidLine(line)}\n`);
    if (args.out !== undefined) process.stdout.write(`The attestation is in ${args.out}.\n`);
  }
  endWith(leftExitCode(inventory));
}

// ─── --left --release-mute ───────────────────────────────────────────────────

/** What one lease's release did, in lines. */
function releasedLines(released: EndedMuteReleased, org: string): string[] {
  const lines: string[] = [];
  if (released.takenBack.length > 0) {
    lines.push(`  ${released.runId}: taken back ${released.takenBack.join(', ')}`);
  }
  if (released.found.length > 0) {
    lines.push(`    ${released.found.join(', ')}: ${foundWords(released.found)}`);
  }
  if (released.passed.length > 0) {
    lines.push(
      `  ${released.runId}: ${released.passed.join(', ')} stays assigned for a run of this ` +
        `machine that mutes ${org} now, which takes it back as it ends`,
    );
  }
  for (const left of released.notTakenBack) {
    lines.push(
      `  ${released.runId}: ` +
        (left.permissionSet !== undefined
          ? `${left.permissionSet} could not be taken back (${left.why})`
          : left.why) +
        ': its lease stays, and --release-mute run again tries again',
    );
  }
  return lines;
}

/**
 * `--left --release-mute`: take back what the mutes of this machine's runs
 * that ended left assigned in the org. Nothing ended, it reaches no org.
 * Else the org is typed — a production org, one that will not say what it
 * is, or another org than the journals', refused, nothing deleted —, the
 * user the session signs in as asked; the mutes made as that user are said,
 * another user's named for that user's alias, and the alias asked for unless
 * `--yes`. Then the leases said, and they alone, are released by the lease's
 * own rules ({@link releaseEndedMutes}), under each journal's lock. A lease
 * that holds, and what it needs, is never touched; a run of another machine
 * is not seen, and that is said before the question. The release is added to
 * this machine's audit trail as a write: counts alone.
 */
export async function releaseMuteMain(args: CliArgs, deps: LeftDeps = sfDeps()): Promise<void> {
  const given = args.org as string;
  // A username is never printed: the lines name the org <alias>.
  const alias = given.includes('@') ? '<alias>' : given;
  const label = alias === '<alias>' ? 'the org' : alias;
  const say = (line: string): void => {
    (args.json ? process.stderr : process.stdout).write(`${saidLine(line)}\n`);
  };
  const json = (body: Record<string, unknown>): void => {
    if (args.json) {
      process.stdout.write(
        `${JSON.stringify({ tool: 'sandforge-audit', mode: 'release-mute', org: alias, ...body }, null, 2)}\n`,
      );
    }
  };
  const refused = (refusal: MuteRefusal): never => {
    process.stderr.write(`${refusedLine(refusal)}\n`);
    json({ refused: withComeBack(refusal) });
    process.exit(FAILED_EXIT);
  };
  let organizationId: string | undefined;
  let why = 'sf gave none';
  try {
    organizationId = await deps.organizationIdOf(given);
  } catch (err: unknown) {
    why = err instanceof Error ? (err.message.split('\n')[0] ?? '') : String(err);
  }
  if (organizationId === undefined) {
    refused({
      code: 'MUTE_FAILED',
      message:
        `sf could not give the Organization Id of ${label} (${why}), which its mutes are filed ` +
        'under. Nothing was read in the org or deleted.',
    });
    return;
  }
  const dir = deps.muteLeasesDir();
  const checks = deps.checks ? { checks: deps.checks } : {};
  const peeked = await peekMuteLeases(dir, organizationId, checks);
  const ended = peeked.leases.filter(
    (lease) => !lease.live && (lease.created.length > 0 || lease.assigning),
  );
  const holding = peeked.leases.filter((lease) => lease.live);
  const unread = [...new Set(peeked.unread)].map(
    (reason) =>
      `A journal of the mute leases in ${dir} does not read (${reason}): what it names is not taken back.`,
  );
  for (const line of unread) say(line);
  const holdingLine =
    holding.length > 0
      ? [
          `${holding.length} run(s) of this machine mute ${label} now: never touched, each takes ` +
            'its own back as it ends.',
        ]
      : [];
  if (ended.length === 0) {
    say(
      `No mute of a run of this machine that ended left anything assigned in ${label}, as it keeps them in ${dir}.`,
    );
    for (const line of holdingLine) say(line);
    json({ released: [], kept: holding.length, failed: unread });
    if (unread.length > 0) endWith(PARTIAL_EXIT);
    return;
  }

  let reached: { org: MuteOrg; username: string };
  try {
    reached = await (deps.muteOrgOf ?? (sfDeps().muteOrgOf as NonNullable<LeftDeps['muteOrgOf']>))(
      given,
    );
  } catch (err: unknown) {
    refused({
      code: 'MUTE_FAILED',
      message: `${label} could not be reached (${err instanceof Error ? err.message.split('\n')[0] : String(err)}). Nothing was deleted.`,
    });
    return;
  }
  // Typed before the question: what would be refused is said, never asked about.
  const refusal = await endedMutesRefusal(reached.org, organizationId);
  if (refusal !== undefined) {
    refused(refusal);
    return;
  }
  // A mute's assignments are taken back from the session of the user it was
  // made as: another user's session read the look-up of them as finding
  // nothing, and its deletes as of assignments gone.
  let userId: string;
  try {
    userId = (await reached.org.identity()).user_id;
  } catch (err: unknown) {
    refused({
      code: 'MUTE_FAILED',
      message:
        `${label} would not say which user the session signs in as (${err instanceof Error ? err.message.split('\n')[0] : String(err)}): ` +
        "a mute's assignments are taken back from the session of its own user. Nothing was deleted.",
    });
    return;
  }
  const own = (lease: { userId: string }): boolean =>
    lease.userId.slice(0, 15) === userId.slice(0, 15);
  const mine = ended.filter(own);
  const others = ended.filter((lease) => !own(lease));
  const otherLines = others.map(
    (lease) =>
      `  ${lease.runId}  muted ${minute(lease.acquiredAt)}: muted as another user: run it with ` +
      'the alias that signs in as that user',
  );
  const named = (list: ReadonlyArray<{ runId: string; acquiredAt: string }>) =>
    list.map(({ runId, acquiredAt }) => ({ runId, acquiredAt }));
  if (mine.length === 0) {
    say(
      `What the mutes of this machine's runs that ended left assigned in ${label}, as it keeps them in ${dir}:`,
    );
    for (const line of otherLines) say(line);
    say('None was made as the user the session signs in as: nothing was deleted.');
    json({ released: [], kept: holding.length, otherUser: named(others), failed: unread });
    endWith(PARTIAL_EXIT);
    return;
  }
  say(
    `What the mutes of this machine's runs that ended left assigned in ${label}, as it keeps them in ${dir}:`,
  );
  for (const lease of mine) {
    const sets = lease.sets.length > 0 ? lease.sets.join(', ') : 'nothing it named';
    say(
      `  ${lease.runId}  muted ${minute(lease.acquiredAt)}: ${sets}` +
        (lease.assigning
          ? '; and the set it was assigning as its process ended, looked up by user and set: had an admin assigned it to that user since, theirs goes with it'
          : ''),
    );
  }
  for (const line of otherLines) say(line);
  for (const line of holdingLine) say(line);
  say(`An assignment a run of this machine that mutes ${label} now needs stays assigned for it.`);
  say(
    `A run that mutes ${label} from another machine, a CI job or another ` +
      'SANDFORGE_MUTE_LEASES_DIR is not seen from here: one that counts on these assignments loses them.',
  );
  if (!args.yes) {
    const word = given.includes('@') ? 'the username --org names' : given;
    const answer = await (deps.ask ?? ((question: string) => typed(question)))(
      `Type ${word} to take them back:`,
    );
    if (answer !== given) {
      say('Nothing was deleted: what was typed is not the org --org names.');
      json({ declined: true, released: [], kept: holding.length, failed: unread });
      endWith(FAILED_EXIT);
      return;
    }
  }
  // What was said before the question is all that may go: a lease that ended
  // while it waited stays, and is said.
  const answer = await releaseEndedMutes(reached.org, organizationId, {
    dir,
    ...checks,
    announced: named(mine),
  });
  if ('refused' in answer) {
    refused(answer.refused);
    return;
  }
  for (const released of answer.released) {
    for (const line of releasedLines(released, label)) say(line);
  }
  for (const lease of answer.endedSince) {
    say(
      `  ${lease.runId}: ended since this list was said: run --release-mute again to take it back`,
    );
  }
  for (const failed of answer.failed) say(`  not taken back: ${failed}`);
  const takenBack = answer.released.reduce((sum, one) => sum + one.takenBack.length, 0);
  const notTakenBack = answer.released.reduce((sum, one) => sum + one.notTakenBack.length, 0);
  const partial =
    notTakenBack > 0 ||
    answer.failed.length > 0 ||
    unread.length > 0 ||
    answer.otherUser.length > 0 ||
    answer.endedSince.length > 0;
  say(
    `Taken back: ${takenBack} assignment(s) of ${answer.released.length} mute(s) that ended` +
      (notTakenBack > 0 ? `; ${notTakenBack} not taken back` : '') +
      '.',
  );
  if (takenBack > 0 || notTakenBack > 0) {
    auditCliRun(
      {
        action: 'cleanup_delete',
        module: 'mute',
        operationId: `sandforge-audit-release-mute-${randomUUID()}`,
        orgId: organizationId,
        outcome: partial ? (takenBack > 0 ? 'partial' : 'failure') : 'success',
        objects: [
          {
            objectApiName: 'PermissionSetAssignment',
            created: 0,
            updated: 0,
            deleted: takenBack,
            failed: notTakenBack,
          },
        ],
        details: { leases: answer.released.length },
      },
      { target: { alias, username: reached.username } },
    );
  }
  json({
    released: answer.released,
    kept: answer.kept.length,
    otherUser: answer.otherUser,
    endedSince: answer.endedSince,
    failed: [...unread, ...answer.failed],
  });
  if (partial) endWith(PARTIAL_EXIT);
}

export async function main(argv: string[] = process.argv, deps?: LeftDeps): Promise<void> {
  const args = parseArgs(argv);
  if (args.left && args.releaseMute) return releaseMuteMain(args, deps);
  if (args.left) return leftMain(args, deps);
  const folder = auditTrailFolderOf();
  const warnings: string[] = [];
  const reader = diskAuditTrail(folder, (line) => warnings.push(line));
  const all = reader.read();
  // A file of the trail that is there and cannot be read is said, by its path
  // and why, and the command exits 1: it was taken for an empty trail, and
  // the command said no run was recorded, exit 0.
  const unread = reader.unread();
  for (const warning of warnings) {
    if (unread === undefined || !warning.includes(unread.file))
      process.stderr.write(`${saidLine(warning)}\n`);
  }
  if (unread !== undefined) {
    // Refused to this user: written by another one, often under sudo.
    const refused = unread.code === 'EACCES' || unread.code === 'EPERM';
    process.stderr.write(
      `${unread.file} could not be read (${unread.code}): the runs it holds are not listed.` +
        `${refused ? ' This user may not read it: give its ownership and its read right back to the user who runs sandforge.' : ''}\n`,
    );
    endWith(FAILED_EXIT);
  }
  const newestFirst = [...all]
    .reverse()
    .filter((entry) => args.org === undefined || namesOrg(entry, args.org));
  const page = pageOf(newestFirst, {
    ...(args.module !== undefined ? { module: args.module } : {}),
    limit: args.limit,
  });
  const trail = auditTrailFileOf(folder);

  if (args.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          tool: 'sandforge-audit',
          trail,
          ...(args.org !== undefined ? { org: args.org } : {}),
          ...(args.module !== undefined ? { module: args.module } : {}),
          total: page.total,
          entries: page.entries,
          ...(unread !== undefined ? { unread } : {}),
        },
        null,
        2,
      )}\n`,
    );
    return;
  }
  const of = [
    args.org !== undefined ? ` for ${args.org}` : '',
    args.module !== undefined ? ` by ${args.module}` : '',
  ].join('');
  if (page.total === 0) {
    if (unread !== undefined) return;
    process.stdout.write(
      `No run${of} is recorded in ${trail}. The runs of the VS Code panel are in ` +
        'Reports -> Audit trail.\n',
    );
    return;
  }
  process.stdout.write(
    `${page.entries.length} of the ${page.total} run(s) recorded${of}, as ${trail} keeps them, newest first:\n`,
  );
  for (const entry of page.entries) process.stdout.write(`${saidLine(runLine(entry))}\n`);
  if (page.total > page.entries.length) {
    process.stdout.write(`--limit ${page.total} lists them all.\n`);
  }
}

// `tsx` runs this file directly; the check keeps it silent under test.
if (process.argv[1]?.includes('sandforge-audit')) {
  holdOutputWhole();
  main()
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((err: unknown) => {
      process.stderr.write(`${saidThrown(err)}\n`);
      process.exit(1);
    });
}

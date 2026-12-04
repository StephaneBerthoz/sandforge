#!/usr/bin/env tsx
/**
 * sandforge-audit — the runs this machine's command line, MCP tools and
 * pipelines wrote to an org, as its audit trail keeps them; and with
 * `--left`, what they left there, as the stores of this machine keep it.
 *
 * Every command that writes adds its entry to the trail kept in `audit/` of
 * the journal folder (`auditTrail.ts`): what Reports lists in the editor,
 * beside the runs of the panel, which are kept in the editor's storage and
 * which this command cannot read. It reads that file and nothing else: no
 * org is contacted, nothing is written.
 *
 * An entry keeps what a run wrote, never what is still there. `--left` reads
 * the stores each module keeps of what its runs created — the run files of
 * the seeds and syncs, the journals of the clones, the Frozen loads, the
 * runs of `sandforge users`, the environments, the mutes —, joined by org
 * (`orgInventory.ts`), with the line that takes each run back. It asks sf
 * for the org's Organization Id, which those stores are filed under; only
 * `--recount` reads records, by their Ids, within `--max-requests`.
 *
 * Usage:
 *   pnpm exec tsx packages/extension/cli/sandforge-audit.ts --org TGT
 *   pnpm exec tsx packages/extension/cli/sandforge-audit.ts --org TGT --left --json
 *
 * Run from the repository root of a checkout, after pnpm install and
 * pnpm build:shared.
 */

import { chmodSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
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
import { journalDirOf } from './journalDir.js';
import { maxRequestsOf } from './dataopsVerify.js';
import type { Tool } from './sandforge.js';
import {
  auditTrailFileOf,
  auditTrailFolderOf,
  diskAuditTrail,
} from '../src/modules/audit/diskAuditTrail.js';
import { pageOf } from '../src/modules/audit/auditTrail.js';
import { orgReactionAuditWords } from '../src/modules/audit/orgReaction.js';
import {
  leavesSome,
  publicInventoryOf,
  readOrgInventory,
  type HeldInventory,
  type InventoryOrg,
} from '../src/modules/audit/orgInventory.js';
import {
  RECOUNT_DEFAULT_REQUESTS,
  recountInventory,
  recountRequestsOf,
} from '../src/modules/audit/inventoryRecount.js';
import { inventoryMarkdownOf } from '../src/modules/audit/inventoryMarkdown.js';
import { readLocalCopies } from '../src/modules/dataops/localCopies.js';
import type { OrgSession } from '../src/modules/dataops/RecordRemoval.js';
import { defaultMuteLeasesDir } from '../src/modules/forge/AutomationMuteLease.js';
import { INCLUDE_CHANGED_WORDS } from '../src/modules/forge/cloneRunRemovals.js';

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
                         takes it back (needs --org; --limit is not taken)
  --recount              with --left, read in the org the records it names, by
                         their Ids: present, changed since the run, or not found
  --max-requests <n>     with --recount, the most requests it sends   (default: ${RECOUNT_DEFAULT_REQUESTS})
  --out <file.md>        with --left, write the attestation there too, in Markdown,
                         its owner's alone: runs, objects, counts and dates, never an
                         Id, a path, a username or a value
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
the seeds and syncs by their run files, the clones by their journals, the
Frozen loads in ~/.sandforge-sas, the runs of sandforge users, the environments
not destroyed, with the runs they applied under them, and the permission set
assignments a mute made that no release took back, which the next run that
mutes the org takes back. It asks sf for the org's Organization Id, which those
stores are filed under, and reads no record; a run the org cannot be told of
is looked for under the alias alone, and said. An Autopilot copy keeps no Id of
what it created: it is listed apart, with the dry run of a cleanup of its day.
It is this machine's word: the runs of the VS Code panel, of another machine,
of a CI job or a teammate are not here, and a record deleted by hand since, or
a run taken back from a summary saved elsewhere, still reads as left. Only
--recount reads records, at most --max-requests requests, the newest runs
first; what it does not reach is said not recounted. It writes nothing to the
org, and nothing on this machine but --out.

Exit codes: 0 the trail was read, whatever it holds — with --left, nothing is
left; 1 a file of the trail is there and could not be read, named on stderr —
with --left, something is left; 2 a bad command line; 3 with --left, a store
could not be read, or --recount stopped at its budget, and nothing left was
found in what was read.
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
}

const FLAGS: CommandFlags = {
  switches: ['--json', '--left', '--recount'],
  values: ['--org', '--module', '--limit', '--max-requests', '--out'],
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
  const limit = Number(limitWord ?? '20');
  if (!Number.isInteger(limit) || limit < 1) refuse('--limit takes a whole number from 1.');
  const org = get('--org');
  if (left && org === undefined)
    refuse('--left lists what was left in one org: give --org <alias>.');
  const module = get('--module');
  const maxRequests = maxRequestsOf(maxWord);
  return {
    ...(org !== undefined ? { org } : {}),
    ...(module !== undefined ? { module } : {}),
    limit,
    json: args.includes('--json'),
    ...(left ? { left: true as const } : {}),
    ...(recount ? { recount: true as const } : {}),
    ...(maxRequests !== undefined ? { maxRequests } : {}),
    ...(out !== undefined ? { out } : {}),
  };
}

/** An org's own id, as Salesforce gives it: 15 or 18 letters and digits. */
const ORG_ID = /^00D[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;

/**
 * Whether an entry is of the org a line names: by the alias the entry named
 * it with, or by its own id, its fifteen first letters enough.
 */
export function namesOrg(entry: AuditLogEntry, org: string): boolean {
  if (entry.orgAlias === org) return true;
  return (
    ORG_ID.test(org) && entry.orgId !== undefined && entry.orgId.slice(0, 15) === org.slice(0, 15)
  );
}

/** What a run did, summed over its objects: "3 created · 1 failed, 2 object(s)". */
export function countsLine(entry: AuditLogEntry): string {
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
      ['failed', sum((o) => o.failed)],
    ] as const
  )
    .filter(([, count]) => count > 0)
    .map(([word, count]) => `${count} ${word}`);
  if (objects.length === 0) return 'nothing written';
  return `${said.length > 0 ? said.join(' · ') : 'nothing written'}, ${objects.length} object(s)`;
}

/**
 * The line of one run: when, from where, what, how it ended, the org and its
 * counts, and what the target did after it when its entry keeps that.
 */
export function runLine(entry: AuditLogEntry): string {
  const when = entry.timestamp.slice(0, 19).replace('T', ' ');
  const code = typeof entry.details['code'] === 'string' ? ` (${entry.details['code']})` : '';
  return [
    when,
    (entry.surface ?? 'panel').padEnd(8),
    entry.action.padEnd(18),
    `${entry.outcome ?? 'unknown'}${code}`.padEnd(10),
    entry.orgAlias ?? entry.orgId ?? '-',
    // What the target did after a command-line run, as its entry keeps it.
    `  ${countsLine(entry)}${orgReactionAuditWords(entry.orgReaction)}`,
  ].join(' ');
}

// ─── --left ──────────────────────────────────────────────────────────────────

/** What `--left` asks of the org and of this machine, a test's own in place of sf and the home folder. */
export interface LeftDeps {
  /** The Organization Id sf gives the alias or username: `sf org display`. */
  organizationIdOf: (org: string) => Promise<string | undefined>;
  /** A session on the org, for a recount. */
  sessionOf: (org: string) => Promise<Pick<OrgSession, 'query'>>;
  /** The Frozen sas folders read: `~/.sandforge-sas`. */
  sasDirs: () => string[];
  /** The folder of the mute leases' journals. */
  muteLeasesDir: () => string;
}

/** sf, and this user's folders. */
const LEFT_DEPS: LeftDeps = {
  organizationIdOf: async (org) => {
    const { loadOrg } = await import('./sfSession.js');
    return (await loadOrg(org)).orgId;
  },
  sessionOf: async (org) => {
    const { loadOrg, makeConn } = await import('./sfSession.js');
    const { orgSession } = await import('../src/modules/dataops/RecordRemoval.js');
    return orgSession(makeConn(await loadOrg(org)), 'inventory recount');
  },
  sasDirs: () => [join(homedir(), '.sandforge-sas')],
  muteLeasesDir: () => defaultMuteLeasesDir(),
};

/** A placeholder of a line, `<alias>`, typed as it is. */
const PLACEHOLDER = /^<[^<>\s]+>$/;

/** The line a command takes a run back with, as this machine runs it. */
export function takeBackLine(command: NonNullable<InventoryTakeBack['command']>): string {
  const words = command.words.map((word) => (PLACEHOLDER.test(word) ? word : typedWord(word)));
  return `${commandOf(command.tool as Tool)} ${words.join(' ')}`;
}

/** What a row's state says, in words. */
const STATE_WORDS: Readonly<Record<InventoryRow['state'], string>> = {
  ended: 'ended',
  unfinished: 'stopped as it wrote',
  running: 'running now: never taken back while it runs',
  beforeRefresh: 'written before the refresh of the sandbox, which took its records',
};

/** A date to the minute, by this machine's clock. */
function minute(at: string | undefined): string {
  return at !== undefined ? at.slice(0, 16).replace('T', ' ') : '-';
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
  if (row.objects.length > 0) lines.push(`${pad}left: ${leftWords(row)}`);
  if (row.restoreLeft) lines.push(`${pad}written over, values not given back: ${row.restoreLeft}`);
  if (row.undeleteLeft)
    lines.push(`${pad}deleted, not brought back from the recycle bin: ${row.undeleteLeft}`);
  if (row.lastRemoval) {
    lines.push(
      `${pad}its last removal ended ${row.lastRemoval.status}, ${row.lastRemoval.kept} change(s) kept`,
    );
  }
  if (row.resources) {
    lines.push(
      `${pad}resources: ${row.resources.map((resource) => `${resource.name} (${resource.kind}, ${resource.status})`).join(', ')}`,
    );
  }
  for (const run of row.runs ?? []) lines.push(...rowLines(run, org, `${pad}↳ `));
  const take = row.takeBack;
  if (take.command) {
    lines.push(`${pad}take back: ${takeBackLine(take.command)}`);
    if (take.command.tool === 'env')
      lines.push(`${pad}  from the folder of the sandforge.yaml of ${row.runId}`);
    if (take.command.tool === 'frozen')
      lines.push(`${pad}  --config naming the Frozen configuration the load was made from`);
    if (take.command.tool === 'users')
      lines.push(`${pad}  a removal of users reads the org itself: never recounted here`);
    if (take.command.tool === 'clone' && take.command.words.includes('--include-changed'))
      lines.push(`${pad}  --include-changed: ${INCLUDE_CHANGED_WORDS}`);
  } else if (take.page) {
    lines.push(`${pad}take back: in the VS Code panel, its ${take.page} page`);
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
  lines.push(
    leaving.length === 0
      ? `Nothing left in ${org}, as this machine keeps it.`
      : `Left: ${leaving.length} run(s), ${records} record(s).`,
  );
  const before = inventory.rows.filter((row) => row.state === 'beforeRefresh').length;
  if (before > 0) {
    lines.push(
      `${before} run(s) wrote to the org before its refresh, which took their records: nothing of them is left.`,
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
      `Not read: ${store.store} in ${store.folder} (${store.reason}): what it holds is not listed.`,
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

/** A row as `--json` prints it: its take-back as a line, never as words. */
function jsonRow(row: InventoryRow): Record<string, unknown> {
  const { takeBack, runs, ...rest } = row;
  return {
    ...rest,
    ...(runs ? { runs: runs.map(jsonRow) } : {}),
    takeBack: takeBack.command
      ? { line: takeBackLine(takeBack.command) }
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
 * what was read, and something was not; 0 nothing left.
 */
export function leftExitCode(inventory: OrgInventory): number {
  if (inventory.rows.some(leavesSome)) return FAILED_EXIT;
  if (inventory.unread.length > 0 || inventory.recount?.stoppedByBudget) return PARTIAL_EXIT;
  return 0;
}

/** `--left`: see {@link HELP}. */
export async function leftMain(args: CliArgs, deps: LeftDeps = LEFT_DEPS): Promise<void> {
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
        `sf could not give the Organization Id of ${alias} (${err instanceof Error ? err.message.split('\n')[0] : String(err)}).\n`,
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
  const trail = diskAuditTrail(auditTrailFolderOf(), () => undefined);
  const localCopies = await readLocalCopies(
    { names: org.names, organizationIds: organizationId !== undefined ? [organizationId] : [] },
    { journalRoot: journal },
  );
  let held: HeldInventory = await readOrgInventory(org, {
    journalRoot: journal,
    sasDirs: deps.sasDirs(),
    muteLeasesDir: deps.muteLeasesDir(),
    trail: [...trail.read()].reverse(),
    localCopies,
  });
  if (args.module !== undefined)
    held = { ...held, rows: held.rows.filter((row) => row.module === args.module) };
  if (args.recount) {
    const maxRequests = args.maxRequests ?? RECOUNT_DEFAULT_REQUESTS;
    const needed = recountRequestsOf(held);
    process.stderr.write(
      `Recounting in ${alias}: about ${Math.min(needed, maxRequests)} request(s)${needed > maxRequests ? ` of the ${needed} it would take` : ''}, read only.\n`,
    );
    held = await recountInventory(held, await deps.sessionOf(named ?? given), { maxRequests });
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
    for (const line of leftLines(inventory, label, journal)) process.stdout.write(`${line}\n`);
    if (args.out !== undefined) process.stdout.write(`The attestation is in ${args.out}.\n`);
  }
  endWith(leftExitCode(inventory));
}

export async function main(argv: string[] = process.argv, deps?: LeftDeps): Promise<void> {
  const args = parseArgs(argv);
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
      process.stderr.write(`${warning}\n`);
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
  for (const entry of page.entries) process.stdout.write(`${runLine(entry)}\n`);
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
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    });
}

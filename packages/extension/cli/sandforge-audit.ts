#!/usr/bin/env tsx
/**
 * sandforge-audit — the runs this machine's command line, MCP tools and
 * pipelines wrote to an org, as its audit trail keeps them.
 *
 * Every command that writes adds its entry to the trail kept in `audit/` of
 * the journal folder (`auditTrail.ts`): what Reports lists in the editor,
 * beside the runs of the panel, which are kept in the editor's storage and
 * which this command cannot read. It reads that file and nothing else: no
 * org is contacted, nothing is written.
 *
 * Usage:
 *   pnpm exec tsx packages/extension/cli/sandforge-audit.ts --org TGT
 *   pnpm exec tsx packages/extension/cli/sandforge-audit.ts --org TGT --module seed --json
 *
 * Run from the repository root of a checkout, after pnpm install and
 * pnpm build:shared.
 */

import type { AuditLogEntry } from '@sandforge/shared';
import { refuseUnreadArguments, type CommandFlags } from './commandLine.js';
import { holdOutputWhole } from './wholeOutput.js';
import { endWith, FAILED_EXIT } from './exitCodes.js';
import {
  auditTrailFileOf,
  auditTrailFolderOf,
  diskAuditTrail,
} from '../src/modules/audit/diskAuditTrail.js';
import { pageOf } from '../src/modules/audit/auditTrail.js';
import { orgReactionAuditWords } from '../src/modules/audit/orgReaction.js';

const HELP = `sandforge audit — list the runs that wrote to an org from this machine's command line.

Examples (DEV stands for the sf alias of your org):
  pnpm exec tsx packages/extension/cli/sandforge-audit.ts --org DEV
  pnpm exec tsx packages/extension/cli/sandforge-audit.ts --org DEV --module seed --limit 50
  pnpm exec tsx packages/extension/cli/sandforge-audit.ts --org DEV --json

Usage:
  pnpm exec tsx packages/extension/cli/sandforge-audit.ts [--org <alias>] [options]

Options:
  --org <alias>          the runs of that org alone: the alias its entries name,
                         or its own id, 15 or 18 characters
  --module <name>        the runs of that module alone: seed, sync, forge,
                         autopilot, dataops, frozen, checkpoint…
  --limit <n>            the newest n runs                      (default: 20)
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

Reads the trail on disk and nothing else: no org is contacted, nothing is
written.

Exit codes: 0 the trail was read, whatever it holds; 1 a file of the trail is
there and could not be read, named on stderr; 2 a bad command line.
`;

/** Everything the command line settled. */
export interface CliArgs {
  org?: string;
  module?: string;
  limit: number;
  json: boolean;
}

const FLAGS: CommandFlags = { switches: ['--json'], values: ['--org', '--module', '--limit'] };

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
  const limitWord = get('--limit') ?? '20';
  const limit = Number(limitWord);
  if (!Number.isInteger(limit) || limit < 1) refuse('--limit takes a whole number from 1.');
  const org = get('--org');
  const module = get('--module');
  return {
    ...(org !== undefined ? { org } : {}),
    ...(module !== undefined ? { module } : {}),
    limit,
    json: args.includes('--json'),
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

export async function main(argv: string[] = process.argv): Promise<void> {
  const args = parseArgs(argv);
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

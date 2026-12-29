/**
 * `sandforge dataops copies`: what this machine keeps in clear of an org's
 * records — the snapshots of `sandforge dataops` and `sandforge backup`, those
 * of an environment's mask resource, the checkpoints and the journals of
 * their rewinds —, each with when it was taken, its records and objects, its
 * folder, and the line that deletes it.
 *
 * An erasure and a masking verified from the panel name these copies; a
 * terminal had no word for them, and each store's own listing knew nothing of
 * the others. It reads this machine's folders alone and reaches no org:
 * the org is the one `--org` names as the stores recorded it. It writes and
 * deletes nothing. The editor's own backups are kept in its storage, which a
 * terminal does not read: its DataOps panel lists them.
 */

import { resolve } from 'node:path';
import type { LocalCopiesFound, LocalCopy } from '@sandforge/shared';
import {
  journalRootOf,
  orgNamesOfLine,
  readLocalCopies,
  snapshotStoreOf,
} from '../src/modules/dataops/localCopies.js';
import { goneWords } from '../src/modules/dataops/recordsGone.js';
import { SF_ALIAS_RE, unreadArgument, type CommandFlags } from './commandLine.js';
import { commandOf, typedWord } from './invocation.js';

/** What `copies` reads after its command. */
export const COPIES_FLAGS: CommandFlags = {
  words: 1,
  switches: ['--json'],
  values: ['--org', '--before', '--store'],
};

/** What the line of `copies` settled. */
export interface CopiesArgs {
  /** The org as the stores know it: an alias, a username, or its Organization Id. */
  org: string;
  /** Only the copies taken up to this instant. */
  before?: string;
  /** The store of `sandforge dataops` and `sandforge backup` read in place of the default one. */
  storeDir?: string;
  json: boolean;
}

/** Where a command writes. */
export interface CopiesIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/** An instant as `--before` takes it: a date and a time, with its offset or Z. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Read the line of `copies`, or refuse it through `refuse`, which ends the
 * command with exit 2.
 */
export function parseCopiesArgs(
  args: readonly string[],
  refuse: (message: string) => never,
): CopiesArgs {
  const unread = unreadArgument(args, COPIES_FLAGS);
  if (unread !== undefined) refuse(`${unread} Run with --help.`);
  const get = (flag: string): string | undefined => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const org = get('--org');
  if (org === undefined) {
    refuse(
      'copies needs --org <alias|username|00D…>: the org whose copies it names. Run with --help.',
    );
  }
  if (!SF_ALIAS_RE.test(org)) refuse(`Not an alias, a username or an Organization Id: "${org}"`);
  const before = get('--before');
  if (before !== undefined && (!INSTANT.test(before) || Number.isNaN(Date.parse(before)))) {
    refuse(`Not an instant: "${before}". Give one as 2026-11-20T10:00:00Z.`);
  }
  const store = get('--store');
  return {
    org,
    ...(before !== undefined ? { before: new Date(Date.parse(before)).toISOString() } : {}),
    ...(store !== undefined ? { storeDir: resolve(store) } : {}),
    json: args.includes('--json'),
  };
}

/** What a terminal names the copies' kinds by. */
const KIND_WORDS: Record<LocalCopy['kind'], string> = {
  backup: "editor's backup",
  snapshot: 'snapshot',
  environment: "environment's snapshot",
  checkpoint: 'checkpoint',
  rewind: "rewind's journal",
};

/**
 * The line that deletes a copy, where a command deletes it alone: a
 * snapshot's `sandforge backup --delete`, a checkpoint's `sandforge
 * checkpoint delete`, its rewinds' journals with it.
 *
 * @param defaultStore - The store `sandforge backup` reads when its line names none.
 */
export function deleteLineOf(
  copy: LocalCopy,
  org: string,
  defaultStore: string,
): string | undefined {
  if (copy.kind === 'snapshot') {
    const store =
      copy.folder !== undefined && copy.folder !== defaultStore
        ? ` --store ${typedWord(copy.folder)}`
        : '';
    return `${commandOf('backup')} --delete ${copy.id}${store}`;
  }
  if (copy.kind === 'checkpoint') {
    return `${commandOf('checkpoint')} delete --org ${org} --checkpoint ${copy.id}`;
  }
  return undefined;
}

/** How a copy goes, where no line of its own deletes it. */
function goesWith(copy: LocalCopy): string | undefined {
  if (copy.kind === 'rewind') return `deleted with checkpoint ${copy.checkpointId ?? '?'}`;
  if (copy.kind === 'environment' && copy.environment !== undefined) {
    return (
      `kept by resource ${copy.environment.resource} of environment ${copy.environment.name}: ` +
      "that environment's sandforge env destroy deletes it, or an apply once the resource is " +
      'gone from its file'
    );
  }
  return undefined;
}

/** What of a copy is no longer in its folder, in the words of `sandforge backup --list`. */
function goneOf(copy: LocalCopy): string | undefined {
  const what =
    copy.recordsGone?.join(', ') ??
    (copy.slicesGone ? `slice(s) ${copy.slicesGone.join(', ')}` : undefined);
  return what === undefined ? undefined : goneWords(what, copy.nothingLeft === true);
}

/** One copy, as a line. */
function copyLine(copy: LocalCopy): string {
  const what = [
    KIND_WORDS[copy.kind],
    copy.id,
    copy.takenAt ?? 'undated',
    ...(copy.records !== undefined ? [`${copy.records} record(s)`] : []),
    ...(copy.objects.length > 0 ? [copy.objects.join(', ')] : []),
    ...(copy.origin !== undefined ? [`(${copy.origin})`] : []),
  ];
  return `  ${what.join('  ')}`;
}

/** The answer of `--json`. */
export function copiesJson(
  args: CopiesArgs,
  found: LocalCopiesFound,
  defaultStore: string,
): Record<string, unknown> {
  return {
    tool: 'sandforge-dataops',
    command: 'copies',
    org: args.org,
    organizationIds: found.organizationIds,
    ...(found.before !== undefined ? { before: found.before } : {}),
    copies: found.copies.map((copy) => {
      const line = deleteLineOf(copy, args.org, defaultStore);
      return { ...copy, ...(line !== undefined ? { deleteLine: line } : {}) };
    }),
    unread: found.unread,
    notRead: ["the editor's backups, which its DataOps panel lists"],
  };
}

/**
 * Name what this machine keeps of the org: exit 0, whatever it finds; 3 when
 * a folder could not be read, whose copies the listing does not count.
 */
export async function runCopies(
  args: CopiesArgs,
  io: CopiesIo,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const journalRoot = journalRootOf(env);
  const defaultStore = snapshotStoreOf(journalRoot);
  const found = await readLocalCopies(
    orgNamesOfLine(args.org),
    { journalRoot, ...(args.storeDir !== undefined ? { snapshotStores: [args.storeDir] } : {}) },
    args.before,
  );
  if (args.json) {
    io.stdout(`${JSON.stringify(copiesJson(args, found, defaultStore), null, 2)}\n`);
    return found.unread.length > 0 ? 3 : 0;
  }
  const until = found.before !== undefined ? `, taken up to ${found.before}` : '';
  const lines = [
    `what this machine keeps in clear of ${args.org}${until}, read from ${journalRoot}` +
      `${args.storeDir !== undefined ? ` and ${args.storeDir}` : ''}, no org reached:`,
  ];
  if (found.organizationIds.length > 0) {
    lines.push(`  Organization Id(s): ${found.organizationIds.join(', ')}`);
  }
  if (found.copies.length === 0) {
    lines.push(
      `  no copy kept under ${args.org}. One kept under another alias is named by the ` +
        `org's Organization Id: --org 00D…`,
    );
  }
  for (const copy of found.copies) {
    lines.push(copyLine(copy));
    if (copy.folder !== undefined) lines.push(`    in ${copy.folder}`);
    const gone = goneOf(copy);
    if (gone !== undefined) lines.push(`    ${gone}`);
    const line = deleteLineOf(copy, args.org, defaultStore);
    if (line !== undefined) lines.push(`    delete: ${line}`);
    const goes = goesWith(copy);
    if (goes !== undefined) lines.push(`    ${goes}`);
  }
  for (const place of found.unread) {
    lines.push(`  not read: ${place.folder} (${place.reason}): its copies are not counted`);
  }
  lines.push(
    "  not read here: the editor's own backups, kept in its storage: its DataOps panel's " +
      'Backups tab lists and deletes them',
  );
  io.stdout(`${lines.join('\n')}\n`);
  return found.unread.length > 0 ? 3 : 0;
}

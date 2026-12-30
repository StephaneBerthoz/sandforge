/**
 * The attestation of what SandForge left in an org, in Markdown: what
 * `sandforge audit --left --out <file.md>` writes, and Reports' "In this
 * org" exports. Something to attach to a ticket or a pull request, or to
 * hand an org back with.
 *
 * It names runs, objects, counts and dates, and how each run is taken back,
 * by its command or its page: never a record Id, an Organization Id, a
 * username, a path or a value. A command line's own take-back line names
 * the run's file: `sandforge audit --left` prints it, on this machine.
 */

import type {
  InventoryObject,
  InventoryRow,
  InventoryTakeBack,
  OrgInventory,
} from '@sandforge/shared';
import { loadsElsewhereWords } from './loadsElsewhere.js';
import { leavesSome } from './orgInventory.js';

/** What a row's state says, in a word. */
const STATE_WORDS: Readonly<Record<InventoryRow['state'], string>> = {
  ended: 'ended',
  unfinished: 'stopped as it wrote',
  running: 'running now',
  beforeRefresh: 'before the refresh, which deleted it',
};

/** The page of the panel a row is taken back from. */
const PAGE_WORDS: Readonly<Record<NonNullable<InventoryTakeBack['page']>, string>> = {
  seed: 'Seed page',
  sync: 'Sync page',
  forge: 'Forge page',
  frozen: 'Frozen Dataset page',
};

/** The verb of a tool a command line takes a run back with. */
const VERB_OF: Readonly<Record<string, string>> = {
  seed: 'sandforge seed --remove',
  sync: 'sandforge sync --remove',
  clone: 'sandforge clone --remove',
  frozen: 'sandforge frozen remove',
  users: 'sandforge users remove',
  env: 'sandforge env destroy',
  checkpoint: 'sandforge checkpoint replay --remove',
  audit: 'sandforge audit --left --release-mute',
};

/**
 * A cell, its backslashes, pipes and line breaks made harmless. The
 * backslashes go first: one left as it is would escape the pipe escaped after
 * it, and a text ending in one would close the cell it sits in.
 */
function cell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** A date to the minute, in UTC. */
function minute(at: string | undefined): string {
  if (at === undefined || !Number.isFinite(Date.parse(at))) return '-';
  return `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** What a row left, object by object, with what a recount found of each. */
function objectsWords(objects: readonly InventoryObject[]): string {
  return objects
    .map((object) => {
      const found = [
        object.present !== undefined ? `${object.present} present` : undefined,
        object.changedSince ? `${object.changedSince} changed since` : undefined,
        object.notFound ? `${object.notFound} not found` : undefined,
        object.notRecounted ? `${object.notRecounted} not recounted` : undefined,
      ].filter((word): word is string => word !== undefined);
      return `${object.objectApiName} ${object.left}${found.length > 0 ? ` (${found.join(', ')})` : ''}`;
    })
    .join(', ');
}

/** How a row is taken back, without the line that names its file. */
function takeBackWords(row: InventoryRow): string {
  const take = row.takeBack;
  if (take.none === 'running') return 'not while it runs';
  if (take.none === 'beforeRefresh') return 'nothing to delete';
  if (take.none === 'nextMute') return 'the next run that mutes this org';
  if (take.none === 'production') return 'hand, in the org itself: a production org';
  const ways = [
    ...(take.page ? [PAGE_WORDS[take.page]] : []),
    ...(take.command
      ? [`\`${VERB_OF[take.command.tool] ?? `sandforge ${take.command.tool}`}\``]
      : []),
  ];
  if (ways.length > 0) return ways.join(' or ');
  return row.kind === 'replay' ? 'no command: looked for by hand' : 'its environment';
}

/** The records a row leaves, summed. */
function recordsOf(row: Pick<InventoryRow, 'objects'>): number {
  return row.objects.reduce((sum, object) => sum + object.left, 0);
}

/** The table rows of a row, an environment's runs below it. */
function tableLines(row: InventoryRow, under = false): string[] {
  const extra = [
    row.restoreLeft ? `${row.restoreLeft} written over, values not given back` : undefined,
    row.undeleteLeft
      ? `${row.undeleteLeft} deleted, not brought back from the recycle bin`
      : undefined,
    row.relationsLeft
      ? `${row.relationsLeft} relation(s) of contacts it did not make, still holding what it filled`
      : undefined,
    row.resources
      ? `resources: ${row.resources.map((resource) => `${resource.name} (${resource.kind}, ${resource.status})`).join(', ')}`
      : undefined,
    row.lastRemoval
      ? `last removal ${row.lastRemoval.status}, ${row.lastRemoval.kept} kept`
      : undefined,
    // What may be left that no file counts: said by count, never by an Id.
    row.inFlightCall
      ? (row.inFlightCall.broke
          ? 'sent a call that broke once it was out, of '
          : 'stopped during a call of ') +
        `${row.inFlightCall.rows} ${row.inFlightCall.objectApiName} row(s)`
      : undefined,
    row.jobsUnanswered?.length
      ? `${row.jobsUnanswered.length} Bulk API job(s) not read back`
      : undefined,
    row.leftUncounted?.length ? `${row.leftUncounted.join(', ')}: count unknown` : undefined,
  ].filter((word): word is string => word !== undefined);
  const left = [objectsWords(row.objects), ...extra].filter((word) => word !== '').join('; ');
  return [
    `| ${cell(`${under ? '↳ ' : ''}${row.module}`)} | ${cell(row.surface ?? '-')} | ${cell(row.runId)} | ${minute(row.startedAt)} | ${cell(row.endedAt ? minute(row.endedAt) : STATE_WORDS[row.state])} | ${cell(STATE_WORDS[row.state])} | ${cell(left || '-')} | ${cell(under ? 'with its environment' : takeBackWords(row))} |`,
    ...(row.runs ?? []).flatMap((run) => tableLines(run, true)),
  ];
}

/**
 * The attestation of `inventory`, in Markdown.
 *
 * @param org - What the org is named by: its alias, or "the org"; never a username.
 */
export function inventoryMarkdownOf(inventory: OrgInventory, org: string): string {
  const leaving = inventory.rows.filter(leavesSome);
  const records = leaving.reduce((sum, row) => sum + recordsOf(row), 0);
  const running = inventory.rows.filter((row) => row.state === 'running').length;
  const lines = [
    `# What SandForge left in ${org}`,
    '',
    `As this machine keeps it on ${minute(inventory.readAt)}. Runs of other machines, CI jobs and teammates are not here.` +
      (inventory.panelRead
        ? ''
        : ' The runs of the VS Code panel, kept in its own storage, are not read here: Reports -> In this org lists them.') +
      (inventory.organizationIdKnown
        ? ''
        : ' The org’s Organization Id could not be read: the runs filed under it are not looked for.'),
    '',
    leaving.length === 0
      ? inventory.organizationIdKnown
        ? running > 0
          ? `**Nothing left was found** apart from ${running} run(s) running now: what they ` +
            'leave is known once they end.'
          : inventory.unread.length > 0
            ? '**Nothing left was found** in what was read: what was not is said below.'
            : '**Nothing left**, as this machine keeps it.'
        : '**Nothing found** under its name alone: what is filed under its Organization Id was not looked for.'
      : `**Left: ${leaving.length} run(s), ${records} record(s).**`,
  ];
  if (inventory.rows.length > 0) {
    lines.push(
      '',
      '| Module | Started from | Run | Began | Ended | State | Left | Deleted or given back by |',
      '|---|---|---|---|---|---|---|---|',
      ...inventory.rows.flatMap((row) => tableLines(row)),
    );
  }
  const recount = inventory.recount;
  if (recount) {
    lines.push(
      '',
      '## Recount in the org',
      '',
      `Read in the org on ${minute(recount.at)}: ${recount.requests} request(s), of ${recount.maxRequests} allowed.` +
        (recount.stoppedByBudget
          ? ' The budget ran out: what it did not read is counted not recounted.'
          : '') +
        (recount.failedObjects?.length
          ? ` The org would not read back ${recount.failedObjects.join(', ')}.`
          : '') +
        ' Not found is a record deleted, or out of the sight of the user it read as: no recycle bin is read.',
    );
  }
  if (inventory.notTracked.length > 0) {
    lines.push(
      '',
      '## Not tracked',
      '',
      'Runs that created records whose ids no store of this machine keeps: `sandforge cleanup --dry-run` names what was created since their day.',
      '',
      ...inventory.notTracked.map(
        (run) =>
          `- ${run.module} (${run.surface}), ${minute(run.at)}: created ${run.objects
            .map((object) => `${object.objectApiName} ${object.created}`)
            .join(', ')}`,
      ),
    );
  }
  const copies = inventory.localCopies;
  if (copies) {
    lines.push(
      '',
      '## Copies of the org kept on this machine',
      '',
      `${copies.checkpoints} checkpoint(s), ${copies.rewinds} rewind journal(s), ${copies.snapshots} snapshot(s), ` +
        `${copies.backups} backup(s), ${copies.environments} environment snapshot(s).`,
    );
  }
  if (inventory.unread.length > 0) {
    lines.push(
      '',
      '## Not read',
      '',
      ...inventory.unread.map((store) =>
        store.loads
          ? `- ${store.store}: ${loadsElsewhereWords(store.loads, `${store.loads.lastAt.slice(0, 10)} UTC`)}`
          : `- ${store.store}: ${store.reason}`,
      ),
      '',
      'What these stores hold is not listed above.',
    );
  }
  return `${lines.join('\n')}\n`;
}

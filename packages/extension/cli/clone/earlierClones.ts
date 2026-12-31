/**
 * What a clone of the command line says, and asks, of the last clone between
 * the same two orgs that copied its records: read from the journals this
 * machine keeps, `forge-runs/` of the journal folder. In a module of its own
 * so that the clone only calls it.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  forgeRemovalPlanLeft,
  type EarlierCopies,
  type ForgeConfig,
  type ForgeGraph,
} from '@sandforge/shared';
import { countInTargetOver, type CountInTarget } from '../../src/core/common/earlierCopies.js';
import { extractErrorMessage } from '../../src/core/common/extractErrorMessage.js';
import type { PagedReads } from '../../src/core/common/soqlQueryHelper.js';
import { sameAuditOrg } from '../../src/modules/audit/auditOrgKeys.js';
import {
  journalRemovalPlan,
  readEarlierRemovals,
  removalsPath,
  runKey,
} from '../../src/modules/forge/cloneRunRemovals.js';
import { earlierCloneCopies, type KeptClone } from '../../src/modules/forge/earlierClones.js';
import type { ForgeWriteBoundary } from '../../src/modules/forge/ForgeExecutor.js';
import { RUN_CANCELLED } from '../../src/modules/forge/forgeAudit.js';
import { nodeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import { headOrSaid, saySetupUnread } from '../../src/modules/forge/journalUnread.js';
import { organizationIdOfJournal } from '../removal/otherOrgWords.js';
import {
  earlierRunsUnreadLine,
  secondCopyLines,
  secondCopyStop,
  takeBackLine,
  type SecondCopyArgs,
} from '../secondCopyAsk.js';
import { QuestionInterrupted, type SecondCopyRefusal } from './stagingAsk.js';
import type { UpsertKeys } from './upsertKeys.js';

/** The two orgs of a clone, each by the name the line gives it and by its Organization Id. */
export interface ClonePair {
  source: string;
  /** Absent when the session does not say it: the name alone then tells the source. */
  sourceId?: string | undefined;
  target: string;
  targetId: string;
}

/** The text of a file, or nothing when there is none. */
async function textOf(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

/**
 * The clones kept under `journalDir` between the two orgs, newest first, each
 * read as it is asked for: the journal of a whole org names a million records.
 */
export async function* clonesBetween(
  journalDir: string,
  pair: ClonePair,
): AsyncGenerator<KeptClone> {
  const folder = join(journalDir, 'forge-runs');
  const journals = nodeRunJournal(journalDir, { readOnly: true });
  const names = await readdir(folder).catch((err: unknown) => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  });
  const heads: Array<{ path: string; startedAt: string }> = [];
  for (const name of names.filter((file) => file.endsWith('.ndjson'))) {
    const path = join(folder, name);
    const head = await headOrSaid(journals, path);
    if (!head || !sameAuditOrg(organizationIdOfJournal(head), pair.targetId)) continue;
    saySetupUnread(path, head);
    if (!head.resume) continue;
    const { sourceOrgId, sourceSalesforceOrgId } = head.resume;
    // By its Organization Id where both are known: an alias names another org
    // once a scratch org is made again, and an org has more than one name.
    const sameSource =
      sourceSalesforceOrgId !== undefined && pair.sourceId !== undefined
        ? sameAuditOrg(sourceSalesforceOrgId, pair.sourceId)
        : sourceOrgId === pair.source;
    if (sameSource) heads.push({ path, startedAt: head.startedAt });
  }
  heads.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  for (const { path, startedAt } of heads) {
    const read = await journals.readAt(path, 'all');
    if (!read) continue;
    const plan = journalRemovalPlan(read);
    const removals = readEarlierRemovals(await textOf(removalsPath(path)), runKey(plan));
    // A removal that went through it looked for them, and said what it left,
    // but for a job the org was still writing.
    const earlier = 'refusal' in removals ? undefined : removals.earlier;
    const lookedFor = earlier !== undefined && (earlier.jobsUnderway ?? []).length === 0;
    const unanswered = lookedFor ? [] : journals.rowsUnansweredAt(path);
    yield {
      startedAt,
      takeBack: takeBackLine('clone', path, pair.target, unanswered.length > 0),
      unanswered,
      left: forgeRemovalPlanLeft({
        objects: plan,
        removalLeft: earlier?.removalLeft,
      }),
      tables: [read.remap.table],
      filters: read.resume?.startedWith?.config.objectSoqlFilters,
    };
  }
}

/** What the clone knows of itself once its line is read. */
export interface CloneAsked {
  args: SecondCopyArgs & {
    source: string;
    target: string;
    json: boolean;
    yes: boolean;
    dryRun: boolean;
    rehearse: boolean;
    resume?: string | undefined;
    tables?: ReadonlyArray<{ objectApiName: string }> | undefined;
  };
  journalDir: string;
  /** The Organization Ids of the two orgs, those known. */
  sourceId: string | undefined;
  targetId: string | undefined;
  /** A clone of the whole org asks for every object it copies. */
  wholeOrg: boolean;
  graph: Pick<ForgeGraph, 'nodes'>;
  config: Pick<ForgeConfig, 'objectSoqlFilters'>;
  /** What `--upsert` matches the target's records by. */
  upsertKeys: Pick<UpsertKeys, 'keys'> | undefined;
  target: PagedReads;
}

/** Looks for the last clone of the same records, says it, and refuses or asks. */
export class SecondClone {
  private copies: EarlierCopies | undefined;
  private readonly count: CountInTarget;

  constructor(private readonly clone: CloneAsked) {
    this.count = countInTargetOver(clone.target);
  }

  /**
   * Look for it, before the gate prices the run: what it asks of the target is
   * among what the run sent before.
   *
   * @returns What to say of it now; what stops the run, {@link refusals} says.
   */
  async look({ objects }: Pick<ForgeWriteBoundary, 'objects'>): Promise<string[]> {
    const { args, journalDir, sourceId, targetId, graph, wholeOrg } = this.clone;
    // A rehearsal keeps nothing, and a run taken up again was asked as it began.
    if (args.rehearse || args.resume !== undefined || targetId === undefined) return [];
    const roots = new Set(
      (args.tables ?? graph.nodes.filter(({ level }) => level === 0)).map(
        ({ objectApiName }) => objectApiName,
      ),
    );
    const matched = new Set(this.clone.upsertKeys?.keys.map(({ objectApiName }) => objectApiName));
    const pair = { source: args.source, sourceId, target: args.target, targetId };
    try {
      this.copies = await earlierCloneCopies(
        clonesBetween(journalDir, pair),
        {
          objects,
          asked: (name) => wholeOrg || roots.has(name),
          filters: this.clone.config.objectSoqlFilters,
          matched: (name) => matched.has(name),
        },
        this.count,
      );
    } catch (err: unknown) {
      const journals = `the journals of ${join(journalDir, 'forge-runs')}`;
      return [
        earlierRunsUnreadLine('clones', { path: journals, reason: extractErrorMessage(err) }),
      ];
    }
    return secondCopyLines(this.copies, { ...args, name: 'clone' });
  }

  /**
   * The refusals of the clone with this one after them, or its question put
   * when there are none.
   *
   * @throws {QuestionInterrupted} When a Ctrl-C came while the question waited.
   */
  async refusals<Refusal extends { code: string; message: string }>(
    others: readonly Refusal[],
    stopped: AbortSignal,
  ): Promise<Array<Refusal | SecondCopyRefusal>> {
    const { args } = this.clone;
    const stop = await secondCopyStop(
      this.copies,
      { ...args, name: 'clone' },
      {
        // --yes answers for the clone's own question, never for this one.
        json: args.json || args.yes,
        dryRun: args.dryRun,
        refused: others.length > 0,
        stopped,
      },
    );
    if (stop?.code === RUN_CANCELLED) throw new QuestionInterrupted();
    return stop ? [...others, stop] : [...others];
  }

  /** What the summary gives of it under `earlierCopies`. */
  json(): { earlierCopies?: EarlierCopies } {
    return this.copies ? { earlierCopies: this.copies } : {};
  }
}

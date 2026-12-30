/**
 * The clones kept here that wrote to an org, from the history and the plans
 * kept of the runs it dropped, for the sweep of another run and for what the
 * target holds of a call no answer came for: each with what it created, read
 * from its journal for a run past the bound that wrote in the window asked
 * for. A journal gone leaves such a run to count by when it wrote, its records
 * unnamed: while the entry held no ids it counted for nothing, and what it
 * wrote read as tied to nothing. With the calls each left open, and the clones
 * no history holds yet (`clonesBeside.ts`).
 */

import {
  forgeRunCreatedRecords,
  type ForgeExecutionResult,
  type ForgeRemovalPlan,
  type ForgeWrittenBetween,
} from '@sandforge/shared';
import { clonesBeside } from '../../modules/forge/clonesBeside.js';
import type { ForgeRemovalPlanStore } from '../../modules/forge/ForgeRemovalPlanStore.js';
import type { ForgeRunJournal } from '../../modules/forge/ForgeRunJournal.js';
import { plansRead } from '../../modules/forge/runsNotRead.js';
import { inSweepWindow, type LocalRun } from './removalSweep.js';

/** Where the clones are kept. */
export interface ClonesKept {
  history: readonly ForgeExecutionResult[];
  plans: Pick<ForgeRemovalPlanStore, 'list' | 'unreadPlans'> | undefined;
  journals: Pick<ForgeRunJournal, 'openCallsAt' | 'pathOf' | 'idsOf'> | undefined;
}

/**
 * When a run wrote, in epoch milliseconds: the target's dates where the run
 * kept them, from when it was recorded back by how long it took otherwise.
 */
function spanOf(run: Pick<ForgeRemovalPlan, 'writtenBetween' | 'timestamp' | 'duration'>): {
  from: number;
  to: number;
} {
  const first = Date.parse(run.writtenBetween?.first ?? '');
  const last = Date.parse(run.writtenBetween?.last ?? '');
  if (Number.isFinite(first) && Number.isFinite(last)) return { from: first, to: last };
  const recorded = Date.parse(run.timestamp);
  return { from: recorded - Math.max(0, run.duration), to: recorded };
}

/**
 * What a part of a clone created, as its journal keeps it. A journal gone, or
 * a line of it that does not read, may have named records nothing else does.
 */
async function createdInJournal(
  journals: ClonesKept['journals'],
  { journalId, part }: { journalId?: string; part?: number },
): Promise<Pick<LocalRun, 'ids' | 'idsUntold' | 'action'>> {
  const read =
    journalId === undefined || part === undefined
      ? undefined
      : await journals?.idsOf(journalId, part).catch(() => undefined);
  const created = read
    ? forgeRunCreatedRecords({
        idRemapTable: read.table,
        idRemapExisting: read.existing,
        idRemapCreated: read.createdByObject,
        ...(read.unattributed ? { unattributed: read.unattributed } : {}),
      })
    : [];
  return {
    ids: created.flatMap(({ ids }) => ids),
    ...(read && !read.linesUnread ? {} : { idsUntold: true, action: 'forge_execute' }),
  };
}

/**
 * @param written - When the run they are told to wrote: the journal of a clone of that time alone is read.
 * @param except - That run, by its `forgeId`, when it is a clone.
 */
export async function clonesOn(
  targetOrgId: string | undefined,
  written: ForgeWrittenBetween | undefined,
  { history, plans: store, journals }: ClonesKept,
  except?: string,
): Promise<LocalRun[]> {
  const { plans, notRead } = await plansRead(store, targetOrgId, except);
  const listed = new Set(history.map(({ forgeId }) => forgeId));
  const beside = clonesBeside([...history, ...plans], except, journals, (span) =>
    inSweepWindow(written, span),
  );
  const isOther = (clone: ForgeExecutionResult | ForgeRemovalPlan): boolean =>
    clone.forgeId !== except && clone.targetOrgId === targetOrgId;
  const told = async (
    clone: ForgeExecutionResult | ForgeRemovalPlan,
    created: ReadonlyArray<{ ids: readonly string[] }>,
    inJournal: { journalId?: string; part?: number } | undefined,
  ): Promise<LocalRun> => {
    const span = beside.spanOf(clone, spanOf(clone));
    if (!inJournal) return { ids: created.flatMap(({ ids }) => ids), ...span };
    if (!inSweepWindow(written, span)) return { ids: [], ...span };
    return { ...(await createdInJournal(journals, inJournal)), ...span };
  };
  const runs: LocalRun[] = [];
  for (const run of history.filter(isOther)) {
    const { journalId, journalPart: part } = run;
    runs.push(
      await (run.remapInJournal
        ? told(run, [], { journalId, part })
        : told(run, forgeRunCreatedRecords(run), undefined)),
    );
  }
  for (const plan of plans.filter(isOther)) {
    if (!listed.has(plan.forgeId)) runs.push(await told(plan, plan.objects, plan.inJournal));
  }
  return [...runs, ...notRead, ...beside.notListed(targetOrgId)];
}

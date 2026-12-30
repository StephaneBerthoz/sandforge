/**
 * The runs of this machine whose file or journal does not read, as the
 * records of a call no answer came for are told of them.
 *
 * Nothing says which org such a run wrote to, nor what. Passed over, it read
 * as no run at all: the same page imported again by a run whose file another
 * user of this machine owns left the records of one import, and the removal
 * of the first deleted what the second had written.
 */

import { readFileSync, statSync } from 'node:fs';
import type { LocalRun } from '../../bridge/handlers/removalSweep.js';
import type { ForgeRemovalPlan } from '@sandforge/shared';
import type { SyncRunCreations, SyncRunKept } from '../sync/SyncRunCreations.js';
import type { ForgeRemovalPlanStore } from './ForgeRemovalPlanStore.js';

/**
 * A run that does not read, as one that may have written at any time up to
 * when its file was last written, and for as long as a call runs past it: a run
 * writes its file before each of its calls goes.
 *
 * @param file - Its file, or the folder that keeps it when the folder is what
 *   does not read. Undefined when nothing says where it is kept.
 */
export function runNotRead(file?: string): LocalRun {
  return {
    ids: [],
    idsUntold: true,
    from: Number.NaN,
    to: lastWritten(file),
    lastCallUntold: true,
    outsideWindow: true,
    ...(file !== undefined ? { notRead: file } : {}),
  };
}

/** When a file was last written; not a number for a folder, which a line added to a file in it does not date. */
function lastWritten(file: string | undefined): number {
  if (file === undefined) return Number.NaN;
  try {
    const info = statSync(file);
    return info.isFile() ? info.mtimeMs : Number.NaN;
  } catch {
    return Number.NaN;
  }
}

/**
 * Files that tell of runs with no file here of their own — the notes of an org
 * (`storageWritten.ts`), the audit trail, the loads of the command line —, each
 * as a run when it is there and does not read.
 */
export function filesNotRead(files: ReadonlyArray<string | undefined>): LocalRun[] {
  return files.flatMap((file) =>
    file !== undefined && isThereUnread(file) ? [runNotRead(file)] : [],
  );
}

function isThereUnread(file: string): boolean {
  try {
    readFileSync(file);
    return false;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/** The runs a store keeps, and those of it that do not read. */
export async function keptRunsRead(
  store: Pick<SyncRunCreations, 'list'> | undefined,
): Promise<{ kept: SyncRunKept[]; notRead: LocalRun[] }> {
  if (!store) return { kept: [], notRead: [] };
  const notRead: LocalRun[] = [];
  try {
    return { kept: await store.list((file) => notRead.push(runNotRead(file))), notRead };
  } catch {
    return { kept: [], notRead: [runNotRead()] };
  }
}

/**
 * The plans kept of the clones a history dropped, and the clones of an org
 * whose plan does not read: each up to when its entry says it was recorded, or
 * its file was last written.
 *
 * @param except - The run they are told to, whose own plan is no run beside it.
 */
export async function plansRead(
  store: Pick<ForgeRemovalPlanStore, 'list' | 'unreadPlans'> | undefined,
  targetOrgId: string | undefined,
  except?: string,
): Promise<{ plans: ForgeRemovalPlan[]; notRead: LocalRun[] }> {
  if (!store) return { plans: [], notRead: [] };
  try {
    const plans = await store.list();
    const unread = (await store.unreadPlans()).filter(
      (plan) =>
        (plan.targetOrgId === undefined || plan.targetOrgId === targetOrgId) &&
        (plan.forgeId === undefined || plan.forgeId !== except),
    );
    const notRead = unread.map(({ file, timestamp }) => {
      const run = runNotRead(file);
      const recorded = Date.parse(timestamp ?? '');
      return Number.isFinite(recorded) ? { ...run, to: recorded } : run;
    });
    return { plans, notRead };
  } catch {
    return { plans: [], notRead: [runNotRead()] };
  }
}

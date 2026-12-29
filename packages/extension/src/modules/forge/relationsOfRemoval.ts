/**
 * What the panel's removal of a run takes of the relations of contacts the
 * target held whose empty fields the run filled: which they are, from the
 * run's history entry, the plan kept of it or its journal, and what the
 * target runs as they are emptied again (`relationsGivenBack.ts`).
 */

import type {
  ForgeExecutionResult,
  ForgeRelationFilled,
  ForgeRemovalPlan,
  ForgeRemovalSteps,
} from '@sandforge/shared';
import { forgeRunRelationsLeft } from '@sandforge/shared';
import { ACCOUNT_CONTACT_RELATION } from '../../core/common/platformRecords.js';
import type { OperationRequest } from '../../core/precheck/ProductionGuard.js';
import { DUPLICATE_SET_OBJECT } from './duplicateRecordSets.js';
import type { ForgeRunJournal } from './ForgeRunJournal.js';
import { laterDateOf } from './journalRecords.js';
import type { RelationsFilled } from './relationsGivenBack.js';

/** What a run keeps of the relations it filled: its history entry, or the plan kept of it. */
export type RunThatFilled = Partial<
  Pick<ForgeExecutionResult, 'directRelations' | 'undo' | 'journalId' | 'journalPart'> &
    Pick<ForgeRemovalPlan, 'relationsFilled'> & {
      inJournal: { journalId: string; part: number };
    }
>;

/**
 * Whether a removal of the run empties relations again: those its removals
 * left, or, `again`, every one it filled.
 */
export function givesRelationsBack(run: RunThatFilled, again: boolean): boolean {
  return forgeRunRelationsLeft(again ? { ...run, undo: undefined } : run) > 0;
}

/**
 * The relations a removal of the run sets out to empty again: every one the
 * run filled, those empty already told apart as they are read; none once a
 * removal gave them all back, unless `again`. A run whose entry names none of
 * them, or the first of them alone, has them read from its journal; undefined
 * when that is gone.
 */
export async function relationsToEmptyOf(
  run: RunThatFilled,
  journal: Pick<ForgeRunJournal, 'relationsFilledOf'> | undefined,
  again: boolean,
): Promise<readonly ForgeRelationFilled[] | undefined> {
  if (!givesRelationsBack(run, again)) return [];
  const filled = run.relationsFilled ?? run.directRelations?.filled;
  if (!filled || filled.relations.length >= filled.records) return filled?.relations ?? [];
  const journalId = run.inJournal?.journalId ?? run.journalId;
  const part = run.inJournal?.part ?? run.journalPart;
  if (journalId === undefined || part === undefined) return undefined;
  return await journal?.relationsFilledOf(journalId, part).catch(() => undefined);
}

/**
 * Those, as `removeRunRecords` is handed them: with when the run was
 * recorded, or, told by its journal alone, when the last of them went.
 * Nothing when there is none.
 */
export function relationsFilledIn(
  run: Pick<RunThatFilled, 'relationsFilled' | 'directRelations'> & { timestamp: string },
  relations: readonly ForgeRelationFilled[] = (run.relationsFilled ?? run.directRelations?.filled)
    ?.relations ?? [],
): RelationsFilled | undefined {
  if (relations.length === 0) return undefined;
  const { sentAt } = run.relationsFilled ?? run.directRelations?.filled ?? {};
  return { relations, recordedAt: new Date(laterDateOf(run.timestamp, sentAt) ?? run.timestamp) };
}

/**
 * The writes of a removal, step by step, for what the target runs as it
 * makes them: the relations it empties again, what it sets back to Draft,
 * what it deletes.
 */
export function removalStepsOf(
  removed: readonly string[],
  drafted: readonly string[],
  givesBack: boolean,
): ForgeRemovalSteps {
  return {
    ...(givesBack ? { giveBack: [ACCOUNT_CONTACT_RELATION] } : {}),
    setToDraft: drafted,
    delete: removed,
  };
}

/** What a removal takes of a run: how many of its records, its duplicate record sets, the relations it filled. */
export interface TakenOfARun {
  records: number;
  sets: boolean;
  relations: number;
}

/**
 * The write Production Guard judges a removal on: the delete of the run's
 * records, or of its sets, read again and their number unknown; for one that
 * only empties relations the run filled, that update.
 */
export function removalJudgedAs(
  taken: TakenOfARun & { objects: readonly string[] },
): Pick<OperationRequest, 'operation' | 'objectName' | 'recordCount'> {
  if (taken.records > 0) {
    return {
      operation: 'delete',
      objectName: taken.objects.join(', '),
      recordCount: taken.records,
    };
  }
  return taken.sets
    ? { operation: 'delete', objectName: DUPLICATE_SET_OBJECT, recordCount: 'unknown' }
    : {
        operation: 'update',
        objectName: ACCOUNT_CONTACT_RELATION,
        recordCount: taken.relations,
      };
}

/** What a removal is listed as while it runs; the sweep it asks for when it takes nothing of the run's. */
export function removalWords({ records, sets, relations }: TakenOfARun): string {
  if (records > 0) return `Removing ${records} record(s) a Forge run created`;
  if (sets) return 'Removing the duplicate record sets a Forge run’s records went in';
  return relations > 0
    ? `Emptying again what a Forge run filled of ${relations} relation(s)`
    : 'Sweeping what the target’s automation created during a Forge run';
}

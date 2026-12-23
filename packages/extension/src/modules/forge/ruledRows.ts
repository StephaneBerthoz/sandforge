/**
 * What a clone's gate and its writer hand each other of the rows a duplicate
 * rule refuses, sent again each on its own (`core/common/rowsSentAlone.ts`):
 * the objects a rule may block, the requests kept for them, and the write
 * that sends one.
 */

import type { ForgeGap } from '@sandforge/shared';
import { splitAllowanceAnswerOf } from '../../core/common/governorLimit.js';
import type { ForgeWriteGateAnswer, InsertResult } from './ForgeExecutor.js';

/** The write of a run that sends such a row (`insertAlone.ts`). */
export interface InsertsAlone {
  /**
   * Insert one record in a call of its own, whose refusal names the record a
   * duplicate rule matched. Optional: without it, a row such a rule refused
   * in a call of several stays refused.
   */
  insertAlone?: (
    orgId: string,
    objectName: string,
    record: Record<string, unknown>,
  ) => Promise<InsertResult>;
}

/**
 * The objects a duplicate rule of the target may refuse a record of, whatever
 * the run's header: those one blocks an insert of, and those one of whose
 * rules was not read. Read from the gaps of the target (`TargetGapReader`).
 */
export function objectsARuleMayBlock(gaps: readonly ForgeGap[]): Set<string> {
  return new Set(
    gaps
      .filter((gap) => gap.kind === 'duplicate_rule' && gap.detail?.['action'] !== 'allow')
      .map((gap) => gap.objectApiName),
  );
}

/**
 * What a gate's check of the target's requests hands the run: the smaller
 * calls it allows it past its estimate (`splitAllowanceAnswerOf`), and, apart,
 * the requests that estimate counted for the rows a duplicate rule refuses.
 * Taken off what the target has left and never given, those requests stopped
 * the very rows they were counted for: with 300 left for a run of 300, none
 * of its 200 was sent.
 */
export function allowanceAnswerOf(check: {
  readonly estimate: number;
  readonly remaining?: number;
  readonly parts?: { readonly duplicates?: number };
}): Pick<ForgeWriteGateAnswer, 'splitAllowance' | 'ruledRows'> {
  const ruledRows = check.parts?.duplicates ?? 0;
  return { ...splitAllowanceAnswerOf(check), ...(ruledRows > 0 ? { ruledRows } : {}) };
}

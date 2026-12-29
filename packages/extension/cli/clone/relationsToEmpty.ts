/**
 * What `sandforge clone --remove`, and its preview, take of the relations of
 * contacts the target held whose empty fields the run filled: emptied of them
 * again, none of them deleted (`relationsGivenBack.ts`); and what the target
 * runs as they are updated, asked beside what runs as records are deleted.
 */
import {
  removalBypassesOf,
  removalStepsBypassesOf,
  removalStepsWrites,
  type ForgeAutomationWrite,
  type ForgeRelationFilled,
  type ForgeRemovalSteps,
  type ForgeTargetAutomation,
} from '@sandforge/shared';
import { ACCOUNT_CONTACT_RELATION } from '../../src/core/common/platformRecords.js';
import type { EarlierRemovals } from '../../src/modules/forge/cloneRunRemovals.js';
import {
  bypassesToAssign,
  removalAutomationLines,
  removalAutomationRefusal,
  removalStepsAutomationLines,
  removalStepsAutomationRefusal,
} from '../../src/modules/forge/ForgeRunGate.js';
import type { RelationsFilled } from '../../src/modules/forge/relationsGivenBack.js';
import type { RunSummary } from '../removal/sweepCli.js';

/**
 * The relations a removal sets out to empty again: those its summary, or its
 * journal, names, unless an earlier removal gave every one of them back. A run
 * that created nothing is told by no record, so what its file says may be of
 * another such run: its relations are read again, and those empty already
 * are left alone.
 */
export function relationsToEmpty(
  result: Pick<RunSummary['result'], 'directRelations' | 'createdByObject'>,
  earlier: Pick<EarlierRemovals, 'relationsLeft'> | undefined,
): ForgeRelationFilled[] {
  const createdSome = result.createdByObject.some(({ sourceIds }) => sourceIds.length > 0);
  if (createdSome && earlier?.relationsLeft === 0) return [];
  return result.directRelations?.filled?.relations ?? [];
}

/** Those, as `removeRunRecords` is handed them: nothing when there is none. */
export function relationsFilledOption(
  relations: readonly ForgeRelationFilled[],
  finishedAt: string | undefined,
): { relationsFilled?: RelationsFilled } {
  if (relations.length === 0) return {};
  return {
    relationsFilled: {
      relations,
      ...(finishedAt !== undefined ? { recordedAt: new Date(finishedAt) } : {}),
    },
  };
}

/** What the plan of a removal says of them, under the records it deletes. */
export function relationsPlanLines(relations: readonly ForgeRelationFilled[]): string[] {
  return relations.length > 0
    ? [
        `  ${relations.length} relation(s) of contacts the target held, whose empty fields the ` +
          'run filled, are emptied of them again; none is deleted',
      ]
    : [];
}

/** What a removal writes, for what the target runs as it does. */
export interface RemovalWrites {
  /** The objects it deletes records of, those of its sweep among them. */
  removed: readonly string[];
  /** Those whose activated records it sets back to Draft first. */
  drafted: readonly string[];
  /** Whether it empties relations again. */
  givesBack: boolean;
}

/** What is said, asked and muted of what the target runs as a removal writes. */
export interface RemovalAutomation {
  /** The objects whose automation is read. */
  reads: string[];
  writes: (objectApiName: string, write: ForgeAutomationWrite) => boolean;
  lines(automation: ForgeTargetAutomation, target: string): string[];
  refusal(automation: ForgeTargetAutomation, target: string, mayMute: boolean): string | undefined;
}

/**
 * The automation a removal asks about. One that updates relations too says
 * each write apart, as the removal of a Sync run does: read with the objects
 * it deletes records of, a relation's delete triggers would be said to run,
 * and what its update fires would not.
 */
export function removalAutomationOf({
  removed,
  drafted,
  givesBack,
}: RemovalWrites): RemovalAutomation {
  if (!givesBack) {
    const draftedSet = new Set(drafted);
    return {
      reads: [...removed],
      writes: (objectApiName, write) =>
        write === 'delete' || (write === 'update' && draftedSet.has(objectApiName)),
      lines: (automation, target) => removalAutomationLines(automation, target, removed, drafted),
      refusal: (automation, target, mayMute) =>
        removalAutomationRefusal(automation, target, {
          drafted,
          // The sets that keep it quiet, which --mute-automation assigns under
          // a lease: never a command assigning them by hand, with the user's name.
          assign: bypassesToAssign(automation, removalBypassesOf(automation, drafted)),
          mayMute,
        }),
    };
  }
  const steps: ForgeRemovalSteps = {
    giveBack: [ACCOUNT_CONTACT_RELATION],
    setToDraft: drafted,
    delete: removed,
  };
  return {
    reads: [...new Set([...removed, ACCOUNT_CONTACT_RELATION])],
    writes: removalStepsWrites(steps),
    lines: (automation, target) => removalStepsAutomationLines(automation, target, steps),
    refusal: (automation, target, mayMute) =>
      removalStepsAutomationRefusal(automation, target, {
        steps,
        assign: bypassesToAssign(automation, removalStepsBypassesOf(automation, steps)),
        mayMute,
      }),
  };
}

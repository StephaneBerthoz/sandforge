/** What `--json` gives of a sample of the whole org: of its draw, then of a run of it. */

import type { WholeOrgSample, WholeOrgSampleResult } from '@sandforge/shared';
import { filterInWords } from '@sandforge/shared';

/** Whether a sample was held to bytes: what the target says it has left, or the MB asked. */
export function heldToBytes(budget: WholeOrgSample['budget']): boolean {
  return budget.remainingMB !== undefined || budget.withinMB !== undefined;
}

/**
 * What `--json` gives of a sample of the whole org (`wholeOrg.sample` of a
 * dry run, `sample` of a run), each key always in its place: how it was
 * drawn, what it may take — `bytes` null when no byte bound held it, the
 * target unread and no MB asked —, what it keeps per object and how, the
 * objects copied whole, the roots set aside, the records left out, the
 * lookups written empty, the objects it keeps none of, the requests drawing
 * it sent the source, and its plan on disk. Of a draw told which roots to
 * take, how it chose them (`roots`), and per object restricted the roots of
 * the source and those in the draw (`rootsInTheSource`, `rootsInTheDraw`);
 * the objects it left no root of (`noRootInTheDraw`); the objects whose
 * oldest were read by their ids (`oldestByIds`). Exported so it can be
 * tested.
 */
export function sampleJson(sample: WholeOrgSample) {
  const { budget, plan } = sample;
  return {
    seed: sample.seed,
    draw: sample.draw,
    share: sample.share,
    floor: sample.floor,
    parents: sample.parents,
    children: sample.children,
    budget: {
      bytes: heldToBytes(budget) ? budget.bytes : null,
      ...(budget.remainingMB !== undefined ? { remainingMB: budget.remainingMB } : {}),
      ...(budget.maxMB !== undefined ? { maxMB: budget.maxMB } : {}),
      ...(budget.share !== undefined ? { share: budget.share } : {}),
      ...(budget.roundingMB !== undefined ? { roundingMB: budget.roundingMB } : {}),
      ...(budget.automationMB !== undefined ? { automationMB: budget.automationMB } : {}),
      ...(budget.withinMB !== undefined ? { withinMB: budget.withinMB } : {}),
      ...(budget.maxTotal !== undefined ? { maxTotal: budget.maxTotal } : {}),
      limitedBy: budget.limitedBy,
    },
    rows: sample.rows,
    storageBytes: sample.storageBytes,
    objects: sample.objects.map((object) => ({
      objectApiName: object.objectApiName,
      sourceRows: object.sourceRows,
      kept: object.kept,
      roots: object.roots,
      below: object.below,
      asParents: object.asParents,
      ...(object.whole ? { whole: true as const } : {}),
      ...(object.childrenCut && object.childrenCut.length > 0
        ? { childrenCut: object.childrenCut.map(({ field, rows }) => ({ field, rows })) }
        : {}),
      // Of an object whose roots a window or a filter held, those of the
      // source and those in the draw: its share is of the second.
      ...(object.rootsInTheSource !== undefined
        ? { rootsInTheSource: object.rootsInTheSource }
        : {}),
      ...(object.rootsInTheDraw !== undefined ? { rootsInTheDraw: object.rootsInTheDraw } : {}),
    })),
    whole: sample.whole.map(({ objectApiName, why }) => ({ objectApiName, why })),
    heavyRoots: sample.heavyRoots.map(({ objectApiName, id, rows, relation }) => ({
      objectApiName,
      id,
      rows,
      relation: { objectApiName: relation.objectApiName, field: relation.field },
    })),
    dropped: sample.dropped.map(({ objectApiName, rows, reason }) => ({
      objectApiName,
      rows,
      reason,
    })),
    leftEmpty: sample.leftEmpty.map(({ objectApiName, field, rows }) => ({
      objectApiName,
      field,
      rows,
    })),
    noRecordDrawn: sample.noRecordDrawn.map(({ objectApiName, sourceRows, noRootInTheDraw }) => ({
      objectApiName,
      sourceRows,
      ...(noRootInTheDraw ? { noRootInTheDraw: true as const } : {}),
    })),
    // How its roots were chosen, when they were: the window, its instants
    // resolved, the objects the window could not date, the filters on the
    // roots, and the values of each stratum.
    ...(sample.roots
      ? {
          roots: {
            ...(sample.roots.window ? { window: { ...sample.roots.window } } : {}),
            ...(sample.roots.notWindowed ? { notWindowed: [...sample.roots.notWindowed] } : {}),
            ...(sample.roots.where
              ? {
                  where: sample.roots.where.map(({ objectApiName, where }) => ({
                    objectApiName,
                    where: filterInWords(where),
                  })),
                }
              : {}),
            ...(sample.roots.strata
              ? {
                  strata: sample.roots.strata.map(({ objectApiName, field, values, more }) => ({
                    objectApiName,
                    field,
                    values: values.map((value) => ({ ...value })),
                    ...(more !== undefined ? { more } : {}),
                  })),
                }
              : {}),
          },
        }
      : {}),
    // The masters it keeps part of the details of: what they sum of them
    // counts those written alone.
    partialMasters: (sample.partialMasters ?? []).map((master) => ({ ...master })),
    ...(sample.newestByIds && sample.newestByIds.length > 0
      ? { newestByIds: [...sample.newestByIds] }
      : {}),
    ...(sample.oldestByIds && sample.oldestByIds.length > 0
      ? { oldestByIds: [...sample.oldestByIds] }
      : {}),
    planRequests: { source: sample.planRequests.source },
    plan: {
      path: plan.path,
      sha256: plan.sha256,
      drawnAt: plan.drawnAt,
      drawnBy: plan.drawnBy,
      ...(plan.drawnAgain ? { drawnAgain: plan.drawnAgain } : {}),
    },
  };
}

/**
 * What `--json` gives under `result.sample` of a run of a sample of the
 * whole org: how it was drawn and its plan's SHA-256, and per object what
 * its plan kept and what the run wrote of it — `written` (or linked),
 * `goneSinceTheSample` (no longer in the source, no failure) and
 * `changedSinceTheSample` (held back, a failure) —, then the lookups it
 * wrote empty. Exported so it can be tested.
 */
export function sampleResultJson(result: WholeOrgSampleResult) {
  return {
    seed: result.seed,
    draw: result.draw,
    share: result.share,
    sha256: result.sha256,
    drawnAt: result.drawnAt,
    // How its roots were chosen: the window, the objects whose roots were
    // filtered and the fields they were stratified by — the filters' text
    // is in the run's config, the values of the strata in its plan.
    ...(result.roots ? { roots: structuredClone(result.roots) } : {}),
    objects: result.objects.map((object) => ({
      objectApiName: object.objectApiName,
      sourceRows: object.sourceRows,
      kept: object.kept,
      roots: object.roots,
      below: object.below,
      asParents: object.asParents,
      ...(object.whole ? { whole: true as const } : {}),
      written: object.written,
      goneSinceTheSample: object.goneSinceTheSample,
      changedSinceTheSample: object.changedSinceTheSample,
    })),
    ...(result.leftEmpty && result.leftEmpty.length > 0
      ? {
          leftEmpty: result.leftEmpty.map(({ objectApiName, field, rows }) => ({
            objectApiName,
            field,
            rows,
          })),
        }
      : {}),
  };
}

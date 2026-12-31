/**
 * The result a Forge run is recorded under, from what its executor reported.
 *
 * One shape for a run that finished and for one that stopped part way — a
 * failure, or a cancel — so the history keeps both the same way, and removing
 * what a run created works on either. Kept apart from the executor, as its
 * interrupted tallies are (`interruptedRun.ts`), so the handler builds the
 * result of a run that threw without loading the executor.
 */
import { FORGE_STEP_REPORTS } from '@sandforge/shared';
import type { ForgeExecutionResult, ForgeFieldsAnonymized, ForgeGraph } from '@sandforge/shared';

import { directRelationsFell } from '../../core/common/directRelations.js';
import type { ExecutionSummary } from './ForgeExecutor.js';
import { HISTORY_IDS_BOUND } from './ForgeRunJournal.js';
import { directRelationsKept } from './stages/DirectRelations.js';
import { rowsLeftKept } from './stages/RowsDue.js';
import type { CloneToVerify } from './forgeMaskingVerify.js';

/** The entry the second pass reports the lookups it left empty under. */
export const SECOND_PASS = FORGE_STEP_REPORTS.secondPass;

/** How a run ended, as its result says it. */
export type ForgeRunStatus = ForgeExecutionResult['status'];

/**
 * The status of a run the executor saw through to its end.
 *
 * A run with no failure succeeded: no record failed, no object's read, and no
 * object was skipped whole. A read that failed is a failure whatever rows it
 * counts — a record-scoped run never learned how many its scope held, and
 * counts none. So is an object skipped whole, for a failed parent or because
 * the target takes no insert of it while the run holds records of it: its
 * report may count none, the run having read one row only to know, and a run
 * that lost a whole object ended a success beside an audit entry naming it
 * skipped. One that failed and settled records as well — created them, wrote
 * over a match by external id, or linked them to the record the target
 * already held — did part of its job, not none of it. So did one whose second
 * pass left lookups empty: its records are in, without the links between them,
 * and the pass reports what it left as an `__pass2__` entry, counted in no
 * object's failures — read as none, such a run ended a success. So did one
 * that could not give the orders it wrote as drafts their status back: they
 * are in, and not as the source has them. A draft the user's own exclusions
 * leave is their choice, and its report bears no mark. So did one that could
 * not read the names it reads its texts for, though every record is in: a text
 * may still name someone it anonymized. So did a run taken up whose parts before
 * lost rows: it never sends them again, and ended a success that left them out.
 * So did one that goes on from another whose source no longer holds the record
 * it starts from, or a row it was still to write.
 *
 * A missing parent it brought along for a record it was asked for is no part of
 * the job on its own: a clone of one record the target refused, its parent
 * alone written, did none of it, and a pipeline that reads 0 of a partial run
 * would go on.
 */
export function finishedRunStatus(
  summary: Pick<
    ExecutionSummary,
    'successCount' | 'updatedCount' | 'linkedCount' | 'failedCount' | 'failedReads'
  > &
    Partial<
      Pick<
        ExecutionSummary,
        'errors' | 'wouldInsertCount' | 'namesInTexts' | 'directRelations' | 'orphanParentsCopied'
      >
    >,
): ForgeRunStatus {
  const errors = summary.errors ?? [];
  const skippedWhole = errors.some((error) => error.skipped === true);
  const lookupsLeftEmpty = errors.some(
    (error) => error.objectApiName === SECOND_PASS && error.failedCount > 0,
  );
  const leftDrafts = errors.some((error) => error.leftDraft === true && error.failedCount > 0);
  // Lost by an earlier part, or gone from the source before they were copied:
  // counted by this run in nothing.
  const notCopied = errors.some(
    ({ refusedEarlier, goneFromSource }) =>
      refusedEarlier !== undefined || goneFromSource !== undefined,
  );
  if (
    summary.failedCount === 0 &&
    summary.failedReads.length === 0 &&
    !skippedWhole &&
    !lookupsLeftEmpty &&
    !leftDrafts
  ) {
    // A relation left without a field of the source's the target refused is a
    // record the clone did not copy whole.
    return notCopied ||
      summary.namesInTexts?.unread?.length ||
      directRelationsFell(summary.directRelations)
      ? 'partial'
      : 'success';
  }
  // A simulation settles nothing: what it would have created is what a real
  // run of it would have done of its job.
  const broughtAlong = (summary.orphanParentsCopied ?? []).reduce((sum, { rows }) => sum + rows, 0);
  const settled =
    summary.successCount +
    summary.updatedCount +
    summary.linkedCount +
    (summary.wouldInsertCount ?? 0) -
    broughtAlong;
  return settled > 0 ? 'partial' : 'failure';
}

/**
 * Of a run's linked records, how many the platform wrote with one the run
 * created, when any, and of which objects: of its summary, or of its journal's
 * count for a part a closed window stopped
 * (`ForgeRunJournalRead.writtenByThePlatform`).
 */
export function writtenByThePlatformOf(
  summary: Pick<ExecutionSummary, 'writtenByThePlatform'>,
): Pick<ForgeExecutionResult, 'writtenByThePlatformCount' | 'writtenByThePlatform'> {
  const { writtenByThePlatform = [] } = summary;
  const rows = writtenByThePlatform.reduce((sum, object) => sum + object.rows, 0);
  return rows > 0 ? { writtenByThePlatformCount: rows, writtenByThePlatform } : {};
}

/**
 * What the verification of a run's values compares, the panel's and
 * `sandforge clone --verify --values` alike: per object, the fields it
 * anonymized, and the short texts it read (`ForgeExecutionResult.shortTexts`,
 * a summary's `result.shortTexts`), an object it read none of left out —
 * none of a run recorded before it kept them. Undefined when it names
 * neither: there is nothing of the run to compare.
 *
 * @param asWritten - What the run named as it wrote its rows
 *   (`anonymizedAsWritten`): the fields the target did not show among it.
 */
export function valuesToVerify(
  anonymized: Record<string, string[]>,
  shortTexts: readonly ForgeFieldsAnonymized[] | undefined,
  asWritten?: readonly ForgeFieldsAnonymized[],
): Pick<CloneToVerify, 'anonymized' | 'notInTarget' | 'shortTexts'> | undefined {
  const texts = (shortTexts ?? []).filter(({ fields }) => fields.length > 0);
  if (texts.length === 0 && Object.values(anonymized).every((fields) => fields.length === 0)) {
    return undefined;
  }
  const absent = (asWritten ?? []).flatMap(({ objectApiName, notInTarget }) =>
    notInTarget && notInTarget.length > 0 ? [[objectApiName, [...notInTarget]] as const] : [],
  );
  return {
    anonymized,
    ...(absent.length > 0 ? { notInTarget: Object.fromEntries(absent) } : {}),
    ...(texts.length > 0
      ? {
          shortTexts: Object.fromEntries(
            texts.map(({ objectApiName, fields }) => [objectApiName, [...fields]]),
          ),
        }
      : {}),
  };
}

/**
 * The result of a run, from its executor's summary.
 *
 * @param summary - What the executor did: what it returned, or the tallies it
 *   kept with the error it threw.
 * @param graph - The graph the run executed.
 * @param run - When the run started, and how it ended.
 */
export function forgeRunResult(
  summary: ExecutionSummary,
  graph: ForgeGraph,
  run: { startedAt: number; status: ForgeRunStatus },
): ForgeExecutionResult {
  return {
    forgeId: `forge-${Date.now()}`,
    status: run.status,
    graph,
    duration: Date.now() - run.startedAt,
    timestamp: new Date().toISOString(),
    idRemapCount: summary.remapCount,
    // The executor has always returned this table; projecting only its
    // count is what left a finished run unable to say where anything went.
    idRemapTable: summary.remapTable,
    // Which of those entries point at a record the target already held:
    // the table alone reads them as records this run created.
    idRemapExisting: summary.existingSourceIds,
    // And which of those go with a record the run created: a removal keeps
    // none of them, the platform deleting them with it.
    ...(summary.withTheirRecordSourceIds
      ? { idRemapWithTheirRecord: summary.withTheirRecordSourceIds }
      : {}),
    // Counted, of a run whose ids stayed in its journal, where the list above
    // is left empty: the removal's count of what it keeps leaves them out.
    ...(summary.withTheirRecordCount !== undefined && summary.withTheirRecordCount > 0
      ? { withTheirRecordCount: summary.withTheirRecordCount }
      : {}),
    // And those linked to a record the run created itself, which the removal
    // takes: counted as kept, it said the run's own accounts would stay.
    ...(summary.linkedToCreatedCount !== undefined && summary.linkedToCreatedCount > 0
      ? { linkedToCreatedCount: summary.linkedToCreatedCount }
      : {}),
    // And those the platform wrote with a record the run created: none was
    // in the target before the run, which the results' card said they were.
    ...writtenByThePlatformOf(summary),
    createdCount: summary.successCount,
    // Only a run that upserted says how many records it wrote over.
    ...(summary.updatedCount > 0 ? { updatedCount: summary.updatedCount } : {}),
    linkedExistingCount: summary.linkedCount,
    existingRecords: summary.existingRecords,
    idRemapByObject: summary.remapByObject,
    // The table alone cannot say which of its rows the run created: it
    // maps the standard price book and reference data matched by name too.
    idRemapCreated: summary.createdByObject,
    // And what a job of it wrote under no row, which its removal takes too.
    ...(summary.unattributed ? { unattributed: summary.unattributed } : {}),
    ...(summary.unattributedCount ? { unattributedCount: summary.unattributedCount } : {}),
    // What the run read to clone, per object: the graph's counts are
    // discovery's, of whole tables, and a record-scoped clone is a few rows
    // of each.
    readByObject: summary.readByObject,
    // The objects whose read failed, which `readByObject` leaves out: the
    // records it counts are not the whole clone, and the results say which
    // objects are missing from it.
    failedReads: summary.failedReads,
    errors: summary.errors,
    // A read cut short by a bound is not an error and not a success: the
    // clone is short by an unknown number of rows, and only the summary
    // can say which objects.
    truncatedObjects: summary.truncatedObjects,
    // So is a read stopped at the cap on each object: the rows past it are
    // in the source, and none of them in the clone.
    ...(summary.cappedObjects ? { cappedObjects: summary.cappedObjects } : {}),
    // A field left out that names nothing in the source leaves nothing out:
    // said, never taken for a field kept back.
    ...(summary.fieldExclusionsUnmatched
      ? { fieldExclusionsUnmatched: summary.fieldExclusionsUnmatched }
      : {}),
    // Parents of rows outside the run past the most it copies: the rows that
    // needed them were refused, and only this says why.
    ...(summary.orphanParentsCapped ? { orphanParentsCapped: summary.orphanParentsCapped } : {}),
    // Those it did copy, among the records it created: of objects, and of
    // people, nobody chose.
    ...(summary.orphanParentsCopied ? { orphanParentsCopied: summary.orphanParentsCopied } : {}),
    // The parents brought along that stand alone, the records they were for
    // refused after them.
    ...(summary.parentsLeftAlone ? { parentsLeftAlone: summary.parentsLeftAlone } : {}),
    // Only a run asked to copy files says what became of them.
    ...(summary.files ? { files: summary.files } : {}),
    ...(summary.fileContentFieldsLeftOut
      ? { fileContentFieldsLeftOut: summary.fileContentFieldsLeftOut }
      : {}),
    // The encrypted fields the source's user reads masked, left out of every
    // record rather than copied as their masks.
    ...(summary.encryptedFieldsLeftOut
      ? { encryptedFieldsLeftOut: summary.encryptedFieldsLeftOut }
      : {}),
    // The fields the target took none of the values of, and why.
    ...(summary.fieldsNotWritten ? { fieldsNotWritten: summary.fieldsNotWritten } : {}),
    // The picklist values the run replaced or left out, and why: said on each
    // object's line as it went, and kept for the results and the history.
    ...(summary.picklistValuesChanged
      ? { picklistValuesChanged: summary.picklistValuesChanged }
      : {}),
    // The rows written in another currency than they were read in, and their
    // amounts converted or not: said on each object's line too.
    ...(summary.currenciesReplaced ? { currenciesReplaced: summary.currenciesReplaced } : {}),
    ...(summary.listPricesLeftOut ? { listPricesLeftOut: summary.listPricesLeftOut } : {}),
    ...(summary.pricesAtStandard ? { pricesAtStandard: summary.pricesAtStandard } : {}),
    // The records created without a record type, and the one the target gave
    // them: what its describe says, and, once written, what they were read
    // back holding, which the results say over the prediction.
    ...(summary.recordTypesGiven ? { recordTypesGiven: summary.recordTypesGiven } : {}),
    // The rows a validation rule or a restricted picklist refused that went in
    // without the fields it named: in the target, each short of a value the
    // source held.
    ...(summary.writtenWithoutFields ? { writtenWithoutFields: summary.writtenWithoutFields } : {}),
    // The rows the target could not lock a record for, sent again: written,
    // or among the failures.
    ...(summary.sentAgainForALock ? { sentAgainForALock: summary.sentAgainForALock } : {}),
    // The relations linked to the ones the platform makes of a contact with
    // its account, and what they were given of the source's fields.
    ...directRelationsKept(summary),
    // The Knowledge articles published, and those left drafts as the source holds them.
    ...(summary.articles ? { articles: summary.articles } : {}),
    // The lookups a lookup filter refused that the run left empty, by record:
    // a verification counts them as such, never as broken.
    ...(summary.lookupsLeftEmptyByFilter
      ? { lookupsLeftEmptyByFilter: summary.lookupsLeftEmptyByFilter }
      : {}),
    // Whether the emails and phone numbers it wrote were neutralized, and how
    // many: the results, the history and the audit trail say so.
    ...(summary.contactPoints ? { contactPoints: summary.contactPoints } : {}),
    // The fields it anonymized as it wrote, the detector's choices on what no
    // node knows the fields of among them: what Verify the values compares.
    ...(summary.anonymizedAsWritten ? { anonymizedAsWritten: summary.anonymizedAsWritten } : {}),
    // And the short texts the mode everything read, which Verify the values
    // compares as the run wrote them: the command line's summary named them,
    // and the panel refused a run that had read short texts alone.
    ...(summary.shortTexts ? { shortTexts: summary.shortTexts } : {}),
    // The keys it wrote as read that hold personal data.
    ...(summary.heldInKeys ? { heldInKeys: summary.heldInKeys } : {}),
    // The texts it cut to the length their field takes.
    ...(summary.textsCut ? { textsCut: summary.textsCut } : {}),
    // The names of its other records those texts were read for, and what of
    // them it did not hold.
    ...(summary.namesInTexts ? { namesInTexts: summary.namesInTexts } : {}),
    // Whose the records went in as, kept or given to the user the run wrote
    // as, with why: the results and the history say so.
    ...(summary.owners ? { owners: summary.owners } : {}),
    // The target's own dates of the run's writes, which removing its records
    // tells a later change by.
    ...(summary.writtenBetween ? { writtenBetween: summary.writtenBetween } : {}),
    ...(summary.changedAsItWrote ? { changedAsItWrote: summary.changedAsItWrote } : {}),
    // The calls the run made, where its deps counted them: discovery's
    // estimate of each node is all the graph says otherwise.
    ...(summary.apiCalls !== undefined ? { apiCalls: summary.apiCalls } : {}),
    // A simulation says so, with what it would have created and what it found
    // the target would refuse or change, row by row.
    ...(summary.dryRun
      ? { dryRun: true as const, wouldInsertCount: summary.wouldInsertCount }
      : {}),
    ...(summary.gaps ? { gaps: summary.gaps } : {}),
    // The user's decisions it applied, and to how many rows.
    ...(summary.decisionsApplied ? { decisionsApplied: summary.decisionsApplied } : {}),
    // The rows a call may have written before its answer was lost: in the
    // target maybe, out of reach of the removal.
    ...(summary.mayHaveBeenWritten ? { mayHaveBeenWritten: summary.mayHaveBeenWritten } : {}),
    // The rows it left, for a retry to say which its source holds no more:
    // with the ids of what it wrote, in its journal or here, a bounded few.
    ...(summary.remapInJournal ? {} : rowsLeftKept(summary.rowsLeft, HISTORY_IDS_BOUND)),
    // Past the bound, the ids are in the run's journal and the tables above
    // are empty: whoever records the run names the journal.
    ...(summary.remapInJournal ? { remapInJournal: true as const } : {}),
    // Of a sample, what was written of each object of its plan: the page's
    // line per object and the history read it from the result alone.
    ...(summary.sample ? { sample: summary.sample } : {}),
    // Of a clone from records, what it did of its roots and the requests its
    // read sent the source: the results, the history and the command line
    // say "37 roots of 37 written" from the result alone.
    ...(summary.roots ? { roots: summary.roots } : {}),
    ...(summary.reads ? { reads: summary.reads } : {}),
  };
}

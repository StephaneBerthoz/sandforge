import type { TFunction } from 'i18next';
import type { ForgeExecutionError, ForgeExecutionResult, ForgeGraphNode } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { unansweredSentence } from '../../utils/unansweredRun';
import { isDraftsReport, isPassReport } from './forgeResultsExport';

/**
 * What a run left out that its status does not count, each said in a line
 * at the top of its results: the objects it could not read, the reads a
 * bound or Records per object stopped, the fields the target took none of
 * the values of, the records written again without a field the target
 * refused, the fields left out as masked or holding a file, the files not
 * copied, the picklist values left out as the target does not list
 * them, the lookups at a user and the phone numbers left empty, the names no
 * text was read for. A status of "success" ignores the reads stopped at a bound.
 */
export interface ForgeShortfalls {
  failedReads: number;
  truncated: number;
  capped: number;
  fieldsNotWritten: number;
  writtenWithout: number;
  encrypted: number;
  fileContent: number;
  filesLeftOut: number;
  picklistLeftOut: number;
  userLookupsLeftEmpty: number;
  numbersExhausted: number;
  namesNotLookedFor: number;
}

/**
 * What `result` is short of; nothing of a result recorded before it said so.
 * A row written without an email or a phone the target refused in every form
 * is among `writtenWithout`, as the writer counts it: the contact points'
 * refused forms are not counted again.
 */
export function forgeShortfallsOf(result: ForgeExecutionResult | null): ForgeShortfalls {
  const fieldsOf = (entries: ReadonlyArray<{ fields: readonly string[] }> | undefined): number =>
    (entries ?? []).reduce((sum, entry) => sum + entry.fields.length, 0);
  return {
    failedReads: result?.failedReads?.length ?? 0,
    truncated: result?.truncatedObjects?.length ?? 0,
    capped: result?.cappedObjects?.objects.length ?? 0,
    fieldsNotWritten: result?.fieldsNotWritten?.length ?? 0,
    writtenWithout: (result?.writtenWithoutFields ?? []).reduce((sum, e) => sum + e.rows, 0),
    encrypted: fieldsOf(result?.encryptedFieldsLeftOut),
    fileContent: fieldsOf(result?.fileContentFieldsLeftOut),
    filesLeftOut: result?.files?.leftOut.length ?? 0,
    // A value replaced went in, and one the target's record keeps is there:
    // only those left out leave the field empty.
    // Counted as values, a row that lost two of them being in two entries.
    picklistLeftOut: (result?.picklistValuesChanged ?? [])
      .filter((change) => change.replacedBy === undefined && !change.keptInTarget)
      .reduce((sum, change) => sum + change.rows, 0),
    // Under `me` they are what the run was set to do, said apart (`userLookupsGivenUpOf`).
    userLookupsLeftEmpty:
      result?.owners?.choice === 'me' ? 0 : (result?.owners?.userLookups?.leftEmpty ?? 0),
    numbersExhausted: result?.contactPoints?.numbersExhausted ?? 0,
    // Not names, which the run never counted: the objects whose names the org
    // refused, and the kinds it holds more of than it keeps.
    namesNotLookedFor:
      (result?.namesInTexts?.unread?.length ?? 0) +
      Number(result?.namesInTexts?.past?.people ?? false) +
      Number(result?.namesInTexts?.past?.companies ?? false),
  };
}

/**
 * The records the run wrote in another currency than it read them in, their
 * amounts converted or kept: written whole, so no shortfall, but said at the
 * top, the amounts having changed.
 */
export function currencyRowsOf(result: ForgeExecutionResult | null): number {
  return (result?.currenciesReplaced ?? []).reduce((sum, entry) => sum + entry.rows, 0);
}

/**
 * The lookups at a user other than the owner — an approver, a reviewer — a
 * clone of records left empty as it gives its records to the user it writes
 * as: what that choice does, so no shortfall, but said at the top, being the
 * default nobody may have chosen.
 */
export function userLookupsGivenUpOf(result: ForgeExecutionResult | null): number {
  const owners = result?.owners;
  return owners?.choice === 'me' ? (owners.userLookups?.leftEmpty ?? 0) : 0;
}

/** How many things the run is short of, of every kind. */
export function shortfallCount(shortfalls: ForgeShortfalls): number {
  return Object.values(shortfalls).reduce((sum, count) => sum + count, 0);
}

/**
 * The records the run failed, as the errors panel totals them: those the
 * target refused and those of an object skipped for want of a parent, not
 * what the passes left nor the records written and left drafts, which the
 * panel counts apart. Counted otherwise, a
 * run whose account was refused said one record where the panel said 21.
 */
export function failedRecordsOf(failures: readonly ForgeExecutionError[]): number {
  return failures
    .filter((report) => !isPassReport(report) && !isDraftsReport(report))
    .reduce((sum, report) => sum + report.failedCount, 0);
}

/**
 * How many personal fields the run replaced: those of the rows it wrote, or,
 * for a run recorded before it kept them, those ticked on the objects it took.
 * None when it anonymized nothing: its graph still names what discovery found,
 * all of which it copied as it was.
 */
export function personalFieldsReplaced(
  result: ForgeExecutionResult | null,
  nodes: readonly ForgeGraphNode[],
  anonymized: boolean | undefined,
): number {
  if (anonymized === false) return 0;
  const written = result?.anonymizedAsWritten;
  if (written) return written.reduce((sum, { fields }) => sum + fields.length, 0);
  return nodes.reduce((sum, node) => sum + (node.included ? node.anonymizeFields.length : 0), 0);
}

/** What the sentence of a run's results is told. */
export interface ForgeOutcomeSentenceInput {
  /** The run was a simulation: `written` is what a real run would create. */
  simulation: boolean;
  /** A cancel or an error stopped it before its end. */
  stopped: boolean;
  /** The records it wrote. */
  written: number;
  /** The records it set out to write: those it read, less those linked to a record already there. */
  toWrite: number;
  /** The records the run failed. */
  failed: number;
  /** The records it linked to one the target held before it, writing nothing. */
  linked?: number;
  /** Of those it wrote, the records left drafts, the status of the source not given back. */
  drafts?: number;
  /** Of those it wrote as drafts, the records that may have their status: the org never said. */
  perhapsDrafts?: number;
  /** The files it copied, said of a run that wrote no record. */
  files?: number;
  /** The records of the parts before it that it filled in, or gave their status: said as the files are. */
  completed?: number;
  /** The target never answered a call of the run: it may hold records none of these counts. */
  unanswered?: boolean;
  /** It took up or retried a run: writing no record, it may have done something for that run's. */
  takenUp?: boolean;
  /** The org it wrote to, as the user knows it; empty when the page does not know it. */
  org: string;
}

/**
 * The run's results, in one sentence: what it wrote and where, and how many
 * records failed. "Of" only when it wrote fewer than it set out to, so a run
 * that wrote all it read does not read short; one that stopped says of how many
 * it had read, what it never reached being none of them. A run that wrote nothing because
 * the target held the records already says how many it linked: run a second
 * time, it read as one that had done nothing. One that copied files, or gave
 * the records of the run it takes up what they lacked, says that.
 */
export function forgeOutcomeSentence(
  t: TFunction,
  {
    simulation,
    stopped,
    written,
    toWrite,
    failed,
    linked = 0,
    drafts = 0,
    perhapsDrafts = 0,
    files = 0,
    completed = 0,
    unanswered = false,
    takenUp = false,
    org,
  }: ForgeOutcomeSentenceInput,
): string {
  const where = org || t('forgeRun.outcome.theTarget');
  const count = { count: written, formatted: formatNumber(written), org: where };
  if (simulation) return t('forgeRun.outcome.simulation', count);
  const nothingNew = takenUp || files + completed > 0;
  const said = stopped
    ? written > 0
      ? written < toWrite
        ? t('forgeRun.outcome.stoppedOfRead', { ...count, total: formatNumber(toWrite) })
        : t('forgeRun.outcome.stopped', count)
      : t(nothingNew ? 'forgeRun.outcome.stoppedNothingNew' : 'forgeRun.outcome.stoppedNothing', {
          org: where,
        })
    : written === 0
      ? t(nothingNew ? 'forgeRun.outcome.nothingNew' : 'forgeRun.outcome.nothing', { org: where })
      : written < toWrite
        ? t('forgeRun.outcome.copiedOf', {
            count: toWrite,
            written: formatNumber(written),
            total: formatNumber(toWrite),
            org: where,
          })
        : t('forgeRun.outcome.copied', count);
  return [
    written === 0 && unanswered ? unansweredSentence(t, stopped, where) : said,
    ...(written === 0 && files > 0
      ? [t('forgeRun.outcome.filesCopied', { count: files, formatted: formatNumber(files) })]
      : []),
    ...(written === 0 && completed > 0
      ? [t('forgeRun.outcome.completed', { count: completed, formatted: formatNumber(completed) })]
      : []),
    ...(written === 0 && linked > 0
      ? [t('forgeRun.outcome.linked', { count: linked, formatted: formatNumber(linked) })]
      : []),
    ...(failed > 0
      ? [t('forgeRun.outcome.failed', { count: failed, formatted: formatNumber(failed) })]
      : []),
    ...(drafts > 0
      ? [t('forgeRun.outcome.leftDrafts', { count: drafts, formatted: formatNumber(drafts) })]
      : []),
    ...(perhapsDrafts > 0
      ? [
          t('forgeRun.outcome.mayBeDrafts', {
            count: perhapsDrafts,
            formatted: formatNumber(perhapsDrafts),
          }),
        ]
      : []),
  ].join(' ');
}

import type {
  ForgeCopiedAsRead,
  ForgeExecutionError,
  ForgeExecutionResult,
  ForgeNodeStatus,
  ForgeRunRoots,
  ForgeSampleDraw,
  ForgeSampleWindow,
  MaskingToReadAs,
  WholeOrgSampleDrawnAgain,
  WholeOrgSampleResult,
} from '@sandforge/shared';
import {
  csvCell,
  filtersInJson,
  forgeRunCreatedRecords,
  parseRecordError,
  peopleNotLookedForWords,
} from '@sandforge/shared';

/** Rows of cells as CSV text, a line per row. */
function csv(rows: ReadonlyArray<ReadonlyArray<string | number | undefined>>): string {
  return rows.map((row) => row.map(csvCell).join(',')).join('\n');
}

/**
 * The whole result of a run as JSON, for a file or the clipboard: what it was
 * asked and what it did, its filters without the values they compare with. The
 * run is done again and taken up from its history, never from this copy.
 */
export function resultJson(result: ForgeExecutionResult | null): string {
  return JSON.stringify(filtersInJson(result), null, 2);
}

/**
 * The records of a run's target ids that it created, by target id, with the
 * object each belongs to: what the Id map can open in the target org.
 */
export function createdTargets(
  result: Pick<ForgeExecutionResult, 'idRemapTable' | 'idRemapExisting' | 'idRemapCreated'>,
): Map<string, string> {
  const created = new Map<string, string>();
  for (const { objectApiName, ids } of forgeRunCreatedRecords(result)) {
    for (const id of ids) created.set(id, objectApiName);
  }
  return created;
}

/**
 * The copy the run created of the record it was asked to clone, `recordId`:
 * its id in the target and its object. For a run from a query, which names no
 * record, the first record it created of the root object. Nothing when the
 * run created none of them, linked to one the target held, or keeps its ids
 * in its journal. A record id typed with 15 characters finds the 18 the run
 * read it by.
 */
export function rootCopyOf(
  result: Pick<ForgeExecutionResult, 'idRemapTable' | 'idRemapExisting' | 'idRemapCreated'> & {
    graph: Pick<ForgeExecutionResult['graph'], 'nodes'>;
  },
  recordId: string | undefined,
): { targetId: string; objectApiName: string; label?: string } | undefined {
  const table = result.idRemapTable ?? {};
  let sourceId: string | undefined;
  if (recordId) {
    const prefix = recordId.slice(0, 15);
    sourceId = Object.keys(table).find((id) => id.slice(0, 15) === prefix);
  } else {
    const root = result.graph.nodes.find((node) => node.level === 0)?.objectApiName;
    sourceId = result.idRemapCreated?.find((o) => o.objectApiName === root)?.sourceIds[0];
  }
  const targetId = sourceId === undefined ? undefined : table[sourceId];
  const objectApiName = targetId === undefined ? undefined : createdTargets(result).get(targetId);
  if (targetId === undefined || objectApiName === undefined) return undefined;
  // The object's label, which discovery's describe gave its node: the
  // results name the copy by it ("Open the Invoice cloned in …").
  const label = result.graph.nodes.find((node) => node.objectApiName === objectApiName)?.label;
  return label ? { targetId, objectApiName, label } : { targetId, objectApiName };
}

/** What a root no run writes is, in the file's words. */
const NOT_CLONED: Record<NonNullable<ForgeRunRoots['notCloned']>[number]['why'], string> = {
  copy: "a copy in an invitee's calendar",
  series: 'the row of a whole series',
  platform: 'a record Salesforce writes itself',
};

/**
 * The roots of a clone from records with their copies, as a CSV file: one
 * line per root, its object, its id in the source, the id of its copy in the
 * target and what became of it — written, linked to a record the target
 * held (`linked to existing`, as the Id map says it), refused with the
 * target's reason, gone from the source since it was chosen, or none a run
 * writes, with which. A result that names fewer roots than it chose says how many it
 * leaves out on a last line. Undefined for a run that names none: one from
 * before runs named them, a dry run's, or any other clone.
 */
export function rootsCsv(
  result: Pick<ForgeExecutionResult, 'roots' | 'idRemapExisting'>,
): string | undefined {
  const roots = result.roots;
  if (!roots?.ids || roots.ids.length === 0) return undefined;
  const linked = new Set(result.idRemapExisting ?? []);
  const gone = new Set(roots.gone);
  // A root the run stopped before, or set aside, was refused by nothing: "not written".
  const refused = new Map(
    roots.failed.flatMap(({ id, reason, unanswered }) =>
      unanswered ? [] : [[id, reason] as const],
    ),
  );
  const notCloned = new Map((roots.notCloned ?? []).map(({ id, why }) => [id, NOT_CLONED[why]]));
  const rows: Array<Array<string | number | undefined>> = roots.ids.map((root) => {
    const { source, target } = root;
    const left = notCloned.get(source);
    if (left !== undefined) return [roots.objectApiName, source, undefined, 'not cloned', left];
    const reason = refused.get(source);
    const outcome = gone.has(source)
      ? 'gone from the source'
      : reason !== undefined
        ? 'refused'
        : target === undefined
          ? 'not written'
          : root.how === 'earlierPart'
            ? 'written by an earlier part of the run'
            : root.how === 'linked' || linked.has(source)
              ? 'linked to existing'
              : 'written';
    return [roots.objectApiName, source, target, outcome, reason];
  });
  return csv([
    ['Object', 'Source Id', 'Target Id', 'Outcome', 'Reason'],
    ...rows,
    ...(roots.idsLeftOut !== undefined && roots.idsLeftOut > 0
      ? [
          [
            roots.objectApiName,
            undefined,
            undefined,
            `${String(roots.idsLeftOut)} more not named`,
            undefined,
          ],
        ]
      : []),
  ]);
}

/** One object of the results table, as the file takes it. */
export interface ObjectResultRow {
  objectApiName: string;
  /** What the run read of it; nothing for an object it did not read. */
  records: number | undefined;
  status: ForgeNodeStatus;
  /** What went wrong with it as discovery described or counted it. */
  errors: readonly string[];
}

/** What the copied report calls the records written and left drafts. */
const LEFT_DRAFTS_WORDS = 'Records written, and left as drafts';

/** What it calls those the target org never said of: a draft each, or given its status. */
const PERHAPS_DRAFTS_WORDS = 'Records written, perhaps still drafts: the target org did not say';

/**
 * The words the copied report and the results file give the lookups the
 * second pass left empty.
 */
const LEFT_EMPTY_WORDS = 'Lookups the second pass left empty';

/**
 * The words the copied report and the results file give the parents fetched
 * outside the clone that it could not copy.
 */
const PARENTS_NOT_COPIED_WORDS = 'Parents fetched outside the clone, not copied';

/** The words the copied report and the results file give a sample of the whole org. */
const SAMPLE_WORDS = 'Sample of the whole org';

/** Who drew a sample's plan, in the report's words. */
const DRAWN_BY_WORDS: Readonly<Record<'run' | 'dryRun' | 'retried', string>> = {
  run: 'drawn by this run',
  dryRun: 'drawn by the simulation, its plan taken up',
  retried: 'drawn by the run this one retried, its plan taken up',
};

/** Why a run drew its own plan when one was at hand, in the report's words. */
const DRAWN_AGAIN_WORDS: Readonly<Record<WholeOrgSampleDrawnAgain, string>> = {
  tooOld: "the simulation's plan was more than a day old",
  setUpOtherwise: "the simulation's plan was drawn for another setup",
  objectsNotReached: "the simulation's plan holds records of an object this run no longer reached",
  planTaken: "the simulation's plan was taken up by an earlier run",
  planGone: 'the plan of the run this one retried was gone',
};

/** How a sample's roots were ordered, in the report's words. */
const DRAW_WORDS: Readonly<Record<ForgeSampleDraw, string>> = {
  uniform: 'spread over the org',
  recent: 'the newest first',
  oldest: 'the oldest first',
};

/** The dates a sample's roots were drawn in, in the report's words: instants as kept, in UTC. */
function windowReportWords(window: ForgeSampleWindow): string {
  const made = window.field === 'LastModifiedDate' ? 'last modified' : 'made';
  if (window.lastDays !== undefined) {
    return (
      `roots ${made} in the last ${String(window.lastDays)} days` +
      (window.from !== undefined ? ` (from ${window.from}, UTC)` : '')
    );
  }
  const from = window.from !== undefined ? ` from ${window.from}` : '';
  const to = window.to !== undefined ? ` to before ${window.to}` : '';
  return `roots ${made}${from}${to} (UTC)`;
}

/**
 * How a sample's roots were chosen, in the report's words: its window, the
 * objects whose roots it filtered and the fields it stratified by. Empty for
 * a draw among every root.
 */
function rootsReportWords(roots: WholeOrgSampleResult['roots']): string {
  if (!roots) return '';
  return [
    ...(roots.window ? [windowReportWords(roots.window)] : []),
    ...(roots.whereObjects && roots.whereObjects.length > 0
      ? [`the roots of ${roots.whereObjects.join(', ')} filtered`]
      : []),
    ...(roots.strataFields && roots.strataFields.length > 0
      ? [`stratified by ${roots.strataFields.join(', ')}`]
      : []),
  ].join(', ');
}

/**
 * What the copied report and the results file say of a sample of the whole
 * org, in English as the rest of them: the share of each object's roots it
 * kept — of the roots in the draw, when a window or filters held them —, its
 * seed, how its roots were drawn and chosen, the SHA-256 of its plan and who
 * drew it. Neither said the run had copied a sample, nor which; a draw of
 * the oldest was said spread over the org.
 */
export function sampleReportWords(sample: WholeOrgSampleResult): string {
  const percent = Math.round(sample.share * 1000) / 10;
  const by = sample.drawnBy
    ? `; ${DRAWN_BY_WORDS[sample.ofTheRunRetried ? 'retried' : sample.drawnBy]}` +
      (sample.drawnAgain ? ` (${DRAWN_AGAIN_WORDS[sample.drawnAgain]})` : '')
    : '';
  const held = sample.roots?.window !== undefined || (sample.roots?.whereObjects ?? []).length > 0;
  const chosen = rootsReportWords(sample.roots);
  return (
    `${String(percent)} % of the roots${held ? ' in the draw' : ''} of each object, ` +
    `seed ${String(sample.seed)}, ${DRAW_WORDS[sample.draw]}; ` +
    (chosen ? `${chosen}; ` : '') +
    `plan SHA-256 ${sample.sha256.slice(0, 12)}…, drawn ${sample.drawnAt}${by}`
  );
}

/**
 * The per-object results as a CSV file: the rows the results table lists,
 * each status by its code as the copied report gives it, with what the run
 * created, linked and counted as failed of each object. Then, when its second
 * pass left lookups empty, a row of their own in the copied report's words:
 * how many of those it tried, and the codes it was refused with. Their records
 * are in the target and the run counts them failed nowhere, so the row leaves
 * the Failed column empty. So, when Auto-fetch parents fetched some it could
 * not copy, do they: the rows that needed them fail under their own object.
 */
export function objectResultsCsv(
  rows: readonly ObjectResultRow[],
  result: Pick<ForgeExecutionResult, 'idRemapByObject' | 'errors' | 'sample'> | null,
): string {
  const remapped = new Map(
    (result?.idRemapByObject ?? []).map((counts) => [counts.objectApiName, counts]),
  );
  // Reference data the target holds no match for is neither written nor
  // failed, whatever its report counts: the run's totals count it in neither.
  const failed = new Map<string, number>();
  for (const report of result?.errors ?? []) {
    if (report.referenceData === true || isDraftsReport(report)) continue;
    failed.set(report.objectApiName, (failed.get(report.objectApiName) ?? 0) + report.failedCount);
  }
  const leftEmpty = lookupsLeftEmptyOf(result?.errors ?? []);
  const notCopied = passCountsOf(result?.errors ?? [], isOrphanParents);
  return csv([
    ['Object', 'Records read', 'Status', 'Created', 'Linked', 'Failed', 'Errors'],
    ...rows.map((row) => [
      row.objectApiName,
      row.records,
      row.status,
      remapped.get(row.objectApiName)?.created ?? 0,
      remapped.get(row.objectApiName)?.linked ?? 0,
      failed.get(row.objectApiName) ?? 0,
      // What discovery said of it, then what the run failed of it, as the
      // copied report's Errors column gives them: an object whose every row
      // the target refused had a failed count and an empty cell.
      [row.errors.join('; '), runFailureCell(row.objectApiName, result?.errors ?? [])]
        .filter(Boolean)
        .join('; '),
    ]),
    ...(leftEmpty === undefined
      ? []
      : [
          [
            LEFT_EMPTY_WORDS,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            leftEmptyCell(leftEmpty),
          ],
        ]),
    // A run that copied a sample of the whole org says which, as the
    // copied report does: its per-object counts are the sample's.
    ...(result?.sample
      ? [
          [
            SAMPLE_WORDS,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            sampleReportWords(result.sample),
          ],
        ]
      : []),
    ...(notCopied.failed === 0
      ? []
      : [
          [
            PARENTS_NOT_COPIED_WORDS,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            passCell(notCopied, 'not copied'),
          ],
        ]),
  ]);
}

/**
 * The Errors cell of the second pass's row: "2 of 5 left empty", with the
 * codes its samples open with. A pass that counts no attempt says only how
 * many it left empty.
 */
function leftEmptyCell({ leftEmpty, attempted, codes }: LookupsLeftEmpty): string {
  return passCell({ failed: leftEmpty, attempted, codes }, 'left empty');
}

/**
 * The Errors cell of a pass's row: "2 of 5 left empty", "2 of 2 not copied",
 * with the codes its samples open with. A pass that counts no attempt says
 * only how many it failed.
 */
function passCell({ failed, attempted, codes }: PassCounts, what: string): string {
  const named = codes.length > 0 ? `: ${codes.join(', ')}` : '';
  const ofTried = attempted > 0 ? ` of ${String(attempted)}` : '';
  return `${String(failed)}${ofTried} ${what}${named}`;
}

/**
 * Whether a report of the run is a note: one at the `scope` stage that counts
 * no failed record and does not skip its object — a lookup left empty because
 * its record is not in the clone, rows the platform writes itself, a check of
 * the target that could not be made. The run's status and its audit entry
 * read its reports the same way (`forgeAuditObjects`). A read that failed
 * counts no row either in a record-scoped run, which never learned how many
 * its scope held, and is a failure; so is an object skipped whole, whose
 * report may count none. Reference data the target holds no match for is a
 * note whatever it counts: never meant to be written, its rows are neither
 * written nor failed, as the run's totals and the audit trail count them, and
 * listed with the failures they swelled the panel's count of failed records.
 */
export function isRunNote(error: ForgeExecutionError): boolean {
  if (error.referenceData === true) return true;
  return error.stage === 'scope' && error.failedCount === 0 && error.skipped !== true;
}

/** The reports that are failures: neither notes nor reference data the target has no match for. */
function failuresOf(reports: readonly ForgeExecutionError[]): ForgeExecutionError[] {
  return reports.filter((report) => !isRunNote(report));
}

/**
 * The name the extension gives the report of its second pass, which fills in
 * the lookups the first could not: what it counts are lookups left empty on
 * records the target holds, which the run counts in no object's failures.
 */
const SECOND_PASS = '__pass2__';

/** Whether a report of the run is the second pass's, which names no object. */
export function isSecondPass(report: ForgeExecutionError): boolean {
  return report.objectApiName === SECOND_PASS;
}

/**
 * The name the extension gives the report of the parents it fetched for rows
 * whose required lookup pointed outside the clone (Auto-fetch parents): what
 * it counts are those parents it could not copy, each a record of its own
 * object, which its samples name. The rows that needed them fail under their
 * own object, and the run counts the parents failed nowhere.
 */
const ORPHAN_PARENTS = '__expandOrphanParents__';

/** Whether a report of the run is the fetched parents', which names no object. */
export function isOrphanParents(report: ForgeExecutionError): boolean {
  return report.objectApiName === ORPHAN_PARENTS;
}

/**
 * Whether a report of the run is a pass's rather than an object's — the
 * second pass, or the parents fetched outside the clone — as the audit trail
 * reads them: counted apart from the failed records and their objects.
 */
export function isPassReport(report: ForgeExecutionError): boolean {
  return isSecondPass(report) || isOrphanParents(report);
}

/**
 * Whether a report of the run is of records it wrote and left drafts, the
 * status they have in the source not given back: they are in the target, and
 * the run counts them failed nowhere.
 */
export function isDraftsReport(report: ForgeExecutionError): boolean {
  return report.leftDraft === true || report.leftDraftAsAsked === true;
}

/**
 * The records the run wrote that are still drafts, across its reports: those
 * that may have their status are counted apart ({@link perhapsDraftsOf}).
 */
export function draftsLeftOf(reports: readonly ForgeExecutionError[]): number {
  return reports
    .filter(isDraftsReport)
    .reduce((sum, { failedCount, perhapsDraft = 0 }) => sum + failedCount - perhapsDraft, 0);
}

/**
 * The records the run wrote as drafts and never learned the status of, across
 * its reports: the call that gave it had no answer. Counted with those left
 * drafts, records given their status all the same were said to be drafts.
 */
export function perhapsDraftsOf(reports: readonly ForgeExecutionError[]): number {
  return reports
    .filter(isDraftsReport)
    .reduce((sum, { perhapsDraft = 0 }) => sum + perhapsDraft, 0);
}

/**
 * The parents the run fetched outside the clone and could not copy, across
 * its reports: none when it copied every one it fetched, or fetched none.
 */
export function parentsNotCopiedOf(reports: readonly ForgeExecutionError[]): number {
  return passCountsOf(reports, isOrphanParents).failed;
}

/** What the second pass left empty, across its reports. */
export interface LookupsLeftEmpty {
  /** The lookups it left empty. */
  leftEmpty: number;
  /** The lookups it tried to fill in. */
  attempted: number;
  /** The codes its samples open with, each once, in the order first seen. */
  codes: string[];
}

/**
 * The lookups the run's second pass left empty, added up across its reports,
 * with the codes it was refused with: nothing when it left none. Those
 * records are in the target, without the lookup, and the run counts them
 * failed nowhere: the copied report, the results file and the errors panel
 * count them apart from the failed records and objects.
 */
export function lookupsLeftEmptyOf(
  reports: readonly ForgeExecutionError[],
): LookupsLeftEmpty | undefined {
  const { failed, attempted, codes } = passCountsOf(reports, isSecondPass);
  return failed > 0 ? { leftEmpty: failed, attempted, codes } : undefined;
}

/** What the reports of a pass count, added up across them. */
interface PassCounts {
  /** What it failed: lookups left empty, parents not copied. */
  failed: number;
  /** What it tried. */
  attempted: number;
  /** The codes its samples open with, each once, in the order first seen. */
  codes: string[];
}

/** What the failing reports of the pass `isPass` tells count, added up, with their codes. */
function passCountsOf(
  reports: readonly ForgeExecutionError[],
  isPass: (report: ForgeExecutionError) => boolean,
): PassCounts {
  let failed = 0;
  let attempted = 0;
  const codes = new Set<string>();
  for (const report of failuresOf(reports).filter(isPass)) {
    failed += report.failedCount;
    attempted += report.attemptedCount;
    for (const { code } of codesInSamples(report)) codes.add(code);
  }
  return { failed, attempted, codes: [...codes] };
}

/** The longest a cell of the copied report runs before it is cut. */
const REPORT_CELL_MAX = 300;

/**
 * `text` as a cell of a Markdown table: its spaces and line breaks run into
 * one space — an Apex message spans lines, and a line break ends the row —
 * cut at 300 characters with an ellipsis, then each `|` escaped, which would
 * otherwise open a column, and each `\` with it, which would otherwise escape
 * the next character: a message's own `\|` would open a column.
 */
export function reportCell(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const cut = flat.length > REPORT_CELL_MAX ? `${flat.slice(0, REPORT_CELL_MAX - 1)}…` : flat;
  return cut.replace(/[\\|]/g, '\\$&');
}

/**
 * The codes the samples of `report` open with, each with the number of
 * samples it was seen in, in the order first seen. Read as the results page
 * groups refusals (`parseRecordError`): `CODE: message`, or a Bulk job's
 * `CODE:message:Field --`. A report keeps three samples at most: these say
 * what the samples hold, not how many of the failed records each code refused.
 */
function codesInSamples(report: ForgeExecutionError): Array<{ code: string; samples: number }> {
  const seen = new Map<string, number>();
  for (const sample of report.samples) {
    const codes = new Set<string>();
    for (const message of sample.messages) {
      const { code } = parseRecordError(message);
      if (code !== null) codes.add(code);
    }
    for (const code of codes) seen.set(code, (seen.get(code) ?? 0) + 1);
  }
  return [...seen].map(([code, samples]) => ({ code, samples }));
}

/** What the run failed of an object at one stage, as one of its reports says it. */
export interface RunFailure {
  /** Where it failed: its read, its scope, or its write. */
  stage: ForgeExecutionError['stage'];
  /** The records the report counts failed. */
  failed: number;
  /** Whether the run skipped the object whole. */
  skipped: boolean;
  /** Whether they are in the target, left drafts: not one of them failed. */
  drafts: boolean;
  /** Of those left drafts, how many may have their status: the target never said. */
  perhapsDrafts?: number;
  /** The codes its samples open with, each once, in the order first seen. */
  codes: string[];
}

/**
 * What the run failed of `objectApiName`, a part per report, for the Errors
 * column of the results table, of the file it is saved to and of the copied
 * report: the page words each part in its language, the file and the report
 * in English. Notes and reference data are left out: they count no failed
 * record.
 */
export function runFailuresOf(
  objectApiName: string,
  reports: readonly ForgeExecutionError[],
): RunFailure[] {
  return failuresOf(reports)
    .filter((report) => report.objectApiName === objectApiName)
    .map((report) => ({
      stage: report.stage,
      failed: report.failedCount,
      skipped: report.skipped === true,
      drafts: isDraftsReport(report),
      ...(perhapsDraftsOf([report]) > 0 ? { perhapsDrafts: perhapsDraftsOf([report]) } : {}),
      codes: codesInSamples(report).map(({ code }) => code),
    }));
}

/**
 * What the run failed of `objectApiName`, for its cell of the Errors column:
 * a phrase per report, "2 failed at insert: FIELD_CUSTOM_VALIDATION_EXCEPTION",
 * with the codes its samples open with, or "skipped whole" for an object the
 * run did not write at all, joined by semicolons. Empty when the run failed
 * none of it. Notes and reference data are left out: they count no failed record.
 */
export function runFailureCell(
  objectApiName: string,
  reports: readonly ForgeExecutionError[],
): string {
  return runFailuresOf(objectApiName, reports)
    .map(({ stage, failed, skipped, drafts, perhapsDrafts = 0, codes }) => {
      const named = codes.length > 0 ? `: ${codes.join(', ')}` : '';
      if (drafts) {
        const still = failed - perhapsDrafts;
        const said = [
          ...(still > 0 ? [`${String(still)} left as drafts`] : []),
          ...(perhapsDrafts > 0 ? [`${String(perhapsDrafts)} perhaps still drafts`] : []),
        ].join(', ');
        return `${said}${named}`;
      }
      // An object skipped before its read counts none of its rows: "0 failed"
      // would say it lost nothing.
      if (skipped && failed === 0) return `skipped whole${named}`;
      const whole = skipped ? ' (skipped whole)' : '';
      // "failed" is the verb here, so the count needs no noun to agree with,
      // and the report is written in English whatever the panel's language.
      return `${String(failed)} failed at ${stage}${whole}${named}`;
    })
    .join('; ');
}

/**
 * The copied report's Run Errors section: the records the run failed, across
 * how many objects, then apart those it wrote and left drafts, the lookups its
 * second pass left empty — those
 * records are in the target, and the run counts them failed nowhere — and the
 * parents it fetched outside the clone and could not copy, which the rows that
 * needed them are already failed for. Then a row per report, as the errors
 * panel lists them, the passes' included: its stage, what it failed of what it
 * tried, the codes its samples open with and the first of their messages.
 * Nothing when the run failed nothing. Only the failed and attempted counts
 * are exact: the codes are read from three samples at most, which the
 * column's heading says.
 */
export function runErrorsReportLines(reports: readonly ForgeExecutionError[]): string[] {
  const failures = failuresOf(reports);
  if (failures.length === 0) return [];
  // A pass names no object: counted as one, the fetched parents' report read
  // "3 objects" of a run that failed rows of two.
  const ofObjects = failures.filter((report) => !isPassReport(report) && !isDraftsReport(report));
  let failed = 0;
  for (const report of ofObjects) failed += report.failedCount;
  const leftEmpty = lookupsLeftEmptyOf(failures)?.leftEmpty ?? 0;
  const parentsNotCopied = parentsNotCopiedOf(failures);
  // Counted as the errors panel counts them: an object with two reports is one.
  const objects = new Set(ofObjects.map((report) => report.objectApiName)).size;
  const lines = ['', '## Run Errors', ''];
  if (objects > 0) {
    lines.push(
      `- Failed records: ${String(failed)} across ${String(objects)} ${objects === 1 ? 'object' : 'objects'}`,
    );
  }
  const drafts = draftsLeftOf(failures);
  if (drafts > 0) lines.push(`- ${LEFT_DRAFTS_WORDS}: ${String(drafts)}`);
  const perhapsDrafts = perhapsDraftsOf(failures);
  if (perhapsDrafts > 0) lines.push(`- ${PERHAPS_DRAFTS_WORDS}: ${String(perhapsDrafts)}`);
  if (leftEmpty > 0) {
    lines.push(`- ${LEFT_EMPTY_WORDS}: ${String(leftEmpty)}`);
  }
  if (parentsNotCopied > 0) {
    lines.push(`- ${PARENTS_NOT_COPIED_WORDS}: ${String(parentsNotCopied)}`);
  }
  lines.push(
    '',
    '| Object | Stage | Failed | Attempted | Codes seen in samples | Sample message |',
    '|--------|-------|--------|-----------|-----------------------|----------------|',
  );
  for (const report of failures) {
    const total = report.samples.length;
    const codes = codesInSamples(report)
      .map(
        ({ code, samples }) =>
          `${code} (${String(samples)} of ${String(total)} ${total === 1 ? 'sample' : 'samples'})`,
      )
      .join(', ');
    const message = report.samples.flatMap((sample) => sample.messages)[0];
    const cells = [
      reportCell(report.objectApiName),
      report.skipped === true
        ? 'skipped whole'
        : isDraftsReport(report)
          ? draftsLeftOf([report]) > 0
            ? 'left as drafts'
            : 'perhaps still drafts'
          : report.stage,
      String(report.failedCount),
      String(report.attemptedCount),
      codes || '(no code)',
      message === undefined ? '-' : reportCell(message) || '-',
    ];
    lines.push(`| ${cells.join(' | ')} |`);
  }
  return lines;
}

/**
 * The copied report's Run Notes section: what the run did differently, or
 * could not check, a row per sample of each note as the notes panel lists
 * them — what it is about, then what it says. A note of the lookups an object
 * was written without names each lookup in a sample of its own: kept to its
 * first, the report named one lookup of several. Nothing when the run took
 * no note.
 */
export function runNotesReportLines(notes: readonly ForgeExecutionError[]): string[] {
  if (notes.length === 0) return [];
  const lines = ['', '## Run Notes', '', '| Object | Note |', '|--------|------|'];
  for (const note of notes) {
    const object = reportCell(note.objectApiName);
    if (note.samples.length === 0) lines.push(`| ${object} | - |`);
    for (const { recordSummary, messages } of note.samples) {
      const said = [recordSummary, messages.join('; ')].filter(Boolean).join(' — ');
      lines.push(`| ${object} | ${reportCell(said) || '-'} |`);
    }
  }
  return lines;
}

/** What a value of the source found in another text field of a copy was found as, in the report. */
const FOUND_AS_REPORT: Readonly<Record<string, string>> = {
  email: 'an email address',
  phone: 'a phone number (its last 8 digits)',
  name: "a person's name",
};

/** What a text to read again holds, in the copied report. */
const TO_READ_AS_REPORT: Readonly<Record<MaskingToReadAs, string>> = {
  sender: "a name given on a web form or by an email's sender",
  words: 'words that may be the name of someone anonymized',
};

/** What the records written before the part of the run that took it up hold as the source does. */
function copiedBeforeReportLines(copied: ForgeCopiedAsRead | undefined): string[] {
  if (!copied) return [];
  return [
    '',
    `The records written before this part of the run ${copied.unsure ? 'may hold' : 'hold'} these ` +
      'personal fields as the source does:',
    '',
    ...copied.objects.map(({ objectApiName, fields }) => {
      if (fields.length === 0) return `- ${objectApiName}: its fields could not be read`;
      const others = copied.notRead?.includes(objectApiName)
        ? '; its other fields could not be read'
        : '';
      return `- ${objectApiName}: ${fields.join(', ')}${others}`;
    }),
    ...(copied.mayBeUnticked
      ? ['', 'Some of them may have been unticked for that part, which did not keep who left them.']
      : []),
  ];
}

/**
 * The copied report's Anonymization and Verification sections: whether the
 * run anonymized, in which mode, the fields it anonymized per object; then
 * what Verify found of its records, and, of a run that anonymized, of their
 * values — counts and names, never a value nor a record id. The report said
 * the records written and nothing of either. A simulation, which wrote
 * nothing, has no verification.
 */
export function verificationReportLines(
  result: Pick<
    ForgeExecutionResult,
    | 'graph'
    | 'config'
    | 'dryRun'
    | 'verification'
    | 'maskingVerification'
    | 'anonymizedAsWritten'
    | 'copiedAsReadBefore'
  >,
): string[] {
  const anonymized = result.config?.anonymizePII === true;
  const lines = ['', '## Anonymization', ''];
  if (!anonymized) {
    lines.push(
      "Anonymized: no. The records hold the source's values, emails and phone numbers " +
        'neutralized unless the run kept them.',
    );
  } else {
    lines.push(
      result.config?.anonymizationMode === 'everything'
        ? 'Anonymized: yes, mode everything (the fields SandForge recognizes as personal).'
        : 'Anonymized: yes, mode standard (the personal fields its selection named).',
    );
    // What the rows it wrote carried anonymized; of a run kept before it said
    // so, its selection as it reads it: every node that knows its fields.
    const fields =
      result.anonymizedAsWritten ??
      result.graph.nodes
        .filter((node) => node.fieldCount > 0 || node.piiFields.length > 0)
        .map((node) => ({ objectApiName: node.objectApiName, fields: node.anonymizeFields }));
    const named = fields.filter((object) => object.fields.length > 0);
    if (named.length > 0) {
      lines.push('', '| Object | Fields anonymized |', '|--------|-------------------|');
      for (const object of named) {
        const names = [...new Set(object.fields)].join(', ');
        lines.push(`| ${reportCell(object.objectApiName)} | ${reportCell(names)} |`);
      }
    }
    lines.push(...copiedBeforeReportLines(result.copiedAsReadBefore));
  }
  if (result.dryRun === true) return lines;
  lines.push('', '## Verification', '');
  const records = result.verification;
  lines.push(
    records
      ? `- Records: ${records.verdict.toUpperCase()} (${String(records.attempts)} readings, ` +
          `${records.verifiedAt})`
      : '- Records: not verified',
  );
  if (!anonymized) return lines;
  const values = result.maskingVerification;
  if (!values) {
    lines.push('- Values: not verified');
    return lines;
  }
  const { totals } = values;
  lines.push(
    `- Values: ${values.verdict.toUpperCase()} — copied ${String(totals.kept)}, verified ` +
      `${String(totals.verified)}, values left ${String(totals.valuesLeft)}, found elsewhere ` +
      `${String(totals.foundElsewhere)}, reaching someone ${String(totals.reachable ?? 0)}, gone ` +
      `from the source ${String(totals.sourceGone ?? 0)}, changed in the source ` +
      `${String(totals.changedInSource ?? 0)}, not read ${String(totals.notRead)}` +
      (totals.toReadAgain ? `, to read again ${String(totals.toReadAgain)}` : ''),
    ...peopleNotLookedForWords(values).map((words) => `  - Not looked for: ${words}`),
    '  - This verification cannot see, in a text, a first or a last name alone' +
      (values.anonymizationMode === 'everything'
        ? ' of someone the record is not about (but for a last name after a title)'
        : '') +
      ', nor the name of someone the run did not copy' +
      (values.anonymizationMode === 'everything' ? ' and no record it copied points at' : ''),
  );
  for (const object of values.objects) {
    const named = (field: string): string => `${object.objectApiName}.${field}`;
    for (const field of object.fields.filter((f) => f.left > 0)) {
      lines.push(
        `  - ${named(field.fieldApiName)} still holds the source's value on ` +
          `${String(field.left)} record(s) of ${String(field.compared)} compared`,
      );
    }
    for (const field of object.fields.filter((f) => (f.alreadyFictional ?? 0) > 0)) {
      lines.push(
        `  - ${named(field.fieldApiName)} already held a number of the range kept for fiction in ` +
          `the source on ${String(field.alreadyFictional)} record(s), copied as it is`,
      );
    }
    for (const found of object.elsewhere) {
      lines.push(
        `  - ${named(found.fieldApiName)} holds ${FOUND_AS_REPORT[found.as] ?? found.as} of the ` +
          `source on ${String(found.records)} record(s)`,
      );
    }
    for (const reaches of object.reachable ?? []) {
      const as = reaches.as === 'email' ? 'an email address' : 'a phone number';
      lines.push(
        `  - ${named(reaches.fieldApiName)} holds ${as} that still reaches someone on ` +
          `${String(reaches.records)} record(s)`,
      );
    }
    for (const again of object.toReadAgain ?? []) {
      lines.push(
        `  - ${named(again.fieldApiName)}, to read again: holds ${TO_READ_AS_REPORT[again.as]} on ` +
          `${String(again.records)} record(s), not counted in the verdict`,
      );
    }
  }
  return lines;
}

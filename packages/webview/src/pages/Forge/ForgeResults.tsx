import React, { useState, useCallback, useEffect, useMemo } from 'react';
import { useFileSave } from '../../hooks/useFileSave';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { m } from 'framer-motion';
import {
  Copy,
  RotateCcw,
  Download,
  RefreshCw,
  ChevronUp,
  ChevronDown,
  ChevronRight,
  FileText,
  FileDown,
  ExternalLink,
  AlertTriangle,
  Info,
  Play,
} from 'lucide-react';
import type {
  ForgeConfig,
  ForgeExecuteRequest,
  ForgeExecutionError,
  ForgeExecutionResult,
  ForgeFieldRefusal,
  ForgeGraphNode,
  ForgeNodeStatus,
  ForgeExportIdsResponse,
  ForgeOpenRecordResponse,
  ForgeResumeRunRequest,
} from '@sandforge/shared';
import {
  forgeRunCreatedRecords,
  idMapCsv,
  idMapRows,
  isRecordScoped,
  leftOutAsEmptyTable,
  objectsBeyondTheGraph,
  orgDisplayName,
} from '@sandforge/shared';
import { sendBridgeMessage } from '../../bridge/sendBridgeMessage';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { translateError, localDay } from '@sandforge/shared';
import { actStarted } from '../../hooks/useOutcomeFocus';
import type { ErrorHint } from '@sandforge/shared';
import { ErrorExplanation } from '../../components/ui/ErrorExplanation';
import { KPICard } from '../../components/ui/KPICard';
import { ProgressAnnouncer } from '../../components/ui/ProgressBar';
import { Button } from '../../components/ui/Button';
import { VirtualList } from '../../components/ui/VirtualList';
import { LogStream } from '../../components/ui/LogStream';
import type { LogEntry } from '../../components/ui/LogStream';
import { useForgeStore } from '../../stores/useForgeStore';
import { useNotificationStore } from '../../stores/useNotificationStore';
import { staggerContainer, slideUp } from '../../motion/presets';
import { cn } from '../../theme';
import {
  collator,
  formatElapsed,
  formatNumber,
  formatStoredDate,
  uiLocale,
} from '../../utils/formatters';
import { ForgeSaveTemplate } from './ForgeSaveTemplate';
import { nodeErrorWords } from './forgePageWords';
import { ForgeResultAsCode } from './ForgeResultAsCode';
import { ForgeDecisionsResult } from './ForgeDecisionsResult';
import { ForgeFilesResult } from './ForgeFilesResult';
import { ForgePicklistsResult } from './ForgePicklistsResult';
import { ForgeFieldsNotWrittenResult } from './ForgeFieldsNotWrittenResult';
import { ForgeCurrenciesResult } from './ForgeCurrenciesResult';
import { ListPricesLeftOutLine } from '../shared/ListPricesLeftOutLine';
import { RecordTypesGivenSection, stillRanOf } from '../shared/RecordTypeGivenLine';
import { ForgeContactPointsResult } from './ForgeContactPointsResult';
import { ForgeOwnersResult } from './ForgeOwnersResult';
import { estimatedApiCallsOf } from './forgeApiCalls';
import { ForgeResultsRemoval } from './ForgeResultsRemoval';
import { ForgeResultsVerify } from './ForgeResultsVerify';
import { articlesReportLines, ForgeArticlesResult } from './ForgeArticlesResult';
import {
  ForgeOrphanParentsCopied,
  orphanParentsCopiedReportLines,
} from './ForgeOrphanParentsCopied';
import { ForgeParentsLeftAlone, parentsLeftAloneReportLines } from './ForgeParentsLeftAlone';
import { ForgeRefusedEarlier } from './ForgeRefusedEarlier';
import { ForgeSentAgainForALock, sentAgainReportLines } from './ForgeSentAgainForALock';
import { ForgeDirectRelations } from './ForgeDirectRelations';
import { directRelationsReportLines } from './forgeDirectRelationsReport';
import { ForgeRunGateNotice } from './ForgeRunGateNotice';
import { MutedAutomationResult } from '../../components/ui/MutedAutomationResult';
import { HeldInKeysResult } from '../../components/ui/HeldInKeysResult';
import { NamesInTextsResult } from '../../components/ui/NamesInTextsResult';
import { useForgeRunGateStore } from './runGate';
import {
  createdTargets,
  isOrphanParents,
  draftsLeftOf,
  isDraftsReport,
  isPassReport,
  isRunNote,
  isSecondPass,
  lookupsLeftEmptyOf,
  objectResultsCsv,
  parentsNotCopiedOf,
  reportCell,
  resultJson,
  rootCopyOf,
  rootsCsv,
  runErrorsReportLines,
  perhapsDraftsOf,
  runFailureCell,
  runFailuresOf,
  runNotesReportLines,
  sampleReportWords,
  verificationReportLines,
  type RunFailure,
} from './forgeResultsExport';
import { useOrgStore } from '../../stores/useOrgStore';
import { useRunDeletion } from '../../stores/useRunDeletionStore';
import { TakeCheckpointNow } from '../../components/ui/TakeCheckpointNow';
import { CheckpointFirstEstimate } from '../../components/ui/CheckpointFirstOption';
import { EarlierCopiesNotice } from '../../components/ui/EarlierCopiesNotice';
import { RewindBeforeRun } from '../../components/ui/RewindBeforeRun';
import { RunDeletedLine } from '../../components/ui/RunDeletedLine';
import { runCheckpointEstimateOf, takenOrDeleted } from '../../utils/runCheckpoint';
import { ForgeWholeOrgDryRunResult } from './ForgeWholeOrgDryRun';
import { ForgeSampleResult } from './ForgeSampleResult';
import { ForgeRootsResult } from './ForgeRootsResult';
import { CopiedAsReadBefore } from './CopiedAsReadBefore';
import { OptOutsLeft, OrgClassificationNotes } from './OrgClassificationNotes';
import { ReviewOnceLine } from '../../components/ui/runReportParts';
import { RunOutcome, runDrawnAsFailed, runOutcomeOf } from '../../components/ui/RunOutcome';
import {
  currencyRowsOf,
  forgeOutcomeSentence,
  forgeShortfallsOf,
  failedRecordsOf,
  personalFieldsReplaced,
  shortfallCount,
  userLookupsGivenUpOf,
  type ForgeShortfalls,
} from './forgeOutcome';
import { hintNotSaid } from '../../utils/connectionWords';
import { encryptedLeftOutText } from '../../utils/encryptedLeftOut';
import { saveRefusedWords } from '../../utils/saveRefused';
import { runFileStopWords } from '../../utils/runFileStop';
import { operationText } from '../../utils/operationWords';
import { useRunNoteText, useRunTitleText } from '../../utils/useRunNotes';

/**
 * Whether a failure's samples name a required field left empty: the refusal
 * fetching the missing parents can fix, when the field is a lookup.
 */
function namesARequiredFieldMissing(error: ForgeExecutionError): boolean {
  return error.samples.some((sample) =>
    sample.messages.some((message) => /^REQUIRED_FIELD_MISSING\b/.test(message)),
  );
}

/**
 * Whether a result is a simulation's (`ForgeConfig.dryRun`): it took every
 * row through the write stage and wrote nothing, and no history keeps it, so
 * it has no record to open, remove or retry against.
 */
function ranAsSimulation(result: ForgeExecutionResult | null): boolean {
  return result !== null && 'dryRun' in result && result.dryRun === true;
}

/** How long the Id map of a run whose ids are in its journal may take to save: the dialog waits on a person. */
const SAVE_FROM_THE_JOURNAL_MS = 600_000;

/**
 * The columns of the row of figures on a wide screen, by how many of the
 * three cards of linked records it shows: each class written whole, for the
 * build to keep it.
 */
const KPI_COLUMNS = [
  'lg:grid-cols-3',
  'lg:grid-cols-4',
  'lg:grid-cols-5',
  'lg:grid-cols-6',
] as const;

/** Today, as an export's file name carries it. */
function exportDate(): string {
  return localDay();
}

/**
 * Above this many source -> target pairs the Id map switches from a plain
 * table to a virtualized list.
 *
 * The executor returns one pair per cloned record, so a 100 000-record clone
 * used to mount 100 000 `<tr>` and 200 000 `<td>` at once and froze the tab.
 * Below the threshold the plain table stays: it keeps the real table
 * semantics, and a few hundred rows cost nothing.
 */
export const ID_REMAP_VIRTUALIZE_THRESHOLD = 200;

/**
 * What refused a field records went in without, as the page says it. A field
 * a run recorded before a picklist's refusal was written again carries
 * nothing, and was a validation rule's.
 */
const REFUSED_BY_KEYS: Readonly<Record<ForgeFieldRefusal, string>> = {
  'validation-rule': 'runResults.writtenWithoutFields.byValidationRule',
  'restricted-picklist': 'runResults.writtenWithoutFields.byRestrictedPicklist',
  'lookup-filter': 'runResults.writtenWithoutFields.byLookupFilter',
  'inactive-owner': 'runResults.writtenWithoutFields.byInactiveOwner',
  'invalid-email': 'runResults.writtenWithoutFields.byInvalidEmail',
};

/** The same, as the copied report says it, in English as the rest of it. */
const REFUSED_BY_REPORT: Readonly<Record<ForgeFieldRefusal, string>> = {
  'validation-rule': 'validation rule',
  'restricted-picklist': 'restricted picklist',
  'lookup-filter': 'lookup filter',
  'inactive-owner': 'inactive owner',
  'invalid-email': 'invalid email address',
};

/** Status badge colors. */
const statusBadgeStyles: Record<string, string> = {
  done: 'bg-status-success/10 text-status-success',
  error: 'bg-status-error/10 text-status-error',
  skipped: 'bg-status-warning/10 text-status-warning',
  // Stopped by a cancel while it was written: some of its rows may be in the
  // target, never all of them. A warning, as an object skipped is.
  stopped: 'bg-status-warning/10 text-status-warning',
};

/** Props for the ForgeResults component. */
export interface ForgeResultsProps {
  /** Additional CSS classes for the root element. */
  className?: string;
}

/**
 * The records written as drafts, in the panel's language: those left drafts,
 * then those that may have their status, which the target org never said.
 */
function draftsWords(t: TFunction, still: number, perhaps: number): string[] {
  return [
    ...(still > 0 ? [t('forgeRun.errorsPanel.leftDrafts', { count: still })] : []),
    ...(perhaps > 0 ? [t('forgeRun.errorsPanel.mayBeDrafts', { count: perhaps })] : []),
  ];
}

/**
 * A part of what the run failed of an object, in the panel's language, for
 * its line in the results table: the stage and how many failed there, or the
 * object skipped whole, then the codes its samples open with. The results
 * file and the copied report say the same in English (`runFailureCell`).
 */
function runFailureWords(
  t: TFunction,
  { stage, failed, skipped, drafts, perhapsDrafts = 0, codes }: RunFailure,
): string {
  const counts = {
    count: failed,
    formatted: formatNumber(failed),
    stage: t(`forgeRun.stage.${stage}`),
  };
  // An object skipped before its read counts none of its rows: "0 failed"
  // would say it lost nothing.
  const said = drafts
    ? draftsWords(t, failed - perhapsDrafts, perhapsDrafts).join(', ')
    : skipped && failed === 0
      ? t('forgeRun.errorsCell.skippedWhole')
      : skipped
        ? t('forgeRun.errorsCell.failedSkipped', counts)
        : t('forgeRun.errorsCell.failed', counts);
  return codes.length > 0 ? `${said} (${codes.join(', ')})` : said;
}

/**
 * One row of the per-object table: an object of the graph, or one the run
 * read or wrote beyond it.
 */
interface ObjectRow {
  /** API name of the object. */
  objectApiName: string;
  /** What the run read of it; nothing for an object it did not read. */
  records: number | undefined;
  /** How the run left it. */
  status: ForgeNodeStatus;
  /** What went wrong with it as discovery described or counted it. */
  errors: readonly string[];
}

/**
 * Forge results summary view.
 *
 * Displays KPI cards with inserted/skipped/remapped counts,
 * a per-object results table, and action buttons for
 * copying reports, exporting JSON, or starting a new forge.
 */
export const ForgeResults: React.FC<ForgeResultsProps> = ({ className }) => {
  const { save, saving } = useFileSave();
  const { t } = useTranslation();
  const sayLine = useCallback((line: string) => operationText(t, line), [t]);
  const result = useForgeStore((s) => s.result);
  const graph = useForgeStore((s) => s.graph);
  const statusesBeyondGraph = useForgeStore((s) => s.statusesBeyondGraph);
  const forgeAgain = useForgeStore((s) => s.forgeAgain);
  const reviewSimulation = useForgeStore((s) => s.reviewSimulation);
  const setPhase = useForgeStore((s) => s.setPhase);
  const logs = useForgeStore((s) => s.logs);
  const config = useForgeStore((s) => s.config);
  const runError = useForgeStore((s) => s.runError);
  const addNotification = useNotificationStore((s) => s.addNotification);

  /**
   * Why the run shown stopped, when an error ended it and these are the
   * results of what it had written by then; null for a run that answered.
   */
  const stoppedOn =
    runError?.stoppedRun && result && runError.stoppedRun.forgeId === result.forgeId
      ? runError.message
      : null;
  /** Whether that error was the user's cancel, said as such rather than by its words. */
  const stoppedByCancel = stoppedOn !== null && runError?.cancelled === true;

  /**
   * What that error means and what to do about it, as the execution screen
   * said it: the results of what the run wrote are where the reader is when
   * the time comes to do it.
   */
  const stoppedHint = useMemo(
    () =>
      stoppedOn === null || stoppedByCancel
        ? null
        : hintNotSaid(translateError(stoppedOn, { module: 'forge' }), stoppedOn, t),
    [stoppedOn, stoppedByCancel, t],
  );

  /**
   * Whether the run shown stopped before its end: an error ended it, or a
   * cancel. Its time is when it stopped, and what it never reached is still
   * to write.
   */
  const stoppedBeforeItsEnd = stoppedOn !== null || result?.cancelled === true;

  const nodes = useMemo(() => graph?.nodes ?? [], [graph]);

  // Sort/filter state
  type SortField = 'objectApiName' | 'recordCount' | 'status';
  type SortDir = 'asc' | 'desc';
  const [sortField, setSortField] = useState<SortField>('objectApiName');
  const [sortDir, setSortDir] = useState<SortDir>('asc');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [showLogs, setShowLogs] = useState(false);

  // What the run created, as the executor counted it. A run never fills in the
  // graph's own per-node counts, so after a real one they add up to zero; a
  // result recorded before the count was carried still falls back on them.
  /** Whether the run was a simulation: nothing was written, and its counts are what a real run would do. */
  const simulation = result?.dryRun === true;
  /** What the checkpoint a simulation was asked for would hold and cost. */
  const simulatedCheckpoint = runCheckpointEstimateOf(result?.checkpoint);
  const inserted = useMemo(
    () =>
      simulation
        ? (result?.wouldInsertCount ?? 0)
        : (result?.createdCount ?? nodes.reduce((sum, n) => sum + n.successCount, 0)),
    [simulation, result?.wouldInsertCount, result?.createdCount, nodes],
  );

  /** Records linked to rather than created: neither created nor failed. */
  const linkedAll = result?.linkedExistingCount ?? 0;
  /**
   * Of them, those linked to a record the run created itself, which the
   * target refused as copies of it: said apart from the records the target
   * held before the run. Counted with them, ten of a run's own accounts read
   * as records the target already held.
   */
  const linkedToOwn = Math.min(linkedAll, result?.linkedToCreatedCount ?? 0);
  /**
   * Of them, those the platform wrote itself with a record the run created —
   * a contact's direct relation to its account, a person account's contact:
   * none was in the target before the run, and the card of the records it
   * held counted them all.
   */
  const byThePlatform = Math.min(linkedAll - linkedToOwn, result?.writtenByThePlatformCount ?? 0);
  /** Records the target already held and named: linked to, neither created nor failed. */
  const linked = linkedAll - linkedToOwn - byThePlatform;

  const idRemaps = result?.idRemapCount ?? 0;

  /** Source -> target Id pairs, ordered as the run produced them. */
  const idRemapRows = useMemo(
    () => Object.entries(result?.idRemapTable ?? {}),
    [result?.idRemapTable],
  );

  /**
   * Source ids whose target is a record the target org already held: those
   * linked to a record the run created itself — refused as its copy — left
   * out, the record being the run's.
   */
  const existingSourceIds = useMemo(() => {
    const linkedIds = result?.idRemapExisting ?? [];
    if (!result || linkedIds.length === 0) return new Set<string>();
    const own = new Set(
      forgeRunCreatedRecords(result).flatMap(({ ids }) => ids.map((id) => id.slice(0, 15))),
    );
    const table = result.idRemapTable ?? {};
    return new Set(
      linkedIds.filter((sourceId) => {
        const target = Object.prototype.hasOwnProperty.call(table, sourceId)
          ? table[sourceId]
          : undefined;
        return typeof target !== 'string' || !own.has(target.slice(0, 15));
      }),
    );
  }, [result]);

  /** Per object, the rows the target refused because it already held them. */
  const existingRecords = useMemo(() => result?.existingRecords ?? [], [result?.existingRecords]);

  /** Per object, the rows written again without the fields the target refused. */
  const writtenWithoutFields = useMemo(
    () => result?.writtenWithoutFields ?? [],
    [result?.writtenWithoutFields],
  );

  /*
   * The run's reports, its failures apart from its notes (`isRunNote`). Every
   * one went to the red panel, where a lookup left empty because its record
   * is not in the clone read as a failure beside the refused rows, in a run
   * whose totals, status and audit entry counted none.
   */
  const { failures, notes } = useMemo(() => {
    const reports = result?.errors ?? [];
    return {
      failures: reports.filter((report) => !isRunNote(report)),
      notes: reports.filter(isRunNote),
    };
  }, [result?.errors]);
  // Records an earlier part of the run lost are said on their own, above the notes.
  const notesShown = useMemo(() => notes.filter((note) => !note.refusedEarlier), [notes]);

  /**
   * Per object, the rows the run read to clone it; null for a result recorded
   * before the run said what it read.
   */
  const readByObject = useMemo(
    () =>
      result?.readByObject
        ? new Map(result.readByObject.map((r) => [r.objectApiName, r.read]))
        : null,
    [result?.readByObject],
  );

  // What the Records column says of a node: what the run read of it, nothing
  // for an object it did not read. The graph's count is discovery's, of the
  // whole table, which a record-scoped clone reads a few rows of: a clone of
  // one opportunity listed every table it touched in full. A result recorded
  // before the run said what it read still shows those counts, as it did.
  const recordsOf = useCallback(
    (node: ForgeGraphNode): number | undefined =>
      readByObject ? readByObject.get(node.objectApiName) : node.recordCount,
    [readByObject],
  );

  // Records the run set out to write: the ones it read. Counted from the
  // graph, the rate and the "written" line measured a clone of one
  // opportunity between two sandboxes, 272 records read, against the 4 315
  // rows discovery counted in the tables of its graph.
  const plannedRecords = useMemo(() => {
    if (result?.readByObject) return result.readByObject.reduce((sum, r) => sum + r.read, 0);
    return result?.graph.totalRecords ?? nodes.reduce((sum, n) => sum + n.recordCount, 0);
  }, [result, nodes]);

  // A record linked to the one the target already held is in the target, and
  // its children point at it: for the rate, it made it. A run with nothing to
  // write did all it had to, unless it failed outright: then it read nothing
  // because each read it tried failed.
  const successRate = useMemo(() => {
    if (plannedRecords === 0) return result?.status === 'failure' ? 0 : 100;
    return Math.round(((inserted + linkedAll) / plannedRecords) * 100);
  }, [plannedRecords, inserted, linkedAll, result?.status]);

  // Objects whose read failed, which the records read leave out: the rate and
  // the written count are measured without them, and a record-scoped run never
  // learned how many rows its scope held of them. Said nowhere, a run that
  // wrote every record it read and could not read its contacts ended partial
  // and read "100%". Empty for a run recorded before it said which reads failed.
  const failedReads = useMemo(() => result?.failedReads ?? [], [result?.failedReads]);

  /** What the page says of the reads that failed, under its sentence; empty when none did. */
  const readFailedNote =
    failedReads.length > 0 ? t('forgeRun.readFailed', { objects: failedReads.join(', ') }) : '';

  /** What the run left out that its status does not count. */
  const shortfalls = useMemo(() => forgeShortfallsOf(result), [result]);

  const anonymizedFieldCount = useMemo(
    () => personalFieldsReplaced(result, nodes, (result?.config ?? config)?.anonymizePII),
    [result, nodes, config],
  );

  /*
   * The calls the run made, as it counted them: its reads, the describes it
   * needed, its writes, the second pass and the files. The card added up
   * discovery's estimates instead — a guess at the writes of whole tables, 0
   * for every object of a starter template — and called it the calls the run
   * consumed. A result that counts none shows the estimate, and says so.
   */
  const apiCalls = result?.apiCalls;
  const estimatedApiCalls = useMemo(() => estimatedApiCallsOf(nodes), [nodes]);

  // Discovery's empty tables are most of a graph — 315 of the 400 objects a
  // clone of one opportunity between two sandboxes reached — and the table
  // listed each, the "Objects skipped" card and the copied report counted
  // them, and the objects left out for a reason worth reading were lost among
  // them. Said in one line, how many, as the clone command says them.
  const emptyTables = useMemo(() => nodes.filter(leftOutAsEmptyTable).length, [nodes]);

  // The objects the table lists: the graph's but its empty tables, and those
  // the run read or wrote beyond it — the catalog beyond the cap, the selling
  // model options, the parent an orphan needed — which are in its counts, its
  // log and its removal and had no row. A run reports their status as it
  // reports a node's; the result says which it could not read.
  const rows = useMemo((): ObjectRow[] => {
    const ofGraph = nodes
      .filter((node) => !leftOutAsEmptyTable(node))
      .map((node) => ({
        objectApiName: node.objectApiName,
        records: recordsOf(node),
        status: node.status,
        errors: node.errors,
      }));
    if (!result) return ofGraph;
    const unread = new Set(result.failedReads ?? []);
    const beyond = objectsBeyondTheGraph(result, nodes).map((objectApiName): ObjectRow => ({
      objectApiName,
      records: readByObject?.get(objectApiName),
      status: statusesBeyondGraph[objectApiName] ?? (unread.has(objectApiName) ? 'error' : 'done'),
      errors: [],
    }));
    return [...ofGraph, ...beyond];
  }, [nodes, result, readByObject, recordsOf, statusesBeyondGraph]);

  /*
   * Each row's Errors cell, by object, a line per thing said: what discovery
   * said of the object, then what the run failed of it, by stage and code, in
   * the panel's language. It held discovery's words alone, and an object
   * whose every row the target refused read "Failed" and "-", while the file
   * the table is saved to and the copied report named the stage and the code.
   */
  const errorLines = useMemo(() => {
    const byObject = new Map<string, string[]>();
    for (const row of rows) {
      const lines = [
        ...(row.errors.length > 0
          ? [row.errors.map((error) => nodeErrorWords(t, error)).join(', ')]
          : []),
        ...runFailuresOf(row.objectApiName, failures).map((part) => runFailureWords(t, part)),
      ];
      if (lines.length > 0) byObject.set(row.objectApiName, lines);
    }
    return byObject;
  }, [rows, failures, t]);

  // Objects, not records: the run keeps no count of the records of an object
  // it skips, and the count a node carries is discovery's, of its whole table.
  // The card added those up, and a clone of one record read as having skipped
  // every row of each table it left out.
  const skippedObjects = useMemo(() => rows.filter((r) => r.status === 'skipped').length, [rows]);

  /** Whether the run failed an object, of the graph or beyond it: what Retry failed is for. */
  const failedObjects = useMemo(() => rows.some((r) => r.status === 'error'), [rows]);

  /*
   * A run that stopped before its end left objects it never reached, which no
   * row shows failed: the retry was offered only for a failed one, and the
   * rest of a cancelled clone could only be written again from the start.
   */
  // A simulation wrote nothing, and no history keeps it: there is nothing to
  // retry against. Review runs it, once the gaps are decided.
  const retryable = !simulation && (failedObjects || stoppedBeforeItsEnd);

  /** Whether the run on screen was a simulation, which wrote nothing. */
  const simulated = ranAsSimulation(result);

  /** Set once a removal took records of the run back: a retry has nothing left to link to. */
  const [removed, setRemoved] = useState(false);
  const handleRemoved = useCallback(() => setRemoved(true), []);
  /** Whether it left nothing of the run: no record to open, to verify nor to keep. */
  const deleted = useRunDeletion(result?.forgeId)?.whole === true;

  /*
   * Nor does a row show the objects the run skipped whole — not createable in
   * the target, not there, or short of a parent that failed or was skipped —
   * or the rows the target refused in an object most of whose rows went in:
   * each is a failure the run reported, and a run whose only casualties they
   * were was offered no retry. A simulation wrote nothing to retry against,
   * and once a removal took the run's records, the extension refuses one.
   * What an earlier part of the run lost is written by a retry too, which
   * links to what every part of it wrote.
   */
  const retryWanted =
    retryable || failures.length > 0 || notes.some((note) => note.refusedEarlier !== undefined);

  /*
   * The graph the history keeps of a clone of the whole org has no relations
   * between its objects (`withoutEdges`): run again, its parents would go
   * unordered and its lookups unmapped, and the extension refuses it
   * (GRAPH_WITHOUT_EDGES). Opened from the history, its results offered Retry
   * all the same, refused every time. They offer the clone of the whole org
   * again in its place, its org discovered anew.
   */
  const keptWithoutEdges = graph?.withoutEdges === true || result?.graph?.withoutEdges === true;
  const retryOffered =
    !simulated && !removed && !keptWithoutEdges && result?.journalGone !== true && retryWanted;
  const wholeOrgAgainOffered = !simulated && keptWithoutEdges && retryWanted;

  /**
   * A run of whole tables that stopped part way can be taken up where it
   * stopped, from the journal the extension kept of it: each object read after
   * the last record it wrote, nothing it wrote written again. Offered while
   * the run is the last part of its journal and its records are in the target.
   */
  const resumeOffered = !simulated && !removed && result?.resumable === true;

  /** Whether the run's only casualties are the objects it skipped whole. */
  const onlySkippedWhole =
    !failedObjects && failures.length > 0 && failures.every((report) => report.skipped === true);

  /** What the retry button says it does, and the hint under it. */
  const [retryLabel, retryHint] = stoppedBeforeItsEnd
    ? ['forgeRun.retryStopped', 'forgeRun.retryStoppedHint']
    : onlySkippedWhole
      ? ['forgeRun.retrySkipped', 'forgeRun.retrySkippedHint']
      : ['forgeRun.retryFailed', 'forgeRun.retryFailedHint'];

  /*
   * A row refused for a required field left empty is the refusal the run's
   * "Auto-fetch parents" fixes when the field is a lookup, as the hint under
   * the refusal says: offered as a retry of its own, with the setting on, for
   * a run that ran without it. Never to a clone of whole tables or of the
   * whole org, which fetches no parent: the retry it was offered wrote the
   * same rows for the same refusals.
   */
  const missingParents =
    retryOffered &&
    isRecordScoped(config) &&
    config?.expandOrphanParents !== true &&
    failures.some(namesARequiredFieldMissing);

  /** Sorted and filtered rows for the results table. */
  const sortedFilteredRows = useMemo(() => {
    let filtered = rows;
    if (statusFilter !== 'all') {
      filtered = filtered.filter((r) => r.status === statusFilter);
    }
    // Records and statuses sort as the column shows them: an object the run
    // did not read sorts below one it read none of, and a status by its word,
    // in the panel's language. By its code, "Échoué" sorted where "error" did.
    const valueOf = (row: ObjectRow): string | number =>
      sortField === 'recordCount'
        ? (row.records ?? -1)
        : sortField === 'status'
          ? t(`forgeRun.nodeStatus.${row.status}`)
          : row.objectApiName;
    const { compare } = collator();
    return [...filtered].sort((a, b) => {
      const aVal = valueOf(a);
      const bVal = valueOf(b);
      if (typeof aVal === 'string' && typeof bVal === 'string') {
        return sortDir === 'asc' ? compare(aVal, bVal) : compare(bVal, aVal);
      }
      if (typeof aVal === 'number' && typeof bVal === 'number') {
        return sortDir === 'asc' ? aVal - bVal : bVal - aVal;
      }
      return 0;
    });
  }, [rows, statusFilter, sortField, sortDir, t]);

  /** What the page says of the empty tables it does not list; empty when there were none. */
  const emptyTablesNote =
    emptyTables > 0 ? t('forgeRun.emptyTablesLeftOut', { count: emptyTables }) : '';

  /** Handle sort column click. */
  const handleSort = useCallback((field: SortField) => {
    setSortField((prev) => {
      if (prev === field) {
        setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
        return prev;
      }
      setSortDir('asc');
      return field;
    });
  }, []);

  /** Build a markdown report from the current results. */
  const buildReport = useCallback((): string => {
    const lines: string[] = [
      '# Forge Execution Report',
      '',
      // As the cards say them: of a dry run, what a real run would do.
      ...(simulation ? ['- Dry run: nothing was written'] : []),
      `- ${simulation ? 'Would be inserted' : 'Inserted'}: ${String(inserted)}`,
      `- ${simulation ? 'Would be linked' : 'Linked'} to existing: ${String(linked)}`,
      // Apart from them, as on the page: the run's own records, refused as copies.
      ...(linkedToOwn > 0
        ? [
            `- ${simulation ? 'Would be linked to records the run would create' : 'Linked to records the run created'} (refused as copies): ${String(linkedToOwn)}`,
          ]
        : []),
      // And the records the platform wrote with them, as the card says them.
      ...(byThePlatform > 0
        ? [
            `- ${simulation ? 'Would be written by the platform with the records the run would create' : 'Written by the platform with the records the run created'}: ${String(byThePlatform)}`,
          ]
        : []),
      // Which sample of the whole org the run copied, as its results say it.
      ...(result?.sample ? [`- Sample of the whole org: ${sampleReportWords(result.sample)}`] : []),
      `- Objects skipped: ${String(skippedObjects)}`,
      `- ID Remaps: ${String(idRemaps)}`,
      `- Success Rate: ${String(successRate)}%`,
      // Next to the rate, as on the page: it counts the records read.
      ...(failedReads.length > 0
        ? [`- Could not be read (not in the rate): ${failedReads.join(', ')}`]
        : []),
      '',
      '## Per-Object Results',
      '',
      '| Object | Records | Status | Errors |',
      '|--------|---------|--------|--------|',
    ];

    // Each status as the run gave it, where the page names it in words: the
    // report is written in English throughout, headings and notes alike. The
    // errors are what discovery said of the object, then what the run failed
    // of it, by stage and code: the run's own failures were left out, and an
    // object whose every row the target refused read "error | -".
    for (const row of rows) {
      const errorText =
        [reportCell(row.errors.join(', ')), runFailureCell(row.objectApiName, failures)]
          .filter(Boolean)
          .join('; ') || '-';
      lines.push(
        `| ${row.objectApiName} | ${String(row.records ?? '-')} | ${row.status} | ${errorText} |`,
      );
    }
    // Under the table, as on the page: the objects it does not list.
    if (emptyTables > 0) {
      lines.push(
        '',
        emptyTables === 1
          ? 'Not listed: 1 object discovery left out because its table is empty in the source.'
          : `Not listed: ${String(emptyTables)} objects discovery left out because their table is empty in the source.`,
      );
    }
    // What the errors and notes panels show, which the report left out: a
    // row per report, the second pass's included, then the notes.
    lines.push(...runErrorsReportLines(failures), ...runNotesReportLines(notes));

    if (existingRecords.length > 0) {
      lines.push('', '## Already in the Target', '', '| Object | Linked | Not identified |');
      lines.push('|--------|--------|----------------|');
      for (const e of existingRecords) {
        const own = e.linkedToCreated ?? 0;
        const linkedCell =
          own > 0
            ? `${String(e.linked - own)} (and ${String(own)} to records the run created)`
            : String(e.linked);
        lines.push(`| ${e.objectApiName} | ${linkedCell} | ${String(e.unidentified)} |`);
      }
    }

    // As on the page: the records the target refused that went in without the
    // fields it named, and which refused each — a validation rule, a
    // restricted picklist or a lookup filter.
    if (writtenWithoutFields.length > 0) {
      lines.push(
        '',
        '## Written Without a Field the Target Refused',
        '',
        '| Object | Field | Records | Refused by | Refusal |',
        '|--------|-------|---------|------------|---------|',
      );
      for (const { objectApiName, fields } of writtenWithoutFields) {
        for (const { field, refusedBy = 'validation-rule', reason, rows: count } of fields) {
          lines.push(
            // The refusal is the org's message: a line break or a `|` in it
            // broke the row.
            `| ${objectApiName} | ${field} | ${String(count)} | ${REFUSED_BY_REPORT[refusedBy]} | ${reportCell(reason)} |`,
          );
        }
      }
    }

    lines.push(...orphanParentsCopiedReportLines(result?.orphanParentsCopied, simulation));
    lines.push(...parentsLeftAloneReportLines(result?.parentsLeftAlone, simulation));
    lines.push(...sentAgainReportLines(result?.sentAgainForALock));
    lines.push(...directRelationsReportLines(result?.directRelations));
    lines.push(...articlesReportLines(result?.articles, simulation));

    // What the run anonymized, and what Verify found of its records and their values.
    if (result) lines.push(...verificationReportLines(result));

    return lines.join('\n');
  }, [
    simulation,
    inserted,
    linked,
    linkedToOwn,
    byThePlatform,
    skippedObjects,
    idRemaps,
    successRate,
    failedReads,
    rows,
    emptyTables,
    failures,
    notes,
    existingRecords,
    writtenWithoutFields,
    result,
  ]);

  /** Copy a markdown report summary to the clipboard. */
  const handleCopyReport = useCallback(async () => {
    const report = buildReport();
    await navigator.clipboard.writeText(report);
  }, [buildReport]);

  /** Serialize result to JSON and copy to clipboard. */
  const handleExportJson = useCallback(async () => {
    await navigator.clipboard.writeText(resultJson(result));
    addNotification({
      level: 'success',
      title: t('forgeRun.exportJson'),
      message: t('forgeRun.exportJson'),
      autoDismissMs: 3000,
    });
  }, [result, addNotification, t]);

  /*
   * Retry what failed: the clone run again against what this run wrote. The
   * objects that failed need what their rows point at, which this run wrote
   * and a new run would write a second time, and in a clone of one record
   * their rows are only known by reading the clone from its root again. So
   * the extension reads it as this run did, links each row this run wrote to
   * the record it made of it, and writes the others — the objects that
   * failed, those skipped for want of them, and a row refused among rows that
   * went in — filling in the lookups this run had to leave empty at them.
   *
   * The button used to put the failed nodes back to idle and show the
   * execution screen without asking the extension for anything: mission
   * control waited on a run that was never started.
   */
  const handleRetryFailed = useCallback(
    (fix?: Pick<ForgeConfig, 'expandOrphanParents'>) => {
      if (!graph || !config || !result) return;
      // The screen as it stands, for a retry stopped at its gate to come back
      // to: the statuses below are what says what failed.
      const shown = useForgeStore.getState();
      const from = {
        graph: shown.graph,
        statusesBeyondGraph: shown.statusesBeyondGraph,
        runError: shown.runError,
        stoppedAt: shown.stoppedAt,
        logs: shown.logs,
        runClock: shown.runClock,
      };
      // A new run, from the statuses up, as Review starts one.
      useForgeStore.getState().resetNodeStatuses();
      // Why the run before stopped at its gate is that run's: this one has its own.
      useForgeRunGateStore.getState().clear();
      const {
        graph: retried,
        anonymizationRules,
        fileCopy,
        muteAutomation,
      } = useForgeStore.getState();
      if (!retried) return;
      actStarted();
      // A fix the retry runs with is the run's configuration from then on: its
      // results, a template saved from them and a retry of it carry the fix.
      const retriedConfig = fix ? { ...config, ...fix } : config;
      if (fix) useForgeStore.setState({ config: retriedConfig });
      // What Review sends, and the run it retries: the extension's history holds
      // what that run wrote.
      const requestId = sendBridgeMessage<ForgeExecuteRequest['payload']>('forge:execute', {
        graph: retried,
        config: retriedConfig,
        anonymizationRules,
        ...(fileCopy.enabled
          ? {
              files: {
                maxFileSizeMB: fileCopy.maxFileSizeMB,
                acceptedAsIs: fileCopy.acceptedAsIs,
              },
            }
          : {}),
        retryOf: result.forgeId,
        // Muted as the run it retries was asked to be, from Review's box.
        ...(muteAutomation ? { muteAutomation: true } : {}),
      });
      useForgeStore.getState().setExecutionRequestId(requestId);
      useForgeStore.getState().markRetry(from);
      setPhase('execution');
    },
    [graph, config, result, setPhase],
  );

  /*
   * Take the run up where it stopped. The extension runs it as its journal
   * says it was set up, and refuses it when the clone on this page was set up
   * otherwise since, or when the org it wrote to is no longer that org.
   */
  const handleResume = useCallback(() => {
    if (!graph || !config || !result) return;
    const shown = useForgeStore.getState();
    const from = {
      graph: shown.graph,
      statusesBeyondGraph: shown.statusesBeyondGraph,
      runError: shown.runError,
      stoppedAt: shown.stoppedAt,
      logs: shown.logs,
      runClock: shown.runClock,
    };
    useForgeStore.getState().resetNodeStatuses();
    useForgeRunGateStore.getState().clear();
    const resumed = useForgeStore.getState().graph;
    if (!resumed) return;
    actStarted();
    // Muted as the run it takes up was asked to be, from Review's box: the
    // extension's journal does not keep the choice.
    const { muteAutomation } = useForgeStore.getState();
    const requestId = sendBridgeMessage<ForgeResumeRunRequest['payload']>('forge:resume-run', {
      forgeId: result.forgeId,
      graph: resumed,
      config,
      ...(muteAutomation ? { muteAutomation: true } : {}),
    });
    useForgeStore.getState().setExecutionRequestId(requestId);
    useForgeStore.getState().markRetry(from);
    setPhase('execution');
  }, [graph, config, result, setPhase]);

  /* ---- Export to a file ---- */
  /** The Id map's rows, each with its object and what became of it. */
  const idMap = useMemo(() => (result ? idMapRows(result) : []), [result]);

  /** The Id map as a CSV file: object, source id, target id, outcome. */
  const handleSaveIdMap = useCallback(() => {
    save(`sandforge-forge-id-map-${exportDate()}.csv`, idMapCsv(idMap), ['csv']);
  }, [idMap, save]);

  /** The roots of a clone from records with their copies, as a CSV file; none of a run that names none. */
  const rootsFile = useMemo(
    () => (result && !simulated ? rootsCsv(result) : undefined),
    [result, simulated],
  );
  const handleSaveRootsCsv = useCallback(() => {
    if (rootsFile !== undefined) {
      save(`sandforge-forge-roots-${exportDate()}.csv`, rootsFile, ['csv']);
    }
  }, [rootsFile, save]);

  /** The per-object results as a CSV file, the rows of the table. */
  const handleSaveResultsCsv = useCallback(() => {
    save(`sandforge-forge-results-${exportDate()}.csv`, objectResultsCsv(rows, result), ['csv']);
  }, [rows, result, save]);

  /*
   * The Id map of a run whose ids are in its journal: the extension reads them
   * there and writes the file where the user picks, a piece at a time — a
   * run past the bound maps more than the page holds.
   */
  const idsExport = useBridgeMutation<ForgeExportIdsResponse['payload']>(
    'forge:export-ids:request',
    {
      responseType: 'forge:export-ids:response',
      errorType: 'forge:export-ids:error',
      timeoutMs: SAVE_FROM_THE_JOURNAL_MS,
    },
  );
  const exportIds = idsExport.mutate;
  const handleSaveIdMapFromJournal = useCallback(() => {
    if (result) exportIds({ forgeId: result.forgeId });
  }, [result, exportIds]);
  const exported = idsExport.data;
  useEffect(() => {
    if (!exported || exported.status === 'cancelled') return;
    addNotification(
      exported.status === 'saved'
        ? {
            level: 'success',
            title: t('common.export'),
            message: t('common.exportSaved', { path: exported.path }),
            autoDismissMs: 4000,
          }
        : { level: 'error', title: t('common.export'), message: saveRefusedWords(exported, t) },
    );
  }, [exported, addNotification, t]);
  const exportError = idsExport.error;
  useEffect(() => {
    if (exportError)
      addNotification({ level: 'error', title: t('common.export'), message: exportError });
  }, [exportError, addNotification, t]);

  /** The whole result as a JSON file, as the clipboard copy holds it. */
  const handleSaveResultJson = useCallback(() => {
    save(`sandforge-forge-result-${exportDate()}.json`, resultJson(result), ['json']);
  }, [result, save]);

  /* ---- Open a created record in the target ---- */
  /** The records the run created, by target id, with their object: none to open once deleted. */
  const created = useMemo(
    () => (result && !simulated && !deleted ? createdTargets(result) : new Map<string, string>()),
    [result, simulated, deleted],
  );
  const opener = useBridgeMutation<ForgeOpenRecordResponse['payload']>('forge:open-record', {
    responseType: 'forge:open-record:response',
    errorType: 'forge:open-record:error',
  });
  const openRecordRequest = opener.mutate;
  /*
   * The page names the run and the record; the extension finds the org and
   * the object in the run's history entry, and builds the address.
   */
  const openRecord = useCallback(
    (recordId: string) => {
      if (result) openRecordRequest({ forgeId: result.forgeId, recordId });
    },
    [result, openRecordRequest],
  );
  /** Why the last record asked for did not open, or null. */
  const openFailure =
    opener.error ?? (opener.data?.status === 'error' ? opener.data.message : null);
  /**
   * The copy of the record the run cloned, to open from the top of the page:
   * it was a button among up to 2 000 ids of the Id map, in write order, the
   * root not marked.
   */
  const rootCopy = useMemo(
    () =>
      result && !simulated && !deleted
        ? rootCopyOf(result, config?.inputMode === 'record' ? config.recordId : undefined)
        : undefined,
    [result, simulated, deleted, config],
  );
  /** The org the run wrote to: its config's target, else its history entry's. */
  const targetOrgId = config?.targetOrgId ?? result?.targetOrgId;
  const targetOrgName = useOrgStore(
    (s) => orgDisplayName(s.orgs.find((o) => o.id === targetOrgId)) || undefined,
  );
  /** Its type, which a report of the run may say. */
  const targetOrgType = useOrgStore((s) => s.orgs.find((o) => o.id === targetOrgId)?.orgType);
  const sourceOrgId = config?.sourceOrgId ?? result?.sourceOrgId;
  const sourceOrgName = useOrgStore(
    (s) => orgDisplayName(s.orgs.find((o) => o.id === sourceOrgId)) || undefined,
  );
  /** What the dry run of a clone of the whole org said at its gate, when this is one. */
  const wholeOrgDryRun = useForgeStore((s) => (simulation ? s.wholeOrgDryRun : null));
  /** Of a simulation of every record past what the target has left, a sample that fits, offered. */
  const sampleOffer = useForgeStore((s) => (simulation ? s.sampleOffer : null));
  const copySampleInstead = useForgeStore((s) => s.copySampleInstead);
  const checkpointAsked = useForgeStore((s) => s.checkpointFirst);

  /** Whether the exports folded under Export… are shown. */
  const [exportOpen, setExportOpen] = useState(false);
  /** The records the run wrote; of a simulation, those a real run would create. */
  const written = inserted + (simulation ? 0 : (result?.updatedCount ?? 0));
  /** The files it copied, which no count of its records holds. */
  const filesCopied = simulation
    ? 0
    : (result?.files?.objects ?? []).reduce((sum, { copied }) => sum + copied, 0);
  /**
   * The records of the parts before it that it filled in or gave their status
   * to, less those the target never said it of.
   */
  const completed = simulation
    ? 0
    : Math.max(0, (result?.wroteToEarlierParts?.length ?? 0) - perhapsDraftsOf(failures));
  const wroteAny = written + filesCopied + completed > 0;
  /**
   * Whether the run left anything to do next: take it up or retry it, verify,
   * keep or take back what it wrote, or rewind to the checkpoint it took
   * first. A simulation wrote nothing.
   */
  const nextStepsShown =
    !simulated && (wroteAny || takenOrDeleted(result?.checkpoint) !== undefined);

  /** The records the run failed, which the sentence counts as the errors panel does. */
  const failed = useMemo(() => failedRecordsOf(failures), [failures]);
  /*
   * How the run ended, as the page opens on it. A success only for a run whose
   * status is one and that is short of nothing: its status ignores a read a
   * bound stopped, and a run with refused records showed a green trophy.
   */
  const outcome = runOutcomeOf({
    status: result?.status ?? 'failure',
    stopped: stoppedBeforeItsEnd,
    simulation,
    written: written + filesCopied + completed,
    shortfalls: shortfallCount(shortfalls),
  });
  /** The colour of what the run wrote: a success's only for a run that did all it set out to. */
  const countVariant = outcome === 'done' ? 'success' : 'default';
  // The rate counts the records read: a success only for a run that did all
  // it set out to, and no colour for a simulation, which wrote nothing.
  const successRateVariant =
    outcome === 'done'
      ? 'success'
      : simulation
        ? 'default'
        : successRate >= 50
          ? 'warning'
          : 'error';

  /** Soft reset: clear result but keep config. */
  const handleForgeAgain = useCallback(() => {
    forgeAgain();
  }, [forgeAgain]);

  /** Back to the input on ALL, between the orgs this run was, for the org to be discovered again. */
  const handleWholeOrgAgain = useCallback(() => {
    useForgeStore.getState().cloneWholeOrgAgain({ sourceOrgId, targetOrgId });
  }, [sourceOrgId, targetOrgId]);

  /*
   * The run in one sentence, of the org as the user knows it. Of the records
   * it set out to write: those it read, less those it linked to a record
   * already there, which went in without a write.
   */
  const sentence = forgeOutcomeSentence(t, {
    simulation,
    stopped: stoppedBeforeItsEnd,
    written,
    toWrite: Math.max(0, plannedRecords - linkedAll),
    failed,
    linked,
    drafts: draftsLeftOf(failures),
    perhapsDrafts: perhapsDraftsOf(failures),
    files: filesCopied,
    completed,
    unanswered: (result?.mayHaveBeenWritten ?? []).length > 0,
    takenUp: result?.retryOf !== undefined,
    org: targetOrgName ?? '',
  });

  /** What stopped the run before its end, under its sentence; empty when it reached it. */
  const stoppedNote =
    stoppedOn === null
      ? ''
      : stoppedByCancel
        ? t('forgeRun.runCancelled')
        : t('forgeRun.runStoppedOn', { message: stoppedOn });

  /** Whether the run offers to be taken up, retried or cloned again: said beside its refusals. */
  const retryShown = resumeOffered || (retryOffered && !!result) || wholeOrgAgainOffered;

  return (
    <div data-testid="forge-results" className={cn('flex flex-col gap-4', className)}>
      {/* The execution screen's announcer unmounts in the pass that shows this
          one, so the finished run is spoken from here. */}
      <ProgressAnnouncer
        message={[
          // What the page opens on: counted apart, a clone whole was heard
          // two records short of those the platform wrote itself.
          sentence,
          stoppedNote,
          // The sentence is of the records read: said alone, a run short of
          // an object it could not read was heard as complete.
          readFailedNote,
        ]
          .filter(Boolean)
          .join(' ')}
        immediate
        testId="forge-results-status"
      />
      {/* Why a retry started from here stopped at its gate: it wrote nothing,
          and these are still the results of the run it retried. */}
      <ForgeRunGateNotice />
      <RunOutcome
        kind={outcome}
        failed={runDrawnAsFailed({
          status: result?.status ?? 'failure',
          cancelled: stoppedByCancel || result?.cancelled === true,
          failedRecords: failed,
        })}
        sentence={sentence}
        testId="forge-results-outcome"
        lines={
          <>
            {/* What the removal below, or the history's, took of it since. */}
            <RunDeletedLine runId={result?.forgeId} testId="forge-results-deleted" />
            {/* Under the sentence, which is not the whole clone: the error
                that stopped it went with the execution screen. */}
            {stoppedOn !== null && (
              <div
                className={cn(
                  'flex items-start gap-2 rounded-md border px-3 py-2 text-xs text-text-primary',
                  stoppedByCancel
                    ? 'border-subtle bg-surface-1'
                    : 'border-status-error/40 bg-status-error/10',
                )}
                data-testid="forge-results-stopped"
                data-cancelled={stoppedByCancel ? 'true' : undefined}
              >
                {stoppedByCancel ? (
                  <Info size={14} className="mt-0.5 shrink-0 text-text-secondary" />
                ) : (
                  <AlertTriangle size={14} className="mt-0.5 shrink-0 text-status-error" />
                )}
                <div className="flex flex-1 flex-col gap-1">
                  <p data-testid="forge-results-stopped-message">{stoppedNote}</p>
                  {stoppedHint && <ErrorExplanation hint={stoppedHint} />}
                </div>
              </div>
            )}
            {/* An object whose read failed is in none of the counts: without
                this a partial run read as a complete one. */}
            {readFailedNote && (
              <div
                className="rounded-sm border border-(--sf-warning) px-4 py-2 text-xs text-status-warning"
                role="status"
                data-testid="forge-results-read-failed"
              >
                {readFailedNote}
              </div>
            )}
            {/* Nor does any count hold what an earlier part of the run lost. */}
            <ForgeRefusedEarlier reports={notes} />
            <ForgeOrphanParentsCopied
              entries={result?.orphanParentsCopied}
              simulation={simulation}
            />
            <ForgeParentsLeftAlone entries={result?.parentsLeftAlone} simulation={simulation} />
            {/* A read stopped by a bound is not a failure and would otherwise
                leave the page showing an unqualified success for a partial clone. */}
            {result?.truncatedObjects && result.truncatedObjects.length > 0 && (
              <div
                className="rounded-sm border border-(--sf-warning) px-4 py-2 text-xs text-status-warning"
                role="status"
                data-testid="forge-results-truncated"
              >
                {t('forgeRun.truncatedRead', { objects: result.truncatedObjects.join(', ') })}
              </div>
            )}
            {/* So is a read stopped at Records per object: the count shown for
                the object is all it took, the rest left in the source. A
                simulation says it too, before anything is written. */}
            {result?.cappedObjects && result.cappedObjects.objects.length > 0 && (
              <div
                className="rounded-sm border border-(--sf-warning) px-4 py-2 text-xs text-status-warning"
                role="status"
                data-testid="forge-results-capped"
              >
                {t('forgeRun.cappedRead', {
                  limit: result.cappedObjects.perObject,
                  objects: result.cappedObjects.objects.join(', '),
                })}
              </div>
            )}
            {/* The values the target took none of, counted here: each is listed
                under the table or in the detail, and none is only there. */}
            {!simulation && (
              <ForgeShortfallLines
                shortfalls={shortfalls}
                currencyRows={currencyRowsOf(result)}
                userLookupsGivenUp={userLookupsGivenUpOf(result)}
              />
            )}
          </>
        }
        refusals={
          failures.length > 0 || retryShown ? (
            <div className="flex flex-col gap-3" data-testid="forge-results-refusals">
              {/* What failed, and the objects skipped whole, by object and stage. */}
              {failures.length > 0 && <ForgeErrorsPanel errors={failures} />}
              {/* Beside them, what takes the run up, retries what failed or
                  clones the org again. */}
              {retryShown && (
                <div className="flex flex-col gap-2" data-testid="forge-results-retry">
                  <div className="flex flex-wrap items-center gap-3">
                    {resumeOffered && (
                      <Button
                        variant="secondary"
                        size="md"
                        icon={<Play size={14} />}
                        onClick={handleResume}
                        aria-describedby="forge-resume-hint"
                        data-testid="forge-resume"
                      >
                        {t('forgeRun.resumeRun')}
                      </Button>
                    )}
                    {retryOffered && result && (
                      <Button
                        variant="secondary"
                        size="md"
                        icon={<RefreshCw size={14} />}
                        onClick={() => handleRetryFailed()}
                        aria-describedby="forge-retry-failed-hint"
                        data-testid="forge-retry-failed"
                      >
                        {t(retryLabel)}
                      </Button>
                    )}
                    {wholeOrgAgainOffered && (
                      <Button
                        variant="secondary"
                        size="md"
                        icon={<RefreshCw size={14} />}
                        onClick={handleWholeOrgAgain}
                        aria-describedby="forge-whole-org-again-hint"
                        data-testid="forge-whole-org-again"
                      >
                        {t('forgeRun.wholeOrgAgain')}
                      </Button>
                    )}
                    {missingParents && result && (
                      <Button
                        variant="secondary"
                        size="md"
                        icon={<RefreshCw size={14} />}
                        onClick={() => handleRetryFailed({ expandOrphanParents: true })}
                        aria-describedby="forge-retry-parents-hint"
                        data-testid="forge-retry-parents"
                      >
                        {t('forgeRun.retryWithParents')}
                      </Button>
                    )}
                  </div>
                  {/* What taking the run up reads, and what it does not write twice. */}
                  {resumeOffered && (
                    <p
                      id="forge-resume-hint"
                      className="text-xs text-text-secondary"
                      data-testid="forge-resume-hint"
                    >
                      {t('forgeRun.resumeRunHint')}
                    </p>
                  )}
                  {/* What the retry writes, and what it does not write twice: a
                      clone run again would otherwise be read as writing
                      everything a second time. */}
                  {retryOffered && result && (
                    <p
                      id="forge-retry-failed-hint"
                      className="text-xs text-text-secondary"
                      data-testid="forge-retry-failed-hint"
                    >
                      {t(retryHint)}
                      {/* A call without an answer is looked for before its rows are written again. */}
                      {(result.mayHaveBeenWritten?.length ?? 0) > 0 &&
                        ` ${t('forgeRun.retryLostCallHint')}`}
                    </p>
                  )}
                  {/* Why the run is not retried, and what cloning the org again leaves. */}
                  {wholeOrgAgainOffered && (
                    <p
                      id="forge-whole-org-again-hint"
                      className="text-xs text-text-secondary"
                      data-testid="forge-whole-org-again-hint"
                    >
                      {t('forgeRun.wholeOrgAgainHint')}
                    </p>
                  )}
                  {missingParents && result && (
                    <p
                      id="forge-retry-parents-hint"
                      className="text-xs text-text-secondary"
                      data-testid="forge-retry-parents-hint"
                    >
                      {t('forgeRun.retryWithParentsHint')}
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : undefined
        }
        primary={
          simulation ? (
            /* A simulation's counts are what a real run would insert, link,
               hold back and fail: the way back to Review, where its gaps are
               decided, is what comes next. */
            <div
              className="flex flex-wrap items-start gap-3 rounded-md border border-subtle bg-surface-1 px-3 py-2 text-xs text-text-primary"
              data-testid="forge-results-simulation"
            >
              <Info size={14} className="mt-0.5 shrink-0 text-hue-forge" />
              <div className="flex flex-1 flex-col gap-1">
                <p>{t('forgeRun.simulation.done')}</p>
                <p data-testid="forge-results-simulation-gaps">
                  {t('forgeRun.simulation.gapsFound', { gaps: result?.gaps?.length ?? 0 })}
                </p>
                {simulatedCheckpoint && (
                  <CheckpointFirstEstimate
                    estimate={simulatedCheckpoint}
                    lead={t('runResults.checkpoint.estimate.simulation')}
                    testId="forge-results-simulation-checkpoint"
                  />
                )}
                {result?.earlierCopies && (
                  <EarlierCopiesNotice
                    copies={result.earlierCopies}
                    run="clone"
                    target={targetOrgName ?? targetOrgId ?? ''}
                    testId="forge-results-simulation-earlier-copies"
                  />
                )}
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={reviewSimulation}
                data-testid="forge-results-simulation-review"
              >
                {t('forgeRun.backToReview')}
              </Button>
            </div>
          ) : rootCopy || outcome === 'done' ? (
            <>
              {rootCopy && (
                <div
                  className="flex flex-wrap items-center gap-2"
                  data-testid="forge-results-open-root"
                >
                  <Button
                    variant="primary"
                    size="md"
                    icon={<ExternalLink size={14} aria-hidden="true" />}
                    onClick={() => openRecord(rootCopy.targetId)}
                    data-testid="forge-results-open-root-btn"
                  >
                    {/* The copy is named by its object's label, else by its API name. */}
                    {targetOrgName
                      ? t('forgeRun.idMapping.openRoot', {
                          object: rootCopy.label ?? rootCopy.objectApiName,
                          org: targetOrgName,
                        })
                      : t('forgeRun.idMapping.openRootInTarget', {
                          object: rootCopy.label ?? rootCopy.objectApiName,
                        })}
                  </Button>
                  {openFailure && (
                    <span role="status" className="text-xs text-status-error">
                      {t('forgeRun.idMapping.openFailed', { message: openFailure })}
                    </span>
                  )}
                </div>
              )}
              {/* A run that worked, asked about once on the machine. */}
              {outcome === 'done' && result && (
                <ReviewOnceLine
                  runId={result.forgeId}
                  report={{
                    module: 'Forge',
                    orgType: targetOrgType,
                    objects: (result.idRemapByObject ?? []).map(({ objectApiName, created }) => ({
                      objectApiName,
                      written: created,
                      failed: 0,
                    })),
                  }}
                  testId="forge-results-review"
                />
              )}
            </>
          ) : undefined
        }
        next={
          /* What to do with what the run wrote: verify it, keep the target as
             it now is, and take the run back. A simulation wrote nothing: it
             has none. */
          nextStepsShown ? (
            <section
              aria-labelledby="forge-next-steps-title"
              className="flex flex-col gap-3"
              data-testid="forge-next-steps"
            >
              <h3 id="forge-next-steps-title" className="text-sm font-semibold text-text-primary">
                {t('forgeRun.nextSteps')}
              </h3>
              {/* What the run created read back once the target has settled. */}
              {result && !deleted && <ForgeResultsVerify run={result} />}
              {/* The target as the clone filled it, kept before the testers start. */}
              <TakeCheckpointNow
                orgId={targetOrgId}
                wrote={wroteAny && !deleted}
                testId="forge-results-checkpoint-now"
              />
              {/* The removal the history of runs offers, of the run on screen,
                  and what it did said in place. */}
              {result && (
                <ForgeResultsRemoval
                  run={result}
                  targetOrgId={config?.targetOrgId}
                  onRemoved={handleRemoved}
                />
              )}
              {/* Under the removal, which takes back what the run wrote alone:
                  the rewind takes back everything since, whoever did it. */}
              <RewindBeforeRun
                checkpoint={takenOrDeleted(result?.checkpoint)}
                orgId={targetOrgId}
                beside="run"
                leftByRemoval={(result?.undo?.kept ?? 0) + (result?.undo?.refused ?? 0) > 0}
                muted={result?.mutedAutomation !== undefined}
                testId="forge-results-checkpoint"
              />
            </section>
          ) : undefined
        }
        detail={
          <>
            {/* The figures a first reader has no use for: how many ids were
                mapped, the rate of the records read and the calls the run
                made. The sentence above says what it wrote. */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <KPICard
                icon="arrow-swap"
                label={t('forgeRun.idRemaps')}
                value={idRemaps}
                variant="default"
              />
              <KPICard
                icon="trophy"
                label={t('forgeRun.successRate')}
                value={`${String(successRate)}%`}
                variant={successRateVariant}
              />
              <KPICard
                icon="zap"
                label={t(
                  apiCalls === undefined
                    ? 'forgeRun.apiCallsEstimated'
                    : 'forgeRun.apiCallsConsumed',
                )}
                value={apiCalls ?? estimatedApiCalls ?? '—'}
                variant="default"
              />
            </div>

            {/* A run past the bound keeps its ids in its journal, not in its
                results: the map is saved from there, or said gone with the journal. */}
            {result?.remapInJournal && !simulated && (
              <div
                data-testid="forge-id-mapping-journal"
                className="rounded-lg border border-subtle bg-surface-1 p-3"
              >
                <h3 className="text-sm font-semibold text-text-primary mb-2">
                  {t('forgeRun.idMapping.title')}
                </h3>
                <p className="text-xs text-text-secondary">
                  {result.journalGone
                    ? t('forge.history.journalGone')
                    : t('forgeRun.idMapping.inJournal', {
                        count: idRemaps,
                        formatted: formatNumber(idRemaps),
                      })}
                </p>
              </div>
            )}

            {/* Source -> target Id map. The executor has always returned this
                table; only its count used to survive, so a finished clone could
                report "312 records" without being able to say where any one of
                them went. */}
            {idRemapRows.length > 0 && (
              <div
                data-testid="forge-id-mapping"
                className="rounded-lg border border-subtle bg-surface-1 p-3"
              >
                <h3 className="text-sm font-semibold text-text-primary mb-2">
                  {t('forgeRun.idMapping.title')}
                </h3>
                <p className="text-xs text-text-secondary mb-2">
                  {t('forgeRun.idMapping.subtitle', { count: idRemapRows.length })}
                  {existingSourceIds.size > 0 &&
                    ` ${t('forgeRun.idMapping.existingNote', { count: existingSourceIds.size })}`}
                  {linkedToOwn > 0 && ` ${t('forgeRun.idMapping.ownNote', { count: linkedToOwn })}`}
                  {created.size > 0 && ` ${t('forgeRun.idMapping.openNote')}`}
                </p>
                {idRemapRows.length > ID_REMAP_VIRTUALIZE_THRESHOLD ? (
                  <div data-testid="forge-id-mapping-virtual">
                    <div className="flex text-xs text-left text-text-secondary">
                      <span className="w-1/2 py-1 pr-3 font-medium">
                        {t('forgeRun.idMapping.sourceId')}
                      </span>
                      <span className="w-1/2 py-1 font-medium">
                        {t('forgeRun.idMapping.targetId')}
                      </span>
                    </div>
                    <VirtualList
                      items={idRemapRows}
                      keyExtractor={([sourceId]) => sourceId}
                      estimatedItemHeight={24}
                      maxHeight="16rem"
                      renderItem={([sourceId, targetId]) => (
                        <div data-testid="forge-id-mapping-row" className="flex text-xs">
                          <span className="w-1/2 py-1 pr-3 font-mono text-text-secondary truncate">
                            {sourceId}
                          </span>
                          <span className="w-1/2 py-1 font-mono text-text-primary truncate">
                            <TargetId
                              id={targetId}
                              object={created.get(targetId)}
                              onOpen={openRecord}
                            />
                            {existingSourceIds.has(sourceId) && <ExistingBadge />}
                          </span>
                        </div>
                      )}
                    />
                  </div>
                ) : (
                  <div className="max-h-64 overflow-y-auto">
                    <table className="w-full text-xs" data-testid="forge-id-mapping-table">
                      <thead>
                        <tr className="text-left text-text-secondary">
                          <th className="py-1 pr-3 font-medium">
                            {t('forgeRun.idMapping.sourceId')}
                          </th>
                          <th className="py-1 font-medium">{t('forgeRun.idMapping.targetId')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {idRemapRows.map(([sourceId, targetId]) => (
                          <tr key={sourceId} data-testid="forge-id-mapping-row">
                            <td className="py-1 pr-3 font-mono text-text-secondary">{sourceId}</td>
                            <td className="py-1 font-mono text-text-primary">
                              <TargetId
                                id={targetId}
                                object={created.get(targetId)}
                                onOpen={openRecord}
                              />
                              {existingSourceIds.has(sourceId) && <ExistingBadge />}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {/* Said where the record was asked for: VS Code may decline to
                    open the page, and the extension refuses a record the run's
                    history does not name as created. */}
                <p
                  role="status"
                  data-testid="forge-id-mapping-open-status"
                  className="mt-1 text-xs text-status-error"
                >
                  {openFailure ? t('forgeRun.idMapping.openFailed', { message: openFailure }) : ''}
                </p>
              </div>
            )}

            {/* Rows the target refused because it already held them. Linked
                ones are neither created nor failed, and a duplicate Salesforce
                did not name is a failure whose children lost their lookup — the
                errors panel above counts it. */}
            {existingRecords.length > 0 && (
              <div
                className="rounded-sm border border-subtle px-4 py-2 text-xs text-text-secondary"
                role="status"
                data-testid="forge-results-existing"
              >
                <p className="font-medium text-text-primary">
                  {t('forgeRun.existingRecords.title')}
                </p>
                <p className="mt-0.5">{t('forgeRun.existingRecords.hint')}</p>
                <ul className="mt-1 space-y-0.5">
                  {existingRecords.map((e) => (
                    <li key={e.objectApiName} data-testid="forge-results-existing-row">
                      <span className="font-mono text-text-primary">{e.objectApiName}</span>
                      {e.linked - (e.linkedToCreated ?? 0) > 0 &&
                        ` — ${t('forgeRun.existingRecords.linked', { count: e.linked - (e.linkedToCreated ?? 0) })}`}
                      {(e.linkedToCreated ?? 0) > 0 &&
                        ` — ${t('forgeRun.existingRecords.linkedToOwn', { count: e.linkedToCreated ?? 0 })}`}
                      {e.unidentified > 0 && (
                        <span className="text-status-warning">
                          {` — ${t('forgeRun.existingRecords.unidentified', { count: e.unidentified })}`}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Whether the emails and phone numbers went neutralized — and how
                many — or as the source holds them, which the target's
                automation may have used to reach real people. */}
            {result?.contactPoints && (
              <ForgeContactPointsResult report={result.contactPoints} simulation={simulation} />
            )}

            {/* The names of its other records the run read every text for. */}
            {result?.namesInTexts && (
              <NamesInTextsResult report={result.namesInTexts} simulation={simulation} />
            )}

            {/* The keys it wrote as read that hold personal data. */}
            {result?.heldInKeys && <HeldInKeysResult held={result.heldInKeys} />}

            {/* Whose the records went in as: kept, or given to the user the
                run wrote as, with why. */}
            {result?.owners && <ForgeOwnersResult report={result.owners} simulation={simulation} />}

            {/* The decisions taken on Review the run applied, each with the
                rows it changed: a simulation applies them as a real run does. */}
            {result?.decisionsApplied && result.decisionsApplied.length > 0 && (
              <ForgeDecisionsResult decisions={result.decisionsApplied} simulated={simulated} />
            )}
            {/* Picklist values the target would have refused, for the field or
                for the record type the rows went in with: replaced or left out,
                and said per object and field with why. */}
            {result?.picklistValuesChanged && result.picklistValuesChanged.length > 0 && (
              <ForgePicklistsResult changes={result.picklistValuesChanged} />
            )}
            {/* Rows in a currency the target does not hold active went in
                another, their amounts converted into it: said per object, with
                the fields. */}
            {result?.currenciesReplaced && result.currenciesReplaced.length > 0 && (
              <ForgeCurrenciesResult entries={result.currenciesReplaced} />
            )}
            {/* The order products and the prices that take an amount of the target's. */}
            <ListPricesLeftOutLine
              lines={result?.listPricesLeftOut}
              prices={result?.pricesAtStandard}
              testId="forge-list-prices-left-out"
              className="text-xs text-text-secondary"
            />
            {/* The record type the target gave the records the run created
                without one — of a simulation, what the describe of the user it
                writes as says it would —, the type read back from them once
                written, and what still ran of a muted run named where it set
                another. */}
            <RecordTypesGivenSection
              entries={result?.recordTypesGiven}
              stage={simulation ? 'predicted' : 'written'}
              stillRan={stillRanOf(result?.mutedAutomation)}
              testId="forge-results-record-types"
            />

            {/* Collapsible execution logs */}
            {logs.length > 0 && (
              <div>
                <button
                  type="button"
                  data-testid="forge-results-toggle-logs"
                  onClick={() => setShowLogs((prev) => !prev)}
                  className="flex items-center gap-2 text-sm text-text-secondary hover:text-text-primary transition-colors mb-2"
                >
                  <ChevronRight
                    size={14}
                    className={cn('transition-transform', showLogs && 'rotate-90')}
                  />
                  <FileText size={14} />
                  {showLogs ? t('forgeRun.hideLogs') : t('forgeRun.showLogs')}
                  <span className="text-text-secondary">({String(logs.length)})</span>
                </button>
                {showLogs && (
                  <LogStream
                    onExport={save}
                    entries={logs as unknown as LogEntry[]}
                    say={sayLine}
                    className="max-h-64"
                    autoScroll={false}
                  />
                )}
              </div>
            )}
          </>
        }
      >
        {/* A clone of the whole org's dry run stops at its gate: what it says
            there, refusals first, beside the counts below. */}
        {wholeOrgDryRun && (
          <ForgeWholeOrgDryRunResult
            dry={wholeOrgDryRun}
            source={sourceOrgName ?? sourceOrgId ?? ''}
            target={targetOrgName ?? targetOrgId ?? ''}
            anonymization={result?.config ?? config}
            checkpointAsked={checkpointAsked}
            sampleOffer={sampleOffer}
            onCopySample={copySampleInstead}
          />
        )}
        {/* What a run of a sample wrote of each object, against what its plan
            kept: its success says every record of the plan was written. */}
        {result?.sample && !simulated && (
          <ForgeSampleResult sample={result.sample} source={sourceOrgName ?? sourceOrgId ?? ''} />
        )}
        {/* What a clone from the records a query chose did of them: where they
            came from, how many were written, refused or gone, what reading what
            they reach sent the source, and how each object's records came in. */}
        {result?.roots && (
          <ForgeRootsResult
            roots={result.roots}
            {...(result.reads ? { reads: result.reads } : {})}
            {...(result.readByObject ? { readByObject: result.readByObject } : {})}
            simulated={simulated}
            source={sourceOrgName ?? sourceOrgId ?? ''}
            {...(rootsFile !== undefined ? { onExport: handleSaveRootsCsv } : {})}
          />
        )}
        {/* What the run muted of the target's automation, when Review's box
            asked it to: the sets assigned for it, what they silenced and what
            still ran. */}
        <MutedAutomationResult
          muted={result?.mutedAutomation}
          org={targetOrgName ?? config?.targetOrgId ?? ''}
          testId="forge-results-muted"
        />

        {/* What a run that anonymized copied as the source holds it of the
            fields the org classifies, and the objects it would not say. */}
        {(result?.config ?? config)?.anonymizePII && (
          <>
            <OrgClassificationNotes graph={graph} leftAlone />
            <OptOutsLeft graph={graph} />
            <CopiedAsReadBefore copied={result?.copiedAsReadBefore} />
          </>
        )}

        {/* The counts by kind, over the table: a success's colour only for a
            run that did all it set out to. */}
        <m.div
          variants={staggerContainer}
          initial="hidden"
          animate="visible"
          className={cn(
            'grid grid-cols-2 gap-3 sm:grid-cols-3',
            KPI_COLUMNS[
              (linked > 0 ? 1 : 0) + (linkedToOwn > 0 ? 1 : 0) + (byThePlatform > 0 ? 1 : 0)
            ],
          )}
        >
          <KPICard
            icon="check"
            label={t(simulation ? 'forgeRun.simulation.wouldInsert' : 'forgeRun.inserted')}
            value={inserted}
            variant={countVariant}
          />
          {/* Shown only when the target held some: a card reading zero on
              every ordinary run would be noise. */}
          {linked > 0 && (
            <KPICard
              icon="link"
              label={t(
                simulation ? 'forgeRun.simulation.wouldLinkExisting' : 'forgeRun.linkedExisting',
              )}
              value={linked}
              variant={countVariant}
            />
          )}
          {/* Apart from them: rows the target refused as copies of a record
              the run had just written, linked to the run's own. */}
          {linkedToOwn > 0 && (
            <KPICard
              icon="link"
              label={t(simulation ? 'forgeRun.simulation.wouldLinkToOwn' : 'forgeRun.linkedToOwn')}
              value={linkedToOwn}
              variant={countVariant}
            />
          )}
          {/* And rows the platform wrote itself with the run's records, which
              were never in the target before it. A simulation's in the
              conditional: it wrote nothing, nor did the platform. */}
          {byThePlatform > 0 && (
            <KPICard
              icon="link"
              label={t(
                simulation
                  ? 'forgeRun.simulation.wouldBeWrittenByThePlatform'
                  : 'forgeRun.writtenByThePlatform',
              )}
              value={byThePlatform}
              variant={countVariant}
            />
          )}
          <KPICard
            icon="debug-step-over"
            label={t('forgeRun.objectsSkipped')}
            value={skippedObjects}
            variant="warning"
          />
          <KPICard
            icon="shield"
            label={t(
              simulation ? 'forgeRun.simulation.anonymizedFields' : 'forgeRun.anonymizedFields',
            )}
            value={anonymizedFieldCount}
            variant="default"
          />
        </m.div>

        {/* Duration + timestamp */}
        {result && (
          <div className="flex items-center gap-4 text-sm text-text-secondary">
            <span data-testid="forge-results-duration">
              {t('forgeRun.executionDuration')}:{' '}
              <strong className="text-text-primary">
                {formatElapsed(Math.round(result.duration / 1000))}
              </strong>
            </span>
            <span data-testid="forge-results-timestamp">
              {/* When it stopped, for a run that did not complete. */}
              {t(
                stoppedBeforeItsEnd ? 'forgeRun.executionStoppedAt' : 'forgeRun.executionTimestamp',
              )}
              :{' '}
              <strong className="text-text-primary">
                {/* A stored time that is not a date read "Invalid Date". */}
                {formatStoredDate(result.timestamp, (date) => date.toLocaleString(uiLocale())) ??
                  t('common.dateUnknown')}
              </strong>
            </span>
          </div>
        )}

        {/* Per-object results table */}
        <m.div variants={slideUp} initial="hidden" animate="visible">
          <div className="flex items-center gap-2 mb-2">
            <select
              data-testid="forge-results-status-filter"
              aria-label={t('forgeRun.statusFilterLabel')}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className={cn(
                'px-2 py-1 rounded-sm text-xs',
                'bg-(--sf-bg-input)',
                'text-(--sf-text-input)',
                'border border-(--sf-border-input)',
              )}
            >
              <option value="all">{t('forgeRun.filterByStatus')}</option>
              <option value="done">{t('forgeRun.done')}</option>
              <option value="error">{t('forgeRun.failed')}</option>
              <option value="skipped">{t('forgeRun.skipped')}</option>
              <option value="stopped">{t('forgeRun.stoppedObjects')}</option>
            </select>
          </div>
          <div className="overflow-x-auto rounded-lg border border-subtle bg-surface-1">
            <table className="w-full text-sm" data-testid="forge-results-table">
              <thead>
                <tr className="border-b border-subtle text-left text-text-secondary">
                  {/* Each sort trigger is a real button — a click handler on the
                      <th> alone is unreachable by keyboard — while aria-sort stays
                      on the <th>, the only element it is announced from. */}
                  <th
                    className="px-4 py-2 font-medium select-none"
                    aria-sort={
                      sortField === 'objectApiName'
                        ? sortDir === 'asc'
                          ? 'ascending'
                          : 'descending'
                        : undefined
                    }
                  >
                    <button
                      type="button"
                      data-testid="forge-results-sort-object"
                      className="inline-flex w-full cursor-pointer items-center gap-1 text-left hover:text-text-primary"
                      onClick={() => handleSort('objectApiName')}
                    >
                      {t('forgeRun.object')}
                      {sortField === 'objectApiName' &&
                        (sortDir === 'asc' ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}
                    </button>
                  </th>
                  <th
                    className="px-4 py-2 font-medium select-none"
                    aria-sort={
                      sortField === 'recordCount'
                        ? sortDir === 'asc'
                          ? 'ascending'
                          : 'descending'
                        : undefined
                    }
                  >
                    <button
                      type="button"
                      data-testid="forge-results-sort-records"
                      className="inline-flex w-full cursor-pointer items-center gap-1 text-left hover:text-text-primary"
                      onClick={() => handleSort('recordCount')}
                    >
                      {t('forgeRun.records')}
                      {sortField === 'recordCount' &&
                        (sortDir === 'asc' ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}
                    </button>
                  </th>
                  <th
                    className="px-4 py-2 font-medium select-none"
                    aria-sort={
                      sortField === 'status'
                        ? sortDir === 'asc'
                          ? 'ascending'
                          : 'descending'
                        : undefined
                    }
                  >
                    <button
                      type="button"
                      data-testid="forge-results-sort-status"
                      className="inline-flex w-full cursor-pointer items-center gap-1 text-left hover:text-text-primary"
                      onClick={() => handleSort('status')}
                    >
                      {t('forgeRun.status')}
                      {sortField === 'status' &&
                        (sortDir === 'asc' ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}
                    </button>
                  </th>
                  <th className="px-4 py-2 font-medium">{t('forgeRun.errors')}</th>
                </tr>
              </thead>
              <tbody>
                {sortedFilteredRows.map((row) => (
                  <tr
                    key={row.objectApiName}
                    data-testid="forge-results-row"
                    className="border-b border-subtle last:border-b-0"
                  >
                    <td className="px-4 py-2 font-mono text-text-primary">{row.objectApiName}</td>
                    <td className="px-4 py-2 tabular-nums text-text-primary">
                      {row.records ?? '-'}
                    </td>
                    <td className="px-4 py-2">
                      {/* In words: the badge printed the code — "done",
                          "error" — in every language. The copied report keeps
                          the code: it is written in English throughout. */}
                      <span
                        data-testid={`forge-results-status-${row.status}`}
                        className={cn(
                          'inline-block rounded-full px-2 py-0.5 text-xs font-medium',
                          statusBadgeStyles[row.status] ?? 'bg-surface-2 text-text-secondary',
                        )}
                      >
                        {t(`forgeRun.nodeStatus.${row.status}`)}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-text-secondary">
                      {errorLines.get(row.objectApiName)?.map((line, index) => (
                        <span
                          // A line per report: two can say the same words.
                          key={index}
                          data-testid="forge-results-error-line"
                          className="block"
                        >
                          {line}
                        </span>
                      )) ?? '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {emptyTablesNote && (
            <p
              className="mt-2 text-xs text-text-secondary"
              data-testid="forge-results-empty-tables"
            >
              {emptyTablesNote}
            </p>
          )}
        </m.div>

        {/* The notes, which count no failure: what the run did differently,
            or could not check. */}
        {notesShown.length > 0 && <ForgeNotesPanel notes={notesShown} />}

        {/* The files of the cloned records, for a run asked to copy them: what
            it copied, and every file it left out with why. */}
        {result?.files && <ForgeFilesResult files={result.files} />}

        {/* Read, a field holding a file's content gives its file's address,
            never the file: the clone left each one empty, and says which. */}
        {result?.fileContentFieldsLeftOut && result.fileContentFieldsLeftOut.length > 0 && (
          <div
            className="rounded-sm border border-subtle px-4 py-2 text-xs text-text-secondary"
            role="status"
            data-testid="forge-results-file-content"
          >
            <p>{t('forgeRun.fileContentLeftOut')}</p>
            <ul className="mt-1 space-y-0.5">
              {result.fileContentFieldsLeftOut.map(({ objectApiName, fields }) => (
                <li key={objectApiName} data-testid="forge-results-file-content-row">
                  <span className="font-mono text-text-primary">{objectApiName}</span>
                  {` — ${fields.join(', ')}`}
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Read without View Encrypted Data, an encrypted field gives its
            mask: the clone left each one out rather than copy the mask, and
            says so. */}
        {result?.encryptedFieldsLeftOut && result.encryptedFieldsLeftOut.length > 0 && (
          <ul
            className="rounded-sm border border-subtle px-4 py-2 text-xs text-status-warning space-y-0.5"
            data-testid="forge-results-encrypted"
          >
            {result.encryptedFieldsLeftOut.map(({ objectApiName, fields, encryptedUnread }) => (
              <li key={objectApiName}>
                {encryptedLeftOutText(
                  t,
                  fields.map((field) => `${objectApiName}.${field}`),
                  encryptedUnread,
                )}
              </li>
            ))}
          </ul>
        )}
        {/* The fields the target took none of the values of, and why. */}
        {result?.fieldsNotWritten && (
          <ForgeFieldsNotWrittenResult entries={result.fieldsNotWritten} simulated={simulated} />
        )}
        {/* Refused by a validation rule of the target on the fields it named,
            by a restricted picklist on their value, or by the lookup filter of
            a lookup it lets be empty, these records went in once written again
            without them: in the target, each short of a value the source held.
            Which field, how many records, what refused it, and the refusal's
            own words. */}
        {writtenWithoutFields.length > 0 && (
          <div
            className="rounded-sm border border-subtle px-4 py-2 text-xs text-text-secondary"
            role="status"
            data-testid="forge-results-written-without"
          >
            <p className="font-medium text-text-primary">
              {t('runResults.writtenWithoutFields.title')}
            </p>
            <p className="mt-0.5">{t('runResults.writtenWithoutFields.hint')}</p>
            <ul className="mt-1 space-y-0.5">
              {writtenWithoutFields.flatMap(({ objectApiName, fields }) =>
                fields.map(({ field, refusedBy = 'validation-rule', reason, rows }) => (
                  <li
                    key={`${objectApiName}.${field}\u0000${reason}`}
                    data-testid="forge-results-written-without-row"
                  >
                    <span className="font-mono text-text-primary">{`${objectApiName}.${field}`}</span>
                    {` — ${t('common.recordCount', { count: rows })} — ${t(REFUSED_BY_KEYS[refusedBy])} — `}
                    <span className="font-mono">{reason}</span>
                  </li>
                )),
              )}
            </ul>
          </div>
        )}
        <ForgeSentAgainForALock entries={result?.sentAgainForALock} />
        <ForgeDirectRelations said={result?.directRelations} />
        <ForgeArticlesResult entries={result?.articles} simulation={simulation} />
      </RunOutcome>

      {/* Then what is kept of the run, and a new one: the five exports folded
          under Export…, the template, and Forge again, secondary. */}
      <m.div
        variants={slideUp}
        initial="hidden"
        animate="visible"
        className="flex flex-wrap items-center gap-3"
        data-testid="forge-results-actions"
      >
        <Button
          variant="secondary"
          size="md"
          icon={<Download size={14} />}
          onClick={() => setExportOpen((open) => !open)}
          aria-expanded={exportOpen}
          aria-controls="forge-results-export-list"
          data-testid="forge-results-export"
        >
          {t('forgeRun.exportMenu')}
          {exportOpen ? (
            <ChevronUp size={14} aria-hidden="true" />
          ) : (
            <ChevronDown size={14} aria-hidden="true" />
          )}
        </Button>
        <Button
          variant="secondary"
          size="md"
          icon={<RotateCcw size={14} />}
          onClick={handleForgeAgain}
          data-testid="forge-again"
        >
          {t('forgeRun.forgeAgain')}
        </Button>
      </m.div>
      <div
        id="forge-results-export-list"
        hidden={!exportOpen}
        className="flex flex-wrap items-center gap-3"
        data-testid="forge-results-export-list"
      >
        <Button
          variant="secondary"
          size="md"
          icon={<Copy size={14} />}
          onClick={handleCopyReport}
          data-testid="forge-copy-report"
        >
          {t('forgeRun.copyReport')}
        </Button>
        <Button
          variant="secondary"
          size="md"
          icon={<Download size={14} />}
          onClick={handleExportJson}
          data-testid="forge-export-json"
        >
          {t('forgeRun.exportJson')}
        </Button>
        {/* Saved by the host as files, beside the clipboard copies above. */}
        {result?.remapInJournal && !result.journalGone && !simulated && (
          <Button
            variant="secondary"
            size="md"
            icon={<FileDown size={14} />}
            onClick={handleSaveIdMapFromJournal}
            loading={idsExport.loading}
            disabled={idsExport.loading}
            data-testid="forge-save-id-map-journal"
          >
            {t('forgeRun.saveIdMapCsv')}
          </Button>
        )}
        {idMap.length > 0 && (
          <Button
            variant="secondary"
            size="md"
            icon={<FileDown size={14} />}
            onClick={handleSaveIdMap}
            disabled={saving}
            focusableWhenDisabled
            data-testid="forge-save-id-map"
          >
            {t('forgeRun.saveIdMapCsv')}
          </Button>
        )}
        <Button
          variant="secondary"
          size="md"
          icon={<FileDown size={14} />}
          onClick={handleSaveResultsCsv}
          disabled={saving}
          focusableWhenDisabled
          data-testid="forge-save-results-csv"
        >
          {t('forgeRun.saveResultsCsv')}
        </Button>
        <Button
          variant="secondary"
          size="md"
          icon={<FileDown size={14} />}
          onClick={handleSaveResultJson}
          disabled={saving || !result}
          focusableWhenDisabled
          data-testid="forge-save-result-json"
        >
          {t('forgeRun.saveResultJson')}
        </Button>
      </div>
      {/* The run saved as a template, with the form Review saves one with. */}
      <ForgeSaveTemplate
        idPrefix="forge-save-template"
        openerTestId="forge-save-template"
        size="md"
        recordCount={plannedRecords}
      />
      {/* The run as a file, a line and a resource of sandforge.yaml. */}
      <ForgeResultAsCode recordCount={plannedRecords} />
    </div>
  );
};

/**
 * The line of each kind of value the run is short of, with its i18n key. The
 * first five are listed in full under the table, the last four in the
 * detail, which their line names.
 */
const SHORTFALL_LINES: ReadonlyArray<[keyof ForgeShortfalls, string]> = [
  ['fieldsNotWritten', 'forgeRun.outcome.fieldsNotWritten'],
  ['writtenWithout', 'forgeRun.outcome.writtenWithout'],
  ['encrypted', 'forgeRun.outcome.encrypted'],
  ['fileContent', 'forgeRun.outcome.fileContent'],
  ['filesLeftOut', 'forgeRun.outcome.filesLeftOut'],
  ['picklistLeftOut', 'forgeRun.outcome.picklistLeftOut'],
  ['userLookupsLeftEmpty', 'forgeRun.outcome.userLookupsLeftEmpty'],
  ['numbersExhausted', 'forgeRun.outcome.numbersExhausted'],
  ['namesNotLookedFor', 'forgeRun.outcome.namesNotLookedFor'],
];

/**
 * Under the sentence, the values the run did not write, counted by kind, the
 * lookups at a user its choice of owners empties and the records it wrote in
 * another currency: each is listed in full under the table or in the detail.
 * The lines of the reads it could not finish are the page's own notices, said
 * above these.
 */
const ForgeShortfallLines: React.FC<{
  shortfalls: ForgeShortfalls;
  currencyRows: number;
  userLookupsGivenUp: number;
}> = ({ shortfalls, currencyRows, userLookupsGivenUp }) => {
  const { t } = useTranslation();
  const lines = SHORTFALL_LINES.filter(([kind]) => shortfalls[kind] > 0);
  if (lines.length === 0 && currencyRows === 0 && userLookupsGivenUp === 0) return null;
  return (
    <ul
      className="flex list-disc flex-col gap-0.5 pl-5 text-xs text-text-primary"
      data-testid="forge-results-short"
    >
      {lines.map(([kind, key]) => (
        <li key={kind} data-testid={`forge-results-short-${kind}`}>
          {t(key, { count: shortfalls[kind], formatted: formatNumber(shortfalls[kind]) })}
        </li>
      ))}
      {userLookupsGivenUp > 0 && (
        <li data-testid="forge-results-short-userLookupsGivenUp">
          {t('forgeRun.outcome.userLookupsGivenUp', {
            count: userLookupsGivenUp,
            formatted: formatNumber(userLookupsGivenUp),
          })}
        </li>
      )}
      {currencyRows > 0 && (
        <li data-testid="forge-results-short-currencies">
          {t('forgeRun.outcome.currencies', {
            count: currencyRows,
            formatted: formatNumber(currencyRows),
          })}
        </li>
      )}
    </ul>
  );
};

/**
 * Marks an Id-map row whose target is a record the target org already held:
 * the map alone reads every row as a record this run created.
 */
const ExistingBadge: React.FC = () => {
  const { t } = useTranslation();
  return (
    <span
      data-testid="forge-id-mapping-existing"
      className="ml-2 inline-block rounded-full bg-surface-2 px-1.5 font-sans text-text-secondary"
    >
      {t('forgeRun.idMapping.existingBadge')}
    </span>
  );
};

/**
 * A target id of the Id map: for a record the run created, a button that has
 * the extension open it in the target org, named for what it opens; any other
 * id as text. The run linked to a record the target already held, and found
 * the others there: its history names neither as created, and the extension
 * opens only a record it does.
 */
const TargetId: React.FC<{
  id: string;
  /** The object of the record, when the run created it. */
  object: string | undefined;
  onOpen: (id: string) => void;
}> = ({ id, object, onOpen }) => {
  const { t } = useTranslation();
  if (object === undefined) return <>{id}</>;
  return (
    <button
      type="button"
      onClick={() => onOpen(id)}
      aria-label={t('forgeRun.idMapping.openRecord', { object, id })}
      data-testid="forge-id-mapping-open"
      className="inline-flex items-center gap-1 font-mono text-text-primary underline decoration-dotted underline-offset-2 hover:decoration-solid"
    >
      {id}
      <ExternalLink size={10} aria-hidden="true" className="shrink-0" />
    </button>
  );
};

/** Stage label colour and i18n key. */
const stageStyles: Record<ForgeExecutionError['stage'], { labelKey: string; cls: string }> = {
  insert: { labelKey: 'forgeRun.stage.insert', cls: 'bg-status-error/10 text-status-error' },
  query: { labelKey: 'forgeRun.stage.query', cls: 'bg-hue-orange/10 text-hue-orange' },
  scope: { labelKey: 'forgeRun.stage.scope', cls: 'bg-status-warning/10 text-status-warning' },
};

/** Of records written as drafts, and left so: they are in the target, short of their status. */
const LEFT_DRAFT_STYLE = {
  labelKey: 'forgeRun.stage.leftDraft',
  cls: 'bg-status-warning/10 text-status-warning',
};

/** The same when the target org never said whether one of them is still a draft. */
const PERHAPS_DRAFT_STYLE = { ...LEFT_DRAFT_STYLE, labelKey: 'forgeRun.stage.mayBeDraft' };

/**
 * Structured errors panel — surfaces the failures of
 * `ForgeExecutionResult.errors` from the executor, and the objects it skipped
 * whole, grouped by object and stage, with up to three sample failures and
 * the raw Salesforce status codes. Lets the user see exactly which
 * fields/records broke without re-running the operation. Its notes have a
 * panel of their own (`ForgeNotesPanel`).
 */
const ForgeErrorsPanel: React.FC<{ errors: ForgeExecutionError[] }> = ({ errors }) => {
  const { t } = useTranslation();
  const noteText = useRunNoteText();
  const titleText = useRunTitleText();
  /** The rows opened or closed by hand; any other is closed, but the first. */
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());

  /*
   * The failed records and their objects, then apart, as the copied report
   * counts them, those written and left drafts, and what the passes left: the
   * lookups the second pass left empty
   * — those records are in the target, and the run counts them failed
   * nowhere — and the parents fetched outside the clone that could not be
   * copied, whose rows are already failed under their own object. Added to
   * the records, with each pass counted as an object, they read "3 objects ·
   * 4 records" of 3 records of 2 objects. An object can have two reports —
   * its rows refused at insert, and the statuses it was not given back — and
   * counted per report, it was counted twice.
   */
  const totals = useMemo(() => {
    const ofObjects = errors.filter((e) => !isPassReport(e) && !isDraftsReport(e));
    let failedRecords = 0;
    for (const e of ofObjects) failedRecords += e.failedCount;
    const objectCount = new Set(ofObjects.map((e) => e.objectApiName)).size;
    const leftEmpty = lookupsLeftEmptyOf(errors)?.leftEmpty ?? 0;
    const parentsNotCopied = parentsNotCopiedOf(errors);
    return [
      ...(objectCount > 0
        ? [
            t('common.objectCount', { count: objectCount }),
            t('common.recordCount', { count: failedRecords }),
          ]
        : []),
      ...draftsWords(t, draftsLeftOf(errors), perhapsDraftsOf(errors)),
      ...(leftEmpty > 0 ? [t('forgeRun.errorsPanel.lookupsLeftEmpty', { count: leftEmpty })] : []),
      ...(parentsNotCopied > 0
        ? [t('forgeRun.errorsPanel.parentsNotCopied', { count: parentsNotCopied })]
        : []),
    ].join(' · ');
  }, [errors, t]);

  return (
    <m.div
      variants={slideUp}
      initial="hidden"
      animate="visible"
      data-testid="forge-errors-panel"
      // The border marks the panel: a tint here sat under every stage badge's own.
      className="rounded-lg border border-status-error/30"
    >
      <div className="flex items-center gap-2 px-4 py-3 border-b border-status-error/20">
        <AlertTriangle size={16} className="text-status-error" />
        <h3 className="text-sm font-semibold text-text-primary">
          {t('forgeRun.errorsPanel.title', { defaultValue: 'Execution errors' })}
        </h3>
        <span
          data-testid="forge-errors-totals"
          className="text-xs text-text-secondary ml-auto tabular-nums"
        >
          {totals}
        </span>
      </div>
      <ul className="divide-y divide-status-error/10">
        {errors.map((err, index) => {
          // An object can have two reports at one stage — its rows refused at
          // insert, and the statuses it was not given back — so its name and
          // the stage do not tell the rows apart; their place in the list does.
          const key = `${err.objectApiName}__${err.stage}__${index}`;
          // The first reason is read without a click: the objects after it
          // often failed for it.
          const isOpen = toggled.get(key) ?? index === 0;
          const stage = !isDraftsReport(err)
            ? stageStyles[err.stage]
            : draftsLeftOf([err]) > 0
              ? LEFT_DRAFT_STYLE
              : PERHAPS_DRAFT_STYLE;
          return (
            <li key={key} data-testid="forge-errors-row" className="px-4 py-2">
              <button
                type="button"
                onClick={() => setToggled((prev) => new Map(prev).set(key, !isOpen))}
                className="w-full flex items-center gap-2 text-left text-sm hover:text-text-primary transition-colors"
                aria-expanded={isOpen}
              >
                <ChevronRight
                  size={14}
                  className={cn('transition-transform shrink-0', isOpen && 'rotate-90')}
                />
                <ErrorsPanelRowName report={err} />
                <span
                  className={cn(
                    'inline-block rounded-full px-2 py-0.5 text-xs font-medium',
                    stage.cls,
                  )}
                >
                  {t(stage.labelKey)}
                </span>
                <span className="ml-auto text-xs text-text-secondary tabular-nums">
                  {err.failedCount}
                  {err.attemptedCount > 0 ? `/${err.attemptedCount}` : ''}
                </span>
              </button>
              {isOpen && err.samples.length > 0 && (
                <div className="mt-2 ml-6 space-y-2 text-xs" data-testid="forge-errors-samples">
                  {err.samples.map((sample, idx) => (
                    <div
                      key={idx}
                      className="rounded-sm border border-status-error/20 bg-surface-1 px-3 py-2"
                    >
                      <div className="font-mono text-text-secondary mb-1 break-all">
                        {titleText(sample.recordSummary)}
                      </div>
                      <ul className="space-y-2">
                        {sample.messages.map((msg, mi) => {
                          const translated = translateError(msg, { module: 'forge' });
                          return (
                            <li key={mi} className="space-y-1">
                              <div className="text-status-error wrap-break-word font-mono">
                                └ {noteText(runFileStopWords(t, msg))}
                              </div>
                              {translated && (
                                <ErrorExplanation hint={translated} className="ml-4" />
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </m.div>
  );
};

/**
 * What a row of the errors panel is named: an object by its API name, and a
 * pass in the panel's language. Named `__pass2__` and `__expandOrphanParents__`,
 * the passes read as two objects nobody had ever heard of.
 */
const ErrorsPanelRowName: React.FC<{ report: ForgeExecutionError }> = ({ report }) => {
  const { t } = useTranslation();
  const pass = isSecondPass(report)
    ? t('forgeRun.errorsPanel.secondPass')
    : isOrphanParents(report)
      ? t('forgeRun.errorsPanel.orphanParents')
      : undefined;
  return pass === undefined ? (
    <span className="font-mono text-text-primary truncate">{report.objectApiName}</span>
  ) : (
    <span data-testid="forge-errors-pass" className="text-text-primary truncate">
      {pass}
    </span>
  );
};

/** One sample of a note, each of its messages with the hint said under it, if any. */
interface NoteSample {
  recordSummary: string;
  messages: Array<{ text: string; hint: ErrorHint | null }>;
}

/**
 * Each message of a note's samples with the translator's hint for it. A hint
 * the note already gave goes unsaid: a note says one thing per lookup or kind
 * of row, and three lookups left empty read the same paragraph three times.
 */
function samplesWithHints(note: ForgeExecutionError): NoteSample[] {
  const given = new Set<string>();
  return note.samples.map(({ recordSummary, messages }) => ({
    recordSummary,
    messages: messages.map((text) => {
      const hint = translateError(text, { module: 'forge' });
      const said = hint && JSON.stringify([hint.explanationKey, hint.actionKey, hint.vars ?? {}]);
      if (!said || given.has(said)) return { text, hint: null };
      given.add(said);
      return { text, hint };
    }),
  }));
}

/**
 * The run's notes: what it did differently, or could not check, with no
 * failed record and no object skipped — each with what the translator makes
 * of its message. Shown open, as the page's other notes are: there is no
 * failure to look into, only what each one says.
 */
const ForgeNotesPanel: React.FC<{ notes: readonly ForgeExecutionError[] }> = ({ notes }) => {
  const { t } = useTranslation();
  const noteText = useRunNoteText();
  const titleText = useRunTitleText();
  return (
    <m.section
      variants={slideUp}
      initial="hidden"
      animate="visible"
      data-testid="forge-notes-panel"
      aria-labelledby="forge-notes-title"
      className="rounded-lg border border-subtle"
    >
      <div className="flex items-center gap-2 px-4 py-3 border-b border-subtle">
        <Info size={16} className="text-status-info" />
        <h3 id="forge-notes-title" className="text-sm font-semibold text-text-primary">
          {t('forgeRun.notesPanel.title')}
        </h3>
      </div>
      <p className="px-4 pt-2 text-xs text-text-secondary" data-testid="forge-notes-hint">
        {t('forgeRun.notesPanel.hint')}
      </p>
      <ul>
        {notes.map((note, index) => (
          <li
            // An object can have two notes, as it can two failures: their
            // place in the list tells them apart.
            key={`${note.objectApiName}__${index}`}
            data-testid="forge-notes-row"
            className="border-b border-subtle px-4 py-2 text-xs last:border-b-0"
          >
            <span className="font-mono text-sm text-text-primary">{note.objectApiName}</span>
            <ul className="mt-1 space-y-2">
              {samplesWithHints(note).map(({ recordSummary, messages }, s) => (
                <li key={s} className="space-y-1">
                  <div className="font-mono text-text-secondary break-all">
                    {titleText(recordSummary)}
                  </div>
                  {messages.map(({ text, hint }, mi) => (
                    <div key={mi} className="space-y-1">
                      <div className="font-mono text-text-primary wrap-break-word">
                        <span aria-hidden="true">└ </span>
                        {noteText(runFileStopWords(t, text))}
                      </div>
                      {hint && <ErrorExplanation hint={hint} className="ml-4" />}
                    </div>
                  ))}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </m.section>
  );
};

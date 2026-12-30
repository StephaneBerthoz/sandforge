import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  Activity,
  Pause,
  Play,
  X,
  Clock,
  Zap,
  AlertCircle,
  AlertTriangle,
  CheckCircle,
} from 'lucide-react';
import { Badge, type BadgeVariant } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { cn } from '../../theme';
import type { LiveOperationSnapshot } from '@sandforge/shared';
import { withEnglish } from '../../i18n/englishNamespaces';
import { formatNumber } from '../../utils/formatters';
import { loadOnce, useLoaded } from '../../utils/loadOnce';
import { operationText } from '../../utils/operationWords';
import { runFileStopWords } from '../../utils/runFileStop';

/**
 * Props for the LiveOperationsPanel component.
 *
 * The operations tracked here are the runs that write to an org — Seed, Sync,
 * a Forge clone and the removal of what one created, a record clone, a CSV
 * import, a Frozen dataset load, an Autopilot run, a DataOps backup, restore,
 * masking run, cleanup delete or erasure, a pipeline run, a real-time
 * session. Every one can be cancelled. A Sync, a Forge or an Autopilot run
 * can be paused and resumed too, through the pause its engine waits on before
 * each object and batch, as on its own page; the extension says which runs
 * can (`pausable`), and no other is offered a Pause. The buttons this panel
 * used to offer on every run reached a handler that only knows pipeline runs,
 * and every click answered "No active operation found to pause."
 *
 * A Forge clone of whole tables that stopped part way — cancelled, or failed —
 * is offered to be taken up where it stopped, while the panel lists it: the
 * extension says which (`resumeRun`, the run's id in the Forge history).
 *
 * A run that is not going on says so in a word, not by its icon alone, and a
 * run that ended says the records it went through and the last step it was at,
 * without the speed it had: a cancelled one read "9 rec/s · Insert Contact",
 * as a run going on does. One that ended with part of its work not done is
 * sent to its results.
 */
export interface LiveOperationsPanelProps {
  /** Array of live operation snapshots. */
  operations: LiveOperationSnapshot[];
  /** Callback to cancel an operation. */
  onCancel?: (operationId: string) => void;
  /** Hold a pausable run before its next object or batch. */
  onPause?: (operationId: string) => void;
  /** Let a paused run go on. */
  onResume?: (operationId: string) => void;
  /** Take up where it stopped the Forge run a stopped clone names. */
  onResumeRun?: (forgeId: string) => void;
}

/**
 * The name a run's module is read by, where the product has one: the
 * navigation's for a module, and for a Seed mode or real-time sync the words
 * the audit trail and the Sync page use, held in Monitor's own namespace: the
 * page loaded the whole English of Reports and Sync for these three. Anything
 * else shows as the extension sent it.
 */
const MODULE_LABEL_KEYS: Readonly<Record<string, string>> = {
  seed: 'nav.seed',
  sync: 'nav.sync',
  forge: 'nav.forge',
  frozen: 'nav.frozen',
  checkpoint: 'nav.checkpoint',
  dataops: 'nav.dataops',
  autopilot: 'nav.autopilot',
  automation: 'nav.automation',
  realtime: 'monitor.liveOps.module.realtime',
  clone: 'monitor.liveOps.module.clone',
  csv: 'monitor.liveOps.module.csv',
};

/**
 * The word each status is read by: the one Home and the side panel print, so
 * a run reads the same wherever it is listed.
 */
const STATUS_NAME_KEYS: Record<LiveOperationSnapshot['status'], string> = {
  running: 'home.opStatus.running',
  paused: 'home.opStatus.paused',
  completed: 'home.opStatus.success',
  partial: 'home.opStatus.partial',
  failed: 'home.opStatus.failed',
  cancelled: 'home.opStatus.cancelled',
};

/** Formats elapsed milliseconds as human-readable string. */
function formatElapsed(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSec = seconds % 60;
  if (minutes < 60) return `${minutes}m ${remainingSec}s`;
  const hours = Math.floor(minutes / 60);
  const remainingMin = minutes % 60;
  return `${hours}h ${remainingMin}m`;
}

/** The badge that says in a word how a run stands; one that goes on needs none. */
const STATUS_BADGES: Partial<Record<LiveOperationSnapshot['status'], BadgeVariant>> = {
  paused: 'warning',
  completed: 'success',
  partial: 'warning',
  failed: 'error',
  cancelled: 'default',
};

/**
 * The records of a run: how far it is, or, once it ended, what it went
 * through, out of those it had to when it did not reach its end.
 */
function recordsOf(
  t: TFunction,
  { status, atEnd, processedRecords, totalRecords }: LiveOperationSnapshot,
): string {
  if (atEnd === undefined) {
    const total = totalRecords > 0 ? ` / ${formatNumber(totalRecords)}` : '';
    return `${formatNumber(processedRecords)}${total}`;
  }
  const done = formatNumber(atEnd.records);
  return atEnd.of === undefined || status === 'completed'
    ? t('monitor.liveOps.handled', { count: atEnd.records, done })
    : t('monitor.liveOps.handledOf', { count: atEnd.of, done, of: formatNumber(atEnd.of) });
}

/** Returns progress bar variant based on operation status. */
function statusVariant(status: LiveOperationSnapshot['status']): 'default' | 'warning' | 'error' {
  switch (status) {
    case 'failed':
      return 'error';
    case 'paused':
    case 'partial':
      return 'warning';
    default:
      return 'default';
  }
}

/** Returns a badge variant based on module name. */
function moduleBadgeVariant(module: string): 'default' | 'info' | 'warning' | 'success' | 'error' {
  switch (module) {
    case 'seed':
      return 'info';
    case 'sync':
      return 'success';
    case 'dataops':
      return 'warning';
    default:
      return 'default';
  }
}

/**
 * Status icon for an operation: an image named by its status. The icons said
 * how a run ended by shape and colour alone.
 */
const StatusIcon: React.FC<{ status: LiveOperationSnapshot['status']; t: TFunction }> = ({
  status,
  t,
}) => {
  const name = { role: 'img', 'aria-label': t(STATUS_NAME_KEYS[status]) };
  switch (status) {
    case 'running':
      return <Activity {...name} className="w-3.5 h-3.5 text-status-info animate-pulse" />;
    case 'paused':
      return <Pause {...name} className="w-3.5 h-3.5 text-status-warning" />;
    case 'completed':
      return <CheckCircle {...name} className="w-3.5 h-3.5 text-status-success" />;
    case 'partial':
      return <AlertCircle {...name} className="w-3.5 h-3.5 text-status-warning" />;
    case 'failed':
      return <AlertTriangle {...name} className="w-3.5 h-3.5 text-status-error" />;
    case 'cancelled':
    default:
      return <X {...name} className="w-3.5 h-3.5 text-text-secondary" />;
  }
};

interface OperationRowProps {
  operation: LiveOperationSnapshot;
  onCancel?: (id: string) => void;
  onPause?: (id: string) => void;
  onResume?: (id: string) => void;
  onResumeRun?: (forgeId: string) => void;
  t: TFunction;
}

/** A single live operation row. */
const OperationRow: React.FC<OperationRowProps> = ({
  operation,
  onCancel,
  onPause,
  onResume,
  onResumeRun,
  t,
}) => {
  const isActive = operation.status === 'running' || operation.status === 'paused';
  const moduleKey = MODULE_LABEL_KEYS[operation.module];
  const description = operationText(t, operation.description);
  // A run that counts no record — a Frozen load goes by phases — has none to
  // show: its bar and its step say how far it is.
  const counted =
    operation.atEnd !== undefined || operation.processedRecords > 0 || operation.totalRecords > 0;
  const standing = STATUS_BADGES[operation.status];
  const step = operationText(t, operation.currentStep);

  return (
    <div
      className={cn(
        'rounded-lg border bg-surface-1 p-3 flex flex-col gap-2 transition-all',
        operation.status === 'failed'
          ? 'border-status-error/30'
          : operation.status === 'running'
            ? 'border-status-info/30'
            : operation.status === 'partial'
              ? 'border-status-warning/30'
              : 'border-subtle',
      )}
      data-testid={`live-op-${operation.operationId}`}
    >
      {/* Header row */}
      <div className="flex items-center gap-2">
        <StatusIcon status={operation.status} t={t} />
        <span className="text-xs font-medium text-text-primary flex-1 truncate">{description}</span>
        {standing && <Badge variant={standing}>{t(STATUS_NAME_KEYS[operation.status])}</Badge>}
        <Badge variant={moduleBadgeVariant(operation.module)}>
          {moduleKey ? t(moduleKey) : operation.module}
        </Badge>
      </div>

      {/* Progress bar */}
      <ProgressBar
        value={operation.percentage}
        variant={statusVariant(operation.status)}
        size="sm"
        ariaLabel={description}
      />

      {/* Stats row */}
      <div className="flex items-center gap-4 text-[10px] text-text-secondary">
        <div className="flex items-center gap-1">
          <Clock className="w-3 h-3" />
          <span>{formatElapsed(operation.elapsedMs)}</span>
        </div>
        {counted && isActive && (
          <div className="flex items-center gap-1">
            <Zap className="w-3 h-3" />
            <span>
              {operation.recordsPerSecond} {t('monitor.liveOps.recsPerSec', 'rec/s')}
            </span>
          </div>
        )}
        {counted && <span className="tabular-nums">{recordsOf(t, operation)}</span>}
        <span className="font-medium">{Math.round(operation.percentage)}%</span>
      </div>

      {/* The step it is at, or the last one it was at when it ended past its first:
          in full, what it counts and why come after its name */}
      {(isActive || operation.currentStep !== operation.description) && (
        <div className="text-[10px] text-text-secondary break-words">
          {isActive ? step : t('monitor.liveOps.lastStep', { step })}
        </div>
      )}

      {/* What a partial run leaves to be read */}
      {operation.status === 'partial' && (
        <div
          className="text-[10px] text-text-secondary"
          data-testid={`live-op-partial-${operation.operationId}`}
        >
          {t('monitor.liveOps.partialHint')}
        </div>
      )}

      {/* Why it failed, or stopped before its end by itself: in full, with what to do */}
      {operation.error && (
        <div
          className={`text-[10px] break-words ${
            operation.status === 'partial' ? 'text-text-secondary' : 'text-status-error'
          }`}
        >
          {runFileStopWords(t, operation.error)}
        </div>
      )}

      {/* Action buttons */}
      {isActive && (
        <div className="flex items-center gap-1.5 mt-1">
          {operation.pausable && operation.status === 'running' && onPause && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onPause(operation.operationId)}
              data-testid={`pause-${operation.operationId}`}
            >
              <Pause className="w-3 h-3 mr-1" />
              {t('common.pauseRun')}
            </Button>
          )}
          {operation.pausable && operation.status === 'paused' && onResume && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onResume(operation.operationId)}
              data-testid={`resume-${operation.operationId}`}
            >
              <Play className="w-3 h-3 mr-1" />
              {t('common.resumeRun')}
            </Button>
          )}
          {onCancel && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onCancel(operation.operationId)}
              data-testid={`cancel-${operation.operationId}`}
            >
              <X className="w-3 h-3 mr-1" />
              {t('common.stopRun')}
            </Button>
          )}
        </div>
      )}
      {!isActive && operation.resumeRun && onResumeRun && (
        <div className="flex items-center gap-1.5 mt-1">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => operation.resumeRun && onResumeRun(operation.resumeRun)}
            title={t('monitor.liveOps.resumeRunHint')}
            data-testid={`resume-run-${operation.operationId}`}
          >
            <Play className="w-3 h-3 mr-1" />
            {t('monitor.liveOps.resumeRun')}
          </Button>
        </div>
      )}
    </div>
  );
};

/** The words of a run's own sentences: more than Monitor needs to paint, so fetched by the first run that stopped. */
const loadStopWords = loadOnce(
  withEnglish(
    () => import('../../utils/runNotes'),
    ['runNotes', 'runResults', 'runResults-written'],
  ),
);

/**
 * The row of a run something stopped, why in the interface language where a
 * run says it so: an org not reached, a session that ended, a target gone. As
 * it came until the words are in, and when they could not be fetched.
 */
const StoppedRow: React.FC<OperationRowProps> = ({ operation, t, ...rest }) => {
  const words = useLoaded(loadStopWords);
  const { error } = operation;
  const said = error && words ? words.runNoteText(t, error) : error;
  return <OperationRow operation={{ ...operation, error: said }} t={t} {...rest} />;
};

/**
 * Panel displaying real-time operation progress with live progress bars,
 * elapsed time, throughput (records/sec), and controls.
 */
export const LiveOperationsPanel: React.FC<LiveOperationsPanelProps> = ({
  operations,
  onCancel,
  onPause,
  onResume,
  onResumeRun,
}) => {
  const { t } = useTranslation();

  const activeCount = useMemo(
    () => operations.filter((op) => op.status === 'running' || op.status === 'paused').length,
    [operations],
  );

  if (operations.length === 0) {
    return (
      <div
        className="flex flex-col items-center justify-center py-6 text-text-secondary"
        data-testid="live-ops-empty"
      >
        <Activity className="w-6 h-6 mb-2" />
        <span className="text-xs">
          {t('monitor.liveOps.noOperations', 'No operations running')}
        </span>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2" data-testid="live-ops-panel">
      <div className="flex items-center gap-2 mb-1">
        <Activity className="w-4 h-4 text-text-secondary" />
        <h3 className="text-sm font-semibold text-text-primary flex-1">
          {t('monitor.liveOps.title', 'Live Operations')}
        </h3>
        {activeCount > 0 && (
          <Badge variant="info">{t('monitor.liveOps.activeCount', { count: activeCount })}</Badge>
        )}
      </div>
      {operations.map((op) => {
        const Row = op.error ? StoppedRow : OperationRow;
        return (
          <Row
            key={op.operationId}
            operation={op}
            onCancel={onCancel}
            onPause={onPause}
            onResume={onResume}
            onResumeRun={onResumeRun}
            t={t}
          />
        );
      })}
    </div>
  );
};

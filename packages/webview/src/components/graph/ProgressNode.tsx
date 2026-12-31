import React, { useCallback, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Handle, Position } from '@xyflow/react';
import type { Node, NodeProps } from '@xyflow/react';
import { Check, CircleStop, Loader2, Clock, X, AlertTriangle, Minus, Shield } from 'lucide-react';
import type { ForgeNodeStatus } from '@sandforge/shared';
import { cn } from '../../theme';
import { uiLocale, formatNumber, formatSizeMB } from '../../utils/formatters';

/** Data payload carried by a ProgressNode in the React Flow graph. */
export type ProgressNodeData = {
  /** Salesforce object API name displayed as the node title. */
  objectApiName: string;
  /** Number of records to process. */
  recordCount: number;
  /** Number of fields included in the operation. */
  fieldCount: number;
  /** Number of createable fields. */
  createableFieldCount: number;
  /** Estimated data size in MB. */
  estimatedSizeMB: number;
  /** Current processing status. */
  status: ForgeNodeStatus;
  /** Progress percentage 0-100. */
  progress: number;
  /** Whether this node is included in the current operation. */
  included: boolean;
  /** Whether this node has PII fields detected. */
  hasPII: boolean;
  /** Number of PII fields detected. */
  piiCount: number;
  /** Number of errors accumulated. */
  errorCount: number;
  /** Edge type from parent relationship. */
  edgeType: 'master-detail' | 'lookup' | null;
  /** Whether a search matched the object: its node is ringed. */
  highlighted?: boolean;
  /** Callback when the node is clicked. */
  onSelect?: (objectName: string) => void;
  /** Callback when the include checkbox is toggled. */
  onIncludeToggle?: (objectName: string) => void;
};

const borderByStatus: Record<ForgeNodeStatus, string> = {
  idle: 'border-subtle',
  scanning: 'border-forge',
  running: 'border-forge animate-pulse',
  done: 'border-status-success',
  error: 'border-status-error',
  skipped: 'border-text-muted',
  stopped: 'border-status-warning',
};

/**
 * Render the appropriate status icon for a given ForgeNodeStatus: on the
 * node, and beside the status on each row of the execution's table.
 */
export function StatusIcon({ status }: { status: ForgeNodeStatus }): React.ReactElement | null {
  switch (status) {
    case 'done':
      return <Check className="h-3 w-3 text-status-success" />;
    case 'running':
      return <Loader2 className="h-3 w-3 animate-spin text-hue-forge" />;
    case 'scanning':
      return <Loader2 className="h-3 w-3 animate-spin text-hue-forge" />;
    case 'error':
      return <X className="h-3 w-3 text-status-error" />;
    case 'skipped':
      return <Minus className="h-3 w-3 text-text-secondary" />;
    case 'stopped':
      return <CircleStop className="h-3 w-3 text-status-warning" />;
    case 'idle':
    default:
      return <Clock className="h-3 w-3 text-text-secondary" />;
  }
}

/**
 * Custom React Flow node displaying a Salesforce object's processing status.
 *
 * Shows the object name, record/field counts, size estimate, createable fields,
 * a progress bar during scanning/running, PII and error badges, edge type
 * indicator, and an include/exclude checkbox.
 */
/** The node LiveGraph draws for one object of the graph. */
export type ProgressFlowNode = Node<ProgressNodeData, 'progressNode'>;

export const ProgressNode: React.FC<NodeProps<ProgressFlowNode>> = ({ data }) => {
  const { t } = useTranslation();
  const {
    objectApiName,
    recordCount,
    fieldCount,
    createableFieldCount,
    estimatedSizeMB,
    status,
    progress,
    included,
    hasPII,
    piiCount,
    errorCount,
    edgeType,
    highlighted,
    onSelect,
    onIncludeToggle,
  } = data;

  const handleClick = useCallback(() => {
    onSelect?.(objectApiName);
  }, [onSelect, objectApiName]);

  const handleCheckboxChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      e.stopPropagation();
      onIncludeToggle?.(objectApiName);
    },
    [onIncludeToggle, objectApiName],
  );

  const showProgress = status === 'scanning' || status === 'running';

  /*
   * What the node's keyboard stops say besides its name: its status, its
   * counts and its badges. They were drawn, in an icon and small figures a
   * screen reader could not reach, so an error in graph view went unheard.
   */
  const idBase = useId();
  const describedBy = [
    `${idBase}-status`,
    `${idBase}-counts`,
    status === 'stopped' ? `${idBase}-stopped` : null,
    hasPII ? `${idBase}-pii` : null,
    errorCount > 0 ? `${idBase}-errors` : null,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    // Not a button itself: the card held its own checkbox, and a control
    // inside a control is one a screen reader cannot tell apart (axe
    // `nested-interactive`). The graph selects a node on a click anywhere on
    // it; the keyboard reaches the name, a button of its own beside the box.
    <div
      data-testid="progress-node"
      data-highlighted={highlighted ? 'true' : undefined}
      className={cn(
        'bg-surface-2 rounded-lg border p-3 min-w-[200px] cursor-pointer transition-colors',
        borderByStatus[status],
        // Left out of the run: a dashed outline, not faded text.
        !included && 'border-dashed',
        highlighted && 'ring-2 ring-forge',
      )}
    >
      <Handle type="target" position={Position.Top} className="bg-text-muted!" />

      {/* Header: checkbox + object name + edge type badge */}
      <div className="flex items-center justify-between gap-1">
        <div className="flex items-center gap-1.5">
          {onIncludeToggle && (
            <input
              type="checkbox"
              data-testid="include-checkbox"
              checked={included}
              onChange={handleCheckboxChange}
              className="h-3 w-3 accent-forge cursor-pointer"
              aria-label={t('a11y.includeObject', { object: objectApiName })}
              aria-describedby={describedBy}
            />
          )}
          {onSelect ? (
            <button
              type="button"
              data-testid="progress-node-select"
              onClick={handleClick}
              aria-label={t('forgeRun.node.showDetails', { object: objectApiName })}
              aria-describedby={describedBy}
              className="text-xs font-semibold text-text-primary truncate hover:underline focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-(--sf-accent) rounded-xs"
            >
              {objectApiName}
            </button>
          ) : (
            <span className="text-xs font-semibold text-text-primary truncate">
              {objectApiName}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {edgeType && (
            <abbr
              data-testid="edge-type-badge"
              title={t(
                edgeType === 'master-detail'
                  ? 'autopilot.graph.masterDetail'
                  : 'autopilot.graph.lookup',
              )}
              className={cn(
                'text-[9px] font-bold px-1 rounded-sm no-underline',
                edgeType === 'master-detail'
                  ? 'bg-forge/20 text-hue-forge'
                  : 'bg-[color-mix(in_srgb,var(--sf-text-secondary)_10%,transparent)] text-text-primary',
              )}
            >
              {edgeType === 'master-detail' ? 'MD' : 'LK'}
            </abbr>
          )}
          <StatusIcon status={status} />
          <span id={`${idBase}-status`} className="sr-only">
            {t(`forgeRun.nodeStatus.${status}`)}
          </span>
        </div>
      </div>

      {/*
        Counts, or the fact that there are none yet.
        A described object always reports fields, so `fieldCount === 0` means
        this node has not been described — which is every node of a run started
        from a template, whose graph is built locally with zeroes and which no
        progress event ever fills in. The card used to state those zeroes as
        fact: "0 records ~0.0 MB / 0 fields (0 cloneable)" on objects that were
        being cloned at that moment.
      */}
      {fieldCount > 0 ? (
        <div id={`${idBase}-counts`}>
          <div className="mt-1 flex items-center gap-2 text-[10px] text-text-secondary">
            <span>
              {/* The count picks the form: handed only the formatted string,
                  every graph read "1 records". */}
              {t('forgeRun.node.records', {
                count: recordCount,
                records: recordCount.toLocaleString(uiLocale()),
              })}
            </span>
            <span>~{formatSizeMB(estimatedSizeMB)}</span>
          </div>
          <div className="mt-0.5 text-[10px] text-text-secondary">
            <span>
              {t('forgeRun.node.fieldsCloneable', {
                total: fieldCount,
                cloneable: createableFieldCount,
              })}
            </span>
          </div>
        </div>
      ) : (
        <div
          id={`${idBase}-counts`}
          className="mt-1 text-[10px] text-text-secondary"
          data-testid="node-counts-unknown"
        >
          {t('forgeRun.node.notMeasured')}
        </div>
      )}

      {/* Progress bar */}
      {showProgress && (
        <div className="mt-2 h-1 w-full rounded-full bg-surface-3 overflow-hidden">
          <div
            data-testid="progress-bar-fill"
            className="h-full rounded-full bg-forge transition-all duration-300"
            style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
          />
        </div>
      )}

      {/* Stopped by a cancel while it was written: some of its rows may be in
          the target, the others were never sent. Drawn done, it read as
          finished beside the nodes that were; said in words as well as by its
          mark and its outline. */}
      {status === 'stopped' && (
        <div
          id={`${idBase}-stopped`}
          data-testid="node-stopped"
          className="mt-2 text-[10px] font-medium text-status-warning"
        >
          {t('forgeRun.node.stopped')}
        </div>
      )}

      {/* Badges: PII count + error count */}
      <div className="mt-1.5 flex items-center justify-between">
        <div className="flex items-center gap-1">
          {hasPII && (
            <span
              id={`${idBase}-pii`}
              data-testid="pii-badge"
              className="flex items-center gap-0.5 text-[9px] text-status-warning"
            >
              <Shield className="h-2.5 w-2.5" />
              {formatNumber(piiCount)} PII
            </span>
          )}
        </div>
        {errorCount > 0 && (
          <span
            data-testid="error-badge"
            className="flex items-center gap-0.5 text-[9px] text-status-error"
          >
            <AlertTriangle className="h-2.5 w-2.5" />
            <span aria-hidden="true">{formatNumber(errorCount)}</span>
            {/* A bare figure beside an icon is no word for a screen reader. */}
            <span id={`${idBase}-errors`} className="sr-only">
              {t('forgeRun.node.errors', { count: errorCount })}
            </span>
          </span>
        )}
      </div>

      <Handle type="source" position={Position.Bottom} className="bg-text-muted!" />
    </div>
  );
};

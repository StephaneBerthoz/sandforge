import React, { useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { orgDisplayName } from '@sandforge/shared';
import type { UIConflict, FieldResolution, ConflictType } from '@sandforge/shared';
import {
  useConflictStore,
  unresolvedCount,
  unresolvedRecords,
} from '../../stores/useConflictStore';
import { useCDCLiveStore } from '../../stores/useCDCLiveStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { useOutcomeFocus } from '../../hooks/useOutcomeFocus';
import { ConflictDiffViewer } from './ConflictDiffViewer';
import { Badge } from '../../components/ui/Badge';
import { DangerConfirm } from '../../components/ui/DangerConfirm';
import { cn } from '../../theme';
import { ConflictRecord } from './ConflictRecord';
import { RecordsGoingAlong } from './GoesAlong';
import { withColon } from '../../i18n/typography';

/** Conflict type display map keyed by ConflictType. */
const conflictTypeI18nMap: Record<ConflictType, string> = {
  'edit/edit': 'sync.conflictResolution.conflictTypes.editEdit',
  'delete/edit': 'sync.conflictResolution.conflictTypes.deleteEdit',
  'edit/delete': 'sync.conflictResolution.conflictTypes.editDelete',
  'create/edit': 'sync.conflictResolution.conflictTypes.createEdit',
};

/** Where the value picked for a field came from, as the choices above it are called. */
const originKeys: Record<FieldResolution['source'], string> = {
  source: 'sync.conflictResolution.sourceValue',
  target: 'sync.conflictResolution.targetValue',
  manual: 'sync.conflictResolution.manualEdit',
};

/** Props for the ConflictResolutionPanel component. */
export interface ConflictResolutionPanelProps {
  /** The conflict to resolve. */
  conflict: UIConflict;
  /** Callback fired after the conflict is resolved. */
  onResolved?: () => void;
}

/**
 * Panel for resolving a single conflict with per-field source/target/manual choices.
 * Embeds the ConflictDiffViewer and asks before a bulk action (DangerConfirm).
 */
export const ConflictResolutionPanel: React.FC<ConflictResolutionPanelProps> = ({
  conflict,
  onResolved,
}) => {
  const { t } = useTranslation();
  const resolveConflict = useConflictStore((s) => s.resolveConflict);
  const resolveAllSource = useConflictStore((s) => s.resolveAllSource);
  const resolveAllTarget = useConflictStore((s) => s.resolveAllTarget);
  const allConflicts = useConflictStore((s) => s.conflicts);
  const unresolvedTotal = unresolvedCount(allConflicts);
  // Two changes of one record are two conflicts, and one record overwritten.
  const recordsTotal = unresolvedRecords(allConflicts);
  // The org the session writes to, as this panel started it: not the target
  // picked now, which can change while the session runs. Unknown for a
  // session this panel did not start, or an org no longer listed.
  const sessionTargetOrgId = useCDCLiveStore((s) => s.sessionTargetOrgId);
  const targetOrg = useOrgStore((s) => s.orgs.find((org) => org.id === sessionTargetOrgId));
  const targetName = targetOrg ? orgDisplayName(targetOrg) : '';
  const targetWord = targetName || t('sync.conflictResolution.theTarget');
  /**
   * Changes the source deleted, among those still undecided: applying the
   * source to them deletes the target's records. The source's side is then
   * armed by typing the target's name, as every delete of the panel is.
   */
  const heldDeletions = allConflicts.filter((c) => !c.resolved && c.conflictType === 'delete/edit');
  const deletions = heldDeletions.length;

  /** Per-field resolution state. */
  const [fieldResolutions, setFieldResolutions] = useState<Record<string, FieldResolution>>({});
  /** Which field is in manual edit mode. */
  const [editingField, setEditingField] = useState<string | null>(null);
  /** Manual edit value. */
  const [editValue, setEditValue] = useState('');
  /** Whether the bulk source confirm dialog is open. */
  const [showBulkSource, setShowBulkSource] = useState(false);
  /** Whether the bulk target confirm dialog is open. */
  const [showBulkTarget, setShowBulkTarget] = useState(false);
  /** Whether the dialog deleting this deletion's target record is open. */
  const [showDeleteOne, setShowDeleteOne] = useState(false);
  /**
   * The source deleted the record, and the target's was edited since: decided
   * whole, by deleting the target's record or keeping it. Its fields to pick
   * were none, and Apply resolution said resolved and deleted nothing.
   */
  const isDeletion = conflict.conflictType === 'delete/edit';

  /** Check if all conflict fields have a resolution. */
  const allFieldsResolved = conflict.conflictFields.every((f) => fieldResolutions[f]);

  /** Set a field resolution choice. */
  const pickField = useCallback((field: string, source: 'source' | 'target', value: unknown) => {
    setFieldResolutions((prev) => ({
      ...prev,
      [field]: { value, source },
    }));
  }, []);

  /** Enter manual edit mode for a field. */
  const startManualEdit = useCallback(
    (field: string) => {
      setEditingField(field);
      const current = fieldResolutions[field]?.value;
      setEditValue(current !== undefined ? String(current) : '');
    },
    [fieldResolutions],
  );

  /** Confirm manual edit for a field. */
  const confirmManualEdit = useCallback(
    (field: string) => {
      setFieldResolutions((prev) => ({
        ...prev,
        [field]: { value: editValue, source: 'manual' },
      }));
      setEditingField(null);
      setEditValue('');
    },
    [editValue],
  );

  /** Apply the resolution for this conflict. */
  const handleApply = useCallback(() => {
    resolveConflict(conflict.id, 'manual', fieldResolutions);
    onResolved?.();
  }, [conflict.id, fieldResolutions, resolveConflict, onResolved]);

  /** Delete the target's record, as the source did. */
  const handleDeleteOne = useCallback(() => {
    resolveConflict(conflict.id, 'source_wins');
    setShowDeleteOne(false);
    onResolved?.();
  }, [conflict.id, resolveConflict, onResolved]);

  /** Keep the target's record as it is. */
  const handleKeepOne = useCallback(() => {
    resolveConflict(conflict.id, 'target_wins');
    onResolved?.();
  }, [conflict.id, resolveConflict, onResolved]);

  /** Handle bulk source resolution. */
  const handleBulkSource = useCallback(() => {
    resolveAllSource();
    setShowBulkSource(false);
  }, [resolveAllSource]);

  /** Handle bulk target resolution. */
  const handleBulkTarget = useCallback(() => {
    resolveAllTarget();
    setShowBulkTarget(false);
  }, [resolveAllTarget]);

  // Its bulk or its own decision confirmed, the buttons that asked are gone.
  const decided = useOutcomeFocus<HTMLDivElement>(conflict.resolved ? conflict.id : null);

  // Read-only view for already resolved conflicts
  if (conflict.resolved) {
    return (
      <div className="flex flex-col gap-3 p-3" data-testid="conflict-resolution-panel">
        <div
          ref={decided}
          tabIndex={-1}
          className="flex items-center gap-2 focus:outline-hidden"
          data-testid="conflict-decided"
        >
          <span className="text-xs font-semibold">{conflict.objectApiName}</span>
          <ConflictRecord conflict={conflict} />
          <Badge variant="success">{t('sync.conflictResolution.resolved')}</Badge>
        </div>
        {conflict.nothingWritten && (
          <p className="text-xs" data-testid="resolved-unwritten">
            {t('sync.conflictResolution.nothingWritten')}
          </p>
        )}
        <ConflictDiffViewer conflict={conflict} />
        {conflict.fieldResolutions && (
          <div data-testid="resolved-summary">
            <p className="text-[10px] font-semibold text-(--sf-text-secondary) mb-1">
              {t('sync.conflictResolution.applyResolution')}
            </p>
            {Object.entries(conflict.fieldResolutions).map(([field, res]) => (
              <div key={field} className="flex items-center gap-2 text-[10px]">
                <span className="font-medium">{withColon(field)}</span>
                <span className="font-mono">{String(res.value)}</span>
                <Badge variant="default">{t(originKeys[res.source])}</Badge>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 p-3" data-testid="conflict-resolution-panel">
      {/* Header */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs font-semibold">{conflict.objectApiName}</span>
        <ConflictRecord conflict={conflict} />
        <Badge variant="warning">{t(conflictTypeI18nMap[conflict.conflictType])}</Badge>
        <span className="text-[10px] text-text-secondary">
          {t('sync.conflictResolution.fieldCount', { count: conflict.conflictFields.length })}
        </span>
      </div>

      {/* Diff viewer */}
      <ConflictDiffViewer conflict={conflict} />

      {/* Bulk actions */}
      <div className="flex items-center gap-2" data-testid="bulk-actions">
        <button
          type="button"
          onClick={() => setShowBulkSource(true)}
          className="text-xs px-2 py-1 rounded-sm bg-(--sf-button-secondary-bg) text-(--sf-button-secondary-fg) outline-1 -outline-offset-1 outline-(--sf-button-secondary-border) hover:bg-(--sf-button-secondary-hover)"
          data-testid="bulk-source-btn"
        >
          {t('sync.conflictResolution.applySourceAll')}
        </button>
        <button
          type="button"
          onClick={() => setShowBulkTarget(true)}
          className="text-xs px-2 py-1 rounded-sm bg-(--sf-button-secondary-bg) text-(--sf-button-secondary-fg) outline-1 -outline-offset-1 outline-(--sf-button-secondary-border) hover:bg-(--sf-button-secondary-hover)"
          data-testid="bulk-target-btn"
        >
          {t('sync.conflictResolution.applyTargetAll')}
        </button>
      </div>

      {isDeletion && (
        <div className="flex flex-col gap-2">
          <p className="text-xs" data-testid="held-deletion">
            {t('sync.conflictResolution.deletedInSource', { org: targetWord })}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowDeleteOne(true)}
              className="text-xs px-3 py-1.5 rounded-sm font-medium bg-(--sf-button-bg) text-(--sf-button-fg) hover:bg-(--sf-button-hover)"
              data-testid="delete-target-record-btn"
            >
              {t('sync.conflictResolution.deleteInTarget')}
            </button>
            <button
              type="button"
              onClick={handleKeepOne}
              className="text-xs px-3 py-1.5 rounded-sm bg-(--sf-button-secondary-bg) text-(--sf-button-secondary-fg) outline-1 -outline-offset-1 outline-(--sf-button-secondary-border) hover:bg-(--sf-button-secondary-hover)"
              data-testid="keep-target-record-btn"
            >
              {t('sync.conflictResolution.keepInTarget')}
            </button>
          </div>
          {/* A delete, armed by the target's name as every delete of the panel. */}
          <DangerConfirm
            open={showDeleteOne}
            onClose={() => setShowDeleteOne(false)}
            onConfirm={handleDeleteOne}
            title={t('sync.conflictResolution.deleteInTarget')}
            description={t('sync.conflictResolution.deleteOneDescription', { org: targetWord })}
            confirmLabel={t('sync.conflictResolution.confirmDeleteOne')}
            {...(targetName !== '' ? { confirmText: targetName } : {})}
            {...(targetName === ''
              ? { held: t('sync.conflictResolution.deleteOneTargetUnknown') }
              : {})}
            variant="danger"
          >
            <RecordsGoingAlong deletions={[conflict]} />
          </DangerConfirm>
        </div>
      )}

      {/* Per-field resolution controls */}
      {!isDeletion && (
        <div className="flex flex-col gap-1" data-testid="field-resolutions">
          {conflict.conflictFields.map((field) => {
            const resolution = fieldResolutions[field];
            const sourceVal = conflict.sourceValues[field];
            const targetVal = conflict.targetValues[field];

            return (
              <div
                key={field}
                className="flex items-center gap-2 p-1.5 rounded-sm border border-(--sf-border-subtle) text-xs"
                data-testid={`field-resolution-${field}`}
              >
                <span className="font-medium min-w-[80px]">{field}</span>

                {/* Source pick */}
                <button
                  type="button"
                  onClick={() => pickField(field, 'source', sourceVal)}
                  className={cn(
                    'px-2 py-0.5 rounded-sm font-mono text-[10px] border transition-colors',
                    resolution?.source === 'source'
                      ? 'border-status-info bg-status-info/10 text-status-info'
                      : 'border-(--sf-border-subtle) hover:bg-(--sf-bg-hover)',
                  )}
                  data-testid={`pick-source-${field}`}
                >
                  {String(sourceVal ?? '-')}
                </button>

                {/* Target pick */}
                <button
                  type="button"
                  onClick={() => pickField(field, 'target', targetVal)}
                  className={cn(
                    'px-2 py-0.5 rounded-sm font-mono text-[10px] border transition-colors',
                    resolution?.source === 'target'
                      ? 'border-status-success bg-status-success/10 text-status-success'
                      : 'border-(--sf-border-subtle) hover:bg-(--sf-bg-hover)',
                  )}
                  data-testid={`pick-target-${field}`}
                >
                  {String(targetVal ?? '-')}
                </button>

                {/* Manual edit */}
                {editingField === field ? (
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      value={editValue}
                      onChange={(e) => setEditValue(e.target.value)}
                      className="px-1 py-0.5 text-[10px] rounded-sm bg-(--sf-bg-input) text-(--sf-text-input) border border-(--sf-border-input) w-24"
                      aria-label={t('sync.conflictResolution.manualEdit')}
                      data-testid={`manual-input-${field}`}
                    />
                    <button
                      type="button"
                      onClick={() => confirmManualEdit(field)}
                      className="text-[10px] px-1.5 py-0.5 rounded-sm bg-(--sf-button-bg) text-(--sf-button-fg)"
                      data-testid={`manual-confirm-${field}`}
                    >
                      OK
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => startManualEdit(field)}
                    className={cn(
                      'px-2 py-0.5 rounded-sm text-[10px] border transition-colors',
                      resolution?.source === 'manual'
                        ? 'border-status-warning bg-status-warning/10 text-status-warning'
                        : 'border-(--sf-border-subtle) hover:bg-(--sf-bg-hover)',
                    )}
                    data-testid={`pick-manual-${field}`}
                  >
                    {resolution?.source === 'manual'
                      ? String(resolution.value)
                      : t('sync.conflictResolution.manualEdit')}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Apply button */}
      {!isDeletion && (
        <button
          type="button"
          onClick={handleApply}
          disabled={!allFieldsResolved}
          className={cn(
            'text-xs px-3 py-1.5 rounded-sm font-medium transition-colors',
            'bg-(--sf-button-bg) text-(--sf-button-fg) enabled:hover:bg-(--sf-button-hover)',
            'disabled:bg-(--sf-bg-input) disabled:text-text-muted disabled:cursor-not-allowed',
          )}
          data-testid="apply-resolution-btn"
        >
          {t('sync.conflictResolution.applyResolution')}
        </button>
      )}

      {/* The bulk decisions, each saying what the target receives and its
          button the side and the count. Both asked to type CONFIRM, in
          English whatever the panel's language. Keeping the target writes
          nothing: a question. Applying the source writes each record into the
          target, and deletes those the source deleted: with a deletion among
          them, it is armed by typing the target's name. */}
      <DangerConfirm
        open={showBulkSource}
        onClose={() => setShowBulkSource(false)}
        onConfirm={handleBulkSource}
        title={t('sync.conflictResolution.applySourceAll')}
        description={t('sync.conflictResolution.sourceAllDescription', {
          count: recordsTotal,
          org: targetWord,
        })}
        confirmLabel={t('sync.conflictResolution.confirmSourceAll', { count: unresolvedTotal })}
        {...(deletions > 0 && targetName !== '' ? { confirmText: targetName } : {})}
        {...(deletions > 0 && targetName === ''
          ? { held: t('sync.conflictResolution.targetUnknown') }
          : {})}
        variant={deletions > 0 ? 'danger' : 'warning'}
      >
        <RecordsGoingAlong deletions={heldDeletions} />
      </DangerConfirm>
      <DangerConfirm
        open={showBulkTarget}
        onClose={() => setShowBulkTarget(false)}
        onConfirm={handleBulkTarget}
        title={t('sync.conflictResolution.applyTargetAll')}
        description={t('sync.conflictResolution.targetAllDescription', {
          count: unresolvedTotal,
          org: targetWord,
        })}
        confirmLabel={t('sync.conflictResolution.confirmTargetAll', { count: unresolvedTotal })}
        variant="warning"
      />
    </div>
  );
};

import React, { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { Badge } from '../../components/ui/Badge';
import type { BadgeVariant } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import type { EnrichedDiff, DiffRiskLevel } from '@sandforge/shared';
import { CHANGE_LOOK } from './changeLook';
import { isDeployedChange } from './enrichDiffs';
import { groupLabel } from './groupLabel';
import { withColon } from '../../i18n/typography';

/** Props for the DiffDetailModal component. */
export interface DiffDetailModalProps {
  diff: EnrichedDiff;
  onClose: () => void;
  className?: string;
}

/** Badge variant for risk level. */
const riskBadge: Record<DiffRiskLevel, BadgeVariant> = {
  none: 'default',
  low: 'success',
  medium: 'info',
  high: 'warning',
  critical: 'error',
};

/**
 * Modal overlay showing detailed information about a single enriched diff.
 * Displays side-by-side source/target values, risk reasons, and dependencies.
 */
export const DiffDetailModal: React.FC<DiffDetailModalProps> = ({ diff, onClose, className }) => {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);

  /** Escape closes; Tab stays inside; the close button takes focus on open. */
  useFocusTrap(dialogRef, onClose, { initialFocus: '[data-testid="close-diff-modal"]' });

  return (
    // eslint-disable-next-line a11y/click-events-have-key-events, a11y/no-noninteractive-element-interactions -- useFocusTrap above closes this on Escape; the backdrop click is the mouse shortcut for the same thing.
    <div
      ref={dialogRef}
      data-testid="diff-detail-modal"
      className={className}
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: 'rgba(0,0,0,0.5)',
        zIndex: 1000,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={t('compare.diffDetails', '{{name}} diff details', { name: diff.name })}
    >
      <div
        style={{
          backgroundColor: 'var(--sf-bg-card, #1e1e1e)',
          borderRadius: 'var(--sf-radius-lg)',
          border: '1px solid var(--sf-border)',
          width: '90%',
          maxWidth: '700px',
          maxHeight: '80vh',
          overflow: 'auto',
          padding: 'var(--sf-space-5)',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--sf-space-2)',
            marginBottom: 'var(--sf-space-4)',
          }}
        >
          {/* Both were the codes as written, in English: "added" over what only
              the target holds, which a deployment does not add. */}
          <Badge variant={CHANGE_LOOK[diff.changeType].variant}>
            {t(`compare.change.${diff.changeType}`)}
          </Badge>
          {/* What only the target holds is not deployed: its reasons below
              say what taking it out by hand may cost, and no level rates it. */}
          {isDeployedChange(diff.changeType) && (
            <Badge variant={riskBadge[diff.riskLevel]}>
              {t(`compare.riskLevel.${diff.riskLevel}`)}
            </Badge>
          )}
          <span
            style={{
              flex: 1,
              fontSize: 'var(--sf-font-size)',
              fontWeight: 600,
              color: 'var(--sf-text-primary)',
              fontFamily: 'monospace',
            }}
            data-testid="diff-detail-name"
          >
            {diff.name}
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={onClose}
            data-testid="close-diff-modal"
            aria-label={t('common.close', 'Close')}
          >
            {/* A codicon span, which the webview never paints, left the
                button blank. */}
            <Icon name="close" />
          </Button>
        </div>

        {/* Metadata */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 'var(--sf-space-2)',
            marginBottom: 'var(--sf-space-4)',
            fontSize: 'var(--sf-font-size-xs)',
          }}
          data-testid="diff-detail-meta"
        >
          <div>
            <span style={{ color: 'var(--sf-text-secondary)' }}>
              {withColon(t('compare.category', 'Category'))}{' '}
            </span>
            <span style={{ color: 'var(--sf-text-primary)' }}>{diff.category}</span>
          </div>
          <div>
            <span style={{ color: 'var(--sf-text-secondary)' }}>
              {withColon(t('compare.group', 'Group'))}{' '}
            </span>
            <span style={{ color: 'var(--sf-text-primary)' }}>{groupLabel(t, diff.group)}</span>
          </div>
        </div>

        {/* Side-by-side values */}
        {(diff.sourceValue || diff.targetValue) && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 'var(--sf-space-2)',
              marginBottom: 'var(--sf-space-4)',
            }}
          >
            <div>
              <h4
                style={{
                  fontSize: 'var(--sf-font-size-xs)',
                  fontWeight: 600,
                  color: 'var(--sf-text-secondary)',
                  marginBottom: 'var(--sf-space-1)',
                }}
              >
                {t('compareParts.source', 'Source Org')}
              </h4>
              <pre
                data-testid="diff-source-value"
                style={{
                  fontSize: 'var(--sf-font-size-xs)',
                  fontFamily: 'monospace',
                  backgroundColor: 'var(--sf-bg-input)',
                  padding: 'var(--sf-space-2)',
                  borderRadius: 'var(--sf-radius-sm)',
                  overflow: 'auto',
                  maxHeight: '200px',
                  color: 'var(--sf-text-primary)',
                  margin: 0,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {diff.sourceValue ?? t('compare.empty', '(empty)')}
              </pre>
            </div>
            <div>
              <h4
                style={{
                  fontSize: 'var(--sf-font-size-xs)',
                  fontWeight: 600,
                  color: 'var(--sf-text-secondary)',
                  marginBottom: 'var(--sf-space-1)',
                }}
              >
                {t('compareParts.target', 'Target Org')}
              </h4>
              <pre
                data-testid="diff-target-value"
                style={{
                  fontSize: 'var(--sf-font-size-xs)',
                  fontFamily: 'monospace',
                  backgroundColor: 'var(--sf-bg-input)',
                  padding: 'var(--sf-space-2)',
                  borderRadius: 'var(--sf-radius-sm)',
                  overflow: 'auto',
                  maxHeight: '200px',
                  color: 'var(--sf-text-primary)',
                  margin: 0,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {diff.targetValue ?? t('compare.empty', '(empty)')}
              </pre>
            </div>
          </div>
        )}

        {/* Risk reasons */}
        {diff.riskReasons.length > 0 && (
          <div style={{ marginBottom: 'var(--sf-space-4)' }} data-testid="diff-risk-reasons">
            <h4
              style={{
                fontSize: 'var(--sf-font-size-xs)',
                fontWeight: 600,
                color: 'var(--sf-text-secondary)',
                marginBottom: 'var(--sf-space-1)',
              }}
            >
              {t('compare.riskReasons', 'Risk Reasons')}
            </h4>
            <ul
              style={{
                margin: 0,
                paddingLeft: 'var(--sf-space-4)',
                fontSize: 'var(--sf-font-size-xs)',
                color: 'var(--sf-text-primary)',
                lineHeight: 1.5,
              }}
            >
              {diff.riskReasons.map((reason) => (
                <li key={reason}>{t(`compare.riskReason.${reason}`)}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Dependencies */}
        {diff.dependencies.length > 0 && (
          <div data-testid="diff-dependencies">
            <h4
              style={{
                fontSize: 'var(--sf-font-size-xs)',
                fontWeight: 600,
                color: 'var(--sf-text-secondary)',
                marginBottom: 'var(--sf-space-1)',
              }}
            >
              {t('compare.dependencies', 'Dependencies')}
            </h4>
            <div style={{ display: 'flex', gap: 'var(--sf-space-1)', flexWrap: 'wrap' }}>
              {diff.dependencies.map((dep) => (
                <Badge key={dep} variant="default">
                  {dep}
                </Badge>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

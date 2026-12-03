import React from 'react';
import { useTranslation } from 'react-i18next';
import { orgDisplayName, type SalesforceOrg } from '@sandforge/shared';
import { cn } from '../../theme';
import { ORG_TYPE_STYLES, ORG_TYPE_STYLE_DEFAULT } from '../../theme/orgStyles';
import { deducedSandboxKind, orgTypeLabel, scratchExpiredOn } from '../../utils/orgFormatters';
import { formatStoredDate, uiLocale } from '../../utils/formatters';
import { Badge } from '../../components/ui/Badge';
import type { BadgeVariant } from '../../components/ui/Badge';

/** OrgCard component props. */
export interface OrgCardProps {
  org: SalesforceOrg;
  selected?: boolean;
  onSelect: (id: string) => void;
  onEdit: (org: SalesforceOrg) => void;
  onDisconnect: (id: string) => void;
  /** Offered on an expired or failed org, whose badge alone left no way forward. */
  onReconnect?: (org: SalesforceOrg) => void;
  /** Opens the org in the system browser, at its instance URL. */
  onOpenInBrowser?: (org: SalesforceOrg) => void;
  /**
   * Given for a sandbox whose refresh SandForge noticed and whose recovery is
   * not finished: opens Back into service on it.
   */
  onBringBack?: (org: SalesforceOrg) => void;
}

const statusBadgeVariant: Record<string, BadgeVariant> = {
  connected: 'success',
  expired: 'warning',
  error: 'error',
  refreshing: 'info',
};

/** Status indicator dot color. */
const statusDotColor: Record<string, string> = {
  connected: 'bg-status-success',
  expired: 'bg-status-warning',
  error: 'bg-status-error',
  refreshing: 'bg-status-info',
};

/** Card displaying a single Salesforce org with prominent environment type. */
export const OrgCard: React.FC<OrgCardProps> = ({
  org,
  selected,
  onSelect,
  onEdit,
  onDisconnect,
  onReconnect,
  onOpenInBrowser,
  onBringBack,
}) => {
  const { t } = useTranslation();
  const typeStyle = ORG_TYPE_STYLES[org.orgType] ?? ORG_TYPE_STYLE_DEFAULT;
  const envLabel = orgTypeLabel(org, t);
  const deducedKind = deducedSandboxKind(org, t);
  // A scratch org past its date is deleted: said so, with what to do, and no
  // reconnect is offered, which could never work.
  const expiredOn = scratchExpiredOn(org);
  const expiredDate = expiredOn
    ? (formatStoredDate(`${expiredOn}T00:00:00`, (d) => d.toLocaleDateString(uiLocale())) ??
      expiredOn)
    : undefined;
  const canReconnect =
    onReconnect && !expiredOn && (org.status === 'expired' || org.status === 'error');

  return (
    // A click anywhere on the card selects it, a shortcut for the mouse: the
    // keyboard selects it with the button on its name. The card was a button
    // itself, holding Reconnect, Open, Edit and Disconnect: buttons inside a
    // button, which a screen reader does not announce (axe nested-interactive).
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      className={cn(
        'rounded-lg border p-3 cursor-pointer transition-all',
        'bg-(--sf-bg-primary)',
        selected
          ? 'border-(--sf-accent) ring-1 ring-(--sf-accent)'
          : 'border-(--sf-border) hover:border-(--sf-accent)',
      )}
      onClick={() => onSelect(org.id)}
      data-testid={`org-card-${org.id}`}
    >
      {/* Row 1: Env badge + alias + status */}
      <div className="flex items-center gap-2">
        <span
          className={cn('px-2 py-0.5 text-[10px] font-bold rounded-sm border shrink-0', typeStyle)}
          data-testid={`org-type-badge-${org.id}`}
        >
          {envLabel}
        </span>
        <button
          type="button"
          className={cn(
            'text-sm font-semibold text-text-primary truncate flex-1 text-left rounded-sm',
            'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--sf-accent)',
          )}
          onClick={(e) => {
            // The card's own click would select it a second time.
            e.stopPropagation();
            onSelect(org.id);
          }}
          aria-pressed={selected}
          data-testid={`org-select-${org.id}`}
        >
          {orgDisplayName(org)}
        </button>
        {/* A click on a card changes the org of every panel: said in words
            on the card it chose, where the outline alone said it. */}
        {selected && (
          <Badge variant="info" className="shrink-0" data-testid={`org-current-${org.id}`}>
            {t('org.current')}
          </Badge>
        )}
        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className={cn(
              'w-2 h-2 rounded-full',
              statusDotColor[org.status] ?? 'bg-text-secondary',
            )}
          />
          <Badge variant={statusBadgeVariant[org.status] ?? 'default'}>
            {expiredDate
              ? t('org.scratchExpiredBadge', { date: expiredDate })
              : t(`common.orgStatus_${org.status}`)}
          </Badge>
        </div>
      </div>

      {/* Row 2: Username + instance */}
      <div className="mt-1.5 flex items-center gap-3 text-[11px] text-text-secondary">
        <span className="truncate">{org.username}</span>
        <span aria-hidden="true">|</span>
        <span className="truncate">{org.instanceUrl}</span>
      </div>

      {expiredDate && (
        <p
          className="mt-1.5 text-[11px] text-text-primary"
          data-testid={`org-scratch-expired-${org.id}`}
        >
          {t('org.scratchExpired', { date: expiredDate })}
        </p>
      )}

      {/* The storage tells a kind, it does not prove it: said so, with the
          way SandForge reads it for sure. */}
      {deducedKind && (
        <p
          className="mt-1.5 text-[11px] text-text-secondary"
          data-testid={`org-sandbox-type-deduced-${org.id}`}
        >
          {t('org.sandboxTypeDeduced', { kind: deducedKind })}
        </p>
      )}

      {/* Row 3: Tags */}
      {org.tags.length > 0 && (
        <div className="mt-2 flex gap-1 flex-wrap">
          {org.tags.map((tag) => (
            <span
              key={tag}
              className="px-1.5 py-0.5 text-[10px] rounded-sm bg-(--sf-badge-bg) text-(--sf-badge-fg)"
            >
              {tag}
            </span>
          ))}
        </div>
      )}

      {/* Row 4: Actions */}
      <div className="mt-2 flex flex-wrap gap-2 justify-end">
        {/* A refreshed sandbox showed Session Expired and Try Reconnect, and
            nothing of what follows a refresh. */}
        {onBringBack && (
          <button
            className="text-xs font-semibold text-(--sf-text-link) hover:underline"
            onClick={(e) => {
              e.stopPropagation();
              onBringBack(org);
            }}
            data-testid={`org-bring-back-${org.id}`}
          >
            {t('org.bringBack')}
          </button>
        )}
        {canReconnect && (
          <button
            className="text-xs text-(--sf-text-link) hover:underline"
            onClick={(e) => {
              e.stopPropagation();
              onReconnect(org);
            }}
            data-testid={`org-reconnect-${org.id}`}
          >
            {t('common.tryReconnect')}
          </button>
        )}
        {onOpenInBrowser && (
          <button
            className="text-xs text-(--sf-text-link) hover:underline"
            onClick={(e) => {
              e.stopPropagation();
              onOpenInBrowser(org);
            }}
            data-testid={`org-open-${org.id}`}
          >
            {t('org.openInBrowser')}
          </button>
        )}
        <button
          className="text-xs text-(--sf-text-link) hover:underline"
          onClick={(e) => {
            e.stopPropagation();
            onEdit(org);
          }}
        >
          {t('common.edit')}
        </button>
        <button
          className="text-xs text-status-error hover:underline"
          onClick={(e) => {
            e.stopPropagation();
            onDisconnect(org.id);
          }}
        >
          {t('org.disconnect')}
        </button>
      </div>
    </div>
  );
};

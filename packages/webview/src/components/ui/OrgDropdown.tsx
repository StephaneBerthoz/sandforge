import React, { useState, useRef, useEffect, useLayoutEffect, useCallback, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown } from 'lucide-react';
import { cn } from '../../theme';
import type { SalesforceOrg } from '@sandforge/shared';
import { guardTierOf, orgDisplayName } from '@sandforge/shared';
import { OrgTypeBadge } from './OrgBadge';

/** Props for the OrgDropdown component. */
export interface OrgDropdownProps {
  /** Currently selected org ID. */
  value: string;
  /** Callback when an org is selected. */
  onChange: (orgId: string) => void;
  /** List of available orgs. */
  orgs: SalesforceOrg[];
  /** Accessible label for the dropdown. */
  ariaLabel: string;
  /** data-testid for the root element. */
  testId?: string;
  /** Additional CSS classes. */
  className?: string;
  /**
   * An org listed but not offered, and why, said beside its name: the org a
   * Frozen dataset was extracted from, which a load of it refuses. Offered,
   * it was the first click of the Load tab, and the refusal came in English.
   */
  unavailable?: { orgId: string; note: string };
  /**
   * Mark each sandbox marked Staging with its badge, in the panel and once
   * picked: a picker that offers one where it asks more before it writes.
   */
  showStaging?: boolean;
}

/** The room kept between the panel and the window's left edge, in pixels. */
const PANEL_MARGIN_PX = 8;

/** CSS class for org status indicator dot. */
function statusDotColor(status: string): string {
  switch (status) {
    case 'connected':
      return 'bg-status-success';
    case 'refreshing':
      return 'bg-status-warning';
    default:
      return 'bg-status-error';
  }
}

/**
 * Shape of the status indicator, so status is not told by colour alone: a
 * filled circle when connected, a ring while refreshing, a diamond otherwise.
 */
type StatusShape = 'circle' | 'ring' | 'diamond';

function statusShape(status: string): StatusShape {
  if (status === 'connected') return 'circle';
  if (status === 'refreshing') return 'ring';
  return 'diamond';
}

const SHAPE_CLASSES: Record<StatusShape, string> = {
  circle: 'rounded-full',
  ring: 'rounded-full border-2 border-current bg-transparent text-status-warning',
  diamond: 'rounded-[1px] rotate-45',
};

/** The status indicator of one org. Decorative: the status is also given as text. */
const StatusDot: React.FC<{ status: string; testId?: string }> = ({ status, testId }) => {
  const shape = statusShape(status);
  return (
    <span
      aria-hidden="true"
      data-shape={shape}
      data-testid={testId}
      className={cn('w-2 h-2 shrink-0', statusDotColor(status), SHAPE_CLASSES[shape])}
    />
  );
};

/**
 * Custom styled dropdown for org selection.
 * Shows the selected org with its status dot and alias, and its status in words
 * unless it is connected.
 *
 * A disclosure: the trigger opens a panel of buttons, one per org, the
 * current one marked `aria-current`. It announced a listbox it was not,
 * without a listbox's keys; a pick unmounted the focused option and the focus
 * fell to the top of the panel, and tabbing out left the panel open over the
 * fields below. Now the arrows, Home and End walk the options, a pick or
 * Escape hands the focus back to the trigger, and the panel closes when the
 * focus leaves it.
 */
export const OrgDropdown: React.FC<OrgDropdownProps> = ({
  value,
  onChange,
  orgs,
  ariaLabel,
  testId = 'org-dropdown',
  className,
  unavailable,
  showStaging = false,
}) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  // The panel opens from the trigger's right edge, as wide as what it lists:
  // as wide as the trigger, it named "De…" and "QA…" under a picker set in a
  // page's header. It grows leftwards no further than the window's edge.
  const [panelRoom, setPanelRoom] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!open) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    setPanelRoom(
      rect && rect.right > PANEL_MARGIN_PX
        ? Math.max(rect.width, rect.right - PANEL_MARGIN_PX)
        : undefined,
    );
  }, [open]);

  const selectedOrg = orgs.find((o) => o.id === value);
  /** Whether an org wears the Staging badge here. */
  const marked = (org: SalesforceOrg): boolean => showStaging && guardTierOf(org) === 'staging';

  /** Sort orgs: connected first, then alphabetically by alias. */
  const sortedOrgs = [...orgs].sort((a, b) => {
    if (a.status === 'connected' && b.status !== 'connected') return -1;
    if (a.status !== 'connected' && b.status === 'connected') return 1;
    return orgDisplayName(a).localeCompare(orgDisplayName(b));
  });

  /** Close dropdown on click outside. */
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent): void => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  /** The options drawn in the panel that can be picked, in order: the arrows pass over the others. */
  const options = (): HTMLButtonElement[] =>
    Array.from(
      panelRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [],
    );

  /** Open the panel and put the focus on the current org, or the first option. */
  const openOnOption = (): void => {
    setOpen(true);
    requestAnimationFrame(() => {
      // A key pressed in the meantime has moved the focus already.
      if (document.activeElement !== triggerRef.current) return;
      const all = options();
      (all.find((option) => option.getAttribute('aria-current') === 'true') ?? all[0])?.focus();
    });
  };

  /** Escape closes and hands the focus back; the arrows, Home and End walk the options. */
  const handleKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    if (!open) {
      if (e.target === triggerRef.current && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        openOnOption();
      }
      return;
    }
    const all = options();
    if (all.length === 0) return;
    e.preventDefault();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? all.length - 1
          : e.key === 'ArrowDown'
            ? (at + 1) % all.length
            : (at - 1 + all.length) % all.length;
    all[next]?.focus();
  };

  /** Close once the focus has left the dropdown, by Tab or otherwise. */
  const handleBlur = (e: React.FocusEvent): void => {
    if (open && !containerRef.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
  };

  /** Select an org, close, and hand the focus back to the trigger the option leaves for. */
  const handleSelect = useCallback(
    (orgId: string) => {
      onChange(orgId);
      setOpen(false);
      triggerRef.current?.focus();
    },
    [onChange],
  );

  return (
    // eslint-disable-next-line a11y/no-static-element-interactions -- a keyboard-only listener on a wrapper whose children are real buttons: it delegates Escape and the arrows to them, and adds no mouse behaviour of its own.
    <div
      ref={containerRef}
      className={cn('relative', className)}
      onKeyDown={handleKeyDown}
      onBlur={handleBlur}
    >
      {/* Trigger button */}
      <button
        ref={triggerRef}
        type="button"
        data-testid={testId}
        aria-label={
          selectedOrg
            ? t('a11y.orgDropdownValue', {
                label: ariaLabel,
                org: marked(selectedOrg)
                  ? `${orgDisplayName(selectedOrg)} (${t('common.orgType.staging')})`
                  : orgDisplayName(selectedOrg),
                status: t(`common.orgStatus_${selectedOrg.status}`),
              })
            : ariaLabel
        }
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(!open)}
        className={cn(
          'w-full flex items-center gap-2 text-sm font-semibold cursor-pointer',
          'focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-(--vscode-focusBorder,#007fd4)',
          selectedOrg ? 'text-text-primary' : 'text-text-secondary',
        )}
      >
        {selectedOrg && <StatusDot status={selectedOrg.status} testId={`${testId}-status`} />}
        <span className="truncate flex-1 text-left">
          {selectedOrg ? orgDisplayName(selectedOrg) : t('common.selectOrg')}
        </span>
        {/* The dot alone, red and turned, did not say what an org that cannot
            be read or written is waiting for. */}
        {selectedOrg && selectedOrg.status !== 'connected' && (
          <span
            className="text-[10px] font-normal text-text-secondary shrink-0"
            data-testid={`${testId}-status-words`}
          >
            {t(`common.orgStatus_${selectedOrg.status}`, '')}
          </span>
        )}
        {selectedOrg && marked(selectedOrg) && (
          <OrgTypeBadge org={selectedOrg} testId={`${testId}-staging`} />
        )}
        <ChevronDown
          size={14}
          className={cn('text-text-secondary shrink-0 transition-transform', open && 'rotate-180')}
        />
      </button>

      {/* Dropdown panel */}
      {open && (
        <div
          ref={panelRef}
          id={panelId}
          className={cn(
            'absolute z-50 top-full right-0 mt-1 w-max min-w-full',
            'rounded-md border border-subtle bg-surface-1 shadow-lg',
            'max-h-48 overflow-y-auto py-1',
          )}
          style={panelRoom !== undefined ? { maxWidth: `${panelRoom}px` } : undefined}
          data-testid={`${testId}-panel`}
        >
          {/* Empty option */}
          <button
            type="button"
            data-testid={`${testId}-option-empty`}
            onClick={() => handleSelect('')}
            className="w-full text-left px-3 py-1.5 text-sm text-text-secondary hover:bg-surface-2 transition-colors"
          >
            {t('common.selectOrg')}
          </button>
          {sortedOrgs.map((org) => {
            const note = unavailable?.orgId === org.id ? unavailable.note : undefined;
            return (
              <button
                key={org.id}
                type="button"
                data-testid={`${testId}-option-${org.id}`}
                // The current org, said as well as tinted.
                aria-current={org.id === value ? 'true' : undefined}
                disabled={note !== undefined}
                onClick={() => handleSelect(org.id)}
                className={cn(
                  'w-full text-left px-3 py-1.5 text-sm flex items-center gap-2 transition-colors',
                  note !== undefined
                    ? 'text-text-secondary cursor-not-allowed'
                    : org.id === value
                      ? 'bg-forge/10 text-hue-forge'
                      : 'text-text-secondary hover:bg-surface-2',
                )}
              >
                <StatusDot status={org.status} />
                <span className="truncate">{orgDisplayName(org)}</span>
                <span className="sr-only">{t(`common.orgStatus_${org.status}`)}</span>
                {marked(org) && (
                  <OrgTypeBadge org={org} testId={`${testId}-option-${org.id}-staging`} />
                )}
                {note !== undefined && (
                  <span
                    className="text-[10px] shrink-0"
                    data-testid={`${testId}-option-${org.id}-note`}
                  >
                    {note}
                  </span>
                )}
                {org.alias && (
                  <span
                    className={cn(
                      'text-[10px] truncate ml-auto',
                      org.id === value ? 'text-text-primary' : 'text-text-secondary',
                    )}
                  >
                    {org.username}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

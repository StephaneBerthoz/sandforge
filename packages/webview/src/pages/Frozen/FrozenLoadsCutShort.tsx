import React from 'react';
import { useTranslation } from 'react-i18next';
import { orgDisplayName } from '@sandforge/shared';
import type { FrozenLoadCutShort } from '@sandforge/shared';
import { useOrgStore } from '../../stores/useOrgStore';
import { useFrozenStore } from '../../stores/useFrozenStore';
import { Button } from '../../components/ui/Button';
import { formatNumber, formatStoredDate } from '../../utils/formatters';

/** Props for {@link FrozenLoadsCutShort}. */
export interface FrozenLoadsCutShortProps {
  /** Per org, the newest load into it that stopped before its end, from the status. */
  loads: readonly FrozenLoadCutShort[] | undefined;
}

/**
 * The loads that stopped before their end — their window closed or killed
 * part way, or their journal refused by the disk, said as such —, named as the page opens, each with its org and the way to its
 * card. Until its org was picked as the target, the page said nothing of
 * one: it showed the last verification, of the load before.
 *
 * A load into an org this machine no longer holds is left out: no card shows
 * it, and nothing here can reach its org.
 */
export const FrozenLoadsCutShort: React.FC<FrozenLoadsCutShortProps> = ({ loads }) => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const tab = useFrozenStore((s) => s.tab);
  const setTab = useFrozenStore((s) => s.setTab);
  const targetOrgId = useFrozenStore((s) => s.targetOrgId);
  const setTargetOrgId = useFrozenStore((s) => s.setTargetOrgId);

  return (loads ?? []).map(({ orgId, startedAt, loadedAt, call, stoppedByFile }) => {
    const target = orgs.find((one) => one.id === orgId);
    if (!target) return null;
    const org = orgDisplayName(target, orgId);
    const date = formatStoredDate(startedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown');
    return (
      <div
        key={orgId}
        role="status"
        className="flex flex-col gap-1 rounded-sm border border-(--sf-warning) px-4 py-2 text-xs"
        data-testid={`frozen-load-cut-short-${orgId}`}
      >
        <p className="text-status-warning wrap-break-word">
          {call
            ? t('frozen.loadCutShort.stoppedDuring', {
                org,
                date,
                count: call.rows,
                formatted: formatNumber(call.rows),
                object: call.objectApiName,
              })
            : t('frozen.loadCutShort.stopped', { org, date })}
        </p>
        {stoppedByFile && (
          <p className="wrap-break-word" data-testid={`frozen-load-cut-short-file-${orgId}`}>
            {t('frozen.loadCutShort.byFile')}
          </p>
        )}
        <p className="text-text-secondary wrap-break-word">
          {t(loadedAt === undefined ? 'frozen.loadCutShort.noRecord' : 'frozen.loadCutShort.card', {
            org,
          })}
        </p>
        {!(tab === 'load' && targetOrgId === orgId) && (
          <Button
            variant="secondary"
            size="sm"
            className="self-start text-[11px]"
            onClick={() => {
              setTargetOrgId(orgId);
              setTab('load');
            }}
            data-testid={`frozen-load-cut-short-show-${orgId}`}
          >
            {t('frozen.loadCutShort.show', { org })}
          </Button>
        )}
      </div>
    );
  });
};

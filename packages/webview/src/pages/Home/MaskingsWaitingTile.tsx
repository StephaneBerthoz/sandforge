import React from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldAlert } from 'lucide-react';
import { orgDisplayName } from '@sandforge/shared';
import type { DataOpsMaskingsWaitingResponse, SalesforceOrg } from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { BentoTile } from '../../components/ui/BentoGrid';
import { Button } from '../../components/ui/Button';
import { formatNumber } from '../../utils/formatters';

/** Props for {@link MaskingsWaitingTile}. */
export interface MaskingsWaitingTileProps {
  /** The orgs registered: a masking of one no longer here is not said. */
  orgs: readonly SalesforceOrg[];
  /** Open Masking on an org. */
  onOpen: (orgId: string) => void;
}

/**
 * Home's word on the maskings that stopped before their end, whatever was
 * masked since and on whichever org: the records each left keep their values,
 * and nothing but the Masking tab said so. Read from this machine, never from
 * an org. Nothing when none waits, nor before the list has answered.
 */
export const MaskingsWaitingTile: React.FC<MaskingsWaitingTileProps> = ({ orgs, onOpen }) => {
  const { t } = useTranslation();
  const { data } = useBridgeQuery<DataOpsMaskingsWaitingResponse['payload']>(
    'dataops:maskings-waiting',
    {},
    { errorType: 'dataops:error' },
  );
  const stopped = (data?.maskings ?? []).filter((one) => !one.goesOn);
  const byOrg = orgs
    .map((org) => ({ org, maskings: stopped.filter((one) => one.orgId === org.id) }))
    .filter(({ maskings }) => maskings.length > 0);
  if (byOrg.length === 0) return null;

  return (
    <BentoTile colSpan={1} rowSpan={1}>
      <div className="flex h-full flex-col gap-3" data-testid="maskings-waiting-tile">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-text-primary">
          <ShieldAlert className="h-4 w-4 text-status-warning" aria-hidden="true" />
          {t('home.maskingsWaiting.title')}
        </h3>
        {byOrg.map(({ org, maskings }) => (
          <div key={org.id} className="flex flex-col items-start gap-2">
            <ul className="flex flex-col gap-1 text-xs text-text-primary">
              {maskings.map((one) => {
                const said = {
                  objects: one.objects.join(', ') || t('home.maskingsWaiting.objectsNotKept'),
                  org: orgDisplayName(org),
                };
                return (
                  <li key={one.id} data-testid={`home-waiting-${one.id}`}>
                    {one.left === undefined
                      ? t('home.maskingsWaiting.uncounted', said)
                      : t('home.maskingsWaiting.line', {
                          ...said,
                          count: one.left,
                          formatted: formatNumber(one.left),
                        })}
                  </li>
                );
              })}
            </ul>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onOpen(org.id)}
              data-testid={`home-waiting-open-${org.id}`}
            >
              {t('home.maskingsWaiting.open', { org: orgDisplayName(org) })}
            </Button>
          </div>
        ))}
      </div>
    </BentoTile>
  );
};

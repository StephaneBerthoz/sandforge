import React from 'react';
import { useTranslation } from 'react-i18next';
import type { EnvAuditEndpoint, ProductionEndpoints } from '@sandforge/shared';
import { cn } from '../../theme';
import { formatNumber } from '../../utils/formatters';
import { withColon } from '../../i18n/typography';

/** How each place is named: as Back into service names it. */
const SOURCE_KEYS: Readonly<Record<EnvAuditEndpoint['source'], string>> = {
  namedCredential: 'productionEndpoints.source.namedCredential',
  remoteSite: 'productionEndpoints.source.remoteSite',
  outboundMessage: 'productionEndpoints.source.outboundMessage',
  field: 'productionEndpoints.source.field',
};

/** Why its host is production's, as Back into service says it. */
const WHY_KEYS: Readonly<Record<EnvAuditEndpoint['why'], string>> = {
  listed: 'productionEndpoints.why.listed',
  myDomain: 'productionEndpoints.why.myDomain',
  lightning: 'productionEndpoints.why.lightning',
  site: 'productionEndpoints.why.site',
  login: 'productionEndpoints.why.login',
};

/** Props for {@link ProductionEndpointsLine}. */
export interface ProductionEndpointsLineProps {
  /** What the read before the run found, as `productionEndpointsToSay` keeps it. */
  endpoints: ProductionEndpoints;
  /** The target org, as the user knows it. */
  org: string;
  testId: string;
  className?: string;
}

/**
 * What a page says, before a run writes into a sandbox, of the target's
 * integrations that still name production — its Named Credentials, Remote
 * Sites and outbound messages — when something runs as the run writes to
 * call them: each by its scheme, host and path, the hosts looked for, and
 * where the others are found. A line of information: the run asks nothing
 * more for them, and SandForge changes none of them.
 */
export const ProductionEndpointsLine: React.FC<ProductionEndpointsLineProps> = ({
  endpoints,
  org,
  testId,
  className,
}) => {
  const { t } = useTranslation();
  const count = endpoints.found.length;
  if (count === 0) {
    return endpoints.unread !== undefined ? (
      <p className={className} data-testid={testId}>
        {t('runResults.productionEndpoints.unread', { org, reason: endpoints.unread })}
      </p>
    ) : null;
  }
  return (
    <div className={cn('flex flex-col gap-1', className)} data-testid={testId}>
      <p>
        {t('runResults.productionEndpoints.found', { org, count, formatted: formatNumber(count) })}
      </p>
      <ul className="flex flex-col gap-0.5 pl-4 list-disc">
        {endpoints.found.map((found) => (
          <li key={`${found.source}-${found.name}`} data-testid={`${testId}-place`}>
            {t(SOURCE_KEYS[found.source])}{' '}
            <span className="font-semibold">{withColon(found.name)}</span> {found.url} (
            {t(WHY_KEYS[found.why])})
          </li>
        ))}
      </ul>
      {endpoints.unread !== undefined && (
        <p data-testid={`${testId}-unread`}>
          {t('productionEndpoints.partUnread', { alias: org, reason: endpoints.unread })}
        </p>
      )}
      <p className="text-text-secondary">
        {t('runResults.productionEndpoints.lookedFor', {
          hosts: endpoints.productionHosts.join(', '),
        })}
      </p>
    </div>
  );
};

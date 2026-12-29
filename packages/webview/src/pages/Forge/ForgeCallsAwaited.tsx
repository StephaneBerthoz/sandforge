import React from 'react';
import { useTranslation } from 'react-i18next';
import { Hourglass } from 'lucide-react';
import { orgDisplayName } from '@sandforge/shared';
import { useElapsedSince } from '../../hooks/useElapsedSince';
import { useForgeStore } from '../../stores/useForgeStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { formatElapsed } from '../../utils/formatters';
import { sampleNumber as n } from './sampleWords';

/**
 * What a run taken up waits for before it writes, on the execution screen:
 * the calls the part before it sent and never had the answer of, which the
 * target may still be running. Written again at once, their records would be
 * there twice. The rows waited for, and what is left of the wait at most,
 * which only shortens as they are found. The run's Stop ends it.
 */
export const ForgeCallsAwaited: React.FC = () => {
  const { t } = useTranslation();
  const awaited = useForgeStore((s) => s.callsAwaited);
  const targetOrgId = useForgeStore((s) => s.config?.targetOrgId);
  const target = useOrgStore((s) =>
    orgDisplayName(
      s.orgs.find((o) => o.id === targetOrgId),
      targetOrgId,
    ),
  );
  const waited = useElapsedSince(awaited?.saidAt ?? null);
  if (!awaited) return null;
  return (
    <div
      data-testid="forge-calls-awaited"
      className="flex items-start gap-2 rounded-md border border-subtle bg-surface-1 px-3 py-2 text-xs text-text-primary"
    >
      <Hourglass size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-hue-forge" />
      <div className="flex flex-col gap-0.5">
        <p role="status" data-testid="forge-calls-awaited-why">
          {t('forgeRun.callsAwaited.why', {
            target,
            rows: awaited.objects.map((o) => `${o.objectApiName} (${n(o.rows)})`).join(', '),
          })}
        </p>
        {/* Out of the status above: a reader told every second would hear nothing else. */}
        <p role="timer" data-testid="forge-calls-awaited-left" className="text-text-secondary">
          {t('forgeRun.callsAwaited.left', {
            left: formatElapsed(Math.max(0, awaited.leftMs - waited) / 1000),
            stop: t('common.stopRun'),
          })}
        </p>
      </div>
    </div>
  );
};

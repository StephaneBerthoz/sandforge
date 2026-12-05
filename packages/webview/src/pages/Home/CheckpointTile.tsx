import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { History } from 'lucide-react';
import { isDevelopmentOrg, orgDisplayName } from '@sandforge/shared';
import type {
  CheckpointKeepResponse,
  CheckpointListResponse,
  SalesforceOrg,
} from '@sandforge/shared';
import { useAppStore } from '../../stores/useAppStore';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { BentoTile } from '../../components/ui/BentoGrid';
import { Button } from '../../components/ui/Button';
import { formatRelativeTime, formatStoredDate } from '../../utils/formatters';
import { usableCheckpoints } from '../Checkpoint/checkpointFacts';

/** Props for {@link CheckpointTile}. */
export interface CheckpointTileProps {
  /** The org Home is about: the one selected. */
  org: SalesforceOrg | undefined;
  /**
   * Home's hero leads with the checkpoint of this org — take one, or the line
   * that rewinds to it —: the tile says neither, and keeps what only it says,
   * the checkpoint that expires and the one of before a refresh.
   */
  heroLeads?: boolean;
}

/**
 * Home's word on the selected org's checkpoints: its latest, with Rewind…,
 * which opens what a rewind to it would do, or the offer to take one before the next test session; and a checkpoint
 * that expires within three days, with Keep; and, for a sandbox refreshed
 * since, its newest checkpoint of before, with Replay…, which brings its data
 * back into the sandbox with new Ids. Read from this machine, never
 * from the org. Nothing for a production org, of which none is ever taken,
 * nor before the list has answered. While Home's hero leads with the take or
 * the rewind, the tile leaves both to it: Home said each twice.
 */
export const CheckpointTile: React.FC<CheckpointTileProps> = ({ org, heroLeads = false }) => {
  const { t } = useTranslation();
  const navigate = useAppStore((s) => s.navigate);
  const offered = org !== undefined && org.status === 'connected' && isDevelopmentOrg(org);

  const listQuery = useBridgeQuery<CheckpointListResponse['payload']>(
    'checkpoint:list',
    org ? { orgId: org.id } : undefined,
    { skip: !offered },
  );
  const keeping = useBridgeMutation<CheckpointKeepResponse['payload']>('checkpoint:keep');
  const kept = keeping.data;
  const { refetch } = listQuery;
  useEffect(() => {
    if (kept) refetch();
  }, [kept, refetch]);

  const listed = listQuery.data?.checkpoints;
  if (!offered || !Array.isArray(listed)) return null;

  const orgName = orgDisplayName(org);
  const usable = usableCheckpoints(listed);
  const latest = usable[0];
  const expiring = usable.find(
    (entry) => entry.expiresSoon === true && entry.checkpoint.expiresAt !== null,
  );
  const age = latest
    ? formatStoredDate(latest.checkpoint.takenAt, (d) => formatRelativeTime(d))
    : null;
  const expiresIn = expiring?.checkpoint.expiresAt
    ? formatStoredDate(expiring.checkpoint.expiresAt, (d) => formatRelativeTime(d))
    : null;
  // The newest checkpoint of the sandbox before its refresh: it rewinds
  // nothing any more, and its data comes back into the sandbox by a replay.
  const beforeRefresh = listed.find(
    (entry) => entry.why === 'refreshed' && entry.checkpoint !== undefined,
  );
  // Nothing left to say once the hero says the take or the rewind.
  if (heroLeads && !beforeRefresh?.checkpoint && !(expiring && expiresIn)) return null;

  return (
    <BentoTile colSpan={1} rowSpan={1}>
      <div className="flex h-full flex-col gap-3" data-testid="checkpoint-tile">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-text-primary">
          <History className="h-4 w-4 text-hue-indigo" aria-hidden="true" />
          {t('nav.checkpoint')}
        </h3>
        {heroLeads ? null : latest ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-xs text-text-primary" data-testid="checkpoint-tile-latest">
              {t('home.checkpoint.latest', {
                name: latest.checkpoint.name,
                age: age ?? t('common.dateUnknown'),
              })}
            </p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigate('checkpoint', { previewCheckpointId: latest.checkpointId })}
              data-testid="checkpoint-tile-rewind"
            >
              {t('home.checkpoint.rewind')}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col items-start gap-2">
            <p className="text-xs text-text-primary" data-testid="checkpoint-tile-none">
              {t('home.checkpoint.none', { org: orgName })}
            </p>
            <Button
              variant="primary"
              size="sm"
              onClick={() => navigate('checkpoint', { takeCheckpoint: true })}
              data-testid="checkpoint-tile-take"
            >
              {t('home.checkpoint.take')}
            </Button>
          </div>
        )}
        {beforeRefresh?.checkpoint && (
          <div className="flex flex-col items-start gap-2" data-testid="checkpoint-tile-replay">
            <p className="text-xs text-text-primary">
              {t('home.checkpoint.replayRefreshed', {
                name: beforeRefresh.checkpoint.name,
                org: orgName,
              })}
            </p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                navigate('checkpoint', { replayCheckpointId: beforeRefresh.checkpointId })
              }
              data-testid="checkpoint-tile-replay-open"
            >
              {t('home.checkpoint.replay')}
            </Button>
          </div>
        )}
        {expiring && expiresIn && (
          <div className="flex flex-wrap items-center gap-2" data-testid="checkpoint-tile-expiring">
            <p className="text-xs text-text-primary">
              {t('home.checkpoint.expiresSoon', {
                name: expiring.checkpoint.name,
                when: expiresIn,
              })}
            </p>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => keeping.mutate({ checkpointId: expiring.checkpointId, keep: true })}
              disabled={keeping.loading}
              data-testid="checkpoint-tile-keep"
            >
              {t('home.checkpoint.keep')}
            </Button>
          </div>
        )}
      </div>
    </BentoTile>
  );
};

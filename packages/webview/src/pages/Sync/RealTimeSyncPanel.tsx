import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { orgDisplayName, type RealTimePublishingObject } from '@sandforge/shared';
import { useCDCLiveStore } from '../../stores/useCDCLiveStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { sendBridgeMessage } from '../../bridge/sendBridgeMessage';
import { AwaitedRead } from '../../components/ui/AwaitedRead';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { CDCSubscriptionPanel } from './CDCSubscriptionPanel';
import { CDCMetricsDashboard } from './CDCMetricsDashboard';
import { CDCEventFeed } from './CDCEventFeed';
import { RealtimeCut } from './RealtimeCut';
import { RealtimeSessionRuns } from './syncRemovalParts';
import { encryptedLeftOutText } from '../../utils/encryptedLeftOut';
import { withoutItsStatement } from '../../utils/quotedStatement';
import { useRefusalText } from '../../hooks/useRefusalText';
import { withColon } from '../../i18n/typography';

/** The standard channel every object selected in Setup → Change Data Capture publishes on. */
const STANDARD_CHANNEL = 'ChangeEvents';

/**
 * An object the session watches, as its box is shown while the source org has
 * not said what it publishes, or lists it no more: the session and its Stop
 * wait for no answer of the org.
 */
function watchedAlone(objectApiName: string): RealTimePublishingObject {
  return { objectApiName, channel: '', inTarget: true, externalIdFields: [], syncConfigs: [] };
}

/** Props for the RealTimeSyncPanel component. */
export interface RealTimeSyncPanelProps {
  /** Source org ID for the CDC stream. */
  sourceOrgId: string;
  /** Target org ID for change replication. */
  targetOrgId: string;
}

/**
 * Real-time CDC sync panel.
 *
 * Asks the host which objects the source org publishes change events for — the
 * org says so itself, per channel — and offers only those: subscribing to
 * any other is refused by the org. Composes CDCSubscriptionPanel (controls)
 * with the metrics and CDCEventFeed (live event list), and says in the org's
 * own words what was refused and why a session stopped. Below, the earlier
 * sessions that wrote, each with its removal.
 *
 * A session that runs is shown whatever orgs are picked, with its Stop and
 * what it writes: it lives in the host, and a page opened again since has no
 * org picked, or others.
 */
export const RealTimeSyncPanel: React.FC<RealTimeSyncPanelProps> = ({
  sourceOrgId,
  targetOrgId,
}) => {
  const { t } = useTranslation();
  const setOrgs = useCDCLiveStore((s) => s.setOrgs);
  const status = useCDCLiveStore((s) => s.status);
  const refused = useCDCLiveStore((s) => s.refused);
  const notes = useCDCLiveStore((s) => s.notes);
  const encryptedLeftOut = useCDCLiveStore((s) => s.encryptedLeftOut);
  const cut = useCDCLiveStore((s) => s.cut);
  const error = useRefusalText(useCDCLiveStore((s) => s.error));
  const sessionId = useCDCLiveStore((s) => s.sessionId);
  const watchedObjects = useCDCLiveStore((s) => s.watchedObjects);
  const autoSyncObjects = useCDCLiveStore((s) => s.autoSyncObjects);
  const sessionSourceOrgId = useCDCLiveStore((s) => s.sessionSourceOrgId);
  const sessionTargetOrgId = useCDCLiveStore((s) => s.sessionTargetOrgId);
  const orgs = useOrgStore((s) => s.orgs);
  const pickedBoth = sourceOrgId !== '' && targetOrgId !== '';
  const isStreaming = status === 'syncing' || status === 'paused';
  /** Whether a session the host holds runs, or is connecting again. */
  const running = sessionId !== null && (isStreaming || status === 'connecting');
  /** Whether it runs between other orgs than those picked, or none are. */
  const elsewhere =
    running &&
    sessionSourceOrgId !== null &&
    (sessionSourceOrgId !== sourceOrgId || (sessionTargetOrgId ?? '') !== targetOrgId);
  // What the boxes offer is the session's while it runs: the orgs picked meanwhile publish others.
  const pair = elsewhere
    ? { sourceOrgId: sessionSourceOrgId, targetOrgId: sessionTargetOrgId ?? '' }
    : { sourceOrgId, targetOrgId };
  const nameOf = (orgId: string | null, unnamed: string): string =>
    orgDisplayName(orgs.find((org) => org.id === orgId)) || t(unnamed);

  useEffect(() => {
    setOrgs(sourceOrgId, targetOrgId);
  }, [sourceOrgId, targetOrgId, setOrgs]);

  // A session outlives the panel: a panel that opens again asks what runs.
  useEffect(() => {
    sendBridgeMessage('realtime:status');
  }, []);

  const publishing = useBridgeQuery<{ objects: RealTimePublishingObject[] }>(
    'realtime:objects',
    pair,
    {
      skip: pair.sourceOrgId === '' || pair.targetOrgId === '',
      // What one org publishes is not what another does, read or not.
      dropOnChange: true,
    },
  );
  const published = publishing.data?.objects ?? [];
  const objects = running
    ? [
        ...published,
        ...watchedObjects
          .filter((name) => !published.some((object) => object.objectApiName === name))
          .map(watchedAlone),
      ]
    : published;

  // What the sessions wrote stays removable whatever orgs are picked now. One
  // that gave up is said all the same: the changes it holds are to decide.
  if (!pickedBoth && !running && error === null) {
    return (
      <div className="flex flex-col gap-(--sf-space-4)" data-testid="realtime-sync-panel">
        <p className="text-xs text-text-secondary" data-testid="realtime-pick-orgs">
          {t('sync.realtime.pickOrgs')}
        </p>
        <RealtimeSessionRuns />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-(--sf-space-4) h-full" data-testid="realtime-sync-panel">
      {elsewhere && (
        <p className="text-xs text-text-primary" data-testid="realtime-session-orgs" role="status">
          {t(
            watchedObjects.some((name) => autoSyncObjects[name]?.enabled)
              ? 'sync.realtime.sessionWrites'
              : 'sync.realtime.sessionWatches',
            {
              source: nameOf(sessionSourceOrgId, 'sync.realtime.theSource'),
              target: nameOf(sessionTargetOrgId, 'sync.realtime.theTarget'),
            },
          )}
        </p>
      )}
      {!pickedBoth && !running && (
        <p className="text-xs text-text-secondary" data-testid="realtime-pick-orgs">
          {t('sync.realtime.pickOrgs')}
        </p>
      )}
      <AwaitedRead
        reading={publishing.loading}
        readingText={t('sync.realtime.loadingObjects')}
        error={publishing.error && t('sync.realtime.objectsError', { message: publishing.error })}
        errorCode={publishing.errorCode}
        onRetry={publishing.refetch}
        testId="realtime-objects"
        readingTestId="realtime-objects-loading"
      />
      {publishing.data && published.length === 0 && (
        <div
          className="flex flex-col gap-1 text-xs text-text-primary"
          data-testid="realtime-no-publishing"
        >
          <p>{t('sync.realtime.noPublishingObjects')}</p>
          <p className="text-text-secondary">{t('sync.realtime.howToEnable')}</p>
        </div>
      )}
      {(objects.length > 0 || running) && <CDCSubscriptionPanel objects={objects} />}

      {running && cut && (
        <RealtimeCut
          cut={cut}
          connecting={status === 'connecting'}
          org={nameOf(sessionSourceOrgId, 'sync.realtime.theSource')}
        />
      )}
      {error && (
        <ErrorBanner
          message={t('sync.realtime.sessionError', { message: error })}
          data-testid="realtime-session-error"
        />
      )}
      {refused.length > 0 && (
        <div
          className="flex flex-col gap-1 text-xs text-text-primary"
          data-testid="realtime-refused"
          role="status"
        >
          <p className="font-medium">{t('sync.realtime.refusedTitle')}</p>
          <ul className="list-disc pl-5">
            {refused.map(({ objectApiName, reason }) => (
              <li key={objectApiName}>
                {withColon(objectApiName)}{' '}
                <span className="font-mono">{withoutItsStatement(reason)}</span>
              </li>
            ))}
          </ul>
          {/* The objects offered are those the org publishes change events
              for: a refusal is most often the permission the subscription
              needs. Listed on the standard channel, it is that alone; on
              another channel, the object may also not be selected for the
              standard one. Every refusal was said to be the selection. */}
          <p className="text-text-secondary" data-testid="realtime-refused-hint">
            {refused.every(
              ({ objectApiName }) =>
                objects.find((o) => o.objectApiName === objectApiName)?.channel ===
                STANDARD_CHANNEL,
            )
              ? t('sync.realtime.refusedHintPermission')
              : t('sync.realtime.refusedHint')}
          </p>
        </div>
      )}
      {notes.length > 0 && (
        <ul className="list-disc pl-5 text-xs text-text-primary" data-testid="realtime-notes">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {/* Read without View Encrypted Data, an encrypted field gives its mask:
          the session's changes go without it rather than copy the mask. */}
      {encryptedLeftOut.length > 0 && (
        <ul className="text-xs text-status-warning" data-testid="realtime-encrypted">
          {encryptedLeftOut.map(({ objectApiName, fields, encryptedUnread }) => (
            <li key={objectApiName}>
              {encryptedLeftOutText(
                t,
                fields.map((field) => `${objectApiName}.${field}`),
                encryptedUnread,
              )}
            </li>
          ))}
        </ul>
      )}

      <details open={isStreaming} data-testid="cdc-metrics-section">
        <summary className="cursor-pointer text-sm font-medium text-(--sf-text-primary) mb-2">
          {t('sync.realtime.metrics')}
        </summary>
        <CDCMetricsDashboard />
      </details>
      <CDCEventFeed />
      <RealtimeSessionRuns />
    </div>
  );
};

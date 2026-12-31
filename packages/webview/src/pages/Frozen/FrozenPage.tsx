import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Snowflake } from 'lucide-react';
import type { FrozenLastVerifyInfo, FrozenStatusInfo } from '@sandforge/shared';
import { useAppStore } from '../../stores/useAppStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { useFrozenStore } from '../../stores/useFrozenStore';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { EmptyState } from '../../components/ui/EmptyState';
import { PageHeader } from '../../components/ui/PageHeader';
import { PageTabs } from '../../components/ui/PageTabs';
import { KPICard } from '../../components/ui/KPICard';
import { Skeleton } from '../../components/ui/Skeleton';
import { useFrozenPushChannels } from './useFrozenBridge';
import { FrozenExtractTab } from './FrozenExtractTab';
import { FrozenLoadsCutShort } from './FrozenLoadsCutShort';
import { fieldsCounted } from './fieldsCounted';
import { frozenVerdictShown } from './frozenVerdictShown';
import { ModuleHowTo } from '../../components/ui/ModuleHowTo';
import { PartBoundary } from '../../components/ui/PartBoundary';
import { withEnglish } from '../../i18n/englishNamespaces';
import { orgDisplayName } from '@sandforge/shared';
import type { SalesforceOrg } from '@sandforge/shared';
import type { NavigationIntent } from '../../stores/useAppStore';
import type { FrozenTab } from '../../stores/useFrozenStore';
import { formatDate, formatStoredDate, formatNumber } from '../../utils/formatters';
import { PartSuspense } from '../../components/ui/PartSuspense';
import { lazyPart } from '../../utils/loadOnce';

/*
 * The Load tab, a chunk of its own fetched the first time it is opened, with
 * the words of what the target runs as a load writes, of what a removal
 * deletes, of what is copied for the target's admin and of the load as code:
 * the page opens on Extract. It parsed 997 kB before it painted while
 * it held them, 3 kB short of its budget.
 */
const LoadedFrozenLoadTab = lazyPart(() =>
  withEnglish(
    () => import('./FrozenLoadTab'),
    [
      'adminCopy',
      'asCode',
      'automationMute',
      'checkpointNotes',
      'common-rowNote',
      'frozen-load',
      // The steps of a load, in the words Live Operations has for them.
      'monitor-liveOps',
      'productionEndpoints',
      'removalReasons',
      'runRemoval',
      'runResults-written',
    ],
  )().then((module) => ({
    default: module.FrozenLoadTab,
  })),
);

/**
 * Where a navigation asked the page to land: a tab, and on Load the org to
 * load into, taken only when this machine holds it. Back into service asks
 * for Load and the sandbox it brings back.
 */
function askedLanding(
  intent: NavigationIntent | null,
  orgs: readonly SalesforceOrg[],
): { tab?: FrozenTab; targetOrgId?: string } | null {
  if (intent?.route !== 'frozen') return null;
  const target = intent.frozenTargetOrgId;
  return {
    ...(intent.frozenTab ? { tab: intent.frozenTab } : {}),
    ...(target && orgs.some((org) => org.id === target) ? { targetOrgId: target } : {}),
  };
}

/** The verification measured last, of those given. */
function latestVerify(verifies: readonly FrozenLastVerifyInfo[]): FrozenLastVerifyInfo | undefined {
  return verifies.reduce<FrozenLastVerifyInfo | undefined>(
    (latest, verify) =>
      latest === undefined || verify.measuredAt > latest.measuredAt ? verify : latest,
    undefined,
  );
}

/** Whether a verdict still says something of its org: the load it is of is as it was verified. */
function verdictStands(verify: FrozenLastVerifyInfo): boolean {
  return verify.loadRemovedAt === undefined && verify.loadedSince === undefined;
}

/** How long a read is waited for before its skeleton is drawn: the panel's wait for a page. */
const SKELETON_SHOWN_AFTER_MS = 300;

/**
 * What stands under the tab bar while there is nothing to draw yet: the
 * status being read, before the page knows which tab to open, or the Load
 * tab's chunk being fetched. Nothing at all was drawn there, with no sign of
 * anything coming. From a local disk either takes a few milliseconds: drawn
 * at once, the skeleton flashed before the tab, so it waits as the panel's
 * own wait for a page's chunk does.
 */
const TabLoading: React.FC<{ label: string }> = ({ label }) => {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_SHOWN_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="flex flex-col gap-3" aria-busy="true" data-testid="frozen-tab-loading">
      <span role="status" className="sr-only">
        {label}
      </span>
      {shown && (
        <>
          <Skeleton variant="rect" height="120px" />
          <Skeleton variant="rect" height="80px" />
        </>
      )}
    </div>
  );
};

/**
 * Frozen Reference Dataset page — extract a pseudonymized reference dataset
 * once, replay it identically into refreshed dev sandboxes, verify it.
 */
export const FrozenPage: React.FC = () => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const navigate = useAppStore((s) => s.navigate);
  const navigationIntent = useAppStore((s) => s.navigationIntent);
  const clearNavigationIntent = useAppStore((s) => s.clearNavigationIntent);
  // Read once, before the tab is: the page opens on the tab asked for, with
  // no other drawn first.
  const [asked] = useState(() => {
    const landing = askedLanding(navigationIntent, orgs);
    if (landing?.tab) useFrozenStore.getState().setTab(landing.tab);
    if (landing?.targetOrgId) useFrozenStore.getState().setTargetOrgId(landing.targetOrgId);
    return landing;
  });
  useEffect(() => {
    if (asked) clearNavigationIntent();
  }, [asked, clearNavigationIntent]);
  const tab = useFrozenStore((s) => s.tab);
  const setTab = useFrozenStore((s) => s.setTab);
  const status = useFrozenStore((s) => s.status);
  const setStatus = useFrozenStore((s) => s.setStatus);
  const targetOrgId = useFrozenStore((s) => s.targetOrgId);

  useFrozenPushChannels();

  // The status carries the manifest the page shows: none is read apart.
  const statusQuery = useBridgeQuery<{ status: FrozenStatusInfo }>('frozen:status');

  useEffect(() => {
    if (statusQuery.data?.status) setStatus(statusQuery.data.status);
  }, [statusQuery.data, setStatus]);

  /*
   * Landed once, on the first status read: Load when a dataset is frozen on
   * this machine, the work left after a refresh; Extract when none is, or
   * when the status cannot be read. A tab picked or asked for first stays.
   * Until then neither is drawn: drawn first, Extract went as the answer came.
   */
  const statusFailed = statusQuery.error !== null;
  /*
   * Read again — after a selection, an extraction, a load — the query sets
   * its error aside until it is answered. Only the first read is waited for:
   * taken for it, a read again after one that failed hid the strip until the
   * answer came, up to the query's 30 seconds.
   */
  const [statusFailedOnce, setStatusFailedOnce] = useState(false);
  useEffect(() => {
    if (statusFailed) setStatusFailedOnce(true);
  }, [statusFailed]);
  useEffect(() => {
    if (tab !== null) return;
    if (status !== null) setTab(status.manifest ? 'load' : 'extract');
    else if (statusFailed) setTab('extract');
  }, [tab, status, statusFailed, setTab]);

  // The tabs ask for it once per answer they get: the query's own callback,
  // the same from one render to the next. Made anew on every render, a
  // callback changed with every status the page read, and the tab asked
  // again: one load's answer set the page asking for the status for as long
  // as it was open.
  const { refetch: refetchStatus } = statusQuery;

  /*
   * No org at all. With orgs but none selected the page opens: each tab
   * picks its own org, the source on Extract and the target on Load. It said
   * "No org connected" and "Select an Org" then, and that opened
   * Organizations, where nothing was missing.
   */
  if (orgs.length === 0) {
    return (
      <EmptyState
        icon={<Snowflake className="w-10 h-10" />}
        title={t('nav.frozen')}
        description={t('moduleSummary.frozen')}
        actionLabel={t('frozen.emptyState.cta')}
        onAction={() => navigate('orgs')}
      />
    );
  }

  const recordCount =
    status?.manifest?.volumetry.measured != null
      ? Object.values(status.manifest.volumetry.measured).reduce((sum, n) => sum + n, 0)
      : 0;
  const frozenOn = formatStoredDate(status?.manifest?.frozenAt, (date) => formatDate(date));

  /*
   * The last verification of the org the Load tab loads into, as it picks
   * it: each org keeps its own. Kept as one, the strip showed the verdict of
   * whichever org was verified last beside another picked as the target.
   * Before a target is picked — the tab no longer takes the side panel's org,
   * the dataset's source as often as not — the latest of any org, named.
   *
   * The verdict of a load a removal took records of since, or another load
   * replaced, says nothing of the org: it showed Passed beside an org the
   * verified records had left. The card says when instead, and a verdict that
   * still holds comes before it.
   */
  const verifies = status?.lastVerifies ?? [];
  const lastVerify = targetOrgId
    ? verifies.find((verify) => verify.orgId === targetOrgId)
    : (latestVerify(verifies.filter(verdictStands)) ?? latestVerify(verifies));
  const verifyShown =
    lastVerify !== undefined && verdictStands(lastVerify)
      ? frozenVerdictShown(lastVerify.status, lastVerify.notChecked === true)
      : undefined;
  const verifiedOrg = targetOrgId || lastVerify?.orgId;
  const targetAlias = orgDisplayName(orgs.find((org) => org.id === verifiedOrg)) || undefined;
  const removedOn = formatStoredDate(lastVerify?.loadRemovedAt, (date) => formatDate(date));
  const loadedOn = formatStoredDate(lastVerify?.loadedSince, (date) => formatDate(date));
  /** Why the card of the last verification gives no verdict, when its load is not as it was. */
  const verdictGone =
    removedOn !== null
      ? t('frozen.status.verifiedLoadRemoved', { org: targetAlias ?? verifiedOrg, date: removedOn })
      : loadedOn !== null
        ? t('frozen.status.verifiedLoadedSince', {
            org: targetAlias ?? verifiedOrg,
            date: loadedOn,
          })
        : undefined;

  /*
   * The salt keys every pseudonym an extraction writes. A load replays the
   * dataset files as they are and never reads it, but an extraction run with a
   * different salt gives the same records other pseudonyms than this dataset
   * holds — silently, since nothing fails.
   */
  const saltMismatch =
    status?.salt.present === true &&
    status.salt.fingerprint != null &&
    status.manifest != null &&
    status.salt.fingerprint !== status.manifest.saltFingerprint;

  /*
   * Read, and nothing on this machine yet: no dataset, no selection, no
   * verification kept. A sentence says what to do in place of the strip,
   * whose four cards read three dashes and the salt. Unread, nothing is said
   * of what there is: the strip waits for the status, and when it cannot be
   * read it shows as it did.
   */
  const statusPending = status === null && !statusFailed && !statusFailedOnce;
  const nothingYet =
    status !== null &&
    status.manifest == null &&
    status.selection == null &&
    status.lastVerifies.length === 0;

  return (
    <div className="flex flex-col gap-4 p-4" data-testid="frozen-page">
      <PageHeader title={t('nav.frozen')} subtitle={t('moduleSummary.frozen')} icon="snowflake" />
      <ModuleHowTo module="frozen" />

      {saltMismatch && status?.manifest && (
        <div
          className="rounded-sm border border-(--sf-warning) px-4 py-2 text-xs text-status-warning"
          role="alert"
          data-testid="frozen-salt-mismatch"
        >
          {t('frozen.status.saltMismatch', {
            current: status.salt.fingerprint,
            manifest: status.manifest.saltFingerprint,
          })}
        </div>
      )}

      {/* On both tabs, before anything is loaded or shared from it. */}
      {(status?.manifest?.contactPointsKept ?? []).length > 0 && (
        <div
          className="rounded-sm border border-(--sf-warning) px-4 py-2 text-xs text-status-warning"
          role="alert"
          data-testid="frozen-contact-points-kept"
        >
          {t('frozen.status.contactPointsKept', {
            fields: fieldsCounted(status?.manifest?.contactPointsKept),
          })}
        </div>
      )}

      {(status?.manifest?.contactPointsUnread ?? []).length > 0 && (
        <div
          className="rounded-sm border border-(--sf-warning) px-4 py-2 text-xs text-status-warning"
          role="alert"
          data-testid="frozen-contact-points-unread"
        >
          {t('frozen.status.contactPointsUnread', {
            objects: status?.manifest?.contactPointsUnread?.join(', '),
          })}
        </div>
      )}

      <FrozenLoadsCutShort loads={status?.loadsCutShort} />

      {nothingYet && (
        <p className="text-sm text-text-secondary" data-testid="frozen-first-screen">
          {t('frozen.firstScreen.nothingFrozen')}
        </p>
      )}

      {/* Status strip: the dataset first. The day it was frozen is said
          here, on both tabs: it was an ISO string under the Extract tab
          alone. The salt, which a load never needs, is under Extract, where
          the extraction makes it; a salt that is not the dataset's is said
          above, on both tabs. Three columns from 768 pixels, where German's
          failed verdict fits its card; below, the last card takes the second
          row whole, where it sat at half width beside a hole. */}
      {!statusPending && !nothingYet && (
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3" data-testid="frozen-status-strip">
          <KPICard
            icon="database"
            label={t('frozen.status.dataset')}
            value={status?.manifest ? `v${status.manifest.version}` : '—'}
            subtitle={
              status?.manifest
                ? frozenOn === null
                  ? t('frozen.status.records', { count: recordCount })
                  : t('frozen.status.recordsFrozenOn', { count: recordCount, date: frozenOn })
                : t('frozen.status.noDataset')
            }
            variant={status?.manifest ? 'default' : 'warning'}
          />
          <KPICard
            icon="list-selection"
            label={t('frozen.status.selection')}
            value={status?.selection ? formatNumber(status.selection.rootCount) : '—'}
            subtitle={
              status?.selection
                ? t('frozen.status.ofBudget', {
                    count: status.selection.total,
                    formatted: formatNumber(status.selection.total),
                    budget: formatNumber(status.selection.budgetMax),
                  })
                : t('frozen.status.noSelection')
            }
          />
          <KPICard
            icon="verified"
            label={t('frozen.status.lastVerify')}
            value={verifyShown ? t(verifyShown.label) : '—'}
            subtitle={verdictGone ?? targetAlias}
            variant={
              verifyShown === undefined || verifyShown.variant === 'default'
                ? 'default'
                : lastVerify?.status === 'passed'
                  ? 'success'
                  : 'error'
            }
            className="col-span-2 md:col-span-1"
          />
        </div>
      )}

      <PageTabs
        tabs={[
          { id: 'extract', label: t('frozen.tabs.extract'), icon: 'export' },
          { id: 'load', label: t('frozen.tabs.load'), icon: 'cloud-upload' },
        ]}
        activeTab={tab ?? ''}
        onTabChange={(id) => setTab(id as FrozenTab)}
      />

      {tab === null && <TabLoading label={t('frozen.firstScreen.reading')} />}
      {tab === 'extract' && <FrozenExtractTab onRefetchStatus={refetchStatus} />}
      {tab === 'load' && (
        <PartBoundary>
          <PartSuspense fallback={<TabLoading label={t('common.loading')} />}>
            <LoadedFrozenLoadTab onRefetchStatus={refetchStatus} />
          </PartSuspense>
        </PartBoundary>
      )}
    </div>
  );
};

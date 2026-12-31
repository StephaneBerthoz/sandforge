import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, m } from 'framer-motion';
import { Flame, History, ListChecks, Plug, Plus, Sprout } from 'lucide-react';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import type { ModuleRoute, NavigationIntent } from '../../stores/useAppStore';
import { useRecentOpsStore } from '../../stores/useRecentOpsStore';
import type { RunStatus } from '../../utils/auditRuns';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { sendBridgeMessage } from '../../bridge/sendBridgeMessage';
import { BentoGrid, BentoTile } from '../../components/ui/BentoGrid';
import { KPICard } from '../../components/ui/KPICard';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import type { BadgeVariant } from '../../components/ui/Badge';
import { EmptyState } from '../../components/ui/EmptyState';
import { Skeleton } from '../../components/ui/Skeleton';
import { Icon } from '../../components/ui/Icon';
import {
  formatRelativeTime,
  formatRelativeTimeI18n,
  formatStoredDate,
} from '../../utils/formatters';
import { OrgBadge } from '../../components/ui/OrgBadge';
import { staggerContainer, fadeIn } from '../../motion/presets';
import { cn } from '../../theme';
import type { RecoveryStepId, SalesforceOrg, SmartActionRecommendation } from '@sandforge/shared';
import { orgDisplayName } from '@sandforge/shared';
import { extractRecordId } from '../../utils/recordId';
import { fillIntentOf, heroFor } from '../../navigation/heroFor';
import type { Hero } from '../../navigation/heroFor';
import { useSmartAction } from './useSmartAction';
import { useHeroHistory } from '../../hooks/useHeroHistory';
import { useOrgHealthSummary } from './useOrgHealthSummary';
import { useRecoveryLeads } from './useRecoveryLeads';
import { useOrgRuns } from './useOrgRuns';
import { moduleName } from '../Reports/moduleName';
import { runAct } from '../../utils/runActs';
import { SmartActionWhy } from './SmartActionCard';
import { CheckpointTile } from './CheckpointTile';
import { OrgHealthCard } from './OrgHealthCard';
import { AllModulesTile } from './AllModulesTile';
import { EnvFileTile } from './EnvFileTile';
import { AgentTile } from './AgentTile';
import { FreeDeveloperEditionLink } from '../../components/org/FreeDeveloperEditionLink';
import { FillOrgChoice, useFillChoice } from '../../components/org/FillOrgChoice';
import { PartBoundary } from '../../components/ui/PartBoundary';
import { PartSuspense } from '../../components/ui/PartSuspense';
import { withEnglish } from '../../i18n/englishNamespaces';
import { lazyPart } from '../../utils/loadOnce';

/**
 * The maskings that stopped, which stands for nothing until its list has
 * answered: fetched once Home has painted, and no longer before.
 */
const MaskingsWaitingTile = lazyPart(() =>
  withEnglish(() => import('./MaskingsWaitingTile'), [])().then((module) => ({
    default: module.MaskingsWaitingTile,
  })),
);

/** Payload from org:list bridge query. */
interface OrgListPayload {
  orgs: SalesforceOrg[];
}

/**
 * How a recent op's status reads: its badge colour and its wording.
 *
 * The badge used to print the status as it is stored, in English whatever the
 * language, and a stopped run could only read as one that succeeded. A
 * cancelled one has its own wording, in the neutral colour: nothing failed.
 */
const STATUS_BADGES: Record<RunStatus, { variant: BadgeVariant; labelKey: string }> = {
  success: { variant: 'success', labelKey: 'home.opStatus.success' },
  partial: { variant: 'warning', labelKey: 'home.opStatus.partial' },
  running: { variant: 'warning', labelKey: 'home.opStatus.running' },
  failed: { variant: 'error', labelKey: 'home.opStatus.failed' },
  cancelled: { variant: 'default', labelKey: 'home.opStatus.cancelled' },
  // Stopped before it wrote, as Reports colours it; sent and left running in the org.
  stopped: { variant: 'warning', labelKey: 'home.opStatus.stopped' },
  unsettled: { variant: 'warning', labelKey: 'home.opStatus.unsettled' },
};

/** The rows the Recent operations tile lists, the runs in flight first. */
const RECENT_ROWS = 5;

/** A row of the Recent operations tile: a run in flight in this window, or one the audit trail keeps. */
interface RunRow {
  id: string;
  route: ModuleRoute;
  /** The module's name, for a module no page goes by. */
  module?: string;
  /** What it did, as its entry names it. */
  action?: string;
  /** The org it wrote to, by an id, and the name its entry kept. */
  orgId?: string;
  orgAlias?: string;
  status?: RunStatus;
  timestamp: number;
}

/** The orgs while their list is out. */
const NO_ORGS: readonly SalesforceOrg[] = [];

/** The look of a hero's heading: Home's only h1, focused when the route opens. */
const HERO_HEADING = 'text-lg font-semibold text-text-primary min-w-0 break-words';

/** Props for {@link AfterRefreshHero}. */
interface AfterRefreshHeroProps {
  hero: Extract<Hero, { kind: 'afterRefresh' }>;
  /** The step the recovery is at, when one is left. */
  next: RecoveryStepId | undefined;
  onOpen: () => void;
}

/**
 * A refreshed sandbox: the steps that bring it back, how far it is, and the
 * one it is at. The launcher says how far in its narrow column; Home has the
 * room to say what comes next.
 */
const AfterRefreshHero: React.FC<AfterRefreshHeroProps> = ({ hero, next, onOpen }) => {
  const { t } = useTranslation();
  const age =
    formatStoredDate(Math.min(Date.parse(hero.detectedAt), Date.now()), (d) =>
      formatRelativeTime(d),
    ) ?? t('common.dateUnknown');
  const share = hero.total > 0 ? Math.min(hero.done / hero.total, 1) : 0;
  return (
    <div className="flex flex-col h-full" data-testid="home-after-refresh-hero">
      <div className="flex items-center gap-2 mb-3">
        <ListChecks className="w-6 h-6 shrink-0 text-hue-teal" aria-hidden="true" />
        <h1 tabIndex={-1} className={HERO_HEADING}>
          {t('sidePanel.afterRefresh.title', { alias: hero.alias })}
        </h1>
      </div>
      <p className="text-sm text-text-secondary" data-testid="home-after-refresh-progress">
        {t('sidePanel.afterRefresh.desc', { age, done: hero.done, total: hero.total })}
      </p>
      {/* The words above say how far: the bar draws it. */}
      <div aria-hidden="true" className="mt-2 h-1.5 rounded-full bg-surface-3 overflow-hidden">
        <div
          className="h-full rounded-full bg-hue-teal"
          style={{ width: `${share * 100}%` }}
          data-testid="home-after-refresh-bar"
        />
      </div>
      {next !== undefined && (
        <p className="mt-3 text-sm text-text-primary" data-testid="home-after-refresh-next">
          {t('home.afterRefresh.next', { step: t(`home.afterRefresh.step.${next}`) })}
        </p>
      )}
      <div className="mt-auto pt-4">
        <Button variant="primary" onClick={onOpen} data-testid="home-after-refresh-btn">
          {t('home.openOpModule', { module: t('nav.recovery') })}
        </Button>
      </div>
    </div>
  );
};

/**
 * The recommendation the hero says as its why, when it is about the hero's
 * own step: a fill of the org the hero fills, or what that org holds when
 * nothing recommends filling it, or the clone Forge makes. A sync, or a fill
 * of another org, is no why of this hero: said under it, it would be a second
 * step.
 */
function whyOf(
  hero: Hero,
  fillOrgId: string | undefined,
  recommendation: SmartActionRecommendation | null,
): SmartActionRecommendation | null {
  if (recommendation === null) return null;
  const { action, details } = recommendation;
  if (hero.kind === 'seed') {
    return (action === 'quick-seed' || action === 'none') && details.targetOrgId === fillOrgId
      ? recommendation
      : null;
  }
  return hero.kind === 'forge' && action === 'clone' ? recommendation : null;
}

/** Props for {@link RewindHero}. */
interface RewindHeroProps {
  hero: Extract<Hero, { kind: 'rewind' }>;
  onRewind: () => void;
  onFillAgain: () => void;
}

/**
 * The org filled and its checkpoint taken: one line of state, and the two
 * steps from there, back to the checkpoint once a test is done, or more demo
 * data. The age is read from the org's clock, which may run ahead of this
 * machine's: a take that ended "in 5 seconds" is said to have ended now.
 */
const RewindHero: React.FC<RewindHeroProps> = ({ hero, onRewind, onFillAgain }) => {
  const { t } = useTranslation();
  const age =
    formatStoredDate(Math.min(Date.parse(hero.takenAt), Date.now()), (d) =>
      formatRelativeTime(d),
    ) ?? t('common.dateUnknown');
  return (
    <div className="flex flex-col h-full" data-testid="home-rewind-hero">
      <div className="flex items-center gap-2 mb-3">
        <History className="w-6 h-6 shrink-0 text-hue-indigo" aria-hidden="true" />
        <h1 tabIndex={-1} className={HERO_HEADING}>
          {t('home.hero.checkpointTaken', { alias: hero.alias, age })}
        </h1>
      </div>
      <p className="text-sm text-text-secondary mb-6">
        {t('home.hero.rewindDesc', { name: hero.name })}
      </p>
      <div className="mt-auto flex flex-wrap gap-2">
        <Button variant="primary" onClick={onRewind} data-testid="home-rewind-btn">
          {t('home.checkpoint.rewind')}
        </Button>
        <Button variant="secondary" onClick={onFillAgain} data-testid="home-fill-again-btn">
          {t('home.hero.fillAgain')}
        </Button>
      </div>
    </div>
  );
};

/**
 * Home page dashboard -- bento command center for SandForge.
 * Shows the KPI row, a hero chosen by the orgs, the connected orgs, recent
 * operations, the selected org's checkpoints and every module.
 *
 * The hero follows the rule the launcher's does (`heroFor`): none while the
 * org list is out; with no org, Getting started and the two ways to connect
 * one; a refreshed sandbox to bring back into service, with its next step;
 * an org to reconnect; one org to fill, alone, filling it with demo data,
 * then, once filled, a checkpoint of it, then the line that rewinds to it; two
 * or more, Forge; production orgs alone, the sandbox still to add. Home led
 * with Forge to a production org alone, and said "Connect your first org" to
 * a person whose sessions had all expired, while the launcher offered Forge.
 *
 * The hero is the page's one next step: what the orgs were counted to hold is
 * said under it as its why. A "Recommended action" card above it had a
 * button of its own, which said the fill a second time, or opened Seed's
 * copy where the hero opened Forge.
 *
 * A banner said "Your sandbox is empty" whenever a sandbox, a scratch org or a
 * Developer Edition was connected, measuring nothing, beside a full-copy
 * sandbox marked Staging. It is gone: the why counts what the org holds.
 */
/**
 * The rows of the Recent operations tile, each a button that opens the page
 * of the module that ran it, where a failed run says why and can be run
 * again: a "Failed — Sync Contacts" row led nowhere. Each is named by its
 * module, in the panel's language: the extension's own label is English and
 * in the present ("Executing forge operation"), whatever became of the run.
 * Before it, what the run did where the module does not say it: a masking, a
 * backup and a restore all read "DataOps". Under it, the org it wrote to.
 */
const RunRows: React.FC<{ rows: readonly RunRow[]; orgs: readonly SalesforceOrg[] }> = ({
  rows,
  orgs,
}) => {
  const { t } = useTranslation();
  /** The org's name of today, else the one the run was recorded with. */
  const orgOf = ({ orgId, orgAlias }: RunRow): string | undefined => {
    const known = orgId && orgs.find((org) => org.id === orgId || org.orgId === orgId);
    return known ? orgDisplayName(known) : orgAlias;
  };
  const navigate = useAppStore((s) => s.navigate);
  return (
    <div className="space-y-1.5">
      {rows.map((op) => {
        const act = runAct(t, op.action);
        const org = orgOf(op);
        return (
          <button
            type="button"
            key={op.id}
            className={cn(
              'w-full flex items-center gap-2 py-1 px-2 rounded-sm text-xs text-left bg-surface-2',
              // A ring, not a hover background: the time beside the label fell
              // under AA on the hover colour.
              'hover:ring-1 hover:ring-(--sf-accent) transition-shadow',
            )}
            onClick={() => navigate(op.route)}
            title={t('home.openOpModule', { module: t(`nav.${op.route}`) })}
            data-testid="recent-op-item"
          >
            {op.status !== undefined && (
              <Badge variant={STATUS_BADGES[op.status].variant}>
                {t(STATUS_BADGES[op.status].labelKey)}
              </Badge>
            )}
            <span className="flex-1 min-w-0">
              <span className="block truncate text-text-primary">
                {act !== undefined && (
                  <>
                    <span data-testid="recent-op-act">{act}</span>
                    {' · '}
                  </>
                )}
                <span data-testid="recent-op-module">
                  {op.module !== undefined ? moduleName(t, op.module) : t(`nav.${op.route}`)}
                </span>
              </span>
              {org && (
                <span
                  className="block truncate text-text-secondary"
                  data-testid="recent-op-org"
                  title={org}
                >
                  {org}
                </span>
              )}
            </span>
            <span className="text-text-secondary shrink-0">
              {formatRelativeTimeI18n(op.timestamp, t, 'home')}
            </span>
          </button>
        );
      })}
    </div>
  );
};

export const HomePage: React.FC = () => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const selectedOrgId = useOrgStore((s) => s.selectedOrgId);
  const selectOrg = useOrgStore((s) => s.selectOrg);
  const navigate = useAppStore((s) => s.navigate);
  const recentOps = useRecentOpsStore((s) => s.ops);

  const { data: orgListData, loading: orgsLoading } = useBridgeQuery<OrgListPayload>('org:list');

  /**
   * The orgs registered: the store's, else the page's own answer; undefined
   * while that answer is in flight with nothing in the store, so the hero
   * waits rather than calling the panel empty.
   */
  const registered = useMemo<readonly SalesforceOrg[] | undefined>(() => {
    if (orgs.length > 0) return orgs;
    if (orgListData?.orgs) return orgListData.orgs;
    return orgsLoading ? undefined : [];
  }, [orgs, orgListData, orgsLoading]);

  const connectedOrgs = useMemo(
    () => (registered ?? []).filter((o) => o.status === 'connected'),
    [registered],
  );
  const hasOrgs = connectedOrgs.length > 0;

  const recovery = useRecoveryLeads(registered);
  /**
   * What the org selected has received: the hero moves on from filling it
   * once it is filled, and waits while it is read (rule 0), so neither "Fill"
   * nor the counts behind it are shown, or asked of the org, to give way.
   */
  const history = useHeroHistory(registered?.find((org) => org.id === selectedOrgId));
  const hero = heroFor({
    orgs: registered,
    selectedOrgId,
    afterRefresh: recovery.afterRefresh,
    history,
  });
  /** What the hero says of the org's checkpoints: the Checkpoints tile does not say it again. */
  const heroSays =
    hero.kind === 'takeCheckpoint' ? 'take' : hero.kind === 'rewind' ? 'rewind' : undefined;

  /**
   * The runs that wrote to the org selected, as Reports lists them: kept on
   * this machine across a reload, whichever surface started them. The tile
   * leads with the runs still in flight in this window, which no entry holds
   * yet, said apart: a run in flight names no org, and one into another org,
   * or one that writes to none, was listed under "Runs that wrote to" the org
   * selected, then gone once it ended.
   */
  const runs = useOrgRuns(selectedOrgId);
  const inFlight = useMemo<RunRow[]>(
    () =>
      recentOps
        .filter((op) => op.status === 'running')
        .map((op) => ({
          id: op.id,
          route: op.type,
          action: op.action,
          orgId: op.orgId,
          status: op.status,
          timestamp: op.timestamp,
        }))
        .slice(0, RECENT_ROWS),
    [recentOps],
  );
  const recordedRows = useMemo<RunRow[]>(
    () =>
      (runs.recent ?? [])
        .map((run): RunRow => ({
          id: run.id,
          route: run.route,
          // Named as recorded when no page goes by it: Reports opens on it.
          ...(run.route === 'reports' ? { module: run.module } : {}),
          action: run.action,
          orgId: run.orgId,
          orgAlias: run.orgAlias,
          ...(run.status !== undefined ? { status: run.status } : {}),
          timestamp: run.timestamp,
        }))
        .slice(0, RECENT_ROWS - inFlight.length),
    [runs.recent, inFlight.length],
  );
  /** What the KPI and the tile count, in words: this org's runs, from this machine. */
  const selectedAlias = connectedOrgs.find((org) => org.id === selectedOrgId);
  const runsHint = selectedAlias
    ? t('home.runsFromThisMachine', { org: orgDisplayName(selectedAlias) })
    : t('home.runsFromThisMachineAll');
  /** Whether a run of the org selected is on record: the week's count says something only then. */
  const runRecorded = (runs.recent?.length ?? 0) > 0;

  // Counted only for the heroes that say it: filling one org, or Forge.
  /** The org the fill hero fills: the one it leads with, or another chosen under it. */
  const fill = useFillChoice(
    registered ?? NO_ORGS,
    hero.kind === 'seed' ? registered?.find((org) => org.id === hero.orgId) : undefined,
  );
  const fillOrgId = fill.target?.id;
  const smartAction = useSmartAction(hero.kind === 'seed' || hero.kind === 'forge', fillOrgId);
  const why = whyOf(hero, fillOrgId, smartAction.recommendation);

  /**
   * Real health figures for the selected org. Every field is nullable: a
   * dashboard that cannot measure shows a dash, never a reassuring zero.
   */
  const health = useOrgHealthSummary(selectedOrgId);

  const [heroRecordId, setHeroRecordId] = useState('');
  const [heroIdInvalid, setHeroIdInvalid] = useState(false);
  const heroInputRef = useRef<HTMLInputElement>(null);

  /**
   * Carry the hero field's record id into the Forge module instead of
   * dropping it. An id the parser rejects keeps focus in the field rather
   * than navigating away with the typed value silently discarded; an empty
   * field leaves the button as a plain call to action. The id goes with the
   * navigation, and Forge starts its run from it as it opens: written into
   * the Forge store here, it put the store and zod on Home.
   */
  const handleStartForge = useCallback(() => {
    const raw = heroRecordId.trim();
    if (raw.length > 0) {
      const parsed = extractRecordId(raw);
      if (parsed === null) {
        setHeroIdInvalid(true);
        heroInputRef.current?.focus();
        return;
      }
      setHeroIdInvalid(false);
      navigate('forge', { recordId: parsed, sourceOrgId: selectedOrgId ?? '' });
      return;
    }
    setHeroIdInvalid(false);
    navigate('forge');
  }, [heroRecordId, navigate, selectedOrgId]);

  /**
   * A page on the hero's org, selected here and in the extension first, so
   * the page opens on it, as the launcher's hero does: Back into service on
   * the sandbox refreshed, Checkpoints on the org filled.
   */
  const openOn = useCallback(
    (orgId: string, route: ModuleRoute, intent?: Omit<NavigationIntent, 'route'>) => {
      if (orgId !== selectedOrgId) {
        selectOrg(orgId);
        sendBridgeMessage('org:select', { orgId });
      }
      navigate(route, intent);
    },
    [navigate, selectOrg, selectedOrgId],
  );
  const openRecoveryOn = useCallback((orgId: string) => openOn(orgId, 'recovery'), [openOn]);

  /** The two ways to connect an org, by the names Organizations gives them, each starting there. */
  const connectButtons = (importTestId: string, loginTestId: string): React.ReactNode => (
    <div className="mt-4 flex flex-wrap gap-2">
      <Button
        variant="primary"
        onClick={() => navigate('orgs', { orgAction: 'import-cli' })}
        icon={<Icon name="cloud-download" />}
        data-testid={importTestId}
      >
        {t('home.importFromCli')}
      </Button>
      <Button
        variant="secondary"
        onClick={() => navigate('orgs', { orgAction: 'login-web' })}
        icon={<Icon name="link" />}
        data-testid={loginTestId}
      >
        {t('home.loginWeb')}
      </Button>
    </div>
  );

  /*
   * No org registered: the card that connects one, alone. The page drew a
   * counter of nothing, an empty orgs tile with a third connect button,
   * recent runs, the agent tile and every module, none of which runs without
   * an org: nineteen controls for the one thing that could be done. The
   * launcher beside it lists the modules.
   */
  if (hero.kind === 'firstOrg') {
    return (
      <m.div
        className="flex flex-col gap-6 p-4"
        data-testid="home-page"
        variants={staggerContainer}
        initial="hidden"
        animate="visible"
      >
        <BentoGrid columns={3}>
          <BentoTile colSpan={2}>
            <div className="flex flex-col h-full" data-testid="getting-started-card">
              <h1 tabIndex={-1} className="text-lg font-semibold text-text-primary mb-2">
                {t('home.gettingStarted')}
              </h1>
              <p className="text-sm text-text-secondary">{t('home.gettingStartedDesc')}</p>
              {connectButtons('home-import-cli-btn', 'home-login-web-btn')}
              <FreeDeveloperEditionLink testId="home-free-org" className="mt-3" />
              <p className="mt-4 text-sm text-text-primary" data-testid="home-getting-started-next">
                {t('home.gettingStartedNext')}
              </p>
            </div>
          </BentoTile>
        </BentoGrid>
      </m.div>
    );
  }

  return (
    <m.div
      className="flex flex-col gap-6 p-4"
      data-testid="home-page"
      variants={staggerContainer}
      initial="hidden"
      animate="visible"
    >
      {/* Bento Grid */}
      <BentoGrid columns={3}>
        {/* Hero: the launcher's rule, heroFor */}
        <BentoTile colSpan={2} className={hero.kind === 'forge' ? 'border-forge/30' : undefined}>
          {hero.kind === 'none' && (
            <div data-testid="home-hero-loading">
              <Skeleton variant="rect" height="140px" />
            </div>
          )}
          {hero.kind === 'afterRefresh' && (
            <AfterRefreshHero
              hero={hero}
              next={recovery.nextStepOf(hero.orgId)}
              onOpen={() => openRecoveryOn(hero.orgId)}
            />
          )}
          {hero.kind === 'reconnect' && (
            <div className="flex flex-col h-full" data-testid="home-reconnect-hero">
              <div className="flex items-center gap-2 mb-3">
                <Plug className="w-6 h-6 shrink-0 text-status-warning" aria-hidden="true" />
                <h1 tabIndex={-1} className={HERO_HEADING}>
                  {t('sidePanel.reconnect.title', { alias: hero.alias })}
                </h1>
              </div>
              <p className="text-sm text-text-secondary mb-6">{t('sidePanel.reconnect.desc')}</p>
              <div className="mt-auto">
                <Button
                  variant="primary"
                  onClick={() => navigate('orgs', { reconnectOrgId: hero.orgId })}
                  data-testid="home-reconnect-btn"
                >
                  {t('sidePanel.reconnect.title', { alias: hero.alias })}
                </Button>
              </div>
            </div>
          )}
          {hero.kind === 'seed' && fill.target && (
            <div className="flex flex-col h-full" data-testid="fill-hero-card">
              <div className="flex items-center gap-2 mb-3">
                <Sprout className="w-6 h-6 shrink-0 text-hue-green" aria-hidden="true" />
                <h1 tabIndex={-1} className={HERO_HEADING}>
                  {t('home.fillOrg', { alias: orgDisplayName(fill.target) })}
                </h1>
              </div>
              <p className="text-sm text-text-secondary mb-4">{t('home.fillOrgDesc')}</p>
              {why && <SmartActionWhy recommendation={why} />}
              <FillOrgChoice choice={fill} />
              <div className="mt-auto pt-4">
                <Button
                  variant="primary"
                  onClick={() => fillOrgId && openOn(fillOrgId, 'seed', fillIntentOf(fillOrgId))}
                  data-testid="fill-hero-btn"
                >
                  {t('home.fillOrgAction')}
                </Button>
              </div>
            </div>
          )}
          {/* The org filled, no checkpoint of it since: one before testing,
              which a rewind then brings it back to. The fill was offered
              again, to an org SandForge had just filled. */}
          {hero.kind === 'takeCheckpoint' && (
            <div className="flex flex-col h-full" data-testid="home-take-checkpoint-hero">
              <div className="flex items-center gap-2 mb-3">
                <History className="w-6 h-6 shrink-0 text-hue-indigo" aria-hidden="true" />
                <h1 tabIndex={-1} className={HERO_HEADING}>
                  {t('home.hero.takeCheckpoint', { alias: hero.alias })}
                </h1>
              </div>
              <p className="text-sm text-text-secondary mb-6">
                {t('home.hero.takeCheckpointDesc')}
              </p>
              <div className="mt-auto">
                <Button
                  variant="primary"
                  onClick={() => openOn(hero.orgId, 'checkpoint', { takeCheckpoint: true })}
                  data-testid="home-take-checkpoint-btn"
                >
                  {t('home.checkpoint.take')}
                </Button>
              </div>
            </div>
          )}
          {hero.kind === 'rewind' && (
            <RewindHero
              hero={hero}
              onRewind={() =>
                openOn(hero.orgId, 'checkpoint', { previewCheckpointId: hero.checkpointId })
              }
              onFillAgain={() => openOn(hero.orgId, 'seed', fillIntentOf(hero.orgId, true))}
            />
          )}
          {hero.kind === 'forge' && (
            <div className="flex flex-col h-full" data-testid="forge-hero-card">
              <div className="flex items-center gap-2 mb-3">
                <Flame className="w-6 h-6 text-hue-forge" />
                <h1 tabIndex={-1} className="text-lg font-semibold text-text-primary">
                  {t('home.forgeASandbox')}
                </h1>
              </div>
              {/* The one sentence every surface says Forge in: the side panel,
                  Home, its empty state and Help. */}
              <p className="text-sm text-text-secondary mb-4">{t('moduleSummary.forge')}</p>
              {why && <SmartActionWhy recommendation={why} />}
              <div className="mt-auto pt-2">
                <div className="flex items-center gap-2">
                  <input
                    ref={heroInputRef}
                    type="text"
                    value={heroRecordId}
                    onChange={(e) => {
                      setHeroRecordId(e.target.value);
                      setHeroIdInvalid(false);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleStartForge();
                    }}
                    placeholder={t('home.recordIdPlaceholder')}
                    aria-label={t('home.recordIdPlaceholder')}
                    aria-invalid={heroIdInvalid}
                    aria-describedby={heroIdInvalid ? 'forge-record-error' : undefined}
                    className={cn(
                      'flex-1 rounded-sm border bg-surface-2 px-3 py-1.5 text-sm',
                      'text-text-primary placeholder:text-text-secondary',
                      'focus:outline-hidden focus:ring-1 focus:ring-(--sf-accent)',
                      heroIdInvalid ? 'border-(--sf-error)' : 'border-subtle',
                    )}
                    data-testid="forge-record-input"
                  />
                  <Button
                    variant="primary"
                    onClick={handleStartForge}
                    data-testid="start-forge-btn"
                  >
                    {t('home.startForge')}
                  </Button>
                </div>
                {heroIdInvalid && (
                  <p
                    id="forge-record-error"
                    className="mt-1.5 text-xs text-status-error"
                    data-testid="forge-record-error"
                  >
                    {t('home.invalidRecordId')}
                  </p>
                )}
              </div>
            </div>
          )}
          {/* Production orgs alone: Forge copies from them, into a sandbox
              still to add. Forge was offered, and could only refuse. */}
          {hero.kind === 'addSandbox' && (
            <div className="flex flex-col h-full" data-testid="home-add-sandbox-hero">
              <div className="flex items-center gap-2 mb-3">
                <Plus className="w-6 h-6 shrink-0 text-hue-orange" aria-hidden="true" />
                <h1 tabIndex={-1} className={HERO_HEADING}>
                  {t('sidePanel.addSandbox.title')}
                </h1>
              </div>
              <p className="text-sm text-text-secondary">
                {t('sidePanel.addSandbox.desc', { alias: hero.alias })}
              </p>
              {connectButtons('home-add-sandbox-import-btn', 'home-add-sandbox-login-btn')}
            </div>
          )}
          {/* A copy of production connected alone: Back into service, which
              masks it. It was offered demo data, as an empty org is. */}
          {hero.kind === 'copy' && (
            <div className="flex flex-col h-full" data-testid="home-copy-hero">
              <div className="flex items-center gap-2 mb-3">
                <ListChecks className="w-6 h-6 shrink-0 text-hue-teal" aria-hidden="true" />
                <h1 tabIndex={-1} className={HERO_HEADING}>
                  {t('sidePanel.copy.title', { alias: hero.alias })}
                </h1>
              </div>
              <p className="text-sm text-text-secondary mb-6">{t('sidePanel.copy.desc')}</p>
              <div className="mt-auto">
                <Button
                  variant="primary"
                  onClick={() => openRecoveryOn(hero.orgId)}
                  data-testid="home-copy-btn"
                >
                  {t('home.openOpModule', { module: t('nav.recovery') })}
                </Button>
              </div>
            </div>
          )}
        </BentoTile>

        {/* Connected orgs: a list, not the health measure its title promised */}
        <BentoTile colSpan={1} rowSpan={1}>
          <div data-testid="health-tile">
            <h3 className="text-sm font-semibold text-text-primary mb-3">
              {t('home.connectedOrgs')}
            </h3>
            {hasOrgs ? (
              <div className="flex flex-col gap-2" data-testid="connected-orgs-card">
                {connectedOrgs.slice(0, 4).map((org) => (
                  <OrgBadge key={org.id} org={org} />
                ))}
                {connectedOrgs.length > 4 && (
                  <Button variant="ghost" size="sm" onClick={() => navigate('orgs')}>
                    {t('home.viewAll')}
                  </Button>
                )}
              </div>
            ) : registered === undefined ? (
              <Skeleton variant="rect" height="56px" />
            ) : (
              // Orgs are registered, and none is connected: "yet" was wrong
              // beside the card that reconnects one.
              <EmptyState
                icon={<Icon name="plug" />}
                title={t('sidePanel.noOrg')}
                actionLabel={t('home.connectOrg')}
                onAction={() => navigate('orgs')}
              />
            )}
          </div>
        </BentoTile>

        {/* Recent Operations Tile */}
        <BentoTile colSpan={1} rowSpan={1}>
          <div data-testid="recent-ops-tile">
            <h3 className="text-sm font-semibold text-text-primary mb-1">
              {t('home.recentOperations')}
            </h3>
            <div data-testid="recent-ops-card">
              {inFlight.length > 0 && (
                <div className="mb-2" data-testid="recent-ops-running">
                  <p className="mb-1 text-xs text-text-secondary">
                    {t('home.runningInThisWindow')}
                  </p>
                  <RunRows rows={inFlight} orgs={registered ?? NO_ORGS} />
                </div>
              )}
              <div data-testid="recent-ops-recorded">
                <p className="mb-2 text-xs text-text-secondary" data-testid="recent-ops-scope">
                  {runsHint}
                </p>
                {runs.recent === undefined ? (
                  <Skeleton variant="rect" height="56px" />
                ) : runs.recent === null || recordedRows.length === 0 ? (
                  <EmptyState
                    icon={<Icon name="history" />}
                    title={t(runs.recent === null ? 'home.runsNotRead' : 'home.noRecentOps')}
                  />
                ) : (
                  <RunRows rows={recordedRows} orgs={registered ?? NO_ORGS} />
                )}
              </div>
            </div>
          </div>
        </BentoTile>

        {/* The maskings that stopped before their end, on any org registered. */}
        <PartBoundary>
          <PartSuspense fallback={null}>
            <MaskingsWaitingTile
              orgs={registered ?? NO_ORGS}
              onOpen={(orgId) => openOn(orgId, 'dataops')}
            />
          </PartSuspense>
        </PartBoundary>

        {/* Checkpoints of the selected org: none on a production org. */}
        <CheckpointTile
          org={connectedOrgs.find((org) => org.id === selectedOrgId)}
          heroSays={heroSays}
        />

        {/* The workspace's sandforge.yaml, planned on the selected org. */}
        <EnvFileTile org={connectedOrgs.find((org) => org.id === selectedOrgId)} />

        {/* How an AI agent the user already has reaches SandForge. */}
        <AgentTile />
      </BentoGrid>

      {/* KPI row, under the hero and its tiles: the runs of the week, once a
          run of the org is on record, and the selected org's health. It led
          the page and counted nothing for someone who had run nothing. The
          orgs connected are listed beside the hero, and the active jobs
          counted only the runs this panel had seen. */}
      <AnimatePresence mode="wait">
        {orgsLoading ? (
          <m.div
            key="kpi-skeleton"
            className="flex flex-wrap gap-4"
            data-testid="home-loading"
            variants={fadeIn}
            initial="hidden"
            animate="visible"
            exit="hidden"
          >
            <div className="flex-1 min-w-[140px]">
              <Skeleton variant="rect" height="88px" />
            </div>
            <div className="flex-[2] min-w-[280px]">
              <Skeleton variant="rect" height="88px" />
            </div>
          </m.div>
        ) : (
          (runRecorded || hasOrgs) && (
            <m.div
              key="kpi-content"
              className="flex flex-wrap gap-4"
              data-testid="home-kpi-row"
              variants={fadeIn}
              initial="hidden"
              animate="visible"
              exit="hidden"
            >
              {/* The cards are not slid in one by one: the org health comes
                with the orgs, and slid up beside a card already in place, one
                sat lower than the other for a moment. The KPI card slides
                within its place. */}
              {runRecorded && (
                <div className="flex-1 min-w-[140px]">
                  <KPICard
                    icon="history"
                    label={t('home.opsLast7d')}
                    // A dash while the week is read, or when it could not be:
                    // never a zero that measured nothing.
                    value={typeof runs.lastWeek === 'number' ? runs.lastWeek : '—'}
                    hint={runsHint}
                    accentClassName="text-hue-forge"
                  />
                </div>
              )}
              {hasOrgs && (
                <div className="flex-[2] min-w-[280px]">
                  <OrgHealthCard health={health} />
                </div>
              )}
            </m.div>
          )
        )}
      </AnimatePresence>

      <AllModulesTile
        sandboxRegistered={(registered ?? []).some((org) => org.orgType === 'Sandbox')}
      />
    </m.div>
  );
};

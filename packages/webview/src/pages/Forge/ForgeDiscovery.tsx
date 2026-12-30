import React, { useState, useCallback, useMemo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { m } from 'framer-motion';
import {
  ArrowLeft,
  ArrowRight,
  Box,
  Database,
  HardDrive,
  Clock,
  Loader2,
  RotateCcw,
  CheckSquare,
  XSquare,
  Search,
  AlertTriangle,
} from 'lucide-react';
import { SplitView } from '../../components/ui/SplitView';
import { LiveGraph } from '../../components/graph/lazyGraph';
import { ForgeNodeDetail } from './ForgeNodeDetail';
import { ForgeTableView } from './ForgeTableView';
import { ForgeViewToggle } from './ForgeViewToggle';
import { sendDiscovery } from './directRun';
import { clonesFromRecords, clonesWholeOrg } from './forgeRunConfig';
import { leftOutByReason, leftOutReasonLabel } from './forgeLeftOut';

import { Button } from '../../components/ui/Button';
import { ProgressAnnouncer } from '../../components/ui/ProgressBar';
import { useForgeStore } from '../../stores/useForgeStore';
import { forgeGraphIsLarge, useForgeObjectsView } from '../../stores/useForgeViewStore';
import type { ForgeGraphNode } from '../../stores/useForgeStore';
import type { BaseMessage } from '@sandforge/shared';
import { useMessageListener, useSendMessage } from '../../hooks/useMessageBus';
import { keyboardGoesOn, useOutcomeFocus } from '../../hooks/useOutcomeFocus';
import { buildMessage } from '../../bridge/messageHelpers';
import { slideUp, staggerContainer } from '../../motion/presets';
import { formatSizeMB, formatDurationSec, uiLocale, formatNumber } from '../../utils/formatters';
import { cn } from '../../theme';
import { useRefusalText } from '../../hooks/useRefusalText';
import { withColon } from '../../i18n/typography';

/**
 * Where a discovery stands, as its progress events say it: a walk from a
 * root counts the objects it reached and those queued; a clone of the whole
 * org lists the objects of both orgs, counts the records of each it may
 * take, then describes those holding any, and says of the last two how many
 * objects each goes through (`total`), of which `discoveredCount` are done.
 */
interface DiscoveryProgress {
  phase?: string;
  discoveredCount: number;
  queueRemaining: number;
  total?: number;
}

/** The sentence a progress event is said in. */
function progressLine(t: ReturnType<typeof useTranslation>['t'], p: DiscoveryProgress): string {
  if (p.phase === 'listing') return t('forgeRun.discoveryPhase.listing');
  if ((p.phase === 'counting' || p.phase === 'describing') && p.total !== undefined) {
    return t(`forgeRun.discoveryPhase.${p.phase}`, {
      done: p.discoveredCount.toLocaleString(uiLocale()),
      total: p.total.toLocaleString(uiLocale()),
    });
  }
  return t('forgeRun.discoveryProgress', {
    discovered: p.discoveredCount,
    queued: p.queueRemaining,
  });
}

/**
 * Main discovery phase component for the Forge wizard.
 *
 * Displays the dependency graph in a SplitView with node details,
 * metadata diff banner (placeholder), stats bar, and navigation buttons.
 */
export const ForgeDiscovery: React.FC = () => {
  const { t } = useTranslation();
  const graph = useForgeStore((s) => s.graph);
  const phase = useForgeStore((s) => s.phase);
  const setPhase = useForgeStore((s) => s.setPhase);
  const toggleNodeIncluded = useForgeStore((s) => s.toggleNodeIncluded);
  const toggleAnonymizeField = useForgeStore((s) => s.toggleAnonymizeField);

  const config = useForgeStore((s) => s.config);
  /** The counts are the source tables', the clone reading only what its record reaches. */
  const oneRecord = clonesFromRecords(config);
  const setNodesIncluded = useForgeStore((s) => s.setNodesIncluded);
  /**
   * Whether the discovery the flow waits on, the screen's or a Clone
   * directly's, has yet to answer. Its answer and its error are taken by
   * `directRun.ts`, which outlives this screen, and kept in the store: the
   * screen shows where the discovery stands however long the page was away,
   * and whichever came first, the answer or the screen. The graph an earlier
   * discovery left is not drawn meanwhile: it is not the answer, and Review
   * would have sent it.
   */
  const discovering = useForgeStore(
    (s) => typeof s.discoveryId === 'string' || typeof s.directDiscoveryId === 'string',
  );
  /**
   * Whether a Clone directly waits on this discovery to start its run. Its
   * graph is never drawn here: the run starts on it, sent as Review's Execute
   * sends it, and a graph of hundreds of objects would be drawn only to be
   * left.
   */
  const directRunPending = useForgeStore((s) => typeof s.directDiscoveryId === 'string');
  /** Its discovery has answered: it waits on how the source org classifies the fields. */
  const directClassification = directRunPending && graph !== null;
  const discoveryError = useForgeStore((s) => s.discoveryError ?? null);
  const directDiscoveryError = useForgeStore((s) => s.directDiscoveryError ?? null);
  const settleDiscovery = useForgeStore((s) => s.settleDiscovery);
  const settleDirectRun = useForgeStore((s) => s.settleDirectRun);
  const sendMessage = useSendMessage();

  /**
   * What the screen shows: the discovery under way, nothing to draw, or the
   * graph. It follows the store while the flow is on the discovery, and stays
   * as it was once the flow has left, while the screen goes out: the graph a
   * Clone directly's answer starts the run on is not drawn on the way, nor
   * does the way back flash an empty screen. Kept during render, not in an
   * effect, so no frame is painted with what the screen is leaving.
   */
  const view: 'discovering' | 'empty' | 'graph' = discovering
    ? 'discovering'
    : graph
      ? 'graph'
      : 'empty';
  const [keptView, setKeptView] = useState(view);
  const onDiscovery = phase === 'discovery';
  if (onDiscovery && view !== keptView) setKeptView(view);
  const shownView = onDiscovery ? view : keptView;

  const [selectedNodeName, setSelectedNodeName] = useState<string | null>(null);
  /** The error the discovery ended on: the screen's, or a Clone directly's. */
  const shownError = useRefusalText(discoveryError ?? directDiscoveryError);
  /** A Clone directly's discovery that failed is how it ended: its press waits for one of the two. */
  const failure = useOutcomeFocus<HTMLDivElement>(shownError);
  /** A clone of the whole source org: its graph is large however many objects it holds. */
  const wholeOrg = clonesWholeOrg(config);
  /**
   * A graph too large to draw (`forgeGraphIsLarge`): the screen does not
   * draw it at all, whatever the setting or the switch says — laid out and
   * drawn, 1,950 objects held the panel still — but sums it up above its
   * table: its objects, its records and what the org leaves out, by why.
   * Review offers the graph, with a word of how slow it is.
   */
  const largeGraph = forgeGraphIsLarge(graph?.nodes.length ?? 0, wholeOrg);
  const pickedView = useForgeObjectsView(graph?.nodes.length ?? 0, wholeOrg);
  const viewMode = largeGraph ? 'table' : pickedView;
  const [searchQuery, setSearchQuery] = useState('');
  /** Live counters streamed by the extension during graph discovery. */
  const [discoveryProgress, setDiscoveryProgress] = useState<DiscoveryProgress | null>(null);

  /**
   * Listen for throttled discovery progress from the extension
   * (ForgeHandler emits `forge:discover:progress` ~10/s during the BFS).
   * Keeps the wizard visibly alive on large orgs instead of a frozen spinner.
   */
  useMessageListener<
    BaseMessage & {
      payload: {
        phase: 'resolving-root' | 'object' | 'cached' | 'listing' | 'counting' | 'describing';
        /** Set on `object` events, and on a clone of the whole org's counted or described. */
        objectApiName?: string;
        discoveredCount: number;
        queueRemaining: number;
        /** How many objects a clone of the whole org counts, then describes. */
        total?: number;
      };
    }
  >(
    'forge:discover:progress',
    useCallback((msg) => {
      // Only the discovery the flow waits on moves the counters, as only its
      // answer is taken: every panel receives every panel's messages, and a
      // discovery replaced by a newer one — Back, then Discover again — may
      // still be walking, its counters shown over the new one's.
      const { discoveryId, directDiscoveryId } = useForgeStore.getState();
      if (msg.correlationId !== discoveryId && msg.correlationId !== directDiscoveryId) return;
      const { phase: eventPhase, discoveredCount, queueRemaining, total } = msg.payload;
      setDiscoveryProgress({
        phase: eventPhase,
        discoveredCount,
        queueRemaining,
        ...(typeof total === 'number' ? { total } : {}),
      });
    }, []),
  );

  /** Resolve the selected node from the graph. */
  const selectedNode: ForgeGraphNode | undefined = useMemo(
    () => graph?.nodes.find((n) => n.objectApiName === selectedNodeName),
    [graph, selectedNodeName],
  );

  /** Handle node click in the graph. */
  const handleNodeClick = useCallback((objectName: string) => {
    setSelectedNodeName(objectName);
  }, []);

  /**
   * Navigate back to input phase. Leaving while the BFS still runs also
   * stops it: otherwise it kept querying the org behind the input screen, and
   * a second Discover started another one beside it. The answer of a
   * discovery left, should it still come, is not taken, and a Clone directly
   * left with its discovery starts no run.
   */
  const handleBack = useCallback(() => {
    // Named by its request: a stop that named nothing stopped every Forge
    // operation of the window, a run of another panel with it.
    const { discoveryId, directDiscoveryId } = useForgeStore.getState();
    const requestId = discoveryId ?? directDiscoveryId;
    if (requestId !== null) {
      sendMessage(buildMessage<{ requestId: string }>('forge:abort', { requestId }));
    }
    settleDiscovery();
    settleDirectRun();
    setPhase('input');
  }, [sendMessage, setPhase, settleDiscovery, settleDirectRun]);

  /** Advance to review phase. */
  const handleExecute = useCallback(() => {
    setPhase('review');
  }, [setPhase]);

  /**
   * Re-run the same discovery from the stored config, alone: the error a
   * Clone directly's discovery ended on goes with the Clone directly, and the
   * graph waits for Review. Still waiting, the Clone directly would have
   * written to the target on a click labelled "Retry Discovery".
   */
  const handleRetry = useCallback(() => {
    if (!config) return;
    setDiscoveryProgress(null);
    sendDiscovery(sendMessage, config);
  }, [config, sendMessage]);

  /** Handle include toggle for the selected node. */
  const handleToggleIncluded = useCallback(() => {
    if (selectedNodeName) {
      toggleNodeIncluded(selectedNodeName);
    }
  }, [selectedNodeName, toggleNodeIncluded]);

  /** Handle anonymize toggle for the selected node. */
  const handleToggleAnonymize = useCallback(
    (fieldName: string) => {
      if (selectedNodeName) {
        toggleAnonymizeField(selectedNodeName, fieldName);
      }
    },
    [selectedNodeName, toggleAnonymizeField],
  );

  /** Auto-select first matching node when searching in graph view. */
  useEffect(() => {
    if (searchQuery && graph && viewMode === 'graph') {
      const match = graph.nodes.find((n) =>
        n.objectApiName.toLowerCase().includes(searchQuery.toLowerCase()),
      );
      if (match) {
        setSelectedNodeName(match.objectApiName);
      }
    }
  }, [searchQuery, graph, viewMode]);

  /** What a clone of the whole org leaves out, by why, for its summary. */
  const leftOutGroups = useMemo(() => leftOutByReason(graph?.leftOut), [graph]);

  /** Computed stats from the graph. */
  const stats = useMemo(() => {
    if (!graph) {
      return { objectCount: 0, recordCount: 0, estSize: '0 KB', estDuration: '0s' };
    }
    return {
      objectCount: graph.nodes.filter((n) => n.included).length,
      recordCount: graph.totalRecords,
      estSize: formatSizeMB(graph.estimatedSizeMB),
      estDuration: formatDurationSec(graph.estimatedDurationSeconds),
    };
  }, [graph]);

  /**
   * Nodes Select All / Deselect All act on: the rows the table shows. A search
   * filters the table only — the graph view keeps drawing every node — so it
   * narrows the selection in table view and nowhere else. Acting on the whole
   * graph behind a filtered table silently flipped rows the user could not see.
   */
  const listedNodeNames = useMemo(() => {
    if (!graph) return [];
    const query = viewMode === 'table' ? searchQuery.toLowerCase() : '';
    return graph.nodes
      .filter((n) => !query || n.objectApiName.toLowerCase().includes(query))
      .map((n) => n.objectApiName);
  }, [graph, searchQuery, viewMode]);

  // Loading state while waiting for extension response
  if (shownView === 'discovering') {
    return (
      <div
        data-testid="forge-discovery-loading"
        className="flex flex-col items-center justify-center gap-4 py-16 text-text-secondary"
      >
        <Loader2 size={32} className="animate-spin text-hue-forge" aria-hidden="true" />
        <p
          ref={keyboardGoesOn}
          role="status"
          tabIndex={-1}
          className="focus:outline-hidden"
          data-testid="forge-discovery-reading"
        >
          {t('forgeRun.discovery')}
        </p>
        {/* The wait can run for minutes: its counters are said, at most one
            sentence every few seconds, as a run's progress is. */}
        <ProgressAnnouncer
          message={
            directClassification
              ? t('forgeRun.review.classification.reading')
              : discoveryProgress
                ? progressLine(t, discoveryProgress)
                : ''
          }
          testId="forge-discovery-status"
        />
        {directRunPending && (
          <p data-testid="forge-discovery-direct" className="text-xs text-text-secondary">
            {t(
              directClassification
                ? 'forgeRun.review.classification.reading'
                : 'forgeRun.direct.discovering',
            )}
          </p>
        )}
        {discoveryProgress && !directClassification && (
          <p
            data-testid="forge-discovery-progress"
            className="text-xs tabular-nums text-text-secondary"
          >
            {progressLine(t, discoveryProgress)}
          </p>
        )}
        {/* A BFS over a wide org can run for minutes; without this the spinner
            is the whole screen and the only way out is reloading the window. */}
        <Button
          data-testid="forge-discovery-cancel"
          variant="secondary"
          onClick={handleBack}
          icon={<ArrowLeft size={14} />}
        >
          {t('common.back')}
        </Button>
      </div>
    );
  }

  // Error or no graph (retry discovery)
  if (shownView === 'empty' || !graph) {
    return (
      <div
        data-testid="forge-discovery-empty"
        className="flex flex-col items-center justify-center gap-4 py-16 text-text-secondary"
      >
        {/* A discovery that failed with no earlier graph to show: said at once,
            as the failure beside an earlier graph is. */}
        {shownError ? (
          <p
            ref={failure}
            role="alert"
            tabIndex={-1}
            className="focus:outline-hidden"
            data-testid="forge-discovery-empty-error"
          >
            {shownError}
          </p>
        ) : (
          <p>{t('common.noData')}</p>
        )}
        <div className="flex gap-2">
          <Button variant="secondary" onClick={handleBack} icon={<ArrowLeft size={14} />}>
            {t('common.back')}
          </Button>
          {shownError && config && (
            <Button
              variant="primary"
              ref={keyboardGoesOn}
              data-testid="forge-retry-discovery"
              onClick={handleRetry}
              icon={<RotateCcw size={14} />}
            >
              {t('forgeRun.retryDiscovery')}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <m.div
      data-testid="forge-discovery"
      className="flex flex-col gap-4 h-full"
      variants={staggerContainer}
      initial="hidden"
      animate="visible"
    >
      {/* A failed discovery only reached the screen when there was nothing to
          show. Re-discovering from an earlier graph (Back -> Discover, or a
          return from Review) leaves that graph in the store, so `!graph` is
          false and the error had nowhere to render: the user kept reading the
          previous org's graph as if it were the new one, and could execute it.
          Say the run failed, next to the graph it failed to replace. */}
      {shownError && (
        <m.div
          ref={failure}
          variants={slideUp}
          role="alert"
          tabIndex={-1}
          data-testid="forge-discovery-error"
          className="flex items-center gap-2 rounded-md border border-status-error/40 bg-status-error/10 px-3 py-2 text-xs text-text-primary focus:outline-hidden"
        >
          <AlertTriangle size={14} className="shrink-0 text-status-error" />
          <span className="flex-1">{shownError}</span>
          {config && (
            <Button
              variant="secondary"
              size="sm"
              ref={keyboardGoesOn}
              data-testid="forge-discovery-error-retry"
              onClick={handleRetry}
              icon={<RotateCcw size={12} />}
            >
              {t('forgeRun.retryDiscovery')}
            </Button>
          )}
        </m.div>
      )}

      {/* A large graph (a clone of the whole org, or past 150 objects) is
          never drawn here: what it holds is summed up above its table. */}
      {largeGraph && (
        <m.div
          variants={slideUp}
          data-testid="forge-discovery-summary"
          className="flex flex-col gap-2 rounded-lg border border-subtle bg-surface-1 px-4 py-3 text-xs text-text-secondary"
        >
          <p data-testid="forge-discovery-summary-counts" className="text-sm text-text-primary">
            {t('common.objectCountFormatted', {
              count: stats.objectCount,
              formatted: stats.objectCount.toLocaleString(uiLocale()),
            })}
            {' \u00b7 '}
            {t('common.recordCountFormatted', {
              count: stats.recordCount,
              formatted: stats.recordCount.toLocaleString(uiLocale()),
            })}
          </p>
          <p data-testid="forge-discovery-not-drawn">
            {t('forge.allGraphTooLarge', {
              count: graph.nodes.length,
              formatted: graph.nodes.length.toLocaleString(uiLocale()),
            })}
          </p>
          {leftOutGroups.length > 0 && (
            <div data-testid="forge-discovery-left-out">
              <p>
                {t('forgeRun.review.leftOutTitle', {
                  count: graph.leftOut?.length ?? 0,
                  formatted: (graph.leftOut?.length ?? 0).toLocaleString(uiLocale()),
                })}
              </p>
              <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5">
                {leftOutGroups.map((group) => (
                  <li key={group.reason} data-testid={`forge-discovery-left-out-${group.reason}`}>
                    {withColon(leftOutReasonLabel(t, group.reason))}{' '}
                    <span className="tabular-nums text-text-primary">
                      {group.objects.length.toLocaleString(uiLocale())}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </m.div>
      )}

      {/* View mode toggle + search input. The view follows the
          sandforge.forge.graphView setting until the switch picks one; a
          large graph is listed whatever either says, and offers no switch. */}
      <m.div variants={slideUp} className="flex items-center gap-2">
        {!largeGraph && <ForgeViewToggle view={viewMode} />}
        <div className="relative flex-1 max-w-xs">
          <Search
            size={14}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-secondary"
          />
          <input
            type="text"
            data-testid="forge-node-search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('forgeRun.searchNodes')}
            className={cn(
              'w-full pl-8 pr-3 py-1.5 rounded-md text-xs',
              'bg-(--sf-bg-input)',
              'text-(--sf-text-input)',
              'border border-(--sf-border-input)',
              'focus:outline-hidden focus:border-forge/50',
            )}
          />
        </div>
      </m.div>

      {/* Split view: graph/table + detail */}
      {/* A height of its own, not a minimum: under a minimum alone the split
          view's h-full had nothing to be a share of, and the graph took the
          height of the panel beside it, 52px at 1280×720. */}
      <m.div variants={slideUp} className="h-[60vh] min-h-[350px]">
        <SplitView
          ratio="60/40"
          selected={selectedNode?.objectApiName}
          left={
            viewMode === 'graph' ? (
              <LiveGraph graph={graph} onNodeClick={handleNodeClick} className="h-full" />
            ) : (
              <ForgeTableView
                graph={graph}
                selectedNodeName={selectedNodeName}
                onNodeClick={handleNodeClick}
                onToggleIncluded={toggleNodeIncluded}
                searchQuery={searchQuery}
                className="h-full overflow-auto"
              />
            )
          }
          right={
            selectedNode ? (
              <ForgeNodeDetail
                node={selectedNode}
                onToggleIncluded={handleToggleIncluded}
                onToggleAnonymize={handleToggleAnonymize}
                anonymize={config?.anonymizePII ?? false}
                everything={config?.anonymizationMode === 'everything'}
                keepContactPoints={config?.keepContactPoints ?? false}
              />
            ) : (
              <div
                data-testid="forge-select-node-empty"
                className="flex h-full items-center justify-center p-4 text-sm text-text-secondary"
              >
                {t('forgeRun.selectNode')}
              </div>
            )
          }
        />
      </m.div>

      {/* The stats and the actions, kept together at the bottom of the panel
          as the screen scrolls: under the graph's fixed height, Review &
          Execute sat below the fold of a 720-pixel panel, only its top edge
          showing. */}
      <div
        data-testid="forge-discovery-footer"
        className="sticky bottom-0 z-10 flex flex-col gap-4 bg-(--sf-bg-primary) pb-2"
      >
        {/* Stats bar */}
        <m.div
          variants={slideUp}
          data-testid="forge-stats-bar"
          className="flex items-center gap-6 rounded-lg border border-subtle bg-surface-1 px-4 py-3"
        >
          <div className="flex items-center gap-1.5 text-sm">
            <Box size={14} className="text-text-secondary" />
            <span className="text-text-secondary">{withColon(t('forge.objects'))}</span>
            <span className="font-medium text-text-primary" data-testid="stat-objects">
              {formatNumber(stats.objectCount)}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-sm">
            <Database size={14} className="text-text-secondary" />
            <span className="text-text-secondary">
              {withColon(t(oneRecord ? 'forgeRun.recordsInSourceTables' : 'forgeRun.records'))}
            </span>
            <span className="font-medium text-text-primary" data-testid="stat-records">
              {formatNumber(stats.recordCount)}
            </span>
          </div>
          {/* A clone of one record reads only what the record reaches: a size
            and a duration reckoned from whole tables said "~40 min" of a
            clone of one case's graph. */}
          {oneRecord ? (
            <p className="text-xs text-text-secondary" data-testid="stat-source-tables">
              {t(
                config?.inputMode === 'soql'
                  ? 'forgeRun.preview.readsWhatTheRecordsReach'
                  : 'forgeRun.preview.readsWhatTheRecordReaches',
              )}
            </p>
          ) : (
            <>
              <div className="flex items-center gap-1.5 text-sm">
                <HardDrive size={14} className="text-text-secondary" />
                <span className="text-text-secondary">{withColon(t('forge.estSize'))}</span>
                <span className="font-medium text-text-primary" data-testid="stat-size">
                  {stats.estSize}
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-sm">
                <Clock size={14} className="text-text-secondary" />
                <span className="text-text-secondary">{withColon(t('forgeRun.estDuration'))}</span>
                <span className="font-medium text-text-primary" data-testid="stat-duration">
                  {stats.estDuration}
                </span>
              </div>
            </>
          )}
        </m.div>

        {/* Action bar */}
        <m.div
          variants={slideUp}
          data-testid="forge-discovery-actions"
          className="flex items-center justify-between"
        >
          <Button
            data-testid="forge-back-btn"
            variant="ghost"
            onClick={handleBack}
            icon={<ArrowLeft size={14} />}
          >
            {t('common.back')}
          </Button>
          {/* Select All / Deselect All */}
          <div className="flex items-center gap-2">
            <Button
              data-testid="forge-select-all"
              variant="ghost"
              size="sm"
              onClick={() => setNodesIncluded(listedNodeNames, true)}
              icon={<CheckSquare size={14} />}
            >
              {t('forgeRun.selectAll')}
            </Button>
            <Button
              data-testid="forge-deselect-all"
              variant="ghost"
              size="sm"
              onClick={() => setNodesIncluded(listedNodeNames, false)}
              icon={<XSquare size={14} />}
            >
              {t('forgeRun.deselectAll')}
            </Button>
          </div>
          {/* It opens Review, where nothing is written before Execute Forge:
              it read Review & Execute, under a run's Play. */}
          <Button
            data-testid="forge-execute-btn"
            variant="primary"
            onClick={handleExecute}
            icon={<ArrowRight size={14} />}
          >
            {t('forgeRun.reviewAndExecute')}
          </Button>
        </m.div>
      </div>
    </m.div>
  );
};

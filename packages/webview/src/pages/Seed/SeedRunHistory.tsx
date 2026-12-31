import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { withEnglish } from '../../i18n/englishNamespaces';
import type { TFunction } from 'i18next';
import { backAfterRemoval, type SeedRunRemovalInfo, orgDisplayName } from '@sandforge/shared';
import { formatNumber, formatStoredDate } from '../../utils/formatters';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useRewoundMarks } from '../../hooks/useRewoundMarks';
import { ActNotesPart } from '../../components/ui/ActNotesPart';
import { Button } from '../../components/ui/Button';
import { Card, CardBody } from '../../components/ui/Card';
import { PartBoundary } from '../../components/ui/PartBoundary';
import { RewindBeforeRun } from '../../components/ui/RewindBeforeRun';
import { RunReactionPart } from '../../components/ui/RunReactionPart';
import { RewoundMark } from '../../components/ui/RewoundMark';
import { SeedVerifyPart } from './SeedVerifyPart';
import { callHandWorkSaid } from './seedCallHandWork';
import { PartSuspense } from '../../components/ui/PartSuspense';
import { lazyPart } from '../../utils/loadOnce';

/*
 * A seed's removal, loaded when a seed is opened onto it: with Forge's sweep
 * and the confirmation it asks for, it was parsed with the Seed page by every
 * panel that opened Seed, for a list most never open. Its words come with it:
 * a removal's, and what the org runs as it deletes and the mute's box.
 */
const SeedRunRemoval = lazyPart(() =>
  withEnglish(
    () => import('./SeedRunRemoval'),
    [
      'automationMute',
      'common-rowNote',
      'maskingsAhead',
      'orgAutomation',
      'removalReasons',
      'runRemoval',
    ],
  )().then((module) => ({ default: module.SeedRunRemoval })),
);

/*
 * A scenario's test file, written from its run later — once the org has an
 * agent —, loaded when a run is opened onto it.
 */
const ScenarioTestFile = lazyPart(() =>
  import('./Scenario/ScenarioTestFile').then((module) => ({ default: module.ScenarioTestFile })),
);

/** The name of the way a run was written, when not the generator: the Seed page's own cards. */
const ORIGIN_LABELS: Record<NonNullable<SeedRunRemovalInfo['origin']>, string> = {
  csv: 'seed.modeSelect.csv',
  clone: 'seed.modeSelect.clone',
};

/**
 * What a stopped seed's line says besides that its removal's sweep settles
 * its call, of an object people fill by hand: the sweep leaves what nothing
 * ties to the seed, which is to delete in the org. Nothing where the line
 * sends to no sweep.
 */
function handWorkSaid(t: TFunction, run: SeedRunRemovalInfo): string | undefined {
  const call = run.inFlight;
  if (!call || call.broke || call.job || run.refusal?.code === 'GUARD_BLOCKED') return undefined;
  return callHandWorkSaid(t, call, run.startedAt);
}

/** The objects a line names, at most. */
const OBJECTS_NAMED = 3;

/**
 * The objects a run wrote, the first few when there are many: the line said
 * when, where and how many records, and six CSV imports read the same. A run
 * stopped on its first call names the object of that call. Undefined where
 * nothing tells them.
 */
function objectsSaid(t: TFunction, run: SeedRunRemovalInfo): string | undefined {
  const named = run.objects?.length ? run.objects : [run.inFlight?.objectApiName ?? ''];
  const first = named.slice(0, OBJECTS_NAMED).join(', ');
  if (first === '') return undefined;
  return named.length <= OBJECTS_NAMED
    ? first
    : t('seed.removal.historyObjectsMore', {
        objects: first,
        formatted: formatNumber(named.length - OBJECTS_NAMED),
      });
}

/**
 * What a run's line says of its removal: whether it can still be taken back.
 * One that holds a call no answer came for has never "nothing left": its card
 * said thirty accounts might be in the org under a line that said so.
 */
function removalState(t: TFunction, run: SeedRunRemovalInfo): string {
  const removedOn = run.removed
    ? (formatStoredDate(run.removed.removedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'))
    : undefined;
  if (run.left.length === 0) {
    if (run.inFlight) {
      return removedOn !== undefined
        ? t('seed.removal.historyRemovedCallOpen', { date: removedOn })
        : t('seed.removal.historyCallOpen');
    }
    return removedOn !== undefined
      ? t('seed.removal.historyRemoved', { date: removedOn })
      : t('seed.removal.historyNothingLeft');
  }
  if (run.refusal) return t('seed.removal.historyRefused');
  return removedOn !== undefined
    ? t('seed.removal.historyPartlyRemoved', { date: removedOn })
    : t('seed.removal.historyRemovable');
}

/** Props for {@link SeedRunHistory}. */
export interface SeedRunHistoryProps {
  /**
   * Told whether a run is open, on its removal or its test file. The page
   * draws the list on its start: left meanwhile, the confirmation being typed,
   * or the Stop of the removal, goes with it.
   */
  onOpenChange?: (open: boolean) => void;
}

/**
 * The seeds the extension kept, newest first, each saying whether it can still
 * be taken back, and opening onto its removal. What a seed from the panel
 * created was kept for the window's life only: once the window was reloaded,
 * nothing led back to a run, and its records stayed in the org. They are kept
 * on disk now, and listed here.
 */
export const SeedRunHistory: React.FC<SeedRunHistoryProps> = ({ onOpenChange }) => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const navigate = useAppStore((s) => s.navigate);
  const [open, setOpen] = useState<string | null>(null);
  /** The scenario run opened onto its test file. */
  const [tests, setTests] = useState<string | null>(null);
  const held = open !== null || tests !== null;
  useEffect(() => {
    onOpenChange?.(held);
    return () => onOpenChange?.(false);
  }, [held, onOpenChange]);
  const list = useBridgeQuery<{ runs: SeedRunRemovalInfo[] }>(
    'seed:removal:list',
    {},
    { errorType: 'seed:remove:error' },
  );
  const runs = list.data?.runs ?? [];
  const { markOf, notices } = useRewoundMarks(runs.length === 0);
  if (runs.length === 0) return null;

  return (
    <Card className="border border-subtle bg-surface-1">
      <CardBody>
        <section
          className="flex flex-col gap-2"
          data-testid="seed-run-history"
          aria-label={t('seed.removal.historyTitle')}
        >
          <h2 className="text-sm font-semibold text-text-primary">
            {t('seed.removal.historyTitle')}
          </h2>
          <p className="text-[11px] text-text-secondary">{t('seed.removal.historyNote')}</p>
          <ActNotesPart notices={notices} testId="seed-run-history-rewinds" />
          <ul className="flex flex-col gap-2">
            {runs.map((run) => {
              const org = orgDisplayName(
                orgs.find((o) => o.id === run.targetOrgId),
                run.targetOrgId,
              );
              const date =
                formatStoredDate(run.endedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown');
              const shown = open === run.runId;
              const handWork = handWorkSaid(t, run);
              const objects = objectsSaid(t, run);
              // A rewind that deleted what the run created left the line
              // offering a removal that found it all gone, unexplained.
              const mark = markOf({
                orgId: run.targetOrgId,
                startedAt: run.startedAt,
                ...(run.running || run.runningElsewhere ? {} : { endedAt: run.endedAt }),
                ...(run.objects ? { objects: run.objects } : {}),
                // Its own checkpoint, by id: a rewind to it took the run back whole.
                ...(run.checkpoint?.state === 'taken'
                  ? { checkpointId: run.checkpoint.checkpointId }
                  : {}),
              });
              // Its removal found them gone, and the rewind's undo brought them
              // back: the line said nothing was left, and offered nothing.
              const back = backAfterRemoval(mark, run.removed?.removedAt);
              return (
                <li
                  key={run.runId}
                  className="flex flex-col gap-1"
                  data-testid={`seed-run-history-${run.runId}`}
                >
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    {/* A CSV import and a clone are kept and taken back as a
                        seed is, and named by the way that wrote them. */}
                    {run.origin && (
                      <span
                        className="font-semibold text-text-primary"
                        data-testid={`seed-run-history-origin-${run.runId}`}
                      >
                        {t(ORIGIN_LABELS[run.origin])}
                      </span>
                    )}
                    {objects !== undefined && (
                      <span
                        className="text-text-primary"
                        data-testid={`seed-run-history-objects-${run.runId}`}
                      >
                        {objects}
                      </span>
                    )}
                    <span className="text-text-primary">
                      {t('seed.removal.historyRun', {
                        date,
                        org,
                        count: run.created,
                        formatted: formatNumber(run.created),
                      })}
                    </span>
                    {/* A seed is kept as it writes: one whose window closed
                        under it lists what it wrote until then, and no end.
                        One its own file stopped has none either: read as one
                        a closed window left, it said a cause that never was. */}
                    {run.stoppedByFile ? (
                      <span
                        className="text-status-warning"
                        data-testid={`seed-run-history-stopped-by-file-${run.runId}`}
                      >
                        {t('seed.removal.historyStoppedByFile')}
                      </span>
                    ) : (
                      run.unfinished && (
                        <span
                          className="text-status-warning"
                          data-testid={`seed-run-history-unfinished-${run.runId}`}
                        >
                          {t('seed.removal.historyUnfinished')}
                        </span>
                      )
                    )}
                    {run.inFlight && (
                      <span
                        className="text-status-warning"
                        data-testid={`seed-run-history-in-flight-${run.runId}`}
                      >
                        {/* A call that broke once out, the run gone on or ended: no stop.
                            A REST call cut by the stop never answers: its
                            removal's sweep settles it. A Bulk API job is read
                            back by its id. */}
                        {t(
                          run.inFlight.broke
                            ? 'seed.removal.historyBroken'
                            : run.inFlight.job
                              ? 'seed.removal.historyInFlight'
                              : run.refusal?.code === 'GUARD_BLOCKED'
                                ? // No sweep goes there: its card gives what settles the call.
                                  'seed.removal.historyInFlightRefused'
                                : 'seed.removal.historyInFlightCall',
                          {
                            count: run.inFlight.rows,
                            formatted: formatNumber(run.inFlight.rows),
                            object: run.inFlight.objectApiName,
                          },
                        )}
                      </span>
                    )}
                    {handWork !== undefined && (
                      <span
                        className="text-status-warning"
                        data-testid={`seed-run-history-hand-work-${run.runId}`}
                      >
                        {handWork}
                      </span>
                    )}
                    {/* Still writing in this window: it has no end because it
                        has not ended. Read as stopped, it was offered a
                        removal that deleted accounts while contacts were
                        still being inserted under them. */}
                    {/* Written by another window now: its process is alive.
                        Read as one that stopped, it was listed as partial,
                        and listing it aborted its Bulk API job mid-upload. */}
                    {run.runningElsewhere ? (
                      <span
                        className="text-text-secondary"
                        data-testid={`seed-run-history-elsewhere-${run.runId}`}
                      >
                        {t('seed.removal.historyRunningElsewhere')}
                      </span>
                    ) : run.running ? (
                      <>
                        <span
                          className="text-text-secondary"
                          data-testid={`seed-run-history-running-${run.runId}`}
                        >
                          {t('seed.removal.historyRunning')}
                        </span>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => navigate('monitor')}
                          data-testid={`seed-run-history-live-${run.runId}`}
                          className="text-[11px]"
                        >
                          {t('seed.removal.historyOpenLiveOps')}
                        </Button>
                      </>
                    ) : (
                      <>
                        <span
                          className="text-text-secondary"
                          data-testid={`seed-run-history-state-${run.runId}`}
                        >
                          {removalState(t, run)}
                        </span>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-expanded={shown}
                          onClick={() => setOpen(shown ? null : run.runId)}
                          data-testid={`seed-run-history-toggle-${run.runId}`}
                          className="text-[11px]"
                        >
                          {shown ? t('seed.removal.historyHide') : t('seed.removal.historyShow')}
                        </Button>
                      </>
                    )}
                    {/* A scenario's run: its agent's test file is written
                        from here once the org has an agent. */}
                    {run.scenario && !run.running && !run.runningElsewhere && (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-expanded={tests === run.runId}
                        onClick={() => setTests(tests === run.runId ? null : run.runId)}
                        data-testid={`seed-run-history-tests-${run.runId}`}
                        className="text-[11px]"
                      >
                        {t('seed.scenario.tests.title')}
                      </Button>
                    )}
                  </div>
                  {mark && (
                    <RewoundMark
                      mark={mark}
                      undoneAfterRemoval={back}
                      testId={`seed-run-history-rewound-${run.runId}`}
                    />
                  )}
                  {shown && !run.running && !run.runningElsewhere && (
                    <PartBoundary data-testid="seed-removal-failed">
                      <PartSuspense fallback={<div aria-busy="true" />}>
                        <SeedRunRemoval
                          runId={run.runId}
                          onAnswered={list.refetch}
                          {...(mark ? { rewound: mark } : {})}
                        />
                      </PartSuspense>
                    </PartBoundary>
                  )}
                  {/* What it wrote, read back: while records of it are left. */}
                  {shown && !run.running && !run.runningElsewhere && run.left.length > 0 && (
                    <SeedVerifyPart
                      runId={run.runId}
                      testId={`seed-run-history-verify-${run.runId}`}
                    />
                  )}
                  {/* What the org's automation did because of it, once asked. */}
                  {shown && !run.running && !run.runningElsewhere && run.left.length > 0 && (
                    <RunReactionPart
                      module="seed"
                      runId={run.runId}
                      testId={`seed-run-history-reaction-${run.runId}`}
                    />
                  )}
                  {/* Under the removal: the rewind reaches past what the run wrote. */}
                  {!run.running && !run.runningElsewhere && (
                    <RewindBeforeRun
                      checkpoint={run.checkpoint}
                      orgId={run.targetOrgId}
                      beside="run"
                      compact
                      leftByRemoval={run.removed !== undefined && run.left.length > 0}
                      testId={`seed-run-history-checkpoint-${run.runId}`}
                    />
                  )}
                  {run.scenario && tests === run.runId && (
                    <PartBoundary data-testid="seed-scenario-tests-failed">
                      <PartSuspense fallback={<div aria-busy="true" />}>
                        <ScenarioTestFile
                          runId={run.runId}
                          orgId={run.targetOrgId}
                          packId={run.scenario.packId}
                          stale={run.created > 0 && run.left.length === 0}
                          partlyDeleted={run.removed !== undefined && run.left.length > 0}
                        />
                      </PartSuspense>
                    </PartBoundary>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      </CardBody>
    </Card>
  );
};

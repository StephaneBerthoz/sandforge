import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { History } from 'lucide-react';
import { isDevelopmentOrg, orgDisplayName } from '@sandforge/shared';
import type {
  CheckpointDeleteResponse,
  CheckpointExportResponse,
  CheckpointImportReadResponse,
  CheckpointKeepResponse,
  CheckpointListResponse,
  CheckpointRenameResponse,
  CheckpointRewindResponse,
  CheckpointUndoResponse,
  OrgCheckpoint,
  RewindUndoCannot,
  RewindUndoCannotReason,
  SalesforceOrg,
} from '@sandforge/shared';
import { useOrgStore, selectSelectedOrg } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useLatestRef } from '../../hooks/useLatestRef';
import { keyboardGoesOn, useOutcomeFocus } from '../../hooks/useOutcomeFocus';
import { WRITE_RUN_TIMEOUT_MS } from '../../hooks/writeRunTimeout';
import { sendBridgeMessage } from '../../bridge/sendBridgeMessage';
import { PageHeader } from '../../components/ui/PageHeader';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { OrgDropdown } from '../../components/ui/OrgDropdown';
import { Button } from '../../components/ui/Button';
import { DangerConfirm } from '../../components/ui/DangerConfirm';
import { Skeleton } from '../../components/ui/Skeleton';
import { AutomationMuteBox } from '../../components/ui/AutomationMuteBox';
import { formatNumber } from '../../utils/formatters';
import { orgsToPick } from '../../utils/orgFormatters';
import { CheckpointList } from './CheckpointList';
import {
  ExportCheckpoint,
  ImportCheckpoint,
  ReplayCheckpoint,
  RewindPreview,
  RewindRun,
  StopComparingFields,
  TakeCheckpoint,
} from './checkpointParts';
import { undoCannotReasonOf, usableCheckpoints } from './checkpointFacts';
import { checkpointErrorText } from './checkpointRefusal';
import { NOTHING_ACCEPTED, sinceAccepted, sinceWaits } from './ChangedSinceBoxes';
import type { ChangedSince } from './ChangedSinceBoxes';
import { UndoChangedSince } from './UndoChangedSince';
import type { OnRewind } from './RewindPreview';
import type { RunShown } from './RewindRun';
import { ModuleHowTo } from '../../components/ui/ModuleHowTo';

/**
 * The words of an undo's confirmation, as the rewind's result says them, for records Undo couldn't bring back, by reason: each
 * its own sentence.
 */
const UNDO_CANNOT_RESULT_KEYS: Readonly<Record<RewindUndoCannotReason, string>> = {
  onlyWithParent: 'checkpoint.result.undoCannot',
  deletedBeforeParent: 'checkpoint.result.undoCannotBeforeParent',
};

/**
 * Where the page opens for the org Home named: a take — named and kept as
 * the page that asked for it said, Back into service's "Testers' start" kept
 * until it is deleted —, what a rewind to one checkpoint would do — muted,
 * from the result of a run that muted —, or the replay of one in another org.
 */
type Arrival =
  | { take: true; name?: string; keepDays?: number }
  | { preview: string; muted?: true }
  | { replay: string }
  | null;

/** A rewind or an undo the page started, with the checkpoint it is of and what it was asked with. */
type PageRun = RunShown & { checkpoint: OrgCheckpoint; asked: Record<string, unknown> };

/** An undo being confirmed: of which rewind, to which checkpoint, and what it could not bring back, when known. */
interface UndoAsked {
  checkpoint: OrgCheckpoint;
  rewindId: string;
  cannot: readonly RewindUndoCannot[];
}

/**
 * The Checkpoints page: the checkpoints of an org kept on this machine, read
 * without contacting the org, Take a checkpoint, and what a rewind to one
 * would do.
 *
 * A checkpoint is the state of an org's data at a moment. It is offered for
 * a sandbox, a scratch org or a Developer Edition only: on a production org
 * the page says so and offers nothing — the extension refuses a take of one
 * whatever the registry says, after reading the org itself.
 */
export const CheckpointPage: React.FC = () => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const currentOrg = useOrgStore(selectSelectedOrg);
  const selectOrgLocal = useOrgStore((s) => s.selectOrg);
  const navigate = useAppStore((s) => s.navigate);
  const navigationIntent = useAppStore((s) => s.navigationIntent);
  const clearNavigationIntent = useAppStore((s) => s.clearNavigationIntent);

  // Home's "Take a checkpoint" opens the page on a take of the org it named,
  // and its "Rewind…" on the preview of that org's latest checkpoint, that
  // once: the org picked here afterwards opens on its list. A run's "Take a
  // checkpoint now" selects the org it wrote to and names it: the take is
  // ready for that org alone, and the list of any other opens instead.
  const [arrival, setArrival] = useState<Arrival>(() =>
    navigationIntent?.route !== 'checkpoint' ||
    (navigationIntent.targetOrgId !== undefined && navigationIntent.targetOrgId !== currentOrg?.id)
      ? null
      : navigationIntent.takeCheckpoint === true ||
          navigationIntent.checkpointName !== undefined ||
          navigationIntent.checkpointKeepDays !== undefined
        ? {
            take: true,
            ...(navigationIntent.checkpointName !== undefined
              ? { name: navigationIntent.checkpointName }
              : {}),
            ...(navigationIntent.checkpointKeepDays !== undefined
              ? { keepDays: navigationIntent.checkpointKeepDays }
              : {}),
          }
        : navigationIntent.previewCheckpointId !== undefined
          ? {
              preview: navigationIntent.previewCheckpointId,
              ...(navigationIntent.previewMuted === true ? { muted: true as const } : {}),
            }
          : navigationIntent.replayCheckpointId !== undefined
            ? { replay: navigationIntent.replayCheckpointId }
            : null,
  );
  const [arrivedFor] = useState(currentOrg?.id);
  useEffect(() => {
    if (navigationIntent?.route === 'checkpoint') clearNavigationIntent();
  }, [navigationIntent, clearNavigationIntent]);
  const orgId = currentOrg?.id;
  useEffect(() => {
    if (orgId !== arrivedFor) setArrival(null);
  }, [orgId, arrivedFor]);

  // The org picked here is the org picked everywhere: the status bar, the
  // sidebar and the other panels follow it, as they follow Monitor's.
  const selectOrg = useCallback(
    (id: string) => {
      // The picker's empty line picks no org: the page asks for one, and
      // nothing is sent, which the extension would refuse.
      selectOrgLocal(id || null);
      if (id) sendBridgeMessage('org:select', { orgId: id });
    },
    [selectOrgLocal],
  );

  if (orgs.length === 0) {
    return (
      <div className="p-(--sf-space-4)" data-testid="checkpoint-page">
        <EmptyState
          icon={<History className="h-8 w-8" aria-hidden="true" />}
          title={t('nav.checkpoint')}
          description={t('checkpoint.concept')}
          steps={[t('checkpoint.noOrgs')]}
          actionLabel={t('emptyState.connectOrg')}
          onAction={() => navigate('orgs')}
        />
      </div>
    );
  }

  const pickable = orgsToPick(orgs, currentOrg?.id);
  let body: React.ReactNode;
  if (!currentOrg) {
    body = <p className="text-sm text-text-primary">{t('checkpoint.noOrg')}</p>;
  } else if (!isDevelopmentOrg(currentOrg)) {
    body = (
      <p
        className="rounded-sm border border-subtle bg-surface-1 p-3 text-sm text-text-primary"
        data-testid="checkpoint-production"
      >
        {t('checkpoint.production')}
      </p>
    );
  } else {
    // One org's checkpoints at a time, started over for another org: its
    // list, a take under way and their answers are that org's alone.
    body = (
      <OrgCheckpoints
        key={currentOrg.id}
        org={currentOrg}
        arrival={currentOrg.id === arrivedFor ? arrival : null}
      />
    );
  }

  return (
    <div
      className="flex flex-col gap-(--sf-space-4) p-(--sf-space-4)"
      data-testid="checkpoint-page"
    >
      <PageHeader
        title={t('nav.checkpoint')}
        subtitle={t('moduleSummary.checkpoint')}
        icon="history"
        actions={
          pickable.length > 0 ? (
            <OrgDropdown
              value={currentOrg?.id ?? ''}
              onChange={selectOrg}
              orgs={pickable}
              ariaLabel={t('checkpoint.orgPicker')}
              testId="checkpoint-org"
            />
          ) : undefined
        }
      />
      <ModuleHowTo module="checkpoint" />
      {body}
    </div>
  );
};

/** Props for {@link OrgCheckpoints}. */
interface OrgCheckpointsProps {
  /** A sandbox, a scratch org or a Developer Edition. */
  org: SalesforceOrg;
  /** Open on a take, or on the preview of a checkpoint, rather than on the list. */
  arrival: Arrival;
}

/**
 * The checkpoints of one org: its list, read from this machine, what can be
 * done to each — rewound to, kept, renamed, its fields compared or not,
 * exported for a teammate, deleted — a take, a checkpoint another machine
 * exported imported, and a rewind with what it did, which its Undo takes
 * back.
 *
 * A rewind and an undo are asked here, under the org's name typed to confirm
 * them, and run in the extension under the id of their request: the run
 * shows what it does and how far it is, with Stop, and what it did once
 * through. Either goes on in the extension if the page is left, as Live
 * Operations shows; the list read again says what it did to the checkpoint.
 */
const OrgCheckpoints: React.FC<OrgCheckpointsProps> = ({ org, arrival }) => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const orgName = orgDisplayName(org);
  const listHeadingRef = useRef<HTMLHeadingElement>(null);
  const [taking, setTaking] = useState(arrival !== null && 'take' in arrival);
  // The name and the days the take was asked for, that once: a take opened
  // from the list afterwards starts from the date and the store's days.
  const [askedTake, setAskedTake] = useState(
    arrival !== null && 'take' in arrival
      ? {
          ...(arrival.name !== undefined ? { name: arrival.name } : {}),
          ...(arrival.keepDays !== undefined ? { keepDays: arrival.keepDays } : {}),
        }
      : {},
  );
  // The checkpoint whose preview is open, and the one whose Rewind… takes
  // the keyboard back once it is left.
  const [previewing, setPreviewing] = useState<string | null>(
    arrival !== null && 'preview' in arrival ? arrival.preview : null,
  );
  const [leftPreview, setLeftPreview] = useState<string | undefined>(undefined);
  // The checkpoint whose preview opens with its mute ticked: the one a run
  // that muted opened the page on, that once. Left, the preview opens
  // unticked again, as from the list.
  const [mutedArrival, setMutedArrival] = useState<string | null>(
    arrival !== null && 'preview' in arrival && arrival.muted === true ? arrival.preview : null,
  );
  const [run, setRun] = useState<PageRun | null>(null);
  const [undoAsked, setUndoAsked] = useState<UndoAsked | null>(null);
  const [undoAcceptsAutomation, setUndoAcceptsAutomation] = useState(false);
  const [undoAcceptsEmails, setUndoAcceptsEmails] = useState(false);
  const [undoMutesAutomation, setUndoMutesAutomation] = useState(false);
  const [undoAcceptsSince, setUndoAcceptsSince] = useState(NOTHING_ACCEPTED);
  const [stopComparing, setStopComparing] = useState<OrgCheckpoint | null>(null);
  // The checkpoint whose replay in another org is open, and the one whose
  // row takes the keyboard back once it is left.
  const [replaying, setReplaying] = useState<string | null>(
    arrival !== null && 'replay' in arrival ? arrival.replay : null,
  );

  const listQuery = useBridgeQuery<CheckpointListResponse['payload']>('checkpoint:list', {
    orgId: org.id,
  });
  const deletion = useBridgeMutation<CheckpointDeleteResponse['payload']>('checkpoint:delete');
  const keeping = useBridgeMutation<CheckpointKeepResponse['payload']>('checkpoint:keep');
  const renaming = useBridgeMutation<CheckpointRenameResponse['payload']>('checkpoint:rename');
  // A rewind and an undo go on in the extension until they end, and answer
  // then, a stopped one too: their progress events never reset the wait.
  const rewinding = useBridgeMutation<CheckpointRewindResponse['payload']>('checkpoint:rewind', {
    timeoutMs: WRITE_RUN_TIMEOUT_MS,
    runOutlivesWait: true,
  });
  const undoing = useBridgeMutation<CheckpointUndoResponse['payload']>('checkpoint:undo', {
    timeoutMs: WRITE_RUN_TIMEOUT_MS,
    runOutlivesWait: true,
  });
  // Export… and Import… wait on the window's save and open dialogs, for as
  // long as the person takes, then on the file written or read: no
  // request's thirty seconds. The page names no path; the extension asks
  // where, and answers a file's name alone.
  const exporting = useBridgeMutation<CheckpointExportResponse['payload']>('checkpoint:export', {
    timeoutMs: WRITE_RUN_TIMEOUT_MS,
  });
  const importReading = useBridgeMutation<CheckpointImportReadResponse['payload']>(
    'checkpoint:import-read',
    { timeoutMs: WRITE_RUN_TIMEOUT_MS },
  );
  const [exportingId, setExportingId] = useState<string | null>(null);

  // Each change is read back from the store, which is what lists it: a
  // checkpoint deleted, kept or renamed elsewhere meanwhile shows too. A
  // rewind or an undo that ended, or was refused, is read back the same
  // way: it changed the checkpoint's last rewind and what Undo can reach.
  const refetchList = useLatestRef(() => listQuery.refetch());
  useEffect(() => {
    if (deletion.data || keeping.data || renaming.data) refetchList.current();
  }, [deletion.data, keeping.data, renaming.data, refetchList]);
  const rewound = rewinding.data ?? rewinding.error;
  useEffect(() => {
    if (rewound !== null) refetchList.current();
  }, [rewound, refetchList]);
  const undone = undoing.data ?? undoing.error;
  useEffect(() => {
    if (undone !== null) refetchList.current();
  }, [undone, refetchList]);
  // A deleted row takes the focus its Delete held with it: the list's heading
  // takes it, so the keyboard stays in the list.
  useOutcomeFocus(deletion.data, listHeadingRef);

  // A save dialog closed exports nothing, and says nothing.
  const exportClosed = exporting.data?.status === 'cancelled';
  const resetExport = exporting.reset;
  useEffect(() => {
    if (exportClosed) resetExport();
  }, [exportClosed, resetExport]);
  const exported = exporting.data?.status === 'saved' ? exporting.data : null;
  const fileRead = importReading.data?.status === 'read' ? importReading.data : null;

  const failed = [deletion, keeping, renaming, exporting, importReading].find(
    (mutation) => mutation.error !== null,
  );
  const changeError = failed ? (
    <ErrorBanner
      message={checkpointErrorText(t, failed.error ?? '', failed.errorCode, { orgName })}
      code={failed.errorCode}
      onDismiss={failed.reset}
      data-testid="checkpoint-change-error"
    />
  ) : null;

  // Undo is asked for from a rewind's result, or from the list's line of the
  // org's last rewind; it starts unticked every time. The list is read again
  // for it: DataOps may have masked or erased since the page read it.
  const askUndo = (asked: UndoAsked): void => {
    setUndoAcceptsAutomation(false);
    setUndoAcceptsEmails(false);
    setUndoMutesAutomation(false);
    setUndoAcceptsSince(NOTHING_ACCEPTED);
    setUndoAsked(asked);
    refetchList.current();
  };
  const undoSince: ChangedSince =
    listQuery.data?.checkpoints.find(
      (entry) => entry.undo !== undefined && entry.undo.rewindId === undoAsked?.rewindId,
    )?.undo ?? {};
  const confirmUndo = (): void => {
    if (!undoAsked) return;
    const asked = {
      checkpointId: undoAsked.checkpoint.checkpointId,
      rewindId: undoAsked.rewindId,
      acceptAutomation: undoAcceptsAutomation,
      ...(undoAcceptsEmails ? { acceptEmails: true } : {}),
      ...sinceAccepted(undoSince, undoAcceptsSince),
      ...(undoMutesAutomation ? { muteAutomation: true } : {}),
      fromPage: true,
    };
    undoing.mutate(asked);
    setRun({ kind: 'undo', rewindId: undoAsked.rewindId, checkpoint: undoAsked.checkpoint, asked });
    setPreviewing(null);
    setUndoAsked(null);
  };
  // Drawn only while it asks, so a Confirm takes it off the page with the
  // result whose Undo opened it, and the heading of the undo it starts takes
  // the keyboard. Kept on the page to fade out, it held the keyboard as that
  // heading was drawn, and left it on <body> once it went.
  const undoConfirm = undoAsked !== null && (
    <DangerConfirm
      open
      onClose={() => setUndoAsked(null)}
      onConfirm={confirmUndo}
      title={t('checkpoint.undo.title', { org: orgName })}
      description={t('checkpoint.undo.lead', { org: orgName })}
      details={[t('checkpoint.undo.description', { org: orgName }), t('checkpoint.undo.margin')]}
      confirmText={orgName}
      {...(sinceWaits(undoSince, undoAcceptsSince) ? { held: t('checkpoint.undo.sinceHeld') } : {})}
    >
      <p className="mb-2" data-testid="checkpoint-undo-stays">
        {t('checkpoint.undo.stays', { org: orgName })}
      </p>
      {undoAsked.cannot.length > 0 && (
        <ul className="mb-2 ml-4 list-disc" data-testid="checkpoint-undo-cannot">
          {undoAsked.cannot.map((item) => {
            const reason = undoCannotReasonOf(item);
            return (
              <li key={`${item.objectApiName}-${reason}`}>
                {t(UNDO_CANNOT_RESULT_KEYS[reason], {
                  count: item.count,
                  formatted: formatNumber(item.count),
                  object: item.objectApiName,
                })}
              </li>
            );
          })}
        </ul>
      )}
      <UndoChangedSince
        since={undoSince}
        accepted={undoAcceptsSince}
        onAccepted={setUndoAcceptsSince}
      />
      {/* Never ticked unasked: without it, an org that runs automation as
          the undo writes refuses it before it writes, and says what runs. */}
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={undoAcceptsAutomation}
          onChange={(event) => setUndoAcceptsAutomation(event.target.checked)}
          data-testid="checkpoint-undo-accept-automation"
        />
        <span>{t('checkpoint.undo.acceptAutomation', { org: orgName })}</span>
      </label>
      {/* Its own box: an org on All email, or one that would not say, sends
          what fires as the undo writes to the addresses the records hold,
          and the box above never lets it. Unticked, the undo reads the org
          as it starts and is refused where it would, nothing written. */}
      <label className="mt-2 flex items-start gap-2">
        <input
          type="checkbox"
          checked={undoAcceptsEmails}
          onChange={(event) => setUndoAcceptsEmails(event.target.checked)}
          data-testid="checkpoint-undo-accept-emails"
        />
        <span>{t('checkpoint.undo.acceptEmails', { org: orgName })}</span>
      </label>
      {/* The undo's confirmation reads nothing of the org: what a mute
          silences is read as the undo starts, and its result says it. */}
      <AutomationMuteBox
        offer="atStart"
        orgId={org.id}
        checked={undoMutesAutomation}
        onChange={setUndoMutesAutomation}
        org={orgName}
        testId="checkpoint-undo-mute"
        className="mt-2"
      />
    </DangerConfirm>
  );

  if (taking) {
    return (
      <TakeCheckpoint
        org={org}
        onClose={() => {
          setTaking(false);
          setAskedTake({});
        }}
        onTaken={() => refetchList.current()}
        {...askedTake}
      />
    );
  }
  if (run) {
    const mutation = run.kind === 'rewind' ? rewinding : undoing;
    const leave = (): void => {
      setRun(null);
      rewinding.reset();
      undoing.reset();
    };
    return (
      <>
        <RewindRun
          orgName={orgName}
          checkpoint={run.checkpoint}
          run={run}
          state={{
            loading: mutation.loading,
            requestId: mutation.requestId,
            result: mutation.data?.result ?? null,
            error: mutation.error,
            errorCode: mutation.errorCode,
            errorPayload: mutation.errorPayload ?? null,
          }}
          onUndo={(rewindId, cannot) => askUndo({ checkpoint: run.checkpoint, rewindId, cannot })}
          onRewindAgain={() => {
            leave();
            setLeftPreview(undefined);
            setPreviewing(run.checkpoint.checkpointId);
          }}
          onJobsEnded={(jobs) => mutation.mutate({ ...run.asked, acceptUnreadJobs: jobs })}
          onIgnored={() => refetchList.current()}
          onDone={() => {
            leave();
            setLeftPreview(run.checkpoint.checkpointId);
          }}
        />
        {undoConfirm}
      </>
    );
  }
  // A preview opens once the list has said the checkpoint is there and can
  // be rewound to: one Home named that was deleted since leaves the list.
  const previewed =
    previewing !== null && listQuery.data
      ? usableCheckpoints(listQuery.data.checkpoints).find(
          (entry) => entry.checkpointId === previewing,
        )
      : undefined;
  if (previewed) {
    const rewind: OnRewind = (acceptances, diff, estimatedRequests) => {
      const asked = { checkpointId: previewed.checkpointId, ...acceptances, fromPage: true };
      rewinding.mutate(asked);
      const { checkpoint } = previewed;
      setRun({ kind: 'rewind', diff, estimatedRequests, checkpoint, asked });
      setPreviewing(null);
      setMutedArrival(null);
    };
    return (
      <RewindPreview
        org={org}
        checkpoint={previewed.checkpoint}
        onClose={() => {
          setLeftPreview(previewed.checkpointId);
          setPreviewing(null);
          setMutedArrival(null);
        }}
        onRewind={rewind}
        backLink
        startMuted={mutedArrival === previewed.checkpointId}
        muteBox={(offer, checked, onChange) => (
          <AutomationMuteBox
            offer={offer}
            checked={checked}
            onChange={onChange}
            org={orgName}
            testId="checkpoint-preview-automation-mute"
          />
        )}
      />
    );
  }
  // A replay opens once the list has said the checkpoint is there and
  // replays: one deleted since leaves the list.
  const replayed =
    replaying !== null && listQuery.data
      ? listQuery.data.checkpoints.find(
          (entry): entry is typeof entry & { checkpoint: OrgCheckpoint } =>
            entry.checkpointId === replaying &&
            entry.checkpoint !== undefined &&
            (entry.valid || entry.why === 'refreshed' || entry.why === 'scratchExpired'),
        )
      : undefined;
  if (replayed) {
    return (
      <ReplayCheckpoint
        org={org}
        entry={replayed}
        onClose={() => {
          setReplaying(null);
          refetchList.current();
        }}
        onChanged={() => refetchList.current()}
        {...(replayed.valid
          ? {
              onRewind: () => {
                setReplaying(null);
                setLeftPreview(undefined);
                setPreviewing(replayed.checkpointId);
              },
            }
          : {})}
      />
    );
  }
  if (listQuery.data === null && listQuery.error) {
    return (
      <div className="flex flex-col items-start gap-2">
        <ErrorBanner
          message={checkpointErrorText(t, listQuery.error, listQuery.errorCode, { orgName })}
          code={listQuery.errorCode}
          data-testid="checkpoint-list-error"
        />
        <Button
          ref={keyboardGoesOn}
          variant="secondary"
          size="sm"
          onClick={listQuery.refetch}
          data-testid="checkpoint-list-retry"
        >
          {t('common.retry')}
        </Button>
      </div>
    );
  }
  if (listQuery.data === null) {
    return (
      <div
        ref={keyboardGoesOn}
        role="status"
        aria-label={t('common.loading')}
        aria-busy="true"
        tabIndex={-1}
        className="flex flex-col gap-2 focus:outline-hidden"
        data-testid="checkpoint-list-loading"
      >
        <Skeleton variant="rect" height="64px" />
        <Skeleton variant="rect" height="64px" />
      </div>
    );
  }

  const entries = listQuery.data.checkpoints;
  // Import… asks the window's open dialog for a file another machine
  // exported: offered with or without checkpoints, a teammate's machine
  // having none of the org yet.
  const importButton = (
    <Button
      variant="secondary"
      onClick={() => importReading.mutate()}
      loading={importReading.loading}
      focusableWhenDisabled
      data-testid="checkpoint-import-open"
    >
      {t('checkpoint.transfer.import')}
    </Button>
  );
  // Drawn after the list or the empty state, in one place either way: a
  // first checkpoint imported turns the empty state into the list, and the
  // dialog that says it was imported stays.
  const transferDialogs = (
    <>
      {exported && (
        <ExportCheckpoint
          exported={exported}
          name={
            entries.find((entry) => entry.checkpointId === exported.checkpointId)?.checkpoint
              ?.name ?? exported.checkpointId
          }
          orgName={orgName}
          onClose={() => {
            // The key goes with the answer that carried it.
            exporting.reset();
            setExportingId(null);
          }}
        />
      )}
      {fileRead && (
        <ImportCheckpoint
          read={fileRead}
          orgs={orgs}
          currentOrgId={org.id}
          onImported={() => refetchList.current()}
          onClose={() => importReading.reset()}
        />
      )}
    </>
  );
  if (entries.length === 0) {
    return (
      <>
        <>
          {changeError}
          <EmptyState
            icon={<History className="h-8 w-8" aria-hidden="true" />}
            title={t('checkpoint.empty.title', { org: orgName })}
            description={t('checkpoint.empty.description', { org: orgName })}
            actionLabel={t('checkpoint.take.open')}
            onAction={() => setTaking(true)}
            action={importButton}
          />
        </>
        {transferDialogs}
      </>
    );
  }
  return (
    <>
      <section
        className="flex flex-col gap-3"
        aria-labelledby="checkpoint-list-heading"
        aria-busy={listQuery.loading || undefined}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="checkpoint-list-heading"
            ref={listHeadingRef}
            tabIndex={-1}
            className="text-base font-semibold text-text-primary"
          >
            {t('checkpoint.list.title', { org: orgName })}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {importButton}
            <Button
              variant="primary"
              onClick={() => setTaking(true)}
              data-testid="checkpoint-take-open"
            >
              {t('checkpoint.take.open')}
            </Button>
          </div>
        </div>
        {changeError}
        <CheckpointList
          entries={entries}
          orgName={orgName}
          onRename={(checkpointId, name) => renaming.mutate({ checkpointId, name })}
          onKeep={(checkpointId, keep) => keeping.mutate({ checkpointId, keep })}
          onDelete={(checkpointId) => deletion.mutate({ checkpointIds: [checkpointId] })}
          onRewind={(checkpointId) => {
            setLeftPreview(undefined);
            setPreviewing(checkpointId);
          }}
          onUndo={(entry) => {
            if (entry.undo) {
              askUndo({ checkpoint: entry.checkpoint, rewindId: entry.undo.rewindId, cannot: [] });
            }
          }}
          onStopComparing={setStopComparing}
          onExport={(checkpointId) => {
            setExportingId(checkpointId);
            exporting.mutate({ checkpointId });
          }}
          onReplay={setReplaying}
          exporting={exporting.loading ? exportingId : null}
          focusRewind={leftPreview}
        />
        {undoConfirm}
        {stopComparing && (
          <StopComparingFields
            checkpoint={stopComparing}
            onClose={() => setStopComparing(null)}
            onSaved={() => {
              setStopComparing(null);
              refetchList.current();
            }}
          />
        )}
      </section>
      {transferDialogs}
    </>
  );
};

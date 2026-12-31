import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { InventoryKind, InventoryObject, InventoryRow, OrgInventory } from '@sandforge/shared';
import { commandLineOf } from '@sandforge/shared';
import { AdminCopy } from '../../components/ui/AdminCopy';
import { Button } from '../../components/ui/Button';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { Spinner } from '../../components/ui/Spinner';
import { localInstant } from '../../utils/formatters';
import { moduleName } from './moduleName';
import { keyboardGoesOn } from '../../hooks/useOutcomeFocus';

/** A page of the panel a row is taken back from, or the copies are listed on. */
export type InThisOrgRoute = 'seed' | 'sync' | 'forge' | 'frozen' | 'dataops';

/** Props of {@link InThisOrg}. */
export interface InThisOrgProps {
  /** The org, as the page names it: its alias. */
  org: string;
  /** What is left, once read. */
  inventory?: OrgInventory;
  loading: boolean;
  /** Why it could not be read. */
  error?: string;
  onRetry: () => void;
  /** The requests a recount would send, and the most it sends. */
  recountRequests?: number;
  maxRequests?: number;
  recounting: boolean;
  /** Why a recount could not be made. */
  recountError?: string;
  onRecount: () => void;
  /** Save the attestation in Markdown. */
  onExport: () => void;
  /** Open the page of the panel that takes a run back, or lists the copies. */
  onOpen: (route: InThisOrgRoute) => void;
}

/** The kinds, in the order the tab groups them. */
const KINDS: readonly InventoryKind[] = [
  'seed',
  'sync',
  'realtime',
  'autopilot',
  'forge',
  'frozen',
  'users',
  'environment',
  'replay',
  'mute',
];

/** What a row leaves, object by object, with what a recount found. */
function objectWords(t: TFunction, object: InventoryObject): string {
  const left = t('reports.inThisOrg.objectLeft', {
    object: object.objectApiName,
    left: object.left,
  });
  if (object.present === undefined && object.notRecounted === undefined) return left;
  return `${left} — ${t('reports.inThisOrg.recountOf', {
    present: object.present ?? 0,
    changed: object.changedSince ?? 0,
    notFound: object.notFound ?? 0,
    notRecounted: object.notRecounted ?? 0,
  })}`;
}

/** Where a resource of an environment stands, by the state its file keeps of it. */
const RESOURCE_STATE_KEYS: Readonly<Record<string, string>> = {
  applied: 'reports.inThisOrg.resourceState.applied',
  partial: 'reports.inThisOrg.resourceState.partial',
  failed: 'reports.inThisOrg.resourceState.failed',
  applying: 'reports.inThisOrg.resourceState.applying',
  destroying: 'reports.inThisOrg.resourceState.destroying',
};

/** How a removal ended, by the status its file keeps of it. */
const REMOVAL_STATUS_KEYS: Readonly<Record<string, string>> = {
  success: 'reports.outcome.success',
  partial: 'reports.outcome.partial',
  failure: 'reports.outcome.failure',
  cancelled: 'reports.outcome.cancelled',
};

/** A state a file keeps in a word of its own, in the reader's; one no word is given for as it is. */
function stateWords(t: TFunction, keys: Readonly<Record<string, string>>, state: string): string {
  return keys[state] ? t(keys[state]) : state;
}

/** Why a folder could not be read: the right to, or a file of it, said; anything else as it came. */
function unreadWords(t: TFunction, reason: string): string {
  if (reason === 'EACCES' || reason === 'EPERM')
    return t('reports.inThisOrg.unreadWhy.denied', { reason });
  return reason === 'does not parse' ? t('reports.inThisOrg.unreadWhy.notParsed') : reason;
}

/** A date to the minute, or nothing. */
function minute(at: string | undefined): string {
  return at !== undefined ? localInstant(at) : '';
}

/** A command of the `sandforge` package, as a line to type. */
function lineOf({ tool, words }: NonNullable<InventoryRow['settle']>): string {
  return commandLineOf(['npx', 'sandforge', tool, ...words]);
}

/** One run, or one environment with its runs under it. */
const RunRow: React.FC<{
  row: InventoryRow;
  onOpen: InThisOrgProps['onOpen'];
  under?: boolean;
}> = ({ row, onOpen, under = false }) => {
  const { t } = useTranslation();
  const take = row.takeBack;
  const line = take.command ? lineOf(take.command) : undefined;
  /** Taken back with its environment, no line of its own: all but a Frozen load's call left alone. */
  const withEnv = under && line === undefined;
  const testId = `in-this-org-row-${row.kind}`;
  return (
    <li
      className={`flex flex-col gap-1 py-2 text-sm ${under ? 'border-l border-subtle pl-3' : ''}`}
      data-testid={testId}
    >
      <div className="flex flex-wrap items-baseline gap-x-2">
        {/* An environment and a mute are no module's: they read "env" and "mute". */}
        <span className="font-medium text-text-primary">
          {row.kind === 'environment'
            ? t('reports.surface.env')
            : row.kind === 'mute'
              ? t('reports.inThisOrg.muted')
              : moduleName(t, row.module)}
        </span>
        {row.surface && row.kind !== 'environment' && (
          <span className="text-text-secondary">{t(`reports.surface.${row.surface}`)}</span>
        )}
        <span className="break-all font-mono text-xs text-text-secondary">{row.runId}</span>
        <span className="text-text-secondary" data-testid={`${testId}-state`}>
          {t(`reports.inThisOrg.states.${row.state}`, {
            started: minute(row.startedAt),
            ended: minute(row.endedAt),
          })}
        </span>
      </div>
      {row.objects.length > 0 && (
        <ul className="flex flex-col text-text-primary" data-testid={`${testId}-objects`}>
          {row.objects.map((object) => (
            <li key={object.objectApiName}>{objectWords(t, object)}</li>
          ))}
        </ul>
      )}
      {row.restoreLeft !== undefined && (
        <p className="text-text-secondary">
          {t('reports.inThisOrg.restoreLeft', { left: row.restoreLeft })}
        </p>
      )}
      {row.undeleteLeft !== undefined && (
        <p className="text-text-secondary">
          {t('reports.inThisOrg.undeleteLeft', { left: row.undeleteLeft })}
        </p>
      )}
      {row.relationsLeft !== undefined && (
        <p className="text-text-secondary">
          {t('reports.inThisOrg.relationsLeft', { left: row.relationsLeft })}
        </p>
      )}
      {row.resources && (
        <p className="text-text-secondary">
          {t('reports.inThisOrg.resources', {
            list: row.resources
              .map(
                ({ name, kind, status }) =>
                  `${name} (${kind}, ${stateWords(t, RESOURCE_STATE_KEYS, status)})`,
              )
              .join(', '),
          })}
        </p>
      )}
      {row.lastRemoval && (
        <p className="text-text-secondary">
          {t('reports.inThisOrg.lastRemoval', {
            status: stateWords(t, REMOVAL_STATUS_KEYS, row.lastRemoval.status),
            kept: row.lastRemoval.kept,
          })}
        </p>
      )}
      {row.leftUncounted && row.leftUncounted.length > 0 && (
        <p className="text-text-secondary" data-testid={`${testId}-uncounted`}>
          {t('reports.inThisOrg.leftUncounted', { objects: row.leftUncounted.join(', ') })}
        </p>
      )}
      {/* What a run killed during a call, or a Bulk API job, may have left
          that no file names, and what settles it: said nowhere on this tab,
          such a run read as one that left nothing. */}
      {row.inFlightCall && (
        <p className="flex flex-col text-text-secondary" data-testid={`${testId}-in-flight`}>
          <span>
            {t(
              row.inFlightCall.broke
                ? 'reports.inThisOrg.brokenCall'
                : 'reports.inThisOrg.inFlightCall',
              {
                object: row.inFlightCall.objectApiName,
                rows: row.inFlightCall.rows,
                at: minute(row.inFlightCall.at),
              },
            )}
          </span>
          {!withEnv && (
            <span>
              {/* A Frozen load that leaves no record, killed during its first
                  call or taken back whole since: its card and its removal
                  reach the call, by its sweep when something dates the call's
                  window, at the person's word when nothing does; the words of
                  a run's call were false of it. A replay is such a load, whose
                  own removal takes either. A clone's removal looks for the
                  rows of its call in the org itself. */}
              {take.none === 'production'
                ? t('reports.inThisOrg.productionCall')
                : row.module === 'forge'
                  ? t('reports.inThisOrg.forgeCall')
                  : row.settle
                    ? t(
                        row.inFlightCall.loadedAt !== undefined
                          ? 'reports.inThisOrg.replayCallSweepLine'
                          : 'reports.inThisOrg.replayCallLine',
                        { line: lineOf(row.settle) },
                      )
                    : row.module === 'frozen' && row.objects.length === 0
                      ? row.inFlightCall.loadedAt !== undefined
                        ? t('reports.inThisOrg.datedCallLine', {
                            loadedAt: row.inFlightCall.loadedAt,
                          })
                        : t('reports.inThisOrg.undatedCallLine', {
                            call: `${row.inFlightCall.objectApiName}@${row.inFlightCall.at}`,
                          })
                      : take.page
                        ? row.module === 'sync'
                          ? t('reports.inThisOrg.inFlightCallPageSync')
                          : t('reports.inThisOrg.inFlightCallPage')
                        : t('reports.inThisOrg.inFlightCallLine')}
            </span>
          )}
        </p>
      )}
      {row.jobsUnanswered?.map((job) => (
        <p
          key={job.job}
          className="flex flex-col text-text-secondary"
          data-testid={`${testId}-job`}
        >
          <span>
            {t('reports.inThisOrg.jobUnanswered', {
              job: job.job,
              object: job.objectApiName,
              rows: job.rows,
              at: minute(job.at),
            })}
          </span>
          {!withEnv && (
            <span>
              {take.none === 'production'
                ? t('reports.inThisOrg.productionCall')
                : row.module === 'forge'
                  ? t('reports.inThisOrg.forgeCall')
                  : take.page && row.module !== 'frozen'
                    ? t('reports.inThisOrg.jobPage')
                    : t('reports.inThisOrg.jobLine')}
            </span>
          )}
        </p>
      ))}
      {row.runs && row.runs.length > 0 && (
        <ul className="flex flex-col">
          {row.runs.map((run) => (
            <RunRow key={`${run.kind}-${run.runId}`} row={run} onOpen={onOpen} under />
          ))}
        </ul>
      )}
      {withEnv ? (
        <p className="text-text-secondary">{t('reports.inThisOrg.underEnv')}</p>
      ) : (
        <div className="flex flex-col gap-1">
          {take.page && (
            <Button
              variant="secondary"
              size="sm"
              className="self-start"
              onClick={() => onOpen(take.page as InThisOrgRoute)}
              data-testid={`${testId}-open`}
            >
              {t('reports.inThisOrg.open', { module: moduleName(t, take.page) })}
            </Button>
          )}
          {line !== undefined && (
            <div className="flex flex-col gap-1 text-xs" data-testid={`${testId}-line`}>
              <span className="text-text-secondary">
                {t(
                  take.none === 'production'
                    ? 'reports.inThisOrg.listLine'
                    : 'reports.inThisOrg.takeBackLine',
                )}
              </span>
              <code className="break-all rounded-sm bg-surface-1 px-2 py-1 font-mono text-text-primary">
                {line}
              </code>
              <AdminCopy
                text={line}
                testId={`${testId}-copy`}
                labelKey="asCode.copyLine"
                copiedKey="asCode.copied"
              />
              {/* Run as given, it removed nothing, and no line said what does. */}
              {take.command?.words.includes('--preview') && (
                <span className="text-text-secondary">{t('reports.inThisOrg.previewLine')}</span>
              )}
              {row.configurationUntold && (
                <span className="text-text-secondary">
                  {t('reports.inThisOrg.configurationLine')}
                </span>
              )}
              {take.command?.tool === 'env' && (
                <span className="text-text-secondary">{t('reports.inThisOrg.envLine')}</span>
              )}
              {take.command?.tool === 'frozen' && (
                <span className="text-text-secondary">{t('reports.inThisOrg.frozenLine')}</span>
              )}
              {take.command?.tool === 'users' && (
                <span className="text-text-secondary">{t('reports.inThisOrg.usersLine')}</span>
              )}
            </div>
          )}
          {take.none && (
            <p className="text-text-secondary" data-testid={`${testId}-none`}>
              {t(`reports.inThisOrg.none.${take.none}`)}
            </p>
          )}
        </div>
      )}
    </li>
  );
};

/**
 * Reports' "In this org": what SandForge wrote to the selected org and left
 * there, as this machine keeps it, every store read together (`orgInventory.ts`
 * on the host), each run with how it is taken back — the page of the panel
 * that took it, or, of a run of the command line and of an Autopilot run, the
 * line that does, which the panel never runs itself; in a production org,
 * where every removal is refused, that nothing of SandForge deletes there.
 * Read only: a recount reads the org's records
 * on a click, within its budget, and writes nothing.
 */
export const InThisOrg: React.FC<InThisOrgProps> = ({
  org,
  inventory,
  loading,
  error,
  onRetry,
  recountRequests,
  maxRequests,
  recounting,
  recountError,
  onRecount,
  onExport,
  onOpen,
}) => {
  const { t } = useTranslation();
  if (error !== undefined) {
    return (
      <div data-testid="in-this-org-error" className="flex flex-col gap-2">
        <ErrorBanner message={t('reports.inThisOrg.unreadable', { error })} />
        <Button
          variant="secondary"
          size="sm"
          className="self-start"
          loading={loading}
          focusableWhenDisabled
          onClick={onRetry}
          ref={keyboardGoesOn}
          data-testid="in-this-org-retry"
        >
          {t('common.retry')}
        </Button>
      </div>
    );
  }
  if (!inventory) {
    return (
      <div
        ref={keyboardGoesOn}
        role="group"
        aria-label={t('common.loading')}
        tabIndex={-1}
        data-testid="in-this-org-loading"
        className="py-8 focus:outline-hidden"
      >
        <Spinner size="sm" label={t('common.loading')} />
      </div>
    );
  }
  const leaving = inventory.rows.filter(
    (row) => row.state === 'ended' || row.state === 'unfinished',
  );
  // What a run at work leaves is not known yet: never said to be nothing.
  const running = inventory.rows.filter((row) => row.state === 'running').length;
  const records = leaving.reduce(
    (sum, row) => sum + row.objects.reduce((all, object) => all + object.left, 0),
    0,
  );
  const copies = inventory.localCopies;
  const recount = inventory.recount;
  const toRead = Math.min(recountRequests ?? 0, maxRequests ?? 0);
  return (
    <div data-testid="in-this-org" className="flex flex-col gap-3">
      <p className="text-sm text-text-secondary" data-testid="in-this-org-header">
        {t('reports.inThisOrg.header')}
      </p>
      <p className="text-sm font-medium text-text-primary" data-testid="in-this-org-summary">
        {leaving.length === 0
          ? t(
              !inventory.organizationIdKnown
                ? 'reports.inThisOrg.nothingFound'
                : running > 0
                  ? 'reports.inThisOrg.nothingButRunning'
                  : inventory.unread.length > 0
                    ? 'reports.inThisOrg.nothingInWhatWasRead'
                    : 'reports.inThisOrg.nothingLeft',
              { org, running },
            )
          : t('reports.inThisOrg.summary', { org, runs: leaving.length, records })}
      </p>
      <div className="flex flex-wrap gap-2">
        {toRead > 0 && (
          <Button
            variant="secondary"
            size="sm"
            loading={recounting}
            focusableWhenDisabled
            onClick={onRecount}
            data-testid="in-this-org-recount"
          >
            {t('reports.inThisOrg.recount', { count: toRead })}
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={onExport} data-testid="in-this-org-export">
          {t('reports.inThisOrg.export')}
        </Button>
      </div>
      {toRead > 0 && !recount && (
        <p className="text-xs text-text-secondary" data-testid="in-this-org-recount-note">
          {t('reports.inThisOrg.recountNote', { max: maxRequests })}
        </p>
      )}
      {recountError !== undefined && (
        <ErrorBanner
          data-testid="in-this-org-recount-error"
          message={t('reports.inThisOrg.recountUnreadable', { error: recountError })}
        />
      )}
      {recount && (
        <p className="text-xs text-text-secondary" data-testid="in-this-org-recounted">
          {[
            t('reports.inThisOrg.recountDone', {
              requests: recount.requests,
              max: recount.maxRequests,
            }),
            ...(recount.stoppedByBudget ? [t('reports.inThisOrg.recountBudget')] : []),
            ...(recount.failedObjects?.length
              ? [
                  t('reports.inThisOrg.recountFailed', {
                    objects: recount.failedObjects.join(', '),
                  }),
                ]
              : []),
            t('reports.inThisOrg.recountNotFound'),
          ].join(' ')}
        </p>
      )}
      {KINDS.map((kind) => {
        const rows = inventory.rows.filter((row) => row.kind === kind);
        if (rows.length === 0) return null;
        return (
          <section
            key={kind}
            data-testid={`in-this-org-kind-${kind}`}
            aria-labelledby={`in-this-org-${kind}`}
          >
            <h3 id={`in-this-org-${kind}`} className="text-sm font-semibold text-text-primary">
              {t(`reports.inThisOrg.kinds.${kind}`)}
            </h3>
            <ul className="flex flex-col divide-y divide-subtle">
              {rows.map((row) => (
                <RunRow key={`${row.kind}-${row.runId}`} row={row} onOpen={onOpen} />
              ))}
            </ul>
          </section>
        );
      })}
      {copies && (
        <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="in-this-org-copies">
          <span className="text-text-secondary">
            {t('reports.inThisOrg.localCopies', {
              nCheckpoints: copies.checkpoints,
              nRewinds: copies.rewinds,
              nSnapshots: copies.snapshots,
              nBackups: copies.backups,
              nEnvironments: copies.environments,
            })}
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onOpen('dataops')}
            data-testid="in-this-org-copies-open"
          >
            {t('reports.inThisOrg.openCopies')}
          </Button>
        </div>
      )}
      {inventory.notTracked.length > 0 && (
        <section data-testid="in-this-org-not-tracked" aria-labelledby="in-this-org-not-tracked">
          <h3 id="in-this-org-not-tracked" className="text-sm font-semibold text-text-primary">
            {t('reports.inThisOrg.notTrackedTitle')}
          </h3>
          <ul className="flex flex-col gap-2 text-sm">
            {inventory.notTracked.map((run) => {
              const hint = commandLineOf(['npx', 'sandforge', run.hint.tool, ...run.hint.words]);
              return (
                <li key={`${run.module}-${run.at}`} className="flex flex-col gap-1">
                  <span className="text-text-primary">
                    {t('reports.inThisOrg.notTracked', {
                      module: moduleName(t, run.module),
                      surface: t(`reports.surface.${run.surface}`),
                      at: minute(run.at),
                      objects: run.objects
                        .map((object) => `${object.objectApiName} ${object.created}`)
                        .join(', '),
                    })}
                  </span>
                  <span className="text-xs text-text-secondary">
                    {t('reports.inThisOrg.notTrackedHint')}
                  </span>
                  <code className="break-all rounded-sm bg-surface-1 px-2 py-1 font-mono text-xs text-text-primary">
                    {hint}
                  </code>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {inventory.unread.length > 0 && (
        <section data-testid="in-this-org-unread" aria-labelledby="in-this-org-unread-title">
          <h3 id="in-this-org-unread-title" className="text-sm font-semibold text-text-primary">
            {t('reports.inThisOrg.unreadTitle')}
          </h3>
          <ul className="flex flex-col text-sm text-text-secondary">
            {inventory.unread.map((store) => (
              <li key={`${store.store}-${store.folder}`} className="flex flex-col gap-1">
                {store.loads ? (
                  <>
                    <span>
                      {t('reports.inThisOrg.loadsElsewhere', {
                        count: store.loads.folders,
                        at: minute(store.loads.lastAt),
                      })}
                    </span>
                    <code className="break-all rounded-sm bg-surface-1 px-2 py-1 font-mono text-xs text-text-primary">
                      {commandLineOf([
                        'npx',
                        'sandforge',
                        'audit',
                        '--org',
                        org,
                        '--left',
                        '--sas-dir',
                        '<folder>',
                      ])}
                    </code>
                  </>
                ) : (
                  t('reports.inThisOrg.unread', {
                    folder: store.folder,
                    why: unreadWords(t, store.reason),
                  })
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
};

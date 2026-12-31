import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SyncObjectSimulation, SyncSimulationResult } from '@sandforge/shared';
import { bannerHintOf, mayKeepEarlierAnonymization } from '@sandforge/shared';
import { ErrorExplanation } from '../../components/ui/ErrorExplanation';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader, CardBody } from '../../components/ui/Card';
import { CheckpointFirstEstimate } from '../../components/ui/CheckpointFirstOption';
import { MutedAutomationResult } from '../../components/ui/MutedAutomationResult';
import { SyncDeltaLine } from './SyncDeltaLine';
import { SyncFilesLine, SyncFilesStorageLine } from './SyncFilesLine';
import { SyncAnonymizedLine } from './SyncAnonymizedLine';
import { SyncAlreadyCopiedLine } from './SyncAlreadyCopiedLine';
import { SyncWriteCheckCard } from './SyncWriteCheck';
import { ListPricesLeftOutLine } from '../shared/ListPricesLeftOutLine';
import { RecordTypeGivenLine } from '../shared/RecordTypeGivenLine';
import { RunDeliverabilityLine } from '../shared/RunDeliverabilityLine';
import { ProductionEndpointsLine } from '../shared/ProductionEndpointsLine';
import { useOutcomeFocus } from '../../hooks/useOutcomeFocus';
import { formatNumber, formatStoredDate } from '../../utils/formatters';
import { SyncCreateOnlyKeptLine } from './SyncCreateOnlyKeptLine';
import { SyncMatchKeyLine } from './SyncMatchKeyLine';
import { SyncMatchedOnlyLines } from './SyncMatchedOnlyLines';
import { SyncRelatedLines } from './SyncRelatedLines';
import { useHintNotSaid } from '../../hooks/useHintWords';
import { encryptedLeftOutText } from '../../utils/encryptedLeftOut';
import { syncNoteText } from '../../utils/syncNotes';
import { useRunErrorText } from './useRunErrorText';
import { withColon } from '../../i18n/typography';

/**
 * The most records of one object a run holds, which no setting raises: the
 * maximum of `sandforge.sync.maxRecordsPerObject`. A read cut at it offers
 * slices alone.
 */
const READ_CAP_MOST = 50_000;

/** Props for {@link SyncSimulationResults}. */
export interface SyncSimulationResultsProps {
  /** What the simulation found. */
  simulation: SyncSimulationResult;
  /** The target org, as the user knows it. */
  targetOrg: string;
  /** The two orgs simulated, by their ids: what Compare opens on from the write check. */
  pair?: { sourceOrgId: string; targetOrgId: string };
  /** Run the sync for real, with the configuration just simulated. */
  onRun: () => void;
}

/** The counts of every object, added up. */
function totalsOf(objects: readonly SyncObjectSimulation[]) {
  const totals = { insert: 0, update: 0, delete: 0, skipped: 0, refused: 0, conflicts: 0 };
  for (const o of objects) {
    totals.insert += o.insert;
    totals.update += o.update;
    totals.delete += o.delete;
    totals.skipped += o.skipped;
    totals.refused += o.refused;
    totals.conflicts += o.conflicts;
  }
  return totals;
}

/**
 * The results step in its simulation state: what a run would insert, update,
 * delete, skip, see refused or find in conflict, object by object, with
 * nothing written. The run's own results take the same place once it runs.
 */
export const SyncSimulationResults: React.FC<SyncSimulationResultsProps> = ({
  simulation,
  targetOrg,
  pair,
  onRun,
}) => {
  const { t } = useTranslation();
  const summary = useOutcomeFocus<HTMLDivElement>(simulation);
  const totals = totalsOf(simulation.objects);
  const emails = simulation.writeCheck?.deliverability;
  const bidirectional = simulation.direction === 'bidirectional';
  // A delta run carrying the source's deletions deletes too.
  const deletes = simulation.objects.some(
    (o) => o.operation === 'delete' || o.delta?.deletionsChecked === true,
  );
  const strategy = t(`sync.conflicts.${simulation.conflictStrategy}`);
  const cutAtReadCap = new Set(simulation.cutAtReadCap ?? []);
  const readCap = simulation.readCap;
  const error = useRunErrorText(simulation.error);
  // Stopped before its end: what it had not read is not "nothing to do".
  const stopped = simulation.error !== undefined || simulation.cancelled === true;
  const counted = (figure: number): string =>
    stopped && simulation.objects.length === 0
      ? t('sync.simulation.notCounted')
      : formatNumber(figure);

  return (
    <div className="flex flex-col gap-3" data-testid="sync-simulation-results">
      <div
        ref={summary}
        tabIndex={-1}
        className="flex items-center gap-3 text-xs flex-wrap focus:outline-hidden"
        data-testid="sync-simulation-summary"
      >
        <Badge variant="info">
          {simulation.cancelled ? t('sync.simulation.cancelled') : t('sync.simulation.badge')}
        </Badge>
        <span>
          {withColon(t('sync.simulation.insert'))} <strong>{counted(totals.insert)}</strong>
        </span>
        <span>
          {withColon(t('sync.simulation.update'))} <strong>{counted(totals.update)}</strong>
        </span>
        {deletes && (
          <span>
            {withColon(t('sync.simulation.delete'))} <strong>{counted(totals.delete)}</strong>
          </span>
        )}
        <span>
          {withColon(t('sync.simulation.skipped'))} <strong>{counted(totals.skipped)}</strong>
        </span>
        {totals.refused > 0 && (
          <span className="text-status-warning">
            {withColon(t('sync.simulation.refused'))}{' '}
            <strong>{formatNumber(totals.refused)}</strong>
          </span>
        )}
        {bidirectional && (
          <span>
            {withColon(t('sync.simulation.conflicts'))} <strong>{counted(totals.conflicts)}</strong>
          </span>
        )}
      </div>
      <p className="text-xs text-text-secondary">{t('sync.simulation.nothingWritten')}</p>
      {stopped && simulation.objects.length > 0 && (
        <p className="text-xs text-status-warning" data-testid="sync-simulation-counted">
          {t('sync.simulation.countedBefore', {
            objects: simulation.objects.map((o) => o.objectApiName).join(', '),
          })}
        </p>
      )}
      {/* Another run of the configuration still writing as this one read. */}
      {simulation.runningNow && (
        <p className="text-xs text-status-warning" data-testid="sync-simulation-running-now">
          {t('sync.simulation.runningNow', {
            date:
              formatStoredDate(simulation.runningNow.startedAt, 'yyyy-MM-dd HH:mm') ??
              t('common.dateUnknown'),
            where: t(`sync.simulation.runningFrom.${simulation.runningNow.from}`),
          })}
        </p>
      )}
      {/* The bound each object was read to, as Review says it: a toast said
          it as the reads went, and the counts below read as the whole. */}
      {readCap !== undefined && (
        <p className="text-xs text-text-secondary" data-testid="sync-simulation-read-cap">
          {t('sync.reviewObjects.readCap', { cap: formatNumber(readCap) })}
        </p>
      )}
      {/* What a run would meet before its first write, as its gate measures it. */}
      <SyncWriteCheckCard
        check={simulation.writeCheck}
        unread={simulation.writeCheckUnread}
        order={simulation.writeOrder}
        {...(pair ? { pair } : {})}
      />
      {/* Whether the target delivers the emails of what still runs, and who sends them. */}
      {emails && (
        <RunDeliverabilityLine
          reading={emails.reading}
          senders={emails.senders}
          unlisted={emails.sendersUnread !== undefined}
          org={targetOrg}
          testId="sync-simulation-deliverability"
          className="text-xs text-text-primary"
        />
      )}
      {/* Of a sandbox, what still names production that what runs may call. */}
      {simulation.writeCheck?.endpoints && (
        <ProductionEndpointsLine
          endpoints={simulation.writeCheck.endpoints}
          org={targetOrg}
          testId="sync-simulation-endpoints"
          className="text-xs text-text-primary"
        />
      )}
      {/* What the mute asked with it would do, the rules it lifts among it: nothing assigned. */}
      <MutedAutomationResult
        muted={simulation.mutedAutomation}
        org={targetOrg}
        testId="sync-simulation-muted"
      />
      {simulation.muteRefused !== undefined && (
        <p
          className="text-xs text-status-warning"
          role="alert"
          data-testid="sync-simulation-mute-refused"
        >
          {t('sync.simulation.muteRefused', { reason: simulation.muteRefused })}
        </p>
      )}
      {/* What the checkpoint it asked first would hold and cost: nothing taken. */}
      {simulation.checkpoint && (
        <CheckpointFirstEstimate
          estimate={simulation.checkpoint}
          lead={t('runResults.checkpoint.estimate.simulation')}
          testId="sync-simulation-checkpoint"
          className="text-xs text-text-primary"
        />
      )}
      {simulation.files && (
        <SyncFilesStorageLine storage={simulation.files} testId="sync-simulation-files-storage" />
      )}
      {/* The personal fields a run would anonymize, by object: names and counts. */}
      {simulation.anonymization && (
        <SyncAnonymizedLine
          report={simulation.anonymization}
          simulated
          testId="sync-simulation-anonymized"
        />
      )}
      {/* The objects a run would match and never write, read as it reads them. */}
      <SyncMatchedOnlyLines matched={simulation.matched} testId="sync-simulation-matched-only" />
      <SyncRelatedLines related={simulation.related} testId="sync-simulation-related" />

      {simulation.validationRulesUnread && (
        <p className="text-xs text-status-warning" data-testid="sync-simulation-rules-unread">
          {t('sync.simulation.validationRulesUnread', {
            reason: simulation.validationRulesUnread,
          })}
        </p>
      )}

      {simulation.error && (
        <p className="text-xs text-status-error" role="alert" data-testid="sync-simulation-error">
          {simulation.failedObject
            ? t('sync.simulation.stoppedAt', { object: simulation.failedObject, error })
            : t('sync.simulation.stopped', { error })}
        </p>
      )}
      {/* What the refusal a real run would meet means, and what to do, by its code. */}
      {simulation.error && simulation.errorCode && (
        <SimulationErrorHint message={simulation.error} code={simulation.errorCode} />
      )}

      {simulation.objects.map((o) => (
        <Card key={o.objectApiName} data-testid={`sync-simulation-object-${o.objectApiName}`}>
          <CardHeader
            title={o.objectApiName}
            subtitle={`${t(`syncParts.operations.${o.operation}`)} — ${t('sync.simulation.read', {
              count: o.read,
            })}`}
          />
          <CardBody>
            {readCap !== undefined && cutAtReadCap.has(o.objectApiName) && (
              <p
                className="mb-2 text-xs text-status-warning"
                data-testid={`sync-simulation-read-cut-${o.objectApiName}`}
              >
                {t(
                  readCap < READ_CAP_MOST
                    ? 'sync.simulation.readCut'
                    : 'sync.simulation.readCutAtMost',
                  { cap: formatNumber(readCap) },
                )}
              </p>
            )}
            {o.delta && (
              <div className="mb-2">
                <SyncDeltaLine
                  delta={o.delta}
                  simulated
                  testId={`sync-simulation-delta-${o.objectApiName}`}
                />
              </div>
            )}
            <ul className="flex gap-x-4 gap-y-1 flex-wrap text-xs text-text-primary">
              {o.operation !== 'delete' && (
                <li>
                  {withColon(t('sync.simulation.insert'))} <strong>{formatNumber(o.insert)}</strong>
                </li>
              )}
              {(o.operation === 'upsert' || o.operation === 'update') && (
                <li>
                  {withColon(t('sync.simulation.update'))} <strong>{formatNumber(o.update)}</strong>
                </li>
              )}
              {(o.operation === 'delete' || o.delta?.deletionsChecked === true) && (
                <li>
                  {withColon(t('sync.simulation.delete'))} <strong>{formatNumber(o.delete)}</strong>
                </li>
              )}
              <li>
                {withColon(t('sync.simulation.skipped'))} <strong>{formatNumber(o.skipped)}</strong>
              </li>
              {o.refused > 0 && (
                <li className="text-status-warning">
                  {withColon(t('sync.simulation.refused'))}{' '}
                  <strong>{formatNumber(o.refused)}</strong>
                </li>
              )}
              {bidirectional && (
                <li>
                  {withColon(t('sync.simulation.conflicts'))}{' '}
                  <strong>{formatNumber(o.conflicts)}</strong>
                </li>
              )}
            </ul>
            {o.matchKey && (
              <div className="mt-2">
                <SyncMatchKeyLine
                  matchKey={o.matchKey}
                  simulated
                  testId={`sync-simulation-match-key-${o.objectApiName}`}
                />
              </div>
            )}
            {o.createOnlyKept && (
              <div className="mt-2">
                <SyncCreateOnlyKeptLine
                  kept={o.createOnlyKept}
                  testId={`sync-simulation-create-only-${o.objectApiName}`}
                />
              </div>
            )}
            <ListPricesLeftOutLine
              lines={o.listPricesLeftOut}
              prices={o.pricesAtStandard}
              testId={`sync-simulation-list-prices-${o.objectApiName}`}
              className="mt-2 text-xs text-text-secondary"
            />
            {(o.encryptedLeftOut ?? []).length > 0 && (
              <p
                className="mt-2 text-xs text-status-warning"
                data-testid={`sync-simulation-encrypted-${o.objectApiName}`}
              >
                {encryptedLeftOutText(t, o.encryptedLeftOut ?? [], o.encryptedUnread)}
              </p>
            )}
            {/* The type the target gives the records the run would create
                without one, as the describe of the user it writes as says:
                on a scratch org's Opportunity it named Master, and the
                platform gave the one other type open to that user. */}
            <RecordTypeGivenLine
              entry={o.recordTypeGiven}
              stage="predicted"
              testId={`sync-simulation-record-type-${o.objectApiName}`}
              className="mt-2 text-xs text-text-secondary"
            />
            {o.alreadyCopied !== undefined && o.alreadyCopied > 0 && (
              <div className="mt-2">
                <SyncAlreadyCopiedLine
                  count={o.alreadyCopied}
                  simulated
                  anonymizes={simulation.anonymization !== undefined}
                  testId={`sync-simulation-copied-${o.objectApiName}`}
                />
              </div>
            )}
            {o.alreadyLinked !== undefined && o.alreadyLinked > 0 && (
              <div className="mt-2">
                <SyncAlreadyCopiedLine
                  count={o.alreadyLinked}
                  simulated
                  linked
                  copies={o.alreadyLinkedToCopies}
                  testId={`sync-simulation-linked-${o.objectApiName}`}
                />
              </div>
            )}
            {o.files && (
              <div className="mt-2">
                <SyncFilesLine
                  files={o.files}
                  simulated
                  testId={`sync-simulation-files-${o.objectApiName}`}
                />
              </div>
            )}
            {bidirectional && o.conflicts > 0 && (
              <p className="text-xs text-text-secondary mt-2">
                {t('sync.simulation.settledBy', { count: o.conflicts, strategy })}
                {o.conflictFields.length > 0 &&
                  ` ${t('sync.simulation.conflictFields', { fields: o.conflictFields.join(', ') })}`}
              </p>
            )}
            {bidirectional &&
              o.conflicts > 0 &&
              mayKeepEarlierAnonymization(o.delta, simulation.conflictStrategy) && (
                <p
                  className="text-xs text-status-warning mt-2"
                  data-testid={`sync-simulation-conflicts-anonymized-${o.objectApiName}`}
                >
                  {t('sync.written.conflictsAfterAnonymization', {
                    strategy: t('sync.conflicts.source_wins'),
                  })}
                </p>
              )}
            {o.notes.length > 0 && (
              <ul className="mt-2 flex flex-col gap-1">
                {o.notes.map((note, i) => (
                  <li key={i} className="text-[10px] text-text-secondary">
                    {syncNoteText(t, note)}
                  </li>
                ))}
              </ul>
            )}
            {/* What the counts above cannot say: run against a real target, a
                simulation predicted 652 accounts and the run wrote 21, the
                rest refused by rules no simulation evaluates. */}
            {o.validationRules && o.validationRules.length > 0 && (
              <div className="mt-2" data-testid={`sync-simulation-rules-${o.objectApiName}`}>
                <p className="text-xs text-status-warning">
                  {t('sync.simulation.validationRules', { count: o.validationRules.length })}
                </p>
                <ul className="mt-1 flex flex-col gap-0.5">
                  {o.validationRules.map((rule) => (
                    <li key={rule.name} className="text-[10px] text-text-secondary">
                      <code>{rule.name}</code>
                      {rule.field ? ` (${rule.field})` : ''}
                      {rule.message ? ` — ${rule.message}` : ''}
                      {/* A rule that may refuse the form the run writes an
                          email or a phone in, and what the run does then. */}
                      {rule.readsUnreachable && rule.readsUnreachable.length > 0 && (
                        <span
                          className="block"
                          data-testid={`sync-simulation-rule-unreachable-${rule.name}`}
                        >
                          {t('sync.simulation.ruleReadsUnreachable', {
                            fields: rule.readsUnreachable.join(', '),
                          })}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </CardBody>
        </Card>
      ))}

      <p className="text-[10px] text-text-secondary">{t('sync.simulation.notChecked')}</p>
      <div className="flex gap-(--sf-space-2)">
        <Button variant="primary" size="sm" onClick={onRun} data-testid="sync-run-after-simulation">
          {t('sync.simulation.runNow')}
        </Button>
      </div>
    </div>
  );
};

/** The catalogue's words for a code a simulation stopped on, or nothing when it has none. */
const SimulationErrorHint: React.FC<{ message: string; code: string }> = ({ message, code }) => {
  const hint = useHintNotSaid(bannerHintOf(message, code), message);
  return hint ? (
    <div data-testid="sync-simulation-error-hint">
      <ErrorExplanation hint={hint} className="text-xs" />
    </div>
  ) : null;
};

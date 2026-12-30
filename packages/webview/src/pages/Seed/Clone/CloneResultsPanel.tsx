import React, { useState, useCallback } from 'react';
import { useFileSave } from '../../../hooks/useFileSave';
import { useTranslation } from 'react-i18next';
import { orgDisplayName } from '@sandforge/shared';
import type { CloneExecutionResult, CloneObjectResult } from '@sandforge/shared';
import { Button } from '../../../components/ui/Button';
import { Accordion } from '../../../components/ui/Accordion';
import { DataTable } from '../../../components/ui/DataTable';
import { LinkedWithoutLines } from '../../../components/ui/LinkedWithoutLines';
import type { DataTableColumn } from '../../../components/ui/DataTable';
import { Pagination } from '../../../components/ui/Pagination';
import { ForgeContactPointsResult } from '../../Forge/ForgeContactPointsResult';
import { ForgeCurrenciesResult } from '../../Forge/ForgeCurrenciesResult';
import { PriceCurrenciesResult } from '../../Forge/PriceCurrenciesResult';
import { EmailRelationsUntied } from '../../shared/EmailRelationsUntied';
import { ListPricesLeftOutLine } from '../../shared/ListPricesLeftOutLine';
import { ValuesSetSince } from '../../shared/ValuesSetSince';
import { WrittenWithoutFields } from '../../shared/WrittenWithoutFields';
import { ForgeDirectRelations } from '../../Forge/ForgeDirectRelations';
import { SeedLimitNote } from '../SeedLimitNote';
import { SeedRunRemoval } from '../SeedRunRemoval';
import { ClonePicklistValues } from './ClonePicklistValues';
import { seedOutcomeSentence } from '../SeedOutcome';
import { RecordErrorGroups } from '../../../components/ui/RecordErrorGroups';
import { CloneRowsHeldBack, heldBackRowText } from './CloneRowsHeldBack';
import { LookupsByObject } from './LookupsByObject';
import { RewindBeforeRun } from '../../../components/ui/RewindBeforeRun';
import { RunDeletedLine } from '../../../components/ui/RunDeletedLine';
import { RunReactionPart } from '../../../components/ui/RunReactionPart';
import { StatusesGivenShortNote } from '../../../components/ui/StatusesGivenShortNote';
import { RunOutcome, runDrawnAsFailed, runOutcomeOf } from '../../../components/ui/RunOutcome';
import { TakeCheckpointNow } from '../../../components/ui/TakeCheckpointNow';
import { useOrgStore } from '../../../stores/useOrgStore';
import { useRunDeletion } from '../../../stores/useRunDeletionStore';
import { invitesNoUser, isCalendarObject } from '../../../utils/calendarRows';
import { formatNumber, formatSeconds } from '../../../utils/formatters';
import { encryptedLeftOutText } from '../../../utils/encryptedLeftOut';
import { runFileStopWords } from '../../../utils/runFileStop';
import { useRunNoteText } from '../../../utils/useRunNotes';
import { withColon } from '../../../i18n/typography';

/** Page size for ID mapping tables. */
const MAPPING_PAGE_SIZE = 25;

/** Props for the CloneResultsPanel component. */
export interface CloneResultsPanelProps {
  /** Clone execution result. */
  result: CloneExecutionResult;
  /** The org the clone wrote to, by its id in the registry. */
  targetOrgId?: string;
  /** Callback when user clicks Done. */
  onDone: () => void;
}

/**
 * The results of a copy in the order every run's are read in: one sentence of
 * what it created, what it is short of, the refusals by reason, the next
 * steps, then each object with its Id mapping and its errors record by record.
 */
export const CloneResultsPanel: React.FC<CloneResultsPanelProps> = ({
  result,
  targetOrgId,
  onDone,
}) => {
  const { save } = useFileSave();
  const { t } = useTranslation();
  const noteText = useRunNoteText();
  /** Whether a removal left nothing of the clone on screen. */
  const deleted = useRunDeletion(result.runId)?.whole === true;

  /** Track current pagination page per object. */
  const [objectPages, setObjectPages] = useState<Record<string, number>>({});

  /** Whether its own file stopped the clone: no cancel of anyone's, wherever what it left is said. */
  const fileStoppedIt = result.stoppedByFile !== undefined;
  /** Whether all it is known to have done is a call never answered, which its sentence says. */
  const unansweredAlone =
    result.mayHaveWritten === true && result.totalInserted === 0 && !fileStoppedIt;
  /** The second pass, when the clone owed one. */
  const secondPass = result.secondPass;
  /** Per object, the fields the target does not have, which the clone left out. */
  const fieldsNotInTarget = result.objectResults.flatMap(
    ({ objectApiName, fieldsNotInTarget: fields = [] }) =>
      fields.length > 0 ? [{ objectApiName, fields }] : [],
  );
  /** Per object, the lookups at a user or a queue the target lacks, which its records went without. */
  const lookupsNotCarried = result.objectResults.flatMap(
    ({ objectApiName, lookupsNotCarried: lookups = [] }) =>
      lookups.length > 0 ? [{ objectApiName, lookups }] : [],
  );
  /** The picklist values the records went in without, the target's lists not holding them. */
  const picklistValues = result.objectResults.flatMap(
    (object) => object.picklistValuesChanged ?? [],
  );
  /**
   * Per object, the records written without a value a restricted picklist
   * refused, or an address the target takes for none.
   */
  const writtenWithout = result.objectResults.flatMap(({ objectApiName, writtenWithoutFields }) =>
    writtenWithoutFields ? [{ objectApiName, written: writtenWithoutFields }] : [],
  );
  /** Per object, the lookups written empty, and those at a record the target held under the same id. */
  const lookupsOf = (
    of: (object: CloneObjectResult) => Array<{ field: string; records: number }>,
  ) =>
    result.objectResults.flatMap((object) => {
      const lookups = of(object);
      return lookups.length > 0 ? [{ objectApiName: object.objectApiName, lookups }] : [];
    });
  const lookupsEmpty = (['notWritten', 'notInTarget'] as const).flatMap((why) => {
    const objects = lookupsOf(({ lookupsLeftEmpty = [] }) =>
      lookupsLeftEmpty.filter((lookup) => lookup.why === why),
    );
    return objects.length > 0 ? [{ why, objects }] : [];
  });
  const lookupsUnderSameId = lookupsOf((object) => object.lookupsUnderSameId ?? []);
  /** Per object, the orders or contracts that did not get their status back. */
  const statusesLeftDraft = result.objectResults.flatMap(({ objectApiName, statusesLeftDraft }) =>
    statusesLeftDraft ? [{ objectApiName, ...statusesLeftDraft }] : [],
  );
  /** Per object, the orders given their status back without all of their products. */
  const statusesGivenShort = result.objectResults.flatMap(
    ({ objectApiName, statusesGivenShort: short }) => (short ? [{ objectApiName, ...short }] : []),
  );
  /** Per object, the encrypted fields the source's user reads masked, which its records went without. */
  const encryptedLeftOut = result.objectResults.flatMap(
    ({ objectApiName, encryptedLeftOut: fields = [], encryptedUnread }) =>
      fields.length > 0 ? [{ objectApiName, fields, encryptedUnread }] : [],
  );
  /** The records written in another currency, the target not holding theirs active, and the prices of one. */
  const currenciesReplaced = result.objectResults.flatMap(
    (object) => object.currenciesReplaced ?? [],
  );
  const pricesSettled = result.objectResults.flatMap((object) => object.pricesSettled ?? []);
  /** The relations of contacts with their own accounts, and whether the target kept a field of them out. */
  const directRelations = result.objectResults.find(
    (object) => object.directRelations,
  )?.directRelations;
  const relationsShort =
    directRelations?.refusal !== undefined || directRelations?.without !== undefined;

  /** The relations of events linked without a field of the source's: an invitation, its answer. */
  const linkedWithout = result.objectResults.flatMap(
    ({ objectApiName, linkedWithout: left = [] }) =>
      left.map((field) => ({ objectApiName, ...field })),
  );

  /** Per object, what a limit of the target's automation cost its records, then their updates. */
  const limitCosts = result.objectResults.flatMap(
    ({ objectApiName, limitCost, limitCostOfUpdates }) => [
      ...(limitCost ? [{ objectApiName, cost: limitCost, ofUpdates: false }] : []),
      ...(limitCostOfUpdates ? [{ objectApiName, cost: limitCostOfUpdates, ofUpdates: true }] : []),
    ],
  );

  /** Get page for a specific object. */
  const getPage = (objectApiName: string): number => objectPages[objectApiName] ?? 1;

  /** Set page for a specific object. */
  const setPage = (objectApiName: string, page: number): void => {
    setObjectPages((prev) => ({ ...prev, [objectApiName]: page }));
  };

  /** Page key for the errors table, kept distinct so it pages independently of the mappings. */
  const errorPageKey = (objectApiName: string): string => `${objectApiName}::errors`;

  /** ID mapping table columns. */
  const mappingColumns: DataTableColumn<{ sourceId: string; targetId: string }>[] = [
    { key: 'sourceId', header: t('seed.clone.results.sourceId') },
    { key: 'targetId', header: t('seed.clone.results.targetId') },
  ];

  /** Error table columns. */
  const errorColumns: DataTableColumn<CloneObjectResult['errors'][number]>[] = [
    { key: 'sourceId', header: t('seed.clone.results.sourceId') },
    {
      key: 'message',
      header: t('common.error'),
      render: ({ message, parent }) => (parent ? heldBackRowText(t, parent) : noteText(message)),
    },
  ];

  /** Export all ID mappings as CSV and trigger download. */
  const handleExportMapping = useCallback(() => {
    // In English whatever the page's language: a script reads the file by it.
    const lines = ['Object,Source ID,Target ID'];
    for (const objResult of result.objectResults) {
      for (const mapping of objResult.idMappings) {
        lines.push(`${objResult.objectApiName},${mapping.sourceId},${mapping.targetId}`);
      }
    }
    // Saved by the host: a webview is sandboxed without `allow-downloads`, so
    // the detached-anchor click this replaces frequently wrote nothing.
    save('clone-id-mapping.csv', lines.join('\n'), ['csv']);
  }, [result.objectResults, save]);

  /** Build accordion content for a single object result. */
  const buildObjectContent = (objResult: CloneObjectResult): React.ReactNode => {
    const page = getPage(objResult.objectApiName);
    const totalMappings = objResult.idMappings.length;
    const totalPages = Math.max(1, Math.ceil(totalMappings / MAPPING_PAGE_SIZE));
    const start = (page - 1) * MAPPING_PAGE_SIZE;
    const paginatedMappings = objResult.idMappings.slice(start, start + MAPPING_PAGE_SIZE);

    const errorKey = errorPageKey(objResult.objectApiName);
    const errorPage = getPage(errorKey);
    const totalErrors = objResult.errors.length;
    const errorTotalPages = Math.max(1, Math.ceil(totalErrors / MAPPING_PAGE_SIZE));
    const errorStart = (errorPage - 1) * MAPPING_PAGE_SIZE;
    const paginatedErrors = objResult.errors.slice(errorStart, errorStart + MAPPING_PAGE_SIZE);

    return (
      <div className="flex flex-col gap-2">
        {(objResult.linkedCount ?? 0) > 0 && (
          <span className="text-xs text-status-success" data-testid="clone-object-linked">
            {withColon(t('seed.clone.results.linked'))} {formatNumber(objResult.linkedCount ?? 0)}
          </span>
        )}
        {(objResult.writtenByThePlatform ?? 0) > 0 && (
          <span
            className="text-xs text-(--sf-text-secondary)"
            data-testid="clone-object-written-by-the-platform"
          >
            {withColon(
              objResult.objectApiName === 'Contact'
                ? t('seed.clone.results.writtenWithTheirPersonAccount')
                : objResult.objectApiName === 'Task'
                  ? t('seed.clone.results.writtenWithTheirEmail')
                  : objResult.objectApiName === 'FeedItem'
                    ? t('seed.clone.results.postsWithWhatTheyTellOf')
                    : t('seed.clone.results.writtenByThePlatform'),
            )}{' '}
            {formatNumber(objResult.writtenByThePlatform ?? 0)}
          </span>
        )}
        {objResult.postsNotLookedUp && (
          <span className="text-xs text-status-warning" data-testid="clone-object-posts-unread">
            {t('seed.clone.results.postsNotLookedUp', {
              count: objResult.postsNotLookedUp.records,
            })}{' '}
            <span className="font-mono wrap-break-word">
              {noteText(objResult.postsNotLookedUp.why)}
            </span>
          </span>
        )}
        {(objResult.postsNotTied ?? 0) > 0 && (
          <span className="text-xs text-status-warning" data-testid="clone-object-posts-untied">
            {t('seed.clone.results.postsNotTied', { count: objResult.postsNotTied })}
          </span>
        )}
        {objResult.rolesRefused && (
          <span className="text-xs text-status-warning" data-testid="clone-object-roles-refused">
            {t('seed.clone.results.rolesRefused', { records: objResult.rolesRefused.records })}{' '}
            <span className="font-mono wrap-break-word">
              {noteText(objResult.rolesRefused.refusal)}
            </span>
          </span>
        )}
        {(objResult.leftToThePlatform ?? 0) > 0 && (
          <span
            className="text-xs text-(--sf-text-secondary)"
            data-testid="clone-object-left-to-the-platform"
          >
            {withColon(
              t(
                isCalendarObject(objResult.objectApiName)
                  ? invitesNoUser(objResult.objectApiName, result.objectResults)
                    ? 'seed.clone.results.calendarLeftOutNoUser'
                    : 'seed.clone.results.calendarLeftOut'
                  : 'seed.clone.results.leftToThePlatform',
              ),
            )}{' '}
            {formatNumber(objResult.leftToThePlatform ?? 0)}
          </span>
        )}
        <EmailRelationsUntied
          count={objResult.emailRelationsUntied}
          testId="clone-object-email-relations-untied"
        />
        <EmailRelationsUntied
          count={objResult.emailRelationsWithoutAddress}
          missing="address"
          testId="clone-object-email-relations-without-address"
        />
        {/* ID Mappings */}
        {paginatedMappings.length > 0 && (
          <>
            <span className="text-xs font-medium text-(--sf-text-primary)">
              {t('seed.clone.results.idMapping')}
            </span>
            <DataTable
              columns={mappingColumns}
              data={paginatedMappings}
              keyExtractor={(row) => row.sourceId}
              enableVirtualization={false}
            />
            {totalPages > 1 && (
              <Pagination
                page={page}
                pageSize={MAPPING_PAGE_SIZE}
                totalItems={totalMappings}
                totalPages={totalPages}
                canNext={page < totalPages}
                canPrev={page > 1}
                onPageChange={(p) => setPage(objResult.objectApiName, p)}
                onPageSizeChange={() => {
                  /* fixed page size */
                }}
              />
            )}
          </>
        )}

        {/* Errors */}
        {totalErrors > 0 && (
          <>
            <span className="text-xs font-medium text-status-error">
              {t('seed.clone.results.failed')} ({formatNumber(totalErrors)})
            </span>
            <DataTable
              columns={errorColumns}
              data={paginatedErrors}
              keyExtractor={(row) => row.sourceId}
              enableVirtualization={false}
            />
            {errorTotalPages > 1 && (
              <Pagination
                page={errorPage}
                pageSize={MAPPING_PAGE_SIZE}
                totalItems={totalErrors}
                totalPages={errorTotalPages}
                canNext={errorPage < errorTotalPages}
                canPrev={errorPage > 1}
                onPageChange={(p) => setPage(errorKey, p)}
                onPageSizeChange={() => {
                  /* fixed page size */
                }}
              />
            )}
          </>
        )}
      </div>
    );
  };

  const target = useOrgStore((s) => s.orgs.find((org) => org.id === targetOrgId));
  const orgName = targetOrgId ? orgDisplayName(target, targetOrgId) : '';
  const stopped = result.cancelled === true;
  const secondPassShort = secondPass !== undefined && secondPass.filled < secondPass.owed;
  const calendarLeftOut = result.objectResults
    .filter((o) => isCalendarObject(o.objectApiName) && (o.leftToThePlatform ?? 0) > 0)
    // The events first: what is said of the copies is said of theirs.
    .sort((a, b) => a.objectApiName.localeCompare(b.objectApiName));
  const calendarRows = calendarLeftOut.reduce((sum, o) => sum + (o.leftToThePlatform ?? 0), 0);
  const leftToThePlatform = (result.totalLeftToThePlatform ?? 0) - calendarRows;
  const refused = result.objectResults.filter(({ errors }) => errors.length > 0);

  /*
   * The lookups written empty and filled in once the record they point at was
   * in: how many were, and why the others were not.
   */
  const secondPassNote = secondPass && (
    <div
      className={`rounded border px-3 py-2 text-xs ${
        secondPassShort
          ? 'border-status-warning text-status-warning'
          : 'border-(--sf-border) text-(--sf-text-secondary)'
      }`}
      role="status"
      data-testid="clone-results-second-pass"
    >
      <p>
        {t('seed.clone.results.secondPass', {
          filled: secondPass.filled,
          owed: secondPass.owed,
        })}
      </p>
      {/* A pass the cancel came before never ran: its one sample says so
          in English, and this says it in the reader's language. */}
      {secondPass.cancelledBefore ? (
        <p className="mt-1">
          {t(
            fileStoppedIt
              ? 'seed.clone.results.secondPassStopped'
              : 'seed.clone.results.secondPassCancelled',
            { count: secondPass.owed },
          )}
        </p>
      ) : (
        secondPass.samples.length > 0 && (
          <ul className="mt-1 flex flex-col gap-0.5">
            {/* Two batches of one object refused whole read the same: keyed by place. */}
            {secondPass.samples.map((sample, index) => (
              <li key={index}>
                <span className="font-mono">{sample.record}</span>
                {` — ${sample.messages.map(noteText).join(' ')}`}
              </li>
            ))}
          </ul>
        )
      )}
      {/* What a stop left empty, by field, and what fills it: no clone takes
          this one up. */}
      {(secondPass.leftEmpty?.length ?? 0) > 0 && (
        <p className="mt-1" data-testid="clone-results-lookups-left">
          {t('seed.clone.results.secondPassLeft', {
            fields: secondPass.leftEmpty
              ?.map(({ objectApiName, field, records }) => `${objectApiName}.${field} (${records})`)
              .join(', '),
          })}{' '}
          {t('seed.clone.results.secondPassWayOn')}
        </p>
      )}
    </div>
  );

  return (
    <div className="flex flex-col gap-(--sf-space-4)" data-testid="clone-results-panel">
      <RunOutcome
        kind={runOutcomeOf({
          status: result.status,
          stopped,
          simulation: false,
          written: result.totalInserted,
          // Its status counts none of these: each is said under the sentence.
          shortfalls:
            fieldsNotInTarget.length +
            lookupsNotCarried.length +
            picklistValues.length +
            writtenWithout.length +
            lookupsEmpty.length +
            statusesLeftDraft.length +
            statusesGivenShort.length +
            encryptedLeftOut.length +
            (secondPassShort ? 1 : 0) +
            (relationsShort ? 1 : 0) +
            linkedWithout.length +
            result.objectResults.filter((object) => object.rolesRefused).length,
        })}
        failed={runDrawnAsFailed({
          status: result.status,
          cancelled: stopped && !fileStoppedIt,
          failedRecords: result.totalFailed,
        })}
        sentence={seedOutcomeSentence(t, {
          stopped,
          created: result.totalInserted,
          failed: result.totalFailed,
          // Neither a record linked to one the target held nor one the
          // platform writes itself was to be created.
          planned: Math.max(
            result.totalSourceRecords -
              (result.totalLinked ?? 0) -
              (result.totalLeftToThePlatform ?? 0),
            result.totalInserted + result.totalFailed,
          ),
          plannedAsRead: true,
          unanswered: result.mayHaveWritten === true,
          org: orgName,
        })}
        testId="clone-result"
        lines={
          <>
            {/* What the removal below, or History's, took of it since. */}
            <RunDeletedLine runId={result.runId} testId="clone-result-deleted" />
            {/* What a cancelled clone created stays in the target until it is
                removed below, and the objects it never reached are named. */}
            {stopped && !unansweredAlone && (
              <div
                className="rounded-sm border border-(--sf-border) px-3 py-2 text-xs text-(--sf-text-secondary)"
                role="status"
                data-testid="clone-results-cancelled"
              >
                <p>
                  {fileStoppedIt
                    ? t('seed.clone.results.stoppedByFile')
                    : result.totalInserted > 0
                      ? t('seed.clone.results.cancelled', { count: result.totalInserted })
                      : t('seed.clone.results.cancelledNothing')}
                </p>
                {/* Listed nowhere below: it read as a clone of the others alone. */}
                {(result.notReached ?? []).length > 0 && (
                  <p className="mt-1" data-testid="clone-results-not-reached">
                    {t('common.runOutcome.notReached', { objects: result.notReached?.join(', ') })}
                  </p>
                )}
                {/* Which call it was, and what the disk said. */}
                {result.stoppedByFile !== undefined && (
                  <p className="mt-1">{runFileStopWords(t, result.stoppedByFile)}</p>
                )}
              </div>
            )}

            {secondPassShort && secondPassNote}

            {/* Written as drafts, and still drafts: inserted all the same, so
                neither count above says it. */}
            {statusesLeftDraft.length > 0 && (
              <ul
                className="rounded-sm border border-status-warning px-3 py-2 text-xs text-status-warning flex flex-col gap-0.5"
                role="status"
                data-testid="clone-results-left-drafts"
              >
                {statusesLeftDraft.map(({ objectApiName, records, reasons, cancelled }) => (
                  <li key={objectApiName}>
                    {[
                      t('seed.clone.results.statusesLeftDraft', {
                        object: objectApiName,
                        count: records,
                      }),
                      ...(cancelled
                        ? [
                            t(
                              fileStoppedIt
                                ? 'seed.clone.results.statusesLeftDraftStopped'
                                : 'seed.clone.results.statusesLeftDraftCancelled',
                            ),
                          ]
                        : []),
                      ...reasons,
                    ].join(' ')}
                  </li>
                ))}
              </ul>
            )}

            <ForgeDirectRelations said={directRelations} leavesHeld />
            <LinkedWithoutLines left={linkedWithout} />
            <StatusesGivenShortNote
              entries={statusesGivenShort}
              removable={result.runId !== undefined}
              testId="clone-results-given-short"
            />

            {/* Read from the source and not in the target: left out of every
                record, which the target would have refused whole. */}
            {fieldsNotInTarget.length > 0 && (
              <div
                className="rounded-sm border border-(--sf-border) px-3 py-2 text-xs text-(--sf-text-secondary)"
                role="status"
                data-testid="clone-results-fields-not-in-target"
              >
                <p>{t('seed.clone.results.fieldsNotInTarget')}</p>
                <ul className="mt-1 flex flex-col gap-0.5">
                  {fieldsNotInTarget.map(({ objectApiName, fields }) => (
                    <li key={objectApiName}>
                      <span className="font-mono text-(--sf-text-primary)">{objectApiName}</span>
                      {` — ${fields.join(', ')}`}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* A user or a queue of the source the target does not have: the
                records went in without it, owned by the user the clone writes as,
                where the target refused every one of them. */}
            {lookupsNotCarried.length > 0 && (
              <LookupsByObject
                title={t('seed.clone.results.lookupsNotCarried')}
                objects={lookupsNotCarried}
                testId="clone-results-lookups-not-carried"
              />
            )}

            <ClonePicklistValues changes={picklistValues} />
            {/* A value a restricted picklist of the target does not take, as the
                address an email was sent from, or an email address it takes for
                none: written without it, not refused. */}
            {writtenWithout.map(({ objectApiName, written }) => (
              <div
                key={objectApiName}
                className="rounded-sm border border-(--sf-border) px-3 py-2 text-xs text-(--sf-text-secondary)"
                role="status"
                data-testid={`clone-results-written-without-${objectApiName}`}
              >
                <p className="font-mono text-(--sf-text-primary)">{objectApiName}</p>
                <WrittenWithoutFields
                  written={written}
                  testId={`clone-results-written-without-${objectApiName}`}
                />
              </div>
            ))}
            {/* A record named that did not go in, or that neither the clone nor
                the target holds: written without it, never under its source id. */}
            {lookupsEmpty.map(({ why, objects }) => (
              <LookupsByObject
                key={why}
                title={t(
                  why === 'notWritten'
                    ? 'seed.clone.results.lookupsLeftEmpty'
                    : 'seed.clone.results.lookupsNotInTarget',
                )}
                objects={objects}
                testId={`clone-results-lookups-empty-${why}`}
              />
            ))}

            {/* A trigger or a Flow of the target passed a limit on a whole call:
                the smaller calls it took, and the records still refused. */}
            {limitCosts.map(({ objectApiName, cost, ofUpdates }) => {
              const testId = `clone-results-limit-${ofUpdates ? 'updates-' : ''}${objectApiName}`;
              return (
                <div key={testId} className="rounded-sm border border-(--sf-border) px-3 py-2">
                  <SeedLimitNote
                    cost={cost}
                    objectApiName={objectApiName}
                    ofUpdates={ofUpdates}
                    testId={testId}
                  />
                </div>
              );
            })}

            {/* Read without View Encrypted Data, an encrypted field gives its
                mask: left out of every record rather than copied as the value. */}
            {encryptedLeftOut.length > 0 && (
              <ul
                className="rounded-sm border border-(--sf-border) px-3 py-2 text-xs text-status-warning flex flex-col gap-0.5"
                data-testid="clone-results-encrypted"
              >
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
          </>
        }
        refusals={
          refused.length > 0 && (
            <div className="flex flex-col gap-3" data-testid="clone-result-refusals">
              {refused.map((objResult) => (
                <div
                  key={objResult.objectApiName}
                  className="flex flex-col gap-1 rounded-sm border border-status-error/30 px-3 py-2"
                >
                  <span className="font-mono text-xs text-(--sf-text-primary)">
                    {objResult.objectApiName}
                  </span>
                  <RecordErrorGroups
                    objectApiName={objResult.objectApiName}
                    errors={objResult.errors.flatMap(({ message, parent }) =>
                      parent ? [] : [message],
                    )}
                    recordsFailed={objResult.failedCount}
                    recordsListed={objResult.errors.length}
                    testIdPrefix="clone-result"
                  />
                  <CloneRowsHeldBack result={result} objectResult={objResult} />
                </div>
              ))}
            </div>
          )
        }
        next={
          (result.totalInserted > 0 ||
            result.runId !== undefined ||
            result.checkpoint !== undefined) && (
            <section
              aria-labelledby="clone-next-steps-title"
              className="flex flex-col gap-(--sf-space-2)"
              data-testid="clone-result-next"
            >
              <h3
                id="clone-next-steps-title"
                className="text-xs font-semibold text-(--sf-text-primary)"
              >
                {t('common.runOutcome.nextSteps')}
              </h3>
              {/* The target as the clone filled it, kept before the testers start. */}
              <TakeCheckpointNow
                orgId={targetOrgId}
                wrote={result.totalInserted > 0 && !deleted}
                testId="clone-checkpoint-now"
              />
              {/* What the clone created in the target, kept as a seed's is: taken
                  back from here, or later from Earlier seeds. What it linked to was
                  the target's, and stays. */}
              {result.runId && (
                <SeedRunRemoval
                  runId={result.runId}
                  counted={result.objectResults.map(({ objectApiName, insertedCount }) => ({
                    objectApiName,
                    count: insertedCount,
                  }))}
                />
              )}
              {/* What the target's automation did because of it, once asked. */}
              {result.runId && !deleted && (
                <RunReactionPart
                  module="seed"
                  runId={result.runId}
                  testId="clone-result-reaction"
                />
              )}
              {/* Under the removal, which takes back what the clone created alone. */}
              <RewindBeforeRun
                checkpoint={result.checkpoint}
                orgId={targetOrgId}
                beside="run"
                testId="clone-results-checkpoint"
              />
            </section>
          )
        }
      >
        {/* Per-object accordion */}
        <Accordion
          items={result.objectResults.map((objResult) => ({
            title: `${objResult.objectApiName} — ${t('seed.clone.results.insertedOf', {
              inserted: formatNumber(objResult.insertedCount),
              count: objResult.sourceCount,
            })}`,
            content: buildObjectContent(objResult),
          }))}
        />

        {!secondPassShort && secondPassNote}

        {/* No loss: the target holds the record under the source's id, as a
            sandbox made from it does. Said, since the clone did not write it. */}
        {lookupsUnderSameId.length > 0 && (
          <LookupsByObject
            title={t('seed.clone.results.lookupsUnderSameId')}
            objects={lookupsUnderSameId}
            testId="clone-results-lookups-same-id"
          />
        )}

        {/* Counted by none of the lines above: what someone wrote meanwhile stayed. */}
        <ValuesSetSince values={result.valuesSetSince} testId="clone-results-set-since" />

        {/* No refusal: the records the target would have refused for their
            currency went in another one, as Sync writes them. */}
        {currenciesReplaced.length > 0 && <ForgeCurrenciesResult entries={currenciesReplaced} />}
        {pricesSettled.length > 0 && <PriceCurrenciesResult entries={pricesSettled} />}
        <ListPricesLeftOutLine
          lines={result.objectResults.reduce((sum, o) => sum + (o.listPricesLeftOut ?? 0), 0)}
          prices={result.objectResults.reduce((sum, o) => sum + (o.pricesAtStandard ?? 0), 0)}
          testId="clone-list-prices-left-out"
          className="text-xs text-text-secondary"
        />

        {/* What the clone did with the email addresses and phone numbers it
            wrote, said as Forge says it: neutralized field by field, or kept as
            the source holds them, as the run was asked. */}
        {result.contactPoints && <ForgeContactPointsResult report={result.contactPoints} />}

        <div
          className="flex flex-wrap items-center gap-4 text-xs"
          data-testid="clone-results-counts"
        >
          <span className="text-(--sf-text-primary)">
            {withColon(t('seed.clone.results.summary'))}{' '}
            {t('common.recordCount', { count: result.totalSourceRecords })}
          </span>
          <span className="text-(--sf-text-primary)">
            {withColon(t('seed.clone.results.inserted'))} {formatNumber(result.totalInserted)}
          </span>
          {/* Records the target already held, linked to rather than written:
              neither inserted nor failed, so counted on their own. */}
          {(result.totalLinked ?? 0) > 0 && (
            <span className="text-(--sf-text-primary)" data-testid="clone-results-linked">
              {withColon(t('seed.clone.results.linked'))} {formatNumber(result.totalLinked ?? 0)}
            </span>
          )}
          {/* Records read and never sent: neither inserted nor failed. */}
          {leftToThePlatform > 0 && (
            <span
              className="text-(--sf-text-secondary)"
              data-testid="clone-results-left-to-the-platform"
            >
              {withColon(t('seed.clone.results.leftToThePlatform'))}{' '}
              {formatNumber(leftToThePlatform)}
            </span>
          )}
          {/* A calendar's apart: the platform may make none of them. */}
          {calendarLeftOut.length > 0 && (
            <span
              className="text-(--sf-text-secondary)"
              data-testid="clone-results-calendar-left-out"
            >
              {withColon(
                t(
                  invitesNoUser(calendarLeftOut[0].objectApiName, result.objectResults)
                    ? 'seed.clone.results.calendarLeftOutNoUser'
                    : 'seed.clone.results.calendarLeftOut',
                ),
              )}{' '}
              {formatNumber(calendarRows)}
            </span>
          )}
          {result.totalFailed > 0 && (
            <span className="text-status-error">
              {withColon(t('seed.clone.results.failed'))} {formatNumber(result.totalFailed)}
            </span>
          )}
          <span className="text-(--sf-text-secondary)" data-testid="clone-results-duration">
            {withColon(t('seed.clone.results.duration'))} {formatSeconds(result.durationMs)}
          </span>
        </div>

        {/* Actions */}
        <div className="flex justify-between items-center pt-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleExportMapping}
            data-testid="clone-export-mapping"
          >
            {t('seed.clone.results.exportMapping')}
          </Button>
          <Button variant="primary" size="sm" onClick={onDone} data-testid="clone-results-done">
            {t('seed.clone.results.done')}
          </Button>
        </div>
      </RunOutcome>
    </div>
  );
};

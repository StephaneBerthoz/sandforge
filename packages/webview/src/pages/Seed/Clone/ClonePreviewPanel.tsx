import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { CopiedAsHeldNotice } from '../../shared/CopiedAsHeldNotice';
import { EmailRelationsUntied } from '../../shared/EmailRelationsUntied';
import type { ClonePreviewResult } from '@sandforge/shared';
import { Badge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { Accordion } from '../../../components/ui/Accordion';
import { DataTable } from '../../../components/ui/DataTable';
import type { DataTableColumn } from '../../../components/ui/DataTable';
import { Card, CardHeader, CardBody } from '../../../components/ui/Card';
import { CheckpointFirstOption } from '../../../components/ui/CheckpointFirstOption';
import { ForgeCurrenciesResult } from '../../Forge/ForgeCurrenciesResult';
import { PriceCurrenciesResult } from '../../Forge/PriceCurrenciesResult';
import { KeepContactPointsOption } from '../KeepContactPointsOption';
import { ClonePicklistValues } from './ClonePicklistValues';
import { LookupsByObject } from './LookupsByObject';
import { isCalendarObject, invitesNoUser } from '../../../utils/calendarRows';
import { formatNumber } from '../../../utils/formatters';
import { useRunNoteText } from '../../../utils/useRunNotes';
import { ArrowDown } from 'lucide-react';
import { withColon } from '../../../i18n/typography';

/** Large clone threshold for showing a performance warning. */
const LARGE_CLONE_THRESHOLD = 10_000;

/** Props for the ClonePreviewPanel component. */
export interface ClonePreviewPanelProps {
  /** Preview result from seed:clone:preview. */
  previewResult: ClonePreviewResult;
  /** Callback to start the clone execution. */
  onExecute: () => void;
  /** Callback to go back to object selection. */
  onBack: () => void;
  /** Whether the clone writes the email addresses and phone numbers as the source holds them. */
  keepContactPoints?: boolean;
  /** Change {@link ClonePreviewPanelProps.keepContactPoints}. */
  onKeepContactPointsChange?: (keep: boolean) => void;
  /** Whether the clone takes a checkpoint first, its toggle, and the org it writes to; absent, no box. */
  checkpoint?: { checked: boolean; onChange: (first: boolean) => void; orgId: string };
  /**
   * Whether the panel draws its Back and Execute Clone, the wizard's step
   * footer. Not on the preview of a clone that ended: the wizard's own Next
   * shows that run again, and nothing there clones a second time.
   */
  showActions?: boolean;
}

/**
 * Displays a clone preview with three sections:
 * 1. Insert order (topological) with dependency arrows, the lookups a second
 *    pass fills in once the record they point at is written, and those only
 *    the source org has, whose values the clone does not write
 * 2. Record counts per object with totals
 * 3. Sample records per object in expandable accordions
 *
 * and, above Execute, the records written in another currency, the picklist
 * values the target's lists do not hold, the records held back
 * for a record type the target does not take, the objects the target does not let its user create and the
 * lookups it requires that the source does not have, whose records it will
 * refuse, and whether the clone keeps the email addresses and phone numbers
 * as the source holds them.
 */
export const ClonePreviewPanel: React.FC<ClonePreviewPanelProps> = ({
  previewResult,
  onExecute,
  onBack,
  keepContactPoints = false,
  onKeepContactPointsChange,
  checkpoint,
  showActions = true,
}) => {
  const { t } = useTranslation();
  const noteText = useRunNoteText();
  const requiredWarningId = useId();
  const notCreateableId = useId();

  const totalRecords = previewResult.objects.reduce((sum, obj) => sum + obj.recordCount, 0);
  const totalRelationships = previewResult.objects.reduce(
    (sum, obj) => sum + obj.relationships.length,
    0,
  );
  const filledAfterInsert = previewResult.filledAfterInsert ?? [];
  const draftsFirst = previewResult.draftsFirst ?? [];
  const copiesRelations = previewResult.objects.some(
    ({ objectApiName, recordCount }) =>
      objectApiName === 'AccountContactRelation' && recordCount > 0,
  );
  const namesOthers = previewResult.namesOthers ?? [];
  const sourceOnlyLookups = previewResult.sourceOnlyLookups ?? [];
  const targetOnlyRequired = previewResult.targetOnlyRequiredLookups ?? [];
  const notCreateable = previewResult.notCreateableInTarget ?? [];
  const heldBack = previewResult.objects.flatMap((object) =>
    object.heldBack ? [{ objectApiName: object.objectApiName, ...object.heldBack }] : [],
  );
  const typesUnread = previewResult.objects.flatMap((object) =>
    object.recordTypesUnread !== undefined
      ? [{ object: object.objectApiName, reason: object.recordTypesUnread }]
      : [],
  );
  const currenciesReplaced = previewResult.objects.flatMap(
    (object) => object.currenciesReplaced ?? [],
  );
  const pricesSettled = previewResult.objects.flatMap((object) => object.pricesSettled ?? []);
  const currenciesUnread = previewResult.objects.flatMap((object) =>
    object.currenciesUnread !== undefined
      ? [{ object: object.objectApiName, reason: object.currenciesUnread }]
      : [],
  );

  const picklistValues = previewResult.objects.flatMap(
    (object) => object.picklistValuesChanged ?? [],
  );
  const lookupsNotCarried = previewResult.objects.flatMap(
    ({ objectApiName, lookupsNotCarried: lookups = [] }) =>
      lookups.length > 0 ? [{ objectApiName, lookups }] : [],
  );
  const heldForLookups = previewResult.objects.flatMap(({ objectApiName, heldForLookups: held }) =>
    (held ?? []).map((lookup) => ({ objectApiName, ...lookup })),
  );
  const lookupsUnread = previewResult.objects.flatMap((object) =>
    object.lookupsUnread !== undefined
      ? [{ object: object.objectApiName, reason: object.lookupsUnread }]
      : [],
  );
  const picklistsUnread = previewResult.objects.flatMap((object) =>
    object.picklistsUnread !== undefined
      ? [{ object: object.objectApiName, reason: object.picklistsUnread }]
      : [],
  );

  /** Build DataTable columns from sample record keys. */
  const buildSampleColumns = (
    sampleRecords: Record<string, unknown>[],
  ): DataTableColumn<Record<string, unknown>>[] => {
    if (sampleRecords.length === 0) return [];
    const keys = Object.keys(sampleRecords[0]);
    return keys.slice(0, 6).map((key) => ({
      key,
      header: key,
      render: (row: Record<string, unknown>) => String(row[key] ?? ''),
    }));
  };

  return (
    <div className="flex flex-col gap-(--sf-space-4)" data-testid="clone-preview-panel">
      <span className="text-sm font-semibold text-(--sf-text-primary)">
        {t('seed.clone.preview.title')}
      </span>
      {/* Said before it writes, in the mode everything: a clone from an org copies as held. */}
      <CopiedAsHeldNotice module="seedClone" testId="clone-copied-as-held" />

      {/* Section 1: Insert Order */}
      <Card>
        <CardHeader title={t('seed.clone.preview.insertOrder')} />
        <CardBody>
          <div className="flex flex-col gap-1" data-testid="clone-insert-order">
            {previewResult.insertOrder.map((objectName, index) => (
              <div key={objectName} className="flex items-center gap-2">
                <span className="w-5 h-5 flex items-center justify-center rounded-full bg-(--sf-button-bg) text-(--sf-button-fg) text-[10px] font-bold shrink-0">
                  {index + 1}
                </span>
                <Badge variant="default">{objectName}</Badge>
                {index < previewResult.insertOrder.length - 1 && (
                  <ArrowDown size={12} className="text-(--sf-text-secondary) ml-1" />
                )}
              </div>
            ))}
          </div>
          {/* The lookups that break a cycle, and those at a record of the same
              object, go in empty and are filled in afterwards: named here,
              before anything is written. */}
          {filledAfterInsert.length > 0 && (
            <div className="flex flex-col gap-1 mt-3" data-testid="clone-preview-filled-after">
              <span className="text-xs text-(--sf-text-secondary)">
                {t('seed.clone.preview.filledAfterInsert')}
              </span>
              <ul className="flex flex-col gap-0.5">
                {filledAfterInsert.map((lookup) => (
                  <li
                    key={`${lookup.objectApiName}.${lookup.field}.${lookup.referenceTo}`}
                    className="text-xs font-mono text-(--sf-text-primary)"
                  >
                    {`${lookup.objectApiName}.${lookup.field} → ${lookup.referenceTo}`}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {/* Orders and contracts take a second write of their own: said before
              Execute, as the target's automation runs on it. */}
          {draftsFirst.length > 0 && (
            <div className="flex flex-col gap-1 mt-3" data-testid="clone-preview-drafts-first">
              <span className="text-xs text-(--sf-text-secondary)">
                {t('seed.clone.preview.draftsFirst')}
              </span>
              <span className="text-xs font-mono text-(--sf-text-primary)">
                {draftsFirst.join(', ')}
              </span>
            </div>
          )}
          {/* Counted below as every relation is: which of them are of a contact
              with its own account is known once the contacts are in. */}
          {copiesRelations && (
            <p
              className="mt-3 text-xs text-(--sf-text-secondary)"
              data-testid="clone-preview-direct-relations"
            >
              {t('runResults.directRelations.plan')}
            </p>
          )}
          {/* What a record names outside the clone is asked of the target as it
              goes: what becomes of the record is said before Execute. */}
          {namesOthers.length > 0 && (
            <div className="flex flex-col gap-1 mt-3" data-testid="clone-preview-names-others">
              <span className="text-xs text-(--sf-text-secondary)">
                {t('seed.clone.preview.namesOthers')}
              </span>
              <span className="text-xs font-mono text-(--sf-text-primary)">
                {namesOthers.join(', ')}
              </span>
            </div>
          )}
          {/* A lookup the source has and the target lacks: the order above
              is the target's, and the clone leaves it out of every record. */}
          {sourceOnlyLookups.length > 0 && (
            <div className="flex flex-col gap-1 mt-3" data-testid="clone-preview-source-only">
              <span className="text-xs text-(--sf-text-secondary)">
                {t('seed.clone.preview.sourceOnlyLookups')}
              </span>
              <ul className="flex flex-col gap-0.5">
                {sourceOnlyLookups.map((lookup) => (
                  <li
                    key={`${lookup.objectApiName}.${lookup.field}.${lookup.referenceTo}`}
                    className="text-xs font-mono text-(--sf-text-primary)"
                  >
                    {`${lookup.objectApiName}.${lookup.field} → ${lookup.referenceTo}`}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </CardBody>
      </Card>

      {/* Section 2: Record Counts */}
      <Card>
        <CardHeader title={t('seed.clone.preview.recordCounts')} />
        <CardBody>
          <div className="flex flex-col gap-1" data-testid="clone-record-counts">
            {previewResult.objects.map((obj) => (
              <div
                key={obj.objectApiName}
                className="flex items-center justify-between text-xs px-2 py-1"
              >
                <span className="text-(--sf-text-primary) font-medium">{obj.objectApiName}</span>
                <div className="flex items-center gap-2">
                  <span className="text-(--sf-text-primary)">
                    {t('common.recordCount', { count: obj.recordCount })}
                  </span>
                  {/* Found and never sent: counted apart, as the results count them. */}
                  {(obj.leftToThePlatform ?? 0) > 0 && (
                    <span
                      className="text-(--sf-text-secondary)"
                      data-testid="clone-preview-left-to-the-platform"
                    >
                      {withColon(
                        t(
                          isCalendarObject(obj.objectApiName)
                            ? invitesNoUser(obj.objectApiName, previewResult.objects)
                              ? 'seed.clone.preview.calendarLeftOutNoUser'
                              : 'seed.clone.preview.calendarLeftOut'
                            : 'seed.clone.preview.leftToThePlatform',
                        ),
                      )}{' '}
                      {formatNumber(obj.leftToThePlatform ?? 0)}
                    </span>
                  )}
                  {obj.heldBack && (
                    <span
                      className="text-status-warning"
                      data-testid="clone-preview-held-back-count"
                    >
                      {withColon(t('seed.clone.preview.heldBack'))}{' '}
                      {formatNumber(obj.heldBack.records)}
                    </span>
                  )}
                  {(obj.heldForLookups ?? []).length > 0 && (
                    <span
                      className="text-status-warning"
                      data-testid="clone-preview-held-for-lookups-count"
                    >
                      {withColon(t('seed.clone.preview.heldForLookups'))}{' '}
                      {formatNumber(
                        (obj.heldForLookups ?? []).reduce((sum, { records }) => sum + records, 0),
                      )}
                    </span>
                  )}
                  {obj.relationships.length > 0 && (
                    <Badge variant="info">
                      {t('common.dependencyCount', { count: obj.relationships.length })}
                    </Badge>
                  )}
                </div>
              </div>
            ))}
            {previewResult.objects.map((obj) => (
              <EmailRelationsUntied
                key={obj.objectApiName}
                count={obj.emailRelationsUntied}
                testId="clone-preview-email-relations-untied"
                className="px-2 py-1 text-xs text-text-secondary"
              />
            ))}
            {previewResult.objects.map((obj) => (
              <EmailRelationsUntied
                key={obj.objectApiName}
                count={obj.emailRelationsWithoutAddress}
                missing="address"
                testId="clone-preview-email-relations-without-address"
                className="px-2 py-1 text-xs text-text-secondary"
              />
            ))}
            <div className="flex items-center justify-between text-xs px-2 py-2 border-t border-(--sf-border) font-semibold">
              <span className="text-(--sf-text-primary)">{t('seed.totalRecords')}</span>
              <span className="text-(--sf-text-primary)" data-testid="clone-total-records">
                {t('common.recordCount', { count: totalRecords })},{' '}
                {t('common.dependencyCount', { count: totalRelationships })}
              </span>
            </div>
          </div>
        </CardBody>
      </Card>

      {/* Large clone warning */}
      {totalRecords > LARGE_CLONE_THRESHOLD && (
        <div
          className="p-3 rounded-sm border border-status-warning bg-status-warning/10 text-xs text-status-warning"
          role="alert"
          data-testid="clone-large-warning"
        >
          {t('seed.clone.preview.largeWarning')}
        </div>
      )}

      {/* Section 3: Sample Records */}
      <Card>
        <CardHeader title={t('seed.clone.preview.sampleRecords')} />
        <CardBody>
          <Accordion
            items={previewResult.objects.map((obj) => ({
              title: `${obj.objectApiName} (${t('seed.sampleRecordCount', { count: obj.sampleRecords.length })})`,
              content:
                obj.sampleRecords.length > 0 ? (
                  <DataTable
                    columns={buildSampleColumns(obj.sampleRecords)}
                    data={obj.sampleRecords}
                    keyExtractor={(_row, index) => `${obj.objectApiName}-${index}`}
                    enableVirtualization={false}
                  />
                ) : (
                  <span className="text-xs text-(--sf-text-secondary)">{t('common.noData')}</span>
                ),
            }))}
          />
        </CardBody>
      </Card>

      {/* A currency the target does not hold active: the records go in another
          one, their amounts converted, as the results say of the run. */}
      {currenciesReplaced.length > 0 && (
        <ForgeCurrenciesResult entries={currenciesReplaced} planned />
      )}
      {pricesSettled.length > 0 && <PriceCurrenciesResult entries={pricesSettled} />}
      {currenciesUnread.length > 0 && (
        <ul
          className="flex flex-col gap-0.5 rounded-sm border border-(--sf-border) px-3 py-2 text-xs text-(--sf-text-secondary)"
          data-testid="clone-preview-currencies-unread"
        >
          {currenciesUnread.map((unread) => (
            <li key={unread.object}>{t('seed.clone.preview.currenciesUnread', unread)}</li>
          ))}
        </ul>
      )}

      {/* A picklist value the target's list lacks: sent, it had the whole
          record refused, after a preview that said nothing of it. */}
      <ClonePicklistValues changes={picklistValues} planned />
      {picklistsUnread.length > 0 && (
        <ul
          className="flex flex-col gap-0.5 rounded-sm border border-(--sf-border) px-3 py-2 text-xs text-(--sf-text-secondary)"
          data-testid="clone-preview-picklists-unread"
        >
          {picklistsUnread.map((unread) => (
            <li key={unread.object}>{t('seed.clone.picklists.unread', unread)}</li>
          ))}
        </ul>
      )}

      {/* A lookup at a record the target does not have: the records go in
          without it, as the results say of the run. */}
      {lookupsNotCarried.length > 0 && (
        <LookupsByObject
          title={t('seed.clone.preview.lookupsNotCarried')}
          objects={lookupsNotCarried}
          testId="clone-preview-lookups-not-carried"
        />
      )}
      {lookupsUnread.length > 0 && (
        <ul
          className="flex flex-col gap-0.5 rounded-sm border border-(--sf-border) px-3 py-2 text-xs text-(--sf-text-secondary)"
          data-testid="clone-preview-lookups-unread"
        >
          {lookupsUnread.map((unread) => (
            <li key={unread.object}>{t('seed.clone.preview.lookupsUnread', unread)}</li>
          ))}
        </ul>
      )}
      {/* And one that belongs to a record not to be in the target is not sent. */}
      {heldForLookups.length > 0 && (
        <div
          className="flex flex-col gap-1 rounded-sm border border-status-warning px-3 py-2 text-xs text-status-warning"
          role="alert"
          data-testid="clone-preview-held-for-lookups"
        >
          <span>{t('seed.clone.preview.heldForLookupsTitle')}</span>
          <ul className="flex flex-col gap-0.5">
            {heldForLookups.map(({ objectApiName, field, of, why, records }) => (
              <li
                key={`${objectApiName}.${field}.${of}.${why}`}
                className="text-(--sf-text-primary)"
              >
                {t(
                  why === 'outside'
                    ? 'seed.clone.preview.heldForLookupOutside'
                    : 'seed.clone.preview.heldForLookupNotWritten',
                  {
                    object: objectApiName,
                    field,
                    of,
                    count: records,
                    formatted: formatNumber(records),
                  },
                )}
              </li>
            ))}
          </ul>
          <span>{t('seed.clone.preview.heldForLookupsHow')}</span>
        </div>
      )}

      {/* Records of a type the target has none of, or that is closed to the
          user there: counted among those to clone, they failed one by one
          after a preview that said nothing of them. */}
      {(heldBack.length > 0 || typesUnread.length > 0) && (
        <div
          className="flex flex-col gap-1 rounded-sm border border-status-warning px-3 py-2 text-xs text-status-warning"
          role="alert"
          data-testid="clone-preview-held-back"
        >
          {heldBack.length > 0 && <span>{t('seed.clone.preview.heldBackTitle')}</span>}
          <ul className="flex flex-col gap-0.5">
            {heldBack.map((object) => (
              <li key={object.objectApiName} className="text-(--sf-text-primary)">
                {object.why.map(noteText).join(' ')}
                {object.wholeObject &&
                  ` ${t('seed.clone.preview.heldBackWhole', { object: object.objectApiName })}`}
              </li>
            ))}
            {typesUnread.map((unread) => (
              <li key={`unread-${unread.object}`} className="text-(--sf-text-primary)">
                {t('seed.clone.preview.recordTypesUnread', unread)}
              </li>
            ))}
          </ul>
          {heldBack.length > 0 && <span>{t('seed.clone.preview.heldBackAgain')}</span>}
        </div>
      )}

      {/* An object the target shows and does not let its user create: it
          refuses each of its records, which only the results said. */}
      {notCreateable.length > 0 && (
        <div
          id={notCreateableId}
          className="flex flex-col gap-1 rounded-sm border border-status-warning px-3 py-2 text-xs text-status-warning"
          role="alert"
          data-testid="clone-preview-not-createable"
        >
          <span>{t('seed.clone.preview.notCreateable')}</span>
          <span className="font-mono text-(--sf-text-primary)">{notCreateable.join(', ')}</span>
        </div>
      )}

      {/* A lookup the target requires and the source does not have: the
          clone has no value for it, and the target refuses every record of
          its object, which it did after a preview that said nothing of it.
          Said here, above Execute, and read out with it. */}
      {targetOnlyRequired.length > 0 && (
        <div
          id={requiredWarningId}
          className="flex flex-col gap-1 rounded-sm border border-status-warning px-3 py-2 text-xs text-status-warning"
          role="alert"
          data-testid="clone-preview-target-only-required"
        >
          <span>{t('seed.clone.preview.targetOnlyRequired')}</span>
          <ul className="flex flex-col gap-0.5">
            {targetOnlyRequired.map((lookup) => (
              <li
                key={`${lookup.objectApiName}.${lookup.field}.${lookup.referenceTo}`}
                className="font-mono text-(--sf-text-primary)"
              >
                {`${lookup.objectApiName}.${lookup.field} → ${lookup.referenceTo}`}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Off unless ticked: every email address goes in under .invalid and
          every phone number as a fictional one, as Forge, Sync and Autopilot
          write them. The clone used to copy them as read, and the target's
          flows and email alerts reached the real people behind them. */}
      {onKeepContactPointsChange && (
        <KeepContactPointsOption
          checked={keepContactPoints}
          onChange={onKeepContactPointsChange}
          hint={t('runResults.contactPoints.keepHint')}
          testId="clone-keep-contact-points"
          containerTestId="clone-preview-contact-points"
        />
      )}

      {/* The clone's question says its cost, before anything is taken. */}
      {checkpoint && (
        <CheckpointFirstOption
          checked={checkpoint.checked}
          onChange={checkpoint.onChange}
          orgId={checkpoint.orgId}
          costSaid="question"
          testId="clone-checkpoint-first"
        />
      )}

      {/* The step's footer, in place of the wizard's: one Back, and the one
          button that runs the clone. */}
      {showActions && (
        <div className="flex justify-between items-center pt-2 border-t border-(--vscode-panel-border,#3c3c3c)">
          <Button variant="secondary" size="sm" onClick={onBack} data-testid="clone-preview-back">
            {t('common.back')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={onExecute}
            aria-describedby={
              [
                ...(notCreateable.length > 0 ? [notCreateableId] : []),
                ...(targetOnlyRequired.length > 0 ? [requiredWarningId] : []),
              ].join(' ') || undefined
            }
            data-testid="clone-preview-execute"
          >
            {t('seed.clone.preview.execute')}
          </Button>
        </div>
      )}
    </div>
  );
};

import React from 'react';
import { useTranslation } from 'react-i18next';
import type {
  RemovalBlocker,
  RemovalOutcome,
  RemovalPlanObject,
  SubjectEraseMode,
} from '@sandforge/shared';
import {
  COMPLIANCE_MAX_OBJECTS,
  orgClassificationLabel,
  SUBJECT_SEARCH_LIMIT,
} from '@sandforge/shared';
import { Button } from '../../components/ui/Button';
import { useOutcomeFocus } from '../../hooks/useOutcomeFocus';
import { formatNumber } from '../../utils/formatters';
import { removalReasonText } from '../../utils/removalReason';
import { dataOpsReasonWords, objectReasonWords } from './dataOpsRefusal';
import { readRefusedWords } from './readRefused';
import type { Translate } from '../../utils/refusalSentences';
import { withColon } from '../../i18n/typography';

/** Props for {@link RemovalPlanView}. */
export interface RemovalPlanViewProps {
  /** Overwritten in place, or deleted. */
  mode: SubjectEraseMode;
  plan: RemovalPlanObject[];
  /**
   * Deletes the records that keep others in the org with them, before them:
   * offered where the page can, on the review of a person's erasure.
   */
  onTakeHolders?: (holders: readonly RemovalTarget[]) => void;
  /** Of the records that keep others there, those the page can still take: every one, when absent. */
  holdersFitting?: (holders: readonly RemovalTarget[]) => readonly RemovalTarget[];
}

/** The records of one object an erasure names. */
export interface RemovalTarget {
  objectApiName: string;
  ids: string[];
}

/** Total records a plan acts on, the objects it leaves alone aside. */
export function plannedRecords(plan: readonly RemovalPlanObject[]): number {
  return plan.reduce((sum, object) => sum + (object.refused ? 0 : object.records), 0);
}

/**
 * The records that keep, or may keep, some of an object's from being deleted,
 * and how to have them deleted all the same.
 */
const Holders: React.FC<{
  object: RemovalPlanObject;
  onTake: RemovalPlanViewProps['onTakeHolders'];
  fitting: RemovalPlanViewProps['holdersFitting'];
}> = ({ object, onTake, fitting = (all) => all }) => {
  const { t } = useTranslation();
  const blocking = object.blocking ?? [];
  const named = (holders: readonly RemovalBlocker[]): string =>
    holders
      .map((r) =>
        t('dataops.removal.relatedRecords', {
          count: r.records,
          formatted: formatNumber(r.records),
          label: r.label,
        }),
      )
      .join(', ');
  const sure = blocking.filter(({ how }) => how !== 'maybe');
  const maybe = blocking.filter(({ how }) => how === 'maybe');
  const heldBack = object.heldBack ?? 0;
  const activated = object.activated ?? 0;
  const deletable = blocking.filter(({ how }) => how === 'refused' || how === 'maybe');
  const refusedToo = deletable.reduce((sum, each) => sum + (each.refusedToo ?? 0), 0);
  // Those to delete that no erasure names yet, and of them those this one can still take.
  const others = deletable.filter((each) => each.records > (each.refusedToo ?? 0));
  const offered = others.map(({ objectApiName, ids = [] }) => ({ objectApiName, ids }));
  const taken = onTake ? fitting(offered.filter(({ ids }) => ids.length > 0)) : [];
  const left = others.filter((_, at) => !taken.includes(offered[at]));
  const takes = taken.reduce((sum, { ids }) => sum + ids.length, 0);
  return (
    <div className="flex flex-col gap-1 text-status-warning" data-testid="removal-plan-holders">
      {activated > 0 && (
        <p>
          {t('dataops.removal.activated', {
            count: activated,
            formatted: formatNumber(activated),
          })}
        </p>
      )}
      {sure.length > 0 && (
        <p>
          {t('dataops.removal.heldBack', {
            count: heldBack,
            formatted: formatNumber(heldBack),
            holders: named(sure),
          })}
        </p>
      )}
      {maybe.length > 0 && <p>{t('dataops.removal.mayHoldBack', { holders: named(maybe) })}</p>}
      {refusedToo > 0 && (
        <p>
          {t('dataops.removal.holdersRefusedToo', {
            count: refusedToo,
            formatted: formatNumber(refusedToo),
          })}
        </p>
      )}
      {others.length > 0 && (
        <p>
          {left.length === 0
            ? t('dataops.removal.holdersFirstHere')
            : onTake
              ? t('dataops.removal.holdersPastOne', {
                  max: formatNumber(SUBJECT_SEARCH_LIMIT),
                  limit: formatNumber(COMPLIANCE_MAX_OBJECTS),
                  holders: named(left),
                })
              : t('dataops.removal.holdersFirst')}
        </p>
      )}
      {blocking.some(({ how }) => how === 'activated') && (
        <p>{t('dataops.removal.holdersActivated')}</p>
      )}
      {blocking.some(({ how }) => how === 'portalUser') && (
        <p>{t('dataops.removal.holdersPortalUser')}</p>
      )}
      {onTake && takes > 0 && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onTake(taken)}
            data-testid="removal-plan-take-holders"
          >
            {t('dataops.removal.takeHolders', { count: takes, formatted: formatNumber(takes) })}
          </Button>
        </div>
      )}
    </div>
  );
};

/**
 * What an erasure or a delete will do, object by object, before it does it:
 * the fields it overwrites and how, the ones it cannot, or what the org
 * deletes along with the records and what keeps some of them there. Read from
 * the extension's dry run, which wrote nothing.
 */
export const RemovalPlanView: React.FC<RemovalPlanViewProps> = ({
  mode,
  plan,
  onTakeHolders,
  holdersFitting,
}) => {
  const { t } = useTranslation();
  const number = (n: number): string => formatNumber(n);

  return (
    <ul className="flex flex-col gap-2" data-testid="removal-plan">
      {plan.map((object) => (
        <li
          key={object.objectApiName}
          className="flex flex-col gap-1 rounded-sm border border-(--sf-border) p-2 text-xs"
          data-testid={`removal-plan-${object.objectApiName}`}
        >
          <p className="font-semibold text-text-primary">
            {object.label}{' '}
            <span className="font-normal text-text-secondary">
              {t('dataops.removal.records', {
                count: object.records,
                formatted: number(object.records),
              })}
            </span>
          </p>
          {object.refused ? (
            <p className="text-status-error" data-testid="removal-plan-refused">
              {t('dataops.removal.refused', {
                reason: objectReasonWords(object.refused, t),
              })}
            </p>
          ) : mode === 'anonymize' ? (
            <>
              {object.neverChanged !== undefined && (
                <p className="text-status-warning" data-testid="removal-plan-never-changed">
                  {t('dataops.removal.neverChanged', {
                    count: object.neverChanged,
                    formatted: number(object.neverChanged),
                  })}
                </p>
              )}
              {/* Of emails no one may change, no field is written over. */}
              {object.neverChanged !== undefined && object.records === 0 ? null : object.fields &&
                object.fields.length > 0 ? (
                <p className="text-text-primary" data-testid="removal-plan-fields">
                  {t('dataops.removal.overwrites')}{' '}
                  {object.fields
                    .map((f) =>
                      t(
                        f.method === 'fake' ? 'dataops.removal.madeUp' : 'dataops.removal.emptied',
                        {
                          field: f.label,
                        },
                      ),
                    )
                    .join(', ')}
                </p>
              ) : (
                <p className="text-text-secondary">{t('dataops.removal.nothingToOverwrite')}</p>
              )}
              {object.kept && object.kept.length > 0 && (
                <p className="text-status-warning" data-testid="removal-plan-kept">
                  {t('dataops.removal.kept')} {object.kept.map((f) => f.label).join(', ')}
                </p>
              )}
              {object.optOuts && object.optOuts.length > 0 && (
                <p className="text-text-secondary" data-testid="removal-plan-opt-outs">
                  {t('dataops.removal.optOuts', {
                    fields: object.optOuts.map((f) => f.label).join(', '),
                  })}
                </p>
              )}
              {(object.fields ?? []).some((f) => f.orgClassification) && (
                <p className="text-text-secondary" data-testid="removal-plan-classified">
                  {t('dataops.removal.classified')}{' '}
                  {(object.fields ?? [])
                    .flatMap((f) =>
                      f.orgClassification
                        ? [`${f.label} (${orgClassificationLabel(f.orgClassification)})`]
                        : [],
                    )
                    .join(', ')}
                </p>
              )}
              {object.hiddenClassified && object.hiddenClassified.length > 0 && (
                <p className="text-status-warning" data-testid="removal-plan-hidden-classified">
                  {t('dataops.removal.hiddenClassified', {
                    fields: object.hiddenClassified
                      .map(
                        (f) => `${f.fieldApiName} (${orgClassificationLabel(f.orgClassification)})`,
                      )
                      .join(', '),
                  })}
                </p>
              )}
              {object.classificationError && (
                <p className="text-status-warning" data-testid="removal-plan-classification-unread">
                  {t('dataops.removal.classificationUnread', {
                    message: objectReasonWords(object.classificationError, t),
                  })}
                </p>
              )}
            </>
          ) : (
            <>
              {((object.blocking?.length ?? 0) > 0 || object.activated !== undefined) && (
                <Holders object={object} onTake={onTakeHolders} fitting={holdersFitting} />
              )}
              {object.blockingUncounted && object.blockingUncounted.length > 0 && (
                <p className="text-status-warning" data-testid="removal-plan-holders-uncounted">
                  {t('dataops.removal.holdersUncounted', {
                    objects: object.blockingUncounted.join(', '),
                  })}
                </p>
              )}
              {object.related && object.related.length > 0 ? (
                <p className="text-status-warning" data-testid="removal-plan-related">
                  {t('dataops.removal.related')}{' '}
                  {object.related
                    .map((r) =>
                      t('dataops.removal.relatedRecords', {
                        count: r.records,
                        formatted: number(r.records),
                        label: r.label,
                      }),
                    )
                    .join(', ')}
                </p>
              ) : (
                // Of records the org keeps, nothing goes along: said by what keeps them.
                object.records > (object.heldBack ?? 0) + (object.activated ?? 0) && (
                  <p className="text-text-secondary">{t('dataops.removal.noRelated')}</p>
                )
              )}
              {object.uncounted && object.uncounted.length > 0 && (
                <p className="text-text-secondary" data-testid="removal-plan-uncounted">
                  {t('dataops.removal.uncounted')} {object.uncounted.join(', ')}
                </p>
              )}
              {/* What goes along runs none of its delete automation: on a
                  scratch org, a task deleted with its contact, and contacts
                  deleted with their account, ran neither the before delete
                  flow nor the delete trigger of their object, each of which
                  ran on their own delete. */}
              {((object.related?.length ?? 0) > 0 || (object.uncounted?.length ?? 0) > 0) && (
                <p className="text-text-secondary" data-testid="removal-plan-along-automation">
                  {t('dataops.removal.alongAutomation')}
                </p>
              )}
            </>
          )}
        </li>
      ))}
    </ul>
  );
};

/** Props for {@link RemovalOutcomeView}. */
export interface RemovalOutcomeViewProps {
  mode: SubjectEraseMode;
  outcome: RemovalOutcome;
  /** The plan it ran: what it left is told from it, the fields hidden from the user and what the person chose. */
  plan?: readonly RemovalPlanObject[];
}

/** The fields the org classifies that a plan leaves, hidden from the user it runs as. */
export function classifiedLeft(plan: readonly RemovalPlanObject[] | undefined): number {
  return (plan ?? []).reduce((sum, object) => sum + (object.hiddenClassified?.length ?? 0), 0);
}

/** The code of a delete the org refused for what depends on the record, or by its automation. */
const ORG_KEPT = /^DELETE_FAILED\b/;

/**
 * One record left, named by its Id, and why: in the interface language where
 * SandForge wrote it, or the org's own words, given as the org's.
 */
function refusedRecordText(error: RemovalOutcome['errors'][number], t: Translate): string {
  const record = [error.objectApiName, error.recordId].filter(Boolean).join(' ');
  const known = dataOpsReasonWords(error.message, t) ?? readRefusedWords(error.message, t);
  if (known !== undefined) return `${withColon(record)} ${known}`;
  const said = removalReasonText(error.message, t);
  return said === error.message
    ? t('dataops.removal.orgAnswered', { record, said })
    : `${withColon(record)} ${said}`;
}

/** What an erasure or a delete did, and what the org said about the records it refused. */
export const RemovalOutcomeView: React.FC<RemovalOutcomeViewProps> = ({ mode, outcome, plan }) => {
  const { t } = useTranslation();
  const number = (n: number): string => formatNumber(n);
  const left = mode === 'anonymize' ? classifiedLeft(plan) : 0;
  const choices = (mode === 'anonymize' ? (plan ?? []) : []).flatMap((object) =>
    (object.optOuts ?? []).map((field) => `${withColon(object.label)} ${field.label}`),
  );
  // The org kept a record it was asked to delete: for what depends on it, or by its automation.
  const kept = mode === 'delete' && outcome.errors.some(({ message }) => ORG_KEPT.test(message));
  const card = useOutcomeFocus<HTMLDivElement>(outcome);
  return (
    <div
      ref={card}
      tabIndex={-1}
      className="flex flex-col gap-1 text-xs focus:outline-hidden"
      role="status"
      data-testid="removal-outcome"
    >
      <p className={outcome.failed > 0 ? 'text-status-warning' : 'text-status-success'}>
        {t(mode === 'delete' ? 'dataops.removal.deleted' : 'dataops.removal.overwritten', {
          count: outcome.done,
          formatted: number(outcome.done),
        })}
        {/* An erased record the org refused a field of is overwritten but for that field. */}
        {outcome.failed > 0 &&
          ` ${t(mode === 'delete' ? 'dataops.removal.refusedByOrg' : 'dataops.removal.notWhole', {
            count: outcome.failed,
            formatted: number(outcome.failed),
          })}`}
      </p>
      {left > 0 && (
        <p className="text-status-warning" data-testid="removal-outcome-classified-left">
          {t('dataops.removal.classifiedLeft', { count: left, formatted: number(left) })}
        </p>
      )}
      {choices.length > 0 && (
        <p className="text-text-secondary" data-testid="removal-outcome-opt-outs">
          {t('dataops.removal.optOuts', { fields: choices.join(', ') })}
        </p>
      )}
      {kept && (
        <p className="text-text-primary" data-testid="removal-outcome-kept">
          {t('dataops.removal.keptByOrg')}
        </p>
      )}
      {outcome.errors.length > 0 && (
        <ul
          className="flex flex-col gap-0.5 text-text-secondary"
          data-testid="removal-outcome-errors"
        >
          {outcome.errors.map((error, index) => (
            <li key={`${error.objectApiName}-${index}`}>{refusedRecordText(error, t)}</li>
          ))}
        </ul>
      )}
    </div>
  );
};

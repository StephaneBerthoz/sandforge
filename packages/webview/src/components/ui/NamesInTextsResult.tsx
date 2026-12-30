import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { NamesInTexts } from '@sandforge/shared';
import { cn } from '../../theme';
import { formatNumber } from '../../utils/formatters';

/** Props for {@link NamesInTextsLines} and {@link NamesInTextsResult}. */
export interface NamesInTextsProps {
  /** The names the run read its texts for: counts and object names. */
  report: NamesInTexts;
  /** The run was a simulation: it says what a real run would do. */
  simulation?: boolean;
  /** The run read its texts of one line alone, the long ones replaced whole. */
  oneLineOnly?: boolean;
}

/** Whether the names of an object were not read for a field its user does not see. */
const isHidden = ({ code }: NonNullable<NamesInTexts['unread']>[number]): boolean =>
  code === 'INVALID_FIELD';

/**
 * What a run that anonymizes everything read its texts for besides the values
 * of their own record: how many people and companies of the run, or of whole
 * tables of the source where the report says so, that no user was looked for
 * where the run keeps the same owners, how many of them the texts about their
 * own message alone were read for, and, as
 * warnings, the names it does not hold — past those it keeps, or refused by
 * the org — which a text may still name, and the texts a sync did not write
 * for that, with what writes them.
 */
export const NamesInTextsLines: React.FC<NamesInTextsProps> = ({
  report,
  simulation = false,
  oneLineOnly = false,
}) => {
  const { t } = useTranslation();
  const counts = {
    people: t('runResults.namesInTexts.people', { count: report.people }),
    companies: t('runResults.namesInTexts.companies', { count: report.companies }),
  };
  const unread = report.unread ?? [];
  // Set by a sync alone, which writes no text that may say one of the names not read.
  const { textsLeft } = report;
  // A delta run gives the access with what its next run does.
  const hidden = unread.filter((each) => isHidden(each) && each.next !== 'changed');
  return (
    <>
      <p data-testid="names-in-texts-read">
        {oneLineOnly
          ? t('runResults.namesInTexts.readOneLine', counts)
          : report.wholeTables
            ? t(
                simulation
                  ? 'runResults.namesInTexts.readTablesSimulated'
                  : 'runResults.namesInTexts.readTables',
                counts,
              )
            : t(
                simulation
                  ? 'runResults.namesInTexts.readSimulated'
                  : 'runResults.namesInTexts.read',
                counts,
              )}
      </p>
      {report.ownersKept && (
        <p data-testid="names-in-texts-owners-kept">{t('runResults.namesInTexts.ownersKept')}</p>
      )}
      {report.requests !== undefined && (
        <p data-testid="names-in-texts-requests">
          {t('runResults.namesInTexts.requests', { count: report.requests })}
        </p>
      )}
      {report.sendersApart !== undefined && report.sendersApart > 0 && (
        <p data-testid="names-in-texts-senders-apart">
          {t('runResults.namesInTexts.sendersApart', {
            count: report.sendersApart,
            formatted: formatNumber(report.sendersApart),
          })}
        </p>
      )}
      {report.past && (
        <p className="text-status-warning" data-testid="names-in-texts-past">
          {t('runResults.namesInTexts.past', { formatted: formatNumber(report.past.most) })}
        </p>
      )}
      {unread.length > 0 && (
        <p className="text-status-warning" data-testid="names-in-texts-unread">
          {t(
            textsLeft === undefined
              ? 'runResults.namesInTexts.unread'
              : 'runResults.namesInTexts.unreadNotWritten',
            {
              objects: unread
                .map(({ objectApiName, code }) => `${objectApiName} (${code})`)
                .join(', '),
            },
          )}
        </p>
      )}
      {hidden.length > 0 && (
        <p data-testid="names-in-texts-hidden">
          {[
            t('runResults.namesInTexts.hidden', {
              objects: hidden.map(({ objectApiName }) => objectApiName).join(', '),
            }),
            // The line on the texts not written gives the access itself.
            ...(textsLeft ? [] : [t('runResults.namesInTexts.hiddenAccess')]),
            ...(textsLeft === undefined && !simulation
              ? [t('runResults.namesInTexts.hiddenWritten')]
              : []),
          ].join(' ')}
        </p>
      )}
      {textsLeft !== undefined && textsLeft > 0 && (
        <p className="text-status-warning" data-testid="names-in-texts-left">
          {t(
            simulation
              ? 'runResults.namesInTexts.textsLeftSimulated'
              : 'runResults.namesInTexts.textsLeft',
            { count: textsLeft },
          )}
        </p>
      )}
      {textsLeft !== undefined &&
        textsLeft > 0 &&
        !simulation &&
        !unread.some(({ next }) => next !== undefined) && (
          <p data-testid="names-in-texts-next">{t('runResults.namesInTexts.textsLeftNext')}</p>
        )}
    </>
  );
};

/**
 * {@link NamesInTextsLines} as a block of a clone's results, whose
 * verification of the values finds a name left in a copy.
 */
export const NamesInTextsResult: React.FC<Omit<NamesInTextsProps, 'oneLineOnly'>> = ({
  report,
  simulation = false,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  const unread = report.unread ?? [];
  const partial = report.past !== undefined || unread.length > 0;
  // A verification reads what the user sees: a hidden name is in none.
  const verifiable = report.past !== undefined || !unread.every(isHidden);
  return (
    <section
      aria-labelledby={headingId}
      data-testid="names-in-texts"
      className={cn(
        'rounded-sm border px-4 py-2 text-xs text-text-secondary',
        partial ? 'border-status-warning/40' : 'border-subtle',
      )}
    >
      <h3 id={headingId} className="font-medium text-text-primary">
        {t('runResults.namesInTexts.title')}
      </h3>
      <div className="mt-0.5 flex flex-col gap-0.5">
        <NamesInTextsLines report={report} simulation={simulation} />
        {verifiable && !simulation && <p>{t('runResults.namesInTexts.verify')}</p>}
      </div>
    </section>
  );
};

import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  TIED_PAST_BOUND,
  type MaskingTiedObject,
  type MaskingTiedVerified,
} from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { RecordIds } from './RecordIds';

/** Why records were not read or counted, in the page's language: a refusal by its code. */
function useWhyUnread(): (code: string) => string {
  const { t } = useTranslation();
  return (code) => (code === TIED_PAST_BOUND ? t('dataops.tied.pastBound') : code);
}

/**
 * What takes away what the records tied to those masked hold: a masking of
 * every object in one run, which finds in their texts the names of the people
 * it masks; and for the emails, which no one changes, what is left to do.
 */
const Ways: React.FC<{
  objects: ReadonlyArray<{ objectApiName: string; neverChanged?: true }>;
  /**
   * Of a run that ended, whether it kept the values it wrote over: the people
   * it masked have another name by now, found nowhere until they are put back.
   */
  kept?: boolean | undefined;
}> = ({ objects, kept }) => {
  const { t } = useTranslation();
  const maskable = objects.filter((one) => !one.neverChanged).map((one) => one.objectApiName);
  return (
    <>
      {maskable.length > 0 &&
        ` ${t(kept === false ? 'dataops.tied.noCopy' : 'dataops.tied.together', {
          name: t('dataops.automatic.name'),
          objects: maskable.join(', '),
        })}`}
      {maskable.length > 0 && kept && ` ${t('dataops.tied.restoreFirst')}`}
      {objects.some((one) => one.neverChanged) &&
        ` ${t('dataops.tied.emails', { tab: t('dataops.emptying') })}`}
    </>
  );
};

/** Whether records of it are known to be there, and not only not counted. */
const isThere = ({ records }: MaskingTiedObject): boolean => records !== null && records > 0;

/** Props of {@link TiedRecords}. */
export interface TiedRecordsProps {
  tied: readonly MaskingTiedObject[] | undefined;
  /** Of a run that ended, whether it kept the values it wrote over; unset for the one Apply would start. */
  kept?: boolean | undefined;
  testId: string;
}

/**
 * The records of other objects tied to those a masking masks — the tasks and
 * the events of these people, their cases, their emails —, which it is not
 * asked for and which keep what they hold: said before Apply and once the run
 * ended, with what masks them.
 */
export const TiedRecords: React.FC<TiedRecordsProps> = ({ tied, kept, testId }) => {
  const { t } = useTranslation();
  const whyUnread = useWhyUnread();
  if (tied === undefined || tied.length === 0) return null;
  const counts = tied.map(({ objectApiName: object, records, atLeast, unread }) => {
    const why = whyUnread(unread ?? 'READ_REFUSED');
    if (records === null) return t('dataops.tied.notCounted', { object, why });
    // None found of those counted, and others that were not.
    if (records === 0) return t('dataops.tied.notCountedWhole', { object, why });
    const formatted = formatNumber(records);
    if (unread !== undefined) return t('dataops.tied.countedInPart', { formatted, object, why });
    return t(atLeast ? 'dataops.tied.atLeast' : 'dataops.tied.counted', { formatted, object });
  });
  return (
    <p className="text-xs text-status-warning" data-testid={testId}>
      {t(tied.some(isThere) ? 'dataops.tied.notMasked' : 'dataops.tied.mayHold', {
        counts: counts.join(', '),
      })}
      <Ways objects={tied.filter(isThere)} kept={kept} />
    </p>
  );
};

/**
 * What a verification read of them: how many still hold a name, an address or
 * a number the masking took away, object by object and field by field, with the
 * Ids of their records to open; never the value. The verdict does not count
 * them: the masking was not asked for them.
 */
export const TiedRecordsFound: React.FC<{
  tied: readonly MaskingTiedVerified[] | undefined;
  /** The org the records open in, as the page names it. */
  org: string;
  onOpen: (recordId: string) => void;
}> = ({ tied, org, onOpen }) => {
  const { t } = useTranslation();
  const whyUnread = useWhyUnread();
  if (tied === undefined) return null;
  if (tied.length === 0) {
    return (
      <p className="text-text-secondary" data-testid="masking-verify-tied-none">
        {t('dataops.tied.found.none')}
      </p>
    );
  }
  const holding = tied.filter((one) => one.holding > 0);
  return (
    <div className="flex flex-col gap-0.5" data-testid="masking-verify-tied">
      <p className="font-medium">{t('dataops.tied.found.title')}</p>
      {tied.map((one) => (
        <div key={one.objectApiName} data-testid={`masking-verify-tied-${one.objectApiName}`}>
          <p className={one.holding > 0 ? 'text-status-warning' : 'text-text-secondary'}>
            {t('dataops.tied.found.object', {
              object: one.objectApiName,
              read: formatNumber(one.read),
              holding: formatNumber(one.holding),
            })}
          </p>
          {one.unread !== undefined && (
            <p className="text-status-warning">
              {t('dataops.tied.found.unread', {
                object: one.objectApiName,
                why: whyUnread(one.unread),
              })}
            </p>
          )}
          {one.fields.map((field) => (
            <div key={`${field.fieldApiName}-${field.as}`}>
              <p>
                {t('dataops.verify.elsewhere', {
                  count: field.records,
                  formatted: formatNumber(field.records),
                  object: one.objectApiName,
                  field: field.fieldApiName,
                  as: t(`dataops.verify.as.${field.as}`),
                })}
              </p>
              <RecordIds
                ids={field.ids}
                count={field.records}
                object={one.objectApiName}
                org={org}
                onOpen={onOpen}
              />
            </div>
          ))}
          {(one.toReadAgain ?? []).map((again) => (
            <div key={`${again.fieldApiName}-again`}>
              <p className="text-text-secondary">
                {t('dataops.verify.mayBeName', {
                  count: again.records,
                  formatted: formatNumber(again.records),
                  object: one.objectApiName,
                  field: again.fieldApiName,
                })}
              </p>
              <RecordIds
                ids={again.ids}
                count={again.records}
                object={one.objectApiName}
                org={org}
                onOpen={onOpen}
              />
            </div>
          ))}
        </div>
      ))}
      {holding.length > 0 && (
        <p className="text-text-secondary">
          <Ways objects={holding} kept />
        </p>
      )}
    </div>
  );
};

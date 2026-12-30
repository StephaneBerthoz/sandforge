import React from 'react';
import { useTranslation } from 'react-i18next';
import { PAST_THE_NAMES_HELD, type MaskingPeopleNotRead } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** Props for {@link PeopleNotRead}. */
export interface PeopleNotReadProps {
  people: readonly MaskingPeopleNotRead[];
  /** Test id of each line that says some. */
  testId: string;
}

/**
 * The people a verification looked for in no text, their names not having
 * been read, or being past those it holds: how many, of which object, the
 * records that point at them, and what to do of those the org did not give.
 * Nothing where every name was read.
 */
export const PeopleNotRead: React.FC<PeopleNotReadProps> = ({ people: notRead, testId }) => {
  const { t } = useTranslation();
  if (notRead.length === 0) return null;
  return (
    <>
      {notRead.map(({ objectApiName, code, people, from }) => (
        <p
          key={`${objectApiName} ${code} ${String(people === undefined)}`}
          className="text-status-warning"
          data-testid={testId}
        >
          {people === undefined
            ? t('maskingVerify.peopleNotReadThrough', {
                object: objectApiName,
                from: from.join(', '),
                code,
              })
            : t(
                code === PAST_THE_NAMES_HELD
                  ? 'maskingVerify.peopleNotHeld'
                  : 'maskingVerify.peopleNotRead',
                {
                  count: people,
                  formatted: formatNumber(people),
                  object: objectApiName,
                  from: from.join(', '),
                  code,
                },
              )}
        </p>
      ))}
      {notRead.some(({ mayPass }) => mayPass) && (
        <p className="text-text-secondary">{t('maskingVerify.peopleNotReadAgain')}</p>
      )}
      {notRead.some(({ code, mayPass }) => code !== PAST_THE_NAMES_HELD && !mayPass) && (
        <p className="text-text-secondary">{t('maskingVerify.peopleNotReadNext')}</p>
      )}
    </>
  );
};

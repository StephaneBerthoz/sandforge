import React from 'react';
import { useTranslation } from 'react-i18next';
import type {
  AutopilotOneLineTexts,
  ForgeFieldsAnonymized,
  HeldInKeys,
  NamesInTexts,
} from '@sandforge/shared';
import { HeldInKeysLines } from '../../components/ui/HeldInKeysResult';
import { NamesInTextsLines } from '../../components/ui/NamesInTextsResult';
import { formatNumber } from '../../utils/formatters';

type FieldsByObject = readonly ForgeFieldsAnonymized[];

/** How many text fields of one line, over every object. */
const countOf = (texts: FieldsByObject): number =>
  texts.reduce((sum, { fields }) => sum + fields.length, 0);

/** The fields, by object, folded: a plan of thirty objects has hundreds. */
const FieldsList: React.FC<{ texts: FieldsByObject; testId: string }> = ({ texts, testId }) => {
  const { t } = useTranslation();
  if (texts.length === 0) return null;
  return (
    <details data-testid={testId}>
      <summary className="cursor-pointer">{t('autopilot.texts.fields')}</summary>
      <ul className="flex flex-col gap-0.5 pl-3">
        {texts.map(({ objectApiName, fields }) => (
          <li key={objectApiName} className="wrap-anywhere">
            {objectApiName}: {fields.join(', ')}
          </li>
        ))}
      </ul>
    </details>
  );
};

/**
 * What a plan that anonymizes everything says before Run of its texts of one
 * line: how many fields its run reads for the personal data in them, whose
 * names it reads first and what that takes of the source, what stays, that it
 * copies more people or companies than it keeps the names of, and the names it
 * may not read, which would leave the run partial.
 */
export const OneLineTextsReview: React.FC<{ texts: AutopilotOneLineTexts }> = ({ texts }) => {
  const { t } = useTranslation();
  const count = countOf(texts.shortTexts);
  const unread = texts.unread ?? [];
  if (count === 0 && unread.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-2 p-3 rounded-sm border border-(--sf-border) bg-(--sf-bg-primary) text-xs text-text-secondary"
      data-testid="step4-one-line-texts"
    >
      <span className="text-sm font-medium text-text-primary">{t('autopilot.texts.title')}</span>
      {count > 0 && (
        <p>{t('autopilot.texts.planned', { count, formatted: formatNumber(count) })}</p>
      )}
      {texts.namesFrom.length > 0 && (
        <p data-testid="step4-one-line-texts-names">
          {t(texts.tiedNotCounted ? 'autopilot.texts.namesNotCounted' : 'autopilot.texts.names', {
            count: texts.requests,
            formatted: formatNumber(texts.requests),
            objects: texts.namesFrom
              .map(({ objectApiName, records }) => `${objectApiName} (${formatNumber(records)})`)
              .join(', '),
          })}
        </p>
      )}
      <p>{t('autopilot.texts.stays')}</p>
      {texts.past && (
        <p className="text-status-warning" data-testid="step4-one-line-texts-past">
          {t('autopilot.texts.past', { formatted: formatNumber(texts.past.most) })}
        </p>
      )}
      {unread.length > 0 && (
        <p className="text-status-warning" data-testid="step4-one-line-texts-unread">
          {t('autopilot.texts.unread', {
            objects: unread.map(({ objectApiName }) => objectApiName).join(', '),
          })}
        </p>
      )}
      <FieldsList texts={texts.shortTexts} testId="step4-one-line-texts-fields" />
    </div>
  );
};

/**
 * The same once the run ended: the fields it read, the names it read them
 * for, those it could not read, which a text it wrote may still say, and the
 * keys it wrote as read that hold personal data.
 */
export const OneLineTextsResult: React.FC<{
  shortTexts?: FieldsByObject;
  names?: NamesInTexts;
  heldInKeys?: HeldInKeys;
}> = ({ shortTexts = [], names, heldInKeys }) => {
  const { t } = useTranslation();
  const count = countOf(shortTexts);
  if (count === 0 && names === undefined && heldInKeys === undefined) return null;
  return (
    <div
      className="flex flex-col gap-1 px-4 py-2 text-xs text-text-secondary border-b border-(--sf-border)"
      data-testid="control-one-line-texts"
    >
      <p className="text-text-primary">{t('autopilot.texts.title')}</p>
      {count > 0 && <p>{t('autopilot.texts.read', { count, formatted: formatNumber(count) })}</p>}
      {names && <NamesInTextsLines report={names} oneLineOnly />}
      {heldInKeys && (
        <>
          <p className="text-text-primary">{t('runResults.heldInKeys.title')}</p>
          <HeldInKeysLines held={heldInKeys} />
        </>
      )}
      <FieldsList texts={shortTexts} testId="control-one-line-texts-fields" />
    </div>
  );
};

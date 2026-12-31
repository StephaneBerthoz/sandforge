import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  DataOpsAutomationObject,
  SubjectEraseMode,
  SubjectTextField,
  SubjectTextLeft,
  SubjectTexts,
} from '@sandforge/shared';
import { semicolon } from '../../i18n/typography';
import { formatNumber } from '../../utils/formatters';
import type { Translate } from '../../utils/refusalSentences';
import { objectReasonWords } from './dataOpsRefusal';

/** The texts an erasure leaves are said by why, in this order. */
const LEFT: Readonly<Record<SubjectTextLeft, string>> = {
  readOnly: 'dataops.dsr.texts.left.readOnly',
  sentEmail: 'dataops.dsr.texts.left.sentEmail',
  key: 'dataops.dsr.texts.left.key',
  anotherPerson: 'dataops.dsr.texts.left.anotherPerson',
  refused: 'dataops.dsr.texts.left.refused',
  notReached: 'dataops.dsr.texts.left.notReached',
  unsure: 'dataops.dsr.texts.left.unsure',
  mayBeTheirs: 'dataops.dsr.texts.left.mayBeTheirs',
};

/** Texts, each by its object, its field and how many records say it. */
function named(texts: readonly SubjectTextField[], t: Translate): string {
  return texts
    .map((text) =>
      t('dataops.dsr.texts.field', {
        object: text.objectLabel,
        field: text.fieldLabel,
        count: text.records,
        formatted: formatNumber(text.records),
      }),
    )
    .join(semicolon());
}

/** What is cut of the texts, what is left in them, and what was not read of them. */
const Left: React.FC<{ texts: SubjectTexts; testId: string }> = ({ texts, testId }) => {
  const { t } = useTranslation();
  const many = texts.unread.filter(({ why }) => why === 'many');
  const refused = texts.unread.filter(({ why }) => why === 'refused');
  return (
    <>
      {(texts.cut?.length ?? 0) > 0 && (
        <p className="text-status-warning" data-testid={`${testId}-cut`}>
          {t('dataops.dsr.texts.cut', { fields: named(texts.cut ?? [], t) })}
        </p>
      )}
      {(Object.keys(LEFT) as SubjectTextLeft[]).map((why) => {
        const some = texts.left.filter((text) => text.why === why);
        return some.length === 0 ? null : (
          <p key={why} className="text-status-warning" data-testid={`${testId}-left-${why}`}>
            {t(LEFT[why], { fields: named(some, t) })}
          </p>
        );
      })}
      {many.length > 0 && (
        <p className="text-status-warning" data-testid={`${testId}-many`}>
          {t('dataops.dsr.texts.many', {
            objects: many.map(({ objectLabel }) => objectLabel).join(', '),
          })}
        </p>
      )}
      {refused.length > 0 && (
        <p className="text-status-warning" data-testid={`${testId}-unread`}>
          {t('dataops.dsr.texts.unread', {
            objects: refused
              .map(({ objectLabel, reason }) =>
                reason ? `${objectLabel} (${objectReasonWords(reason, t)})` : objectLabel,
              )
              .join(semicolon()),
          })}
        </p>
      )}
    </>
  );
};

/** Props for {@link SubjectTextsNotice}. */
export interface SubjectTextsNoticeProps {
  mode: SubjectEraseMode;
  /** What the review found; nothing shown without any. */
  texts: SubjectTexts | undefined;
  /** Of a delete, whether the person is taken out of them first: its box, when offered. */
  replaces?: boolean;
  onReplacesChange?: (replaces: boolean) => void;
  testId: string;
}

/**
 * What the texts of an org say of the person before an erasure: those it takes
 * them out of, those it leaves and why, and, for a delete, the box that has
 * them taken out of the texts of the records that stay.
 */
export const SubjectTextsNotice: React.FC<SubjectTextsNoticeProps> = ({
  mode,
  texts,
  replaces = false,
  onReplacesChange,
  testId,
}) => {
  const { t } = useTranslation();
  const hintId = useId();
  if (!texts) return null;
  const inPlace = mode === 'anonymize';
  return (
    <div className="flex flex-col gap-1 text-xs" data-testid={testId}>
      <p className="font-medium text-text-primary">{t('dataops.dsr.texts.title')}</p>
      {texts.replaced.length > 0 && (
        <p
          className={inPlace ? 'text-text-primary' : 'text-status-warning'}
          data-testid={`${testId}-replaced`}
        >
          {t(inPlace ? 'dataops.dsr.texts.replaces' : 'dataops.dsr.texts.stays', {
            fields: named(texts.replaced, t),
          })}
        </p>
      )}
      <Left texts={texts} testId={testId} />
      <p className="text-text-secondary">{t('dataops.dsr.texts.scope')}</p>
      {!inPlace && texts.replaced.length > 0 && onReplacesChange && (
        <div className="flex flex-col gap-1">
          <label className="flex items-start gap-2 text-text-primary">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={replaces}
              onChange={(e) => onReplacesChange(e.target.checked)}
              aria-describedby={hintId}
              data-testid={`${testId}-replace`}
            />
            {t('dataops.dsr.texts.replace')}
          </label>
          <p id={hintId} className="pl-6 text-text-secondary">
            {t('dataops.dsr.texts.replaceHint')}
          </p>
        </div>
      )}
    </div>
  );
};

/** What an erasure did with the texts that name the person, and what still says something of them. */
export const SubjectTextsResult: React.FC<{ texts: SubjectTexts | undefined; testId: string }> = ({
  texts,
  testId,
}) => {
  const { t } = useTranslation();
  if (!texts) return null;
  const written = texts.wrote?.done ?? 0;
  return (
    <div className="flex flex-col gap-1 text-xs" role="status" data-testid={testId}>
      <p className="font-medium text-text-primary">{t('dataops.dsr.texts.title')}</p>
      {texts.replaced.length > 0 && (
        <p
          className={texts.asked ? 'text-status-success' : 'text-status-warning'}
          data-testid={`${testId}-replaced`}
        >
          {t(texts.asked ? 'dataops.dsr.texts.replacedDone' : 'dataops.dsr.texts.stayed', {
            fields: named(texts.replaced, t),
          })}
        </p>
      )}
      {written > 0 && (
        <p className="text-text-secondary" data-testid={`${testId}-wrote`}>
          {t('dataops.dsr.texts.wrote', { count: written, formatted: formatNumber(written) })}
        </p>
      )}
      <Left texts={texts} testId={testId} />
    </div>
  );
};

/**
 * The records an erasure writes itself, with those whose texts it writes over
 * once its box is ticked: what the org's automation is read on.
 */
export function withTheirTexts(
  written: readonly DataOpsAutomationObject[],
  texts: SubjectTexts | undefined,
  replaces: boolean,
): DataOpsAutomationObject[] {
  if (!replaces || !texts) return [...written];
  return [...written, ...texts.writes.map((object) => ({ ...object, writesOver: true }))];
}

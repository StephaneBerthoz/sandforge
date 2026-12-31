import React from 'react';
import { useTranslation } from 'react-i18next';
import { personalFieldsFirst } from '@sandforge/shared';
import type { ForgeCopiedAsRead } from '@sandforge/shared';
import { colon, semicolon } from '../../i18n/typography';

/** Props for {@link CopiedAsReadBefore}. */
export interface CopiedAsReadBeforeProps {
  /** What the part of the run before this one left (`ForgeExecutionResult.copiedAsReadBefore`). */
  copied: ForgeCopiedAsRead | undefined;
}

/**
 * Of a run that took another up, the personal fields the records written
 * before it hold as the source does, by object, and how to put them right.
 * Nothing of a run whose first part left none.
 */
export const CopiedAsReadBefore: React.FC<CopiedAsReadBeforeProps> = ({ copied }) => {
  const { t } = useTranslation();
  if (!copied) return null;
  return (
    <div
      data-testid="forge-copied-as-read-before"
      className="flex flex-col gap-1.5 rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-xs text-text-primary"
    >
      <p>{t(copied.unsure ? 'forgeRun.copiedBefore.leadUnsure' : 'forgeRun.copiedBefore.lead')}</p>
      <ul className="list-disc pl-4">
        {copied.objects.map(({ objectApiName, fields, empty }) => (
          <li key={objectApiName} className="wrap-break-word">
            <span className="font-mono">{objectApiName}</span>
            {colon()}
            {fields.length > 0 ? (
              <>
                <span className="font-mono">{personalFieldsFirst(fields, empty).join(', ')}</span>
                {copied.notRead?.includes(objectApiName) &&
                  `${semicolon()}${t('forgeRun.copiedBefore.othersNotRead')}`}
              </>
            ) : (
              t('forgeRun.copiedBefore.notRead')
            )}
          </li>
        ))}
      </ul>
      {copied.mayBeUnticked && <p>{t('forgeRun.copiedBefore.mayBeUnticked')}</p>}
      <p>{t('forgeRun.copiedBefore.putRight')}</p>
    </div>
  );
};

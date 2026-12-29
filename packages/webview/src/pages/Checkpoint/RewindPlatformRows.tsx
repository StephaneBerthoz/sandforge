import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { formatNumber } from '../../utils/formatters';
import { DUPLICATE_SET_OBJECT, POST_OBJECT, type OutsideLine } from './rewindPreviewFacts';

/** Props for what Salesforce wrote of its own about the records a rewind deletes. */
interface RewindPlatformRowsProps {
  lines: OutsideLine[];
  /** The rewind keeps some of those records for what hangs from them: what was written about them stays. */
  keeps: boolean;
}

/**
 * What Salesforce wrote of its own, outside the checkpoint, about the records
 * a rewind deletes: the posts of their creation and changes, and the reports
 * of the org's duplicate rules. It goes with them, and has no box to tick.
 */
export const RewindPlatformRows: React.FC<RewindPlatformRowsProps> = ({ lines, keeps }) => {
  const { t } = useTranslation();
  const headingId = useId();
  if (lines.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-1.5"
      data-testid="checkpoint-preview-platform-rows"
    >
      <h3 id={headingId} className="text-sm font-semibold">
        {t('checkpoint.preview.platformRows.title')}
      </h3>
      <ul className="ml-4 list-disc">
        {lines.map((line) => {
          const said = {
            count: line.count,
            formatted: formatNumber(line.count),
            parents: t('checkpoint.preview.outside.parents', {
              count: line.parents,
              formatted: formatNumber(line.parents),
              object: line.objectApiName,
            }),
          };
          return (
            <li
              key={`${line.objectApiName}-${line.outside}`}
              data-testid={`checkpoint-preview-platform-rows-${line.objectApiName}-${line.outside}`}
            >
              {line.outside === DUPLICATE_SET_OBJECT
                ? t('checkpoint.preview.outside.duplicateSets', said)
                : line.outside === POST_OBJECT
                  ? t('checkpoint.preview.platformRows.posts', said)
                  : t('checkpoint.preview.platformRows.line', { ...said, object: line.outside })}
            </li>
          );
        })}
      </ul>
      <p className="text-text-secondary">
        {t(
          keeps ? 'checkpoint.preview.platformRows.keeps' : 'checkpoint.preview.platformRows.goes',
        )}
      </p>
    </section>
  );
};

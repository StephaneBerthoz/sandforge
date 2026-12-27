import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { RewindWrittenOver } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** The Ids a line names at most. */
const IDS_SHOWN = 3;

/** Props for {@link WrittenOver}. */
export interface WrittenOverProps {
  writtenOver: readonly RewindWrittenOver[];
  orgName: string;
  /** The names of the users the confirmed preview read, by Id. */
  userNames: Readonly<Record<string, string>>;
}

/**
 * What someone changed in the second before the rewind wrote the record,
 * object by object and by whom, as the org's field history tells: the rewind
 * may have written over it, and that history shows what it was.
 */
export const WrittenOver: React.FC<WrittenOverProps> = ({ writtenOver, orgName, userNames }) => {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-1"
      data-testid="checkpoint-result-written-over"
    >
      <h3 id={headingId} className="text-xs font-semibold">
        {t('checkpoint.result.writtenOver.title')}
      </h3>
      <ul className="ml-4 list-disc">
        {writtenOver.map(({ objectApiName, by, byName, count, ids }) => (
          <li
            key={`${objectApiName}-${by}`}
            data-testid={`checkpoint-result-written-over-${objectApiName}`}
          >
            {t('checkpoint.result.writtenOver.line', {
              count,
              formatted: formatNumber(count),
              object: objectApiName,
              user: byName ?? userNames[by] ?? by,
              ids: ids.slice(0, IDS_SHOWN).join(', ') + (count > IDS_SHOWN ? ', …' : ''),
            })}
          </li>
        ))}
      </ul>
      <p>{t('checkpoint.result.writtenOver.hint', { org: orgName })}</p>
    </section>
  );
};

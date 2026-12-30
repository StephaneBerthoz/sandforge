import React from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';

/** Props of {@link RecordIds}. */
export interface RecordIdsProps {
  ids: readonly string[] | undefined;
  count: number;
  /** The object of the records, and the org they are in, which each button names. */
  object: string;
  org: string;
  onOpen: (recordId: string) => void;
}

/**
 * Record Ids, the first ones when the host gave fewer than the records it
 * counted: each a button that has the host open the record in the org, named
 * for what it opens, as Forge's Id map opens the records a run created.
 */
export const RecordIds: React.FC<RecordIdsProps> = ({ ids, count, object, org, onOpen }) => {
  const { t } = useTranslation();
  if (!ids || ids.length === 0) return null;
  return (
    <p className="pl-4 font-mono text-[11px] text-text-secondary break-all select-text">
      {t(ids.length < count ? 'dataops.verify.idsFirst' : 'dataops.verify.ids')}{' '}
      {ids.map((id, at) => (
        <React.Fragment key={id}>
          {at > 0 && ', '}
          <button
            type="button"
            onClick={() => onOpen(id)}
            aria-label={t('dataops.verify.openRecord', { object, id, org })}
            data-testid="masking-verify-open"
            className="inline-flex items-center gap-1 font-mono text-text-primary underline decoration-dotted underline-offset-2 hover:decoration-solid"
          >
            {id}
            <ExternalLink size={10} aria-hidden="true" className="shrink-0" />
          </button>
        </React.Fragment>
      ))}
    </p>
  );
};

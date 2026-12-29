import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { keptByUser, type UndoKeptRecords } from '@sandforge/shared';

/** The Ids a line names at most. */
const IDS_SHOWN = 5;

/** Props for {@link KeptAsChanged}. */
export interface KeptAsChangedProps {
  kept: readonly UndoKeptRecords[];
  orgName: string;
  /** The names of the users the undo's result gives, by Id. */
  userNames: Readonly<Record<string, string>>;
}

/**
 * The records an undo left as someone changed them since the rewind, object
 * by object and by who last changed them: their count, above, says how many.
 * An undo takes none of them, so they are named, to be looked at in the org.
 */
export const KeptAsChanged: React.FC<KeptAsChangedProps> = ({ kept, orgName, userNames }) => {
  const { t } = useTranslation();
  const headingId = useId();
  /** The objects it left more of than it names. */
  const unnamed = new Set(
    kept.filter((o) => o.count > o.records.length).map((o) => o.objectApiName),
  );
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-1"
      data-testid="checkpoint-result-kept"
    >
      <h3 id={headingId} className="text-xs font-semibold">
        {t('checkpoint.result.undo.kept.title')}
      </h3>
      <ul className="ml-4 list-disc">
        {keptByUser(kept).map(({ objectApiName, by, ids }) => {
          const more = ids.length > IDS_SHOWN || unnamed.has(objectApiName);
          const shown = ids.slice(0, IDS_SHOWN).join(', ') + (more ? ', …' : '');
          return (
            <li
              key={`${objectApiName}-${by ?? ''}`}
              data-testid={`checkpoint-result-kept-${objectApiName}`}
            >
              {by === undefined
                ? t('checkpoint.result.undo.kept.lineUnknown', {
                    object: objectApiName,
                    org: orgName,
                    ids: shown,
                  })
                : t('checkpoint.result.undo.kept.line', {
                    object: objectApiName,
                    user: userNames[by] ?? by,
                    ids: shown,
                  })}
            </li>
          );
        })}
      </ul>
      <p>{t('checkpoint.result.undo.kept.hint', { org: orgName })}</p>
    </section>
  );
};

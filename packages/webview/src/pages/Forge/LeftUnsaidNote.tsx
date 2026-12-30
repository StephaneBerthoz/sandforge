import React from 'react';
import { useTranslation } from 'react-i18next';
import { useForgeStore } from '../../stores/useForgeStore';
import { withColon } from '../../i18n/typography';

/** Past this many fields, they are listed by object, folded: a run that selected none left them all. */
const NAMED_IN_LINE = 12;

/**
 * Names the personal fields the last run left as they are without saying
 * whether someone had unticked them, which this run, taking its graph again,
 * anonymizes: whoever wants one copied unticks it. Nothing once none of them
 * is left to say.
 */
export const LeftUnsaidNote: React.FC = () => {
  const { t } = useTranslation();
  const unsaid = useForgeStore((s) => s.leftUnsaid);
  const graph = useForgeStore((s) => s.graph);
  const anonymizes = useForgeStore((s) => s.config?.anonymizePII === true);
  if (!unsaid || !graph || !anonymizes) return null;
  const objects = graph.nodes.flatMap(({ objectApiName, included, piiFields, anonymizeFields }) => {
    // Named by no read yet, a field is anonymized as the run writes.
    const fields = (included ? (unsaid[objectApiName] ?? []) : []).filter(
      (field) => anonymizeFields.includes(field) || !piiFields.includes(field),
    );
    return fields.length > 0 ? [{ objectApiName, fields }] : [];
  });
  const names = objects.flatMap(({ objectApiName, fields }) =>
    fields.map((field) => `${objectApiName}.${field}`),
  );
  if (names.length === 0) return null;
  return (
    <div data-testid="forge-left-unsaid" className="text-sm text-text-secondary wrap-break-word">
      {t('forgeRun.review.leftUnsaid')}{' '}
      {names.length <= NAMED_IN_LINE ? (
        <span className="font-mono">{names.join(', ')}</span>
      ) : (
        <details data-testid="forge-left-unsaid-list">
          <summary className="cursor-pointer">{t('forgeRun.review.wholeOrg.personalList')}</summary>
          <ul className="mt-1 flex flex-col gap-0.5">
            {objects.map(({ objectApiName, fields }) => (
              <li key={objectApiName}>
                <span className="font-mono">{withColon(objectApiName)}</span> {fields.join(', ')}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
};

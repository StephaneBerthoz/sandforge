import React from 'react';
import { useTranslation } from 'react-i18next';
import { useForgeStore } from '../../stores/useForgeStore';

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
  const fields = graph.nodes.flatMap(({ objectApiName, included, piiFields, anonymizeFields }) =>
    included
      ? (unsaid[objectApiName] ?? [])
          // Named by no read yet, a field is anonymized as the run writes.
          .filter((field) => anonymizeFields.includes(field) || !piiFields.includes(field))
          .map((field) => `${objectApiName}.${field}`)
      : [],
  );
  if (fields.length === 0) return null;
  return (
    <p data-testid="forge-left-unsaid" className="text-sm text-text-secondary wrap-break-word">
      {t('forgeRun.review.leftUnsaid')} <span className="font-mono">{fields.join(', ')}</span>
    </p>
  );
};

import React from 'react';
import { useTranslation } from 'react-i18next';
import { useForgeStore } from '../../stores/useForgeStore';

/**
 * Names the template whose preset and list of personal fields this run sets
 * aside, as it anonymizes everything and the template was saved from a run
 * that did not. Nothing for any other run.
 *
 * The Template tab says it as the template is applied, when the setting says
 * `everything` by then. Under `ask`, the mode is the answer to a question
 * put at Discover: the list went without a word.
 */
export const TemplateSetAsideNote: React.FC = () => {
  const { t } = useTranslation();
  const name = useForgeStore((s) => s.templateSetAside);
  if (!name) return null;
  return (
    <p data-testid="forge-template-set-aside" className="text-sm text-text-secondary">
      {t('forgeRun.review.templateSetAside', { name })}
    </p>
  );
};

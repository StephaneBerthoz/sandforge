import React from 'react';
import { useTranslation } from 'react-i18next';
import { useForgeStore } from '../../stores/useForgeStore';

/**
 * Names the template whose preset and list of personal fields this run sets
 * aside, or the preset picked on Review of another run, as it anonymizes
 * everything and what they were chosen for did not. Nothing for any other run.
 *
 * The Template tab says it as the template is applied, when the setting says
 * `everything` by then. Under `ask`, the mode is the answer to a question
 * put at Discover: the list went without a word.
 */
export const TemplateSetAsideNote: React.FC = () => {
  const { t } = useTranslation();
  const template = useForgeStore((s) => s.templateSetAside);
  const preset = useForgeStore((s) => s.presetSetAside);
  if (!template && !preset) return null;
  return (
    <p data-testid="forge-template-set-aside" className="text-sm text-text-secondary">
      {template
        ? t('forgeRun.review.templateSetAside', { name: template })
        : t('forgeRun.review.presetSetAside', { name: preset })}
    </p>
  );
};

import React from 'react';
import { useTranslation } from 'react-i18next';
import { useForgeStore } from '../../stores/useForgeStore';
import { presetWords } from './presetWords';

/**
 * Names the template whose preset and list of personal fields this run sets
 * aside, or the preset picked on Review of another run, as it anonymizes
 * everything and what they were chosen for did not; or, in either mode, the
 * template that names no field at all. Nothing for any other run.
 *
 * The Template tab says it as the template is applied, when the setting says
 * `everything` by then. Under `ask`, the mode is the answer to a question
 * put at Discover: the list went without a word.
 */
export const TemplateSetAsideNote: React.FC = () => {
  const { t } = useTranslation();
  const template = useForgeStore((s) => s.templateSetAside);
  const namedNone = useForgeStore((s) => s.templateNamedNone);
  const preset = useForgeStore((s) => s.presetSetAside);
  if (!template && !namedNone && !preset) return null;
  return (
    <p data-testid="forge-template-set-aside" className="text-sm text-text-secondary">
      {template
        ? t('forgeRun.review.templateSetAside', { name: template })
        : namedNone
          ? t('forgeRun.review.templateNamedNone', { name: namedNone })
          : t('forgeRun.review.presetSetAside', {
              name: presetWords(t, preset ?? '')?.name ?? preset,
            })}
    </p>
  );
};

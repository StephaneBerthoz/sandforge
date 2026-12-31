import React from 'react';
import { useTranslation } from 'react-i18next';
import { forgeTemplateNamesNone } from '@sandforge/shared';
import { Button } from '../../components/ui/Button';
import { useForgeStore } from '../../stores/useForgeStore';
import { presetWords } from './presetWords';

/** Props for {@link TemplateChoiceNote}. */
export interface TemplateChoiceNoteProps {
  /** Whether the form shows the Template tab, which names the template itself. */
  onTemplateTab: boolean;
  /** Whether the runs of this form anonymize everything, which sets aside a choice made for `standard`. */
  everything: boolean;
}

/**
 * Says on the form that a template applied earlier, or a preset picked on
 * Review of a run before, still chooses the personal fields the next run
 * anonymizes, and lets it go: with another record typed in the Record tab,
 * nothing said that the run was held to those fields, and Clone directly
 * never shows Review, which would.
 */
export const TemplateChoiceNote: React.FC<TemplateChoiceNoteProps> = ({
  onTemplateTab,
  everything,
}) => {
  const { t } = useTranslation();
  const template = useForgeStore((s) => s.anonymizeChoicesFrom);
  const templateOf = useForgeStore((s) => s.anonymizeChoicesOf);
  // Told by its lists, or by the discovery of the run before, which set them aside.
  const namesNone = useForgeStore(
    (s) => forgeTemplateNamesNone(s.anonymizeFieldChoices) || s.templateNamedNone === template,
  );
  const presetId = useForgeStore((s) => s.anonymizationPresetId);
  const presetOf = useForgeStore((s) => s.anonymizationPresetOf);
  const dropTemplate = useForgeStore((s) => s.dropTemplateChoice);
  const setPresetId = useForgeStore((s) => s.setAnonymizationPresetId);
  const keepsContactPoints = useForgeStore((s) => s.config?.keepContactPoints === true);
  const preset = template === null ? presetWords(t, presetId)?.name : undefined;
  if (template === null && preset === undefined) return null;
  // A template that names no field chooses none: the runs set its lists and its preset aside.
  if (template !== null && (onTemplateTab || namesNone)) return null;
  const madeFor = template === null ? presetOf : templateOf;
  if (everything && madeFor === 'standard') return null;
  return (
    <div
      role="note"
      data-testid="forge-template-choice"
      className="flex flex-col items-start gap-1.5 rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-xs text-text-primary"
    >
      <p>
        {template === null
          ? t('forge.templateChoice.presetStill', { name: preset })
          : t('forge.templateChoice.still', { name: template })}
        {!keepsContactPoints && ` ${t('forge.templateChoice.neutralized')}`}
      </p>
      <Button
        variant="secondary"
        size="sm"
        onClick={template === null ? () => setPresetId('') : dropTemplate}
        data-testid="forge-template-choice-drop"
      >
        {t('forge.templateChoice.drop')}
      </Button>
    </div>
  );
};

import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { useForgeStore } from '../../stores/useForgeStore';

/** Props for {@link TemplateChoiceNote}. */
export interface TemplateChoiceNoteProps {
  /** Whether the form shows the Template tab, which names the template itself. */
  onTemplateTab: boolean;
  /** Whether the runs of this form anonymize everything, which sets the choice of a `standard` template aside. */
  everything: boolean;
}

/**
 * Says on the form that a template applied earlier still chooses the personal
 * fields the next run anonymizes, and lets it go: with another record typed in
 * the Record tab, nothing said that the run was held to the template's fields.
 */
export const TemplateChoiceNote: React.FC<TemplateChoiceNoteProps> = ({
  onTemplateTab,
  everything,
}) => {
  const { t } = useTranslation();
  const name = useForgeStore((s) => s.anonymizeChoicesFrom);
  const savedIn = useForgeStore((s) => s.anonymizeChoicesOf);
  const drop = useForgeStore((s) => s.dropTemplateChoice);
  if (name === null || onTemplateTab || (everything && savedIn === 'standard')) return null;
  return (
    <div
      role="note"
      data-testid="forge-template-choice"
      className="flex flex-col items-start gap-1.5 rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-xs text-text-primary"
    >
      <p>{t('forge.templateChoice.still', { name })}</p>
      <Button variant="secondary" size="sm" onClick={drop} data-testid="forge-template-choice-drop">
        {t('forge.templateChoice.drop')}
      </Button>
    </div>
  );
};

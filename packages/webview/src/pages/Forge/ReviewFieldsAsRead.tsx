import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { useForgeStore } from '../../stores/useForgeStore';
import { personalFieldsLeft, type PersonalFieldsPicked } from '../../utils/forgePersonalFields';
import { withColon } from '../../i18n/typography';

/** Props for {@link ReviewFieldsAsRead}. */
export interface ReviewFieldsAsReadProps {
  /** What the run takes of the personal fields found, and what it leaves. */
  picked: PersonalFieldsPicked;
}

/**
 * The personal fields a run that anonymizes writes as the source holds them,
 * by object, who chose the others, and the way to take them all. Held to the
 * two fields of a template, a run said the 139 found were anonymized, and 137
 * went into the target as they were.
 */
export const ReviewFieldsAsRead: React.FC<ReviewFieldsAsReadProps> = ({ picked }) => {
  const { t } = useTranslation();
  const template = useForgeStore((s) => s.anonymizeChoicesFrom);
  const setAside = useForgeStore((s) => s.templateSetAside ?? s.templateNamedNone);
  const keepsContactPoints = useForgeStore((s) => s.config?.keepContactPoints === true);
  const takeThemAll = (): void => {
    const { graph, applyAnonymizationPreset, dropTemplateChoice, setAnonymizationPresetId } =
      useForgeStore.getState();
    dropTemplateChoice();
    setAnonymizationPresetId('');
    applyAnonymizationPreset(
      (graph?.nodes ?? []).map((node) => ({
        objectApiName: node.objectApiName,
        fieldNames: node.piiFields,
      })),
    );
  };
  return (
    <div
      data-testid="anonymization-as-read"
      className="flex flex-col items-start gap-1.5 rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-xs text-text-primary"
    >
      <p>
        {t('forgeRun.review.fieldsAsRead', { count: personalFieldsLeft(picked) })}
        {!keepsContactPoints && ` ${t('forgeRun.review.fieldsAsReadNeutralized')}`}
        {template !== null &&
          setAside === null &&
          ` ${t('forgeRun.review.fieldsChosenBy', { name: template })}`}
      </p>
      <details data-testid="anonymization-as-read-list" className="w-full">
        <summary className="cursor-pointer">{t('forgeRun.review.wholeOrg.personalList')}</summary>
        <ul className="mt-1 flex flex-col gap-0.5">
          {picked.left.map(({ objectApiName, fields }) => (
            <li key={objectApiName} className="wrap-break-word">
              <span className="font-mono">{withColon(objectApiName)}</span> {fields.join(', ')}
            </li>
          ))}
        </ul>
      </details>
      <Button
        variant="secondary"
        size="sm"
        onClick={takeThemAll}
        data-testid="anonymization-take-all"
      >
        {t('forgeRun.review.anonymizeThemAll')}
      </Button>
    </div>
  );
};

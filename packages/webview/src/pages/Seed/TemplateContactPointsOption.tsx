import React from 'react';
import { useTranslation } from 'react-i18next';
import { KeepContactPointsOption } from './KeepContactPointsOption';
import { contactPointFieldsSet, type ContactPointsObject } from './templateContactPoints';

/** Props of {@link TemplateContactPointsOption}. */
export interface TemplateContactPointsOptionProps {
  /** The objects the run writes, with their rules and rows. */
  objects: readonly ContactPointsObject[];
  /** Whether the run writes them as the template holds them. */
  checked: boolean;
  onChange: (keep: boolean) => void;
  testId: string;
}

/**
 * The email addresses and phone numbers a template sets itself, by field, and
 * the box that keeps them. The run writes one someone may be reached at as
 * one that reaches nobody, which was said nowhere before its Start. Nothing
 * is drawn for a template that sets none.
 */
export const TemplateContactPointsOption: React.FC<TemplateContactPointsOptionProps> = ({
  objects,
  checked,
  onChange,
  testId,
}) => {
  const { t } = useTranslation();
  const fields = contactPointFieldsSet(objects);
  if (fields.length === 0) return null;
  return (
    <KeepContactPointsOption
      checked={checked}
      onChange={onChange}
      hint={t('seed.templateContactPoints.hint', { fields: fields.join(', ') })}
      warning={t('seed.templateContactPoints.keepWarning')}
      testId={testId}
      containerTestId={`${testId}-option`}
    />
  );
};

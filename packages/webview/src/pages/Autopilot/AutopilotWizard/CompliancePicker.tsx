import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ComplianceFrameworkType } from '@sandforge/shared';
import { cn } from '../../../theme';

/** CompliancePicker component props. */
export interface CompliancePickerProps {
  /** Currently selected compliance framework */
  readonly selectedFramework: ComplianceFrameworkType;
  /** Callback when framework is selected */
  readonly onSelect: (framework: ComplianceFrameworkType) => void;
}

/** Description of each compliance framework. */
interface FrameworkOption {
  readonly value: ComplianceFrameworkType;
  readonly labelKey: string;
  readonly descriptionKey: string;
  readonly icon: string;
}

/** Available compliance framework options. */
const FRAMEWORK_OPTIONS: FrameworkOption[] = [
  {
    value: 'none',
    labelKey: 'autopilot.step3.none',
    descriptionKey: 'autopilot.step3.noneDesc',
    icon: 'O',
  },
  {
    value: 'gdpr',
    labelKey: 'autopilot.step3.gdpr',
    descriptionKey: 'autopilot.step3.gdprDesc',
    icon: 'G',
  },
  {
    value: 'ccpa',
    labelKey: 'autopilot.step3.ccpa',
    descriptionKey: 'autopilot.step3.ccpaDesc',
    icon: 'C',
  },
  {
    value: 'hipaa',
    labelKey: 'autopilot.step3.hipaa',
    descriptionKey: 'autopilot.step3.hipaaDesc',
    icon: 'H',
  },
  {
    value: 'pci_dss',
    labelKey: 'autopilot.step3.pciDss',
    descriptionKey: 'autopilot.step3.pciDssDesc',
    icon: 'P',
  },
  {
    value: 'every_personal_field',
    labelKey: 'autopilot.step3.everyPersonalField',
    descriptionKey: 'autopilot.step3.everyPersonalFieldDesc',
    icon: 'E',
  },
];

/**
 * The compliance framework a run anonymizes by, behind the review step's
 * "Advanced" disclosure. It was a step of its own, between the objects and
 * the review, whose default — None, "transfer data as-is" — copied every
 * email and phone number into the target; the run now neutralizes those by
 * default, and a framework is what anonymizes beyond them.
 */
export const CompliancePicker: React.FC<CompliancePickerProps> = ({
  selectedFramework,
  onSelect,
}) => {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col gap-(--sf-space-3)" data-testid="compliance-picker">
      <p className="text-sm text-text-secondary">{t('autopilot.step3.description')}</p>

      <div className="flex flex-col gap-2" data-testid="framework-options">
        {FRAMEWORK_OPTIONS.map((option) => {
          const isSelected = selectedFramework === option.value;
          return (
            <label
              key={option.value}
              className={cn(
                'flex items-start gap-3 p-3 rounded-sm border-2 cursor-pointer transition-colors',
                isSelected
                  ? 'bg-status-info/10 border-(--sf-accent)'
                  : 'bg-(--sf-bg-primary) border-(--sf-border) hover:bg-(--sf-bg-hover)',
              )}
              data-testid={`framework-${option.value}`}
            >
              <input
                type="radio"
                name="compliance-framework"
                value={option.value}
                checked={isSelected}
                onChange={() => onSelect(option.value)}
                className="mt-1 accent-(--sf-accent)"
              />
              <div className="flex items-center gap-3 flex-1">
                <span
                  className={cn(
                    'w-8 h-8 rounded-sm flex items-center justify-center text-sm font-bold shrink-0',
                    isSelected
                      ? 'bg-(--sf-button-bg) text-(--sf-button-fg)'
                      : 'bg-(--sf-bg-input) text-(--sf-text-input)',
                  )}
                >
                  {option.icon}
                </span>
                <div className="flex flex-col">
                  <span className="text-sm font-medium text-text-primary">
                    {t(option.labelKey)}
                  </span>
                  <span className="text-xs text-text-primary">{t(option.descriptionKey)}</span>
                </div>
              </div>
            </label>
          );
        })}
      </div>
    </div>
  );
};

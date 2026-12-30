import React from 'react';
import { useTranslation } from 'react-i18next';
import type { AutomaticMaskingPlan } from '@sandforge/shared';

import { Badge } from '../../components/ui/Badge';
import { ruleTypeLabel } from './ruleTypeLabel';
import { withColon } from '../../i18n/typography';

/** Props of {@link ResumeRules}. */
export interface ResumeRulesProps {
  /** The rules the run that stopped kept with where it stopped; none of a template with rules of its own. */
  plan: AutomaticMaskingPlan | undefined;
  /** Name each field with its method; left out where the fields are named already. */
  listed?: boolean;
  testId: string;
}

/**
 * The rules a resume of the automatic template masks with, beside those the
 * org gives today, which Apply masks with: a field masked as the run began
 * and no longer recognized since is overwritten by the resume alone.
 */
export const ResumeRules: React.FC<ResumeRulesProps> = ({ plan, listed = false, testId }) => {
  const { t } = useTranslation();
  if (plan === undefined) return null;
  return (
    <div className="flex flex-col gap-1 text-xs text-text-primary" data-testid={testId}>
      <span>
        {t('dataops.automatic.rulesKept', {
          count: plan.rules.length,
          objects: plan.objects.join(', '),
        })}
      </span>
      {listed && (
        <div className="flex flex-wrap gap-1">
          {plan.rules.map((rule) => (
            <Badge key={rule.fieldPattern} variant="default">
              {withColon(rule.fieldPattern)} {ruleTypeLabel(t, rule.ruleType)}
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
};

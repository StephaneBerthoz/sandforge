import React from 'react';
import { useTranslation } from 'react-i18next';
import type { AutomaticMaskingPlan } from '@sandforge/shared';

import { Badge } from '../../components/ui/Badge';
import { PersonObjectsLine } from '../shared/PersonObjectsLine';
import { OtherObjects } from './OtherObjects';
import { ruleTypeLabel } from './ruleTypeLabel';
import { objectReasonWords, reasonInPassing } from './dataOpsRefusal';
import { withColon } from '../../i18n/typography';

/** Props of {@link AutomaticTemplatePlan}. */
export interface AutomaticTemplatePlanProps {
  /** The rules a run would mask with, as the confirmation or Preview read them; none before. */
  plan: AutomaticMaskingPlan | undefined;
}

/** What an object the org classifies and no rule masks is said for, by why. */
const UNMASKED_SAID = {
  hidden: 'dataops.automatic.classifiedHidden',
  unwritable: 'dataops.automatic.classifiedUnwritable',
  unread: 'dataops.automatic.classifiedNotRead',
} as const;

/** Fields of the plan, as `Object.Field`. */
function fieldsOf(fields: ReadonlyArray<{ objectApiName: string; fieldApiName: string }>): string {
  return fields.map((f) => `${f.objectApiName}.${f.fieldApiName}`).join(', ');
}

/**
 * What the automatic template, Recognized personal fields, masks with in this org:
 * it has no rule of its own, and a run reads them from the org — the
 * confirmation and Preview say them, each field with its method. What it
 * cannot mask is said with them: the fields field-level security hides, the
 * personal fields no run may write, the objects the org would not read; and
 * what it leaves unasked, the org's other objects that hold personal fields.
 */
export const AutomaticTemplatePlan: React.FC<AutomaticTemplatePlanProps> = ({ plan }) => {
  const { t } = useTranslation();
  if (plan === undefined) {
    return (
      <p className="text-xs text-text-secondary" data-testid="automatic-plan-unread">
        {t('dataops.automatic.unread')}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1 text-xs text-text-primary" data-testid="automatic-plan">
      <span data-testid="automatic-plan-rules">
        {t(plan.frozen ? 'dataops.automatic.rulesKept' : 'dataops.automatic.rules', {
          count: plan.rules.length,
          objects: plan.objects.join(', '),
        })}
      </span>
      {plan.defaultObjects && (
        <span className="text-text-secondary">{t('dataops.automatic.defaultObjects')}</span>
      )}
      {/* Where an object beside the shipped ones comes from: the org classifies a field of it. */}
      {(plan.classifiedObjects ?? []).length > 0 && (
        <span data-testid="automatic-plan-classified-objects">
          {t('dataops.automatic.classifiedObjects', {
            objects: (plan.classifiedObjects ?? []).join(', '),
          })}
        </span>
      )}
      {/* An object the org classifies that no rule masks: never said masked, and why. */}
      {(['hidden', 'unwritable', 'unread'] as const).map((reason) => {
        const objects = (plan.classifiedObjectsUnmasked ?? [])
          .filter((o) => o.reason === reason)
          .map((o) => o.objectApiName);
        return objects.length > 0 ? (
          <span
            key={`unmasked-${reason}`}
            className="text-status-warning"
            data-testid={
              reason === 'hidden'
                ? 'automatic-plan-classified-unmasked'
                : `automatic-plan-classified-unmasked-${reason}`
            }
          >
            {t(UNMASKED_SAID[reason], { objects: objects.join(', ') })}
          </span>
        ) : null;
      })}
      {plan.classifiedObjectsUnread !== undefined && (
        <span className="text-status-warning" data-testid="automatic-plan-classified-unread">
          {t('dataops.automatic.classifiedObjectsUnread', {
            message: reasonInPassing(plan.classifiedObjectsUnread, t),
          })}
        </span>
      )}
      <div className="flex flex-wrap gap-1">
        {plan.rules.map((rule) => (
          <Badge key={rule.fieldPattern} variant="default">
            {withColon(rule.fieldPattern)} {ruleTypeLabel(t, rule.ruleType)}
          </Badge>
        ))}
      </div>
      <span className="text-text-secondary">{t('dataops.automatic.unseen')}</span>
      {plan.hidden.length > 0 && (
        <span data-testid="automatic-plan-hidden">
          {t('dataops.automatic.hidden', { fields: fieldsOf(plan.hidden) })}
        </span>
      )}
      {plan.hiddenNames && plan.hiddenNames.length > 0 && (
        <span className="text-status-warning" data-testid="automatic-plan-hidden-names">
          {t('dataops.automatic.hiddenNames', { fields: fieldsOf(plan.hiddenNames) })}
        </span>
      )}
      {plan.optOuts && plan.optOuts.length > 0 && (
        <span data-testid="automatic-plan-opt-outs">
          {t('dataops.automatic.optOuts', { fields: fieldsOf(plan.optOuts) })}
        </span>
      )}
      <PersonObjectsLine
        objects={plan.personObjects}
        testId="automatic-plan-person-objects"
        className=""
      />
      {plan.keysLeft && plan.keysLeft.length > 0 && (
        <span data-testid="automatic-plan-keys-left">
          {t('dataops.automatic.keysLeft', { fields: fieldsOf(plan.keysLeft) })}
        </span>
      )}
      {plan.encryptedLeft && plan.encryptedLeft.length > 0 && (
        <span data-testid="automatic-plan-encrypted-left">
          {t('dataops.automatic.encryptedLeft', { fields: fieldsOf(plan.encryptedLeft) })}
        </span>
      )}
      {plan.unwritable.length > 0 && (
        <span data-testid="automatic-plan-unwritable">
          {t('dataops.automatic.unwritable', { fields: fieldsOf(plan.unwritable) })}
        </span>
      )}
      {plan.unread.map((o) => (
        <span key={`unread-${o.objectApiName}`} className="text-status-warning">
          {t('dataops.automatic.objectUnread', {
            object: o.objectApiName,
            message: objectReasonWords(o.message, t),
          })}
        </span>
      ))}
      {plan.classificationRefused.map((o) => (
        <span key={`refused-${o.objectApiName}`} className="text-status-warning">
          {t('dataops.automatic.classificationRefused', {
            object: o.objectApiName,
            message: reasonInPassing(o.message, t),
          })}
        </span>
      ))}
      <OtherObjects plan={plan} />
    </div>
  );
};

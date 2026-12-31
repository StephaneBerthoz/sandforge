import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type {
  AutopilotPlanValidationRules,
  AutopilotRefusal,
  AutopilotValidationRule,
} from '@sandforge/shared';
import { VALIDATION_REFUSAL, ruleOfRefusal } from '@sandforge/shared';
import { withColon, semicolon } from '../../../i18n/typography';

/** Custom permissions as a formula names them, one or another of them. */
function permissionsOf(names: readonly string[]): string {
  return names.map((name) => `$Permission.${name}`).join(' / ');
}

/** What the run's mute lifts a rule with, if anything: said of the run, or of a mute ticked since. */
function muteLiftOf(
  rule: AutopilotValidationRule,
  muted: boolean,
): AutopilotValidationRule['liftedByMute'] {
  return rule.liftedByMute ?? (muted ? rule.liftedIfMuted : undefined);
}

/**
 * What lifts a rule for the run, in the interface language: held by the user
 * SandForge writes as, assigned by the run's mute, held by neither, or not
 * known. Review says it under each rule, a node's refusals under the rule
 * that refused.
 *
 * @param heldUnread - Whether what the user holds could not be read.
 * @param muted - Whether the run is asked to mute the target's automation.
 */
export function ruleLiftText(
  t: TFunction,
  rule: AutopilotValidationRule,
  heldUnread: boolean,
  muted = false,
): string {
  const held = rule.held ?? [];
  if (held.length > 0) return t('autopilot.rules.held', { permissions: permissionsOf(held) });
  const byMute = muteLiftOf(rule, muted);
  if (byMute) {
    return t('autopilot.rules.mute', {
      permissionSet: byMute.permissionSet,
      permissions: permissionsOf([byMute.permission]),
    });
  }
  if (rule.liftedBy === undefined) return t('autopilot.rules.formulaNotRead');
  if (rule.liftedBy.length === 0) return t('autopilot.rules.noBypass');
  return t(heldUnread ? 'autopilot.rules.heldUnknown' : 'autopilot.rules.notHeld', {
    permissions: permissionsOf(rule.liftedBy),
  });
}

/** Whether nothing keeps a rule quiet for the run: the user holds none of what lifts it, nor does the mute give it. */
function mayRefuse(rule: AutopilotValidationRule, muted: boolean): boolean {
  return (rule.held ?? []).length === 0 && muteLiftOf(rule, muted) === undefined;
}

/**
 * The target's validation rules on the objects a plan writes, as Review says
 * them before Run: per object, each rule that may refuse its inserts, its
 * field and words, and what lifts it for the user SandForge writes as; then
 * those left out, which a change alone meets. Never evaluated: the org judges
 * each record. Run for real, a plan of six records said nothing of the rule
 * that refused its three accounts, and its run wrote none.
 */
export const ValidationRulesReview: React.FC<{
  rules: AutopilotPlanValidationRules;
  /** The target, as the user knows it. */
  target: string;
  /** Whether the run is asked to mute the target's automation, as the box beside Run is left. */
  muted?: boolean;
}> = ({ rules, target, muted = false }) => {
  const { t } = useTranslation();
  const onChange = rules.onChangeOnly ?? [];
  const objects = [...new Set(rules.rules.map((rule) => rule.objectApiName))];
  const heldUnread = rules.heldUnread !== undefined;
  const none = rules.rules.length === 0 && onChange.length === 0;
  return (
    <div
      className="flex flex-col gap-2 p-3 rounded-sm border border-(--sf-border) bg-(--sf-bg-primary)"
      data-testid="step4-validation-rules"
    >
      <span className="text-sm font-medium text-text-primary">
        {t('autopilot.rules.title', { target })}
      </span>
      {rules.unread !== undefined ? (
        <p className="text-xs text-status-warning" data-testid="step4-validation-rules-unread">
          {t('autopilot.rules.unread', { target, reason: rules.unread })}
        </p>
      ) : none ? (
        <p className="text-xs text-text-secondary">{t('autopilot.rules.none', { target })}</p>
      ) : (
        <>
          <p className="text-xs text-text-secondary">{t('autopilot.rules.intro', { target })}</p>
          {objects.map((objectApiName) => (
            <div key={objectApiName} className="flex flex-col gap-1">
              <span className="text-xs font-medium text-text-primary">{objectApiName}</span>
              <ul className="flex flex-col gap-1.5 pl-3">
                {rules.rules
                  .filter((rule) => rule.objectApiName === objectApiName)
                  .map((rule) => (
                    <li
                      key={rule.name}
                      className="flex flex-col gap-0.5 text-xs"
                      data-testid="step4-validation-rule"
                    >
                      <span className="flex flex-wrap items-baseline gap-x-1.5">
                        <code className="font-mono font-semibold text-text-primary">
                          {rule.name}
                        </code>
                        {rule.field !== undefined && (
                          <span className="text-text-secondary">{rule.field}</span>
                        )}
                      </span>
                      {rule.message !== '' && (
                        <span className="wrap-break-word text-text-secondary">{rule.message}</span>
                      )}
                      <span
                        className={
                          mayRefuse(rule, muted) ? 'text-status-warning' : 'text-text-secondary'
                        }
                      >
                        {ruleLiftText(t, rule, heldUnread, muted)}
                      </span>
                      {/* A rule that may refuse the form the run writes an
                          email or a phone in, and what the run does then. */}
                      {(rule.readsUnreachable ?? []).length > 0 && (
                        <span
                          className="text-text-secondary"
                          data-testid="step4-validation-rule-unreachable"
                        >
                          {t('autopilot.rules.readsUnreachable', {
                            fields: (rule.readsUnreachable ?? []).join(', '),
                          })}
                        </span>
                      )}
                    </li>
                  ))}
              </ul>
            </div>
          ))}
          {rules.rules.length === 0 && (
            <p className="text-xs text-text-secondary">{t('autopilot.rules.noneOnInsert')}</p>
          )}
          {onChange.length > 0 && (
            <p className="text-xs text-text-secondary" data-testid="step4-validation-rules-change">
              {t('autopilot.rules.onChangeOnly', {
                rules: onChange
                  .map(
                    ({ objectApiName, names }) => `${withColon(objectApiName)} ${names.join(', ')}`,
                  )
                  .join(semicolon()),
              })}
            </p>
          )}
          {rules.heldUnread !== undefined && (
            <p className="text-xs text-text-secondary">
              {t('autopilot.rules.heldUnread', { reason: rules.heldUnread })}
            </p>
          )}
        </>
      )}
    </div>
  );
};

/**
 * Under a record a validation rule refused, the rule Review listed that says
 * the target's words, and what lifts it; or that Review listed those that may
 * refuse these inserts, or could not. Nothing for another refusal, or a plan
 * whose rules were not read.
 */
export const RefusedByRule: React.FC<{
  rules: AutopilotPlanValidationRules | null;
  objectApiName: string;
  refusal: Pick<AutopilotRefusal, 'statusCode' | 'message'>;
}> = ({ rules, objectApiName, refusal }) => {
  const { t } = useTranslation();
  if (!rules || refusal.statusCode !== VALIDATION_REFUSAL) return null;
  const rule =
    rules.unread === undefined ? ruleOfRefusal(rules, objectApiName, refusal) : undefined;
  return (
    <span className="wrap-break-word text-text-secondary" data-testid="node-refused-by-rule">
      {rules.unread !== undefined
        ? t('autopilot.rules.refusedUnlisted')
        : rule
          ? `${t('autopilot.rules.refusedBy', { rule: rule.name })} ${ruleLiftText(
              t,
              rule,
              rules.heldUnread !== undefined,
            )}`
          : t('autopilot.rules.refusedByARule')}
    </span>
  );
};

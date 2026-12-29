import React from 'react';
import { useTranslation } from 'react-i18next';
import { rulesMet, writesContactPoints, type WrittenObject } from './contactPointRules';
import { seedMutePlanOf, type SeedAutomationState } from './useSeedAutomation';

/** Props of {@link SeedContactPointRulesNotice}. */
export interface SeedContactPointRulesNoticeProps {
  /** What the confirmation read of the org, its rules among it. */
  automation: Pick<SeedAutomationState, 'preview'>;
  /** The org, as the panel names it. */
  orgName: string;
  /** What the run writes, by object. */
  written: readonly WrittenObject[];
  /** Whether the run mutes the org's automation: a rule the mute lifts refuses none of its records. */
  muted?: boolean;
}

/**
 * The org's validation rules that may refuse the emails and phone numbers a
 * seed writes, named on its confirmation, before Start: per rule, its object,
 * its words, the fields it reads and what the run does when it refuses one.
 * Read off the rules' formulas, never evaluated. A read that failed is said
 * where the run writes such a field; nothing is drawn for a run that meets
 * no such rule.
 */
export const SeedContactPointRulesNotice: React.FC<SeedContactPointRulesNoticeProps> = ({
  automation,
  orgName,
  written,
  muted = false,
}) => {
  const { t } = useTranslation();
  const { preview } = automation;
  const read = preview?.contactPointRules;
  if (!read) return null;
  if (read.unread !== undefined) {
    if (!writesContactPoints(written)) return null;
    return (
      <p className="text-xs text-(--sf-text-secondary)" data-testid="seed-contact-rules-unread">
        {t('seed.contactPointRules.unread', { org: orgName, reason: read.unread })}
      </p>
    );
  }
  const rules = rulesMet(read.rules, written, muted ? seedMutePlanOf(preview).alsoLifts : []);
  if (rules.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 text-xs" data-testid="seed-contact-rules">
      <p className="text-status-warning">
        {t('seed.contactPointRules.title', { count: rules.length, org: orgName })}
      </p>
      <ul className="flex flex-col gap-1">
        {rules.map((rule) => (
          <li
            key={`${rule.objectApiName}.${rule.name}`}
            className="text-(--sf-text-secondary)"
            data-testid={`seed-contact-rule-${rule.objectApiName}-${rule.name}`}
          >
            <span className="font-mono">{rule.objectApiName}</span> — <code>{rule.name}</code>
            {rule.field ? ` (${rule.field})` : ''}
            {rule.message ? ` — ${rule.message}` : ''}
            <span className="block">
              {t('seed.contactPointRules.reads', { fields: rule.reads.join(', ') })}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
};

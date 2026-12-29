import type { TFunction } from 'i18next';

/** The label key of each masking method a template rule can name. */
const RULE_TYPE_LABELS: Record<string, string> = {
  mask: 'dataops.ruleTypes.mask',
  hash: 'dataops.ruleTypes.hash',
  fake: 'dataops.ruleTypes.fake',
  nullify: 'dataops.ruleTypes.nullify',
  shuffle: 'dataops.ruleTypes.shuffle',
  truncate: 'dataops.ruleTypes.truncate',
  constant: 'dataops.ruleTypes.constant',
  preserve_format: 'dataops.ruleTypes.preserve_format',
  redact: 'dataops.ruleTypes.redact',
};

/**
 * A method in the reader's language; one no label names stays as the host
 * wrote it. Apart from the template editor, which reads its rules' schemas:
 * the page would parse them before it paints.
 */
export function ruleTypeLabel(t: TFunction, method: string): string {
  const key = RULE_TYPE_LABELS[method];
  return key ? t(key) : method;
}

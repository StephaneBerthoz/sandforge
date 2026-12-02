/**
 * A masking template as a file: what the panel's Export writes, what its
 * Import and `sandforge dataops --rules` read, and what a `masking:` set of
 * `sandforge.yaml` takes as its rules.
 *
 * The file is the save request's own shape, `{ "name", "rules" }`, and each
 * rule holds its field, its method and that method's setting alone: a rule's
 * description is the template's prose, which the yaml's strict keys refuse,
 * and a salt is never written, since a salt in a file is read by anyone the
 * file reaches. The run draws its key when it starts.
 */

import {
  isSavedTemplateMethod,
  type SavedTemplateRuleConfig,
} from '../constants/saved-anonymization-templates.js';
import type { PiiInventoryResult } from '../types/dataops.types.js';
import type {
  MaskingTemplateFile,
  MaskingTemplateFileRule,
} from '../types/maskingTemplates.types.js';

/**
 * The most characters a template file holds: 200 rules, the most a template
 * takes, written out with their settings stay well below it.
 */
export const MASKING_TEMPLATE_FILE_MAX_CHARS = 262_144;

/** A template's rule as the host lists it, or as anything hands one over. */
interface RuleGiven {
  fieldPattern: string;
  ruleType: string;
  config?: object;
}

/** The settings a saved rule may carry: the four the save request reads, and no other key. */
function settingsOf(config: object | undefined): SavedTemplateRuleConfig | undefined {
  if (config === undefined) return undefined;
  const given = config as Record<string, unknown>;
  const kept: SavedTemplateRuleConfig = {
    ...(typeof given.constantValue === 'string' ? { constantValue: given.constantValue } : {}),
    ...(typeof given.maskKeepLast === 'number' ? { maskKeepLast: given.maskKeepLast } : {}),
    ...(typeof given.truncateLength === 'number' ? { truncateLength: given.truncateLength } : {}),
    ...(given.truncateKeep === 'first' || given.truncateKeep === 'last'
      ? { truncateKeep: given.truncateKeep }
      : {}),
  };
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/**
 * The file of a template: its name, and each rule's field, method and
 * setting. A rule whose method no saved template takes is refused by name
 * rather than left out: a file holding fewer rules than the template would
 * mask less than it.
 *
 * @param template - A template that ships or that the user saved, as the host lists it.
 */
export function maskingTemplateFileOf(template: {
  name: string;
  rules: readonly RuleGiven[];
}): MaskingTemplateFile {
  return {
    name: template.name,
    rules: template.rules.map((rule) => {
      if (!isSavedTemplateMethod(rule.ruleType)) {
        throw new Error(
          `${rule.fieldPattern} is masked by ${rule.ruleType}, which a template file cannot hold.`,
        );
      }
      const config = settingsOf(rule.config);
      return {
        fieldPattern: rule.fieldPattern,
        ruleType: rule.ruleType,
        ...(config ? { config } : {}),
      };
    }),
  };
}

/** The file of a template as text: indented JSON, a line feed at its end. */
export function maskingTemplateFileText(template: {
  name: string;
  rules: readonly RuleGiven[];
}): string {
  return `${JSON.stringify(maskingTemplateFileOf(template), null, 2)}\n`;
}

/**
 * The name a template's file is offered under: its name in lower case
 * words, accents folded, `.masking.json` after it.
 */
export function maskingTemplateFileName(name: string): string {
  const words = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    // Every run is one dash by now: a dash at either end is a single one.
    .replace(/^-/, '')
    .replace(/-$/, '')
    .slice(0, 60)
    .replace(/-$/, '');
  return `${words || 'template'}.masking.json`;
}

/** The rules an inventory gives a template, and what it gives none. */
export interface RulesFromInventory {
  /** One rule per field the inventory found and proposed a method for. */
  rules: MaskingTemplateFileRule[];
  /** `Object.Field` of each field found that no method a run writes fits. */
  unruled: string[];
  /** The objects the inventory could not read. */
  unread: string[];
}

/**
 * The rules of a template drawn from an inventory: one per personal field it
 * found, with the method the host proposed for it. A field the host proposed
 * none for is named apart: a run could not write it, and a rule on it would
 * be refused. An object whatever its case is one object, its first spelling
 * kept, and a field is given one rule.
 */
export function rulesFromInventory(result: PiiInventoryResult): RulesFromInventory {
  const rules: MaskingTemplateFileRule[] = [];
  const unruled: string[] = [];
  const unread: string[] = [];
  const objectNames = new Map<string, string>();
  const seen = new Set<string>();
  for (const object of result.objects) {
    if (object.status === 'failed') {
      unread.push(object.objectApiName);
      continue;
    }
    const key = object.objectApiName.toLowerCase();
    const objectName = objectNames.get(key) ?? object.objectApiName;
    objectNames.set(key, objectName);
    for (const field of object.fields) {
      const fieldPattern = `${objectName}.${field.fieldApiName}`;
      if (seen.has(fieldPattern.toLowerCase())) continue;
      seen.add(fieldPattern.toLowerCase());
      if (field.suggestedRule === undefined) {
        unruled.push(fieldPattern);
        continue;
      }
      rules.push({
        fieldPattern,
        ruleType: field.suggestedRule.ruleType,
        ...(field.suggestedRule.config ? { config: field.suggestedRule.config } : {}),
      });
    }
  }
  return { rules, unruled, unread };
}

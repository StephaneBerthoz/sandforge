/**
 * The automatic masking template, "Every personal field" (`tpl-auto-personal`):
 * the template a masking run in the mode `everything` goes with. It holds no
 * rule of its own. A run plans them in the org it masks, from the
 * personal-data inventory of its objects with every field the mode covers
 * (`everyPersonalField`), each with the method the product gives a personal
 * field (`suggestMaskingRule`): the fields the detector names by name, type
 * or the values of a sample, the fields the org classifies, the names of
 * people and companies, every part of an address, the birthdates and the
 * long texts.
 *
 * A field field-level security hides from the connected user is not in the
 * describe, so not found, and not masked: a field the org classifies that way
 * is named, and the plan says the others cannot be.
 */

import type {
  AnonymizationTemplateRule,
  AutomaticMaskingPlan,
  ListedAnonymizationTemplate,
  PiiInventoryObjectScan,
} from '@sandforge/shared';
import { AUTO_PERSONAL_TEMPLATE_ID } from '@sandforge/shared';

import type { ToolingRead } from '../../core/precheck/fieldDefinitions.js';
import type { InventoryDetector } from './PersonalDataInventory.js';
import { inventoryPersonalData } from './PersonalDataInventory.js';
import type { OrgSession } from './RecordRemoval.js';

/** The automatic template as the list of templates gives it: no rule until a run plans them. */
export const AUTO_PERSONAL_TEMPLATE: ListedAnonymizationTemplate = {
  id: AUTO_PERSONAL_TEMPLATE_ID,
  name: 'Every personal field (automatic)',
  description:
    'Masks every personal field of the objects a run masks, read from the org at Preview and ' +
    'Apply: what the detector names by name, type or content, what the org classifies, the names ' +
    'of people and companies, every part of an address, the birthdates, and free text (Redact).',
  complianceFramework: 'custom',
  rules: [],
  automatic: true,
};

/** Whether a template is the automatic one, whose rules a run draws from the org. */
export function isAutomaticTemplate(template: Pick<ListedAnonymizationTemplate, 'id'>): boolean {
  return template.id === AUTO_PERSONAL_TEMPLATE_ID;
}

/**
 * The objects the automatic template masks when a run names none: those the
 * templates that ship mask, each once, in the order they first name it.
 *
 * @param shipped - The templates that ship.
 */
export function defaultAutomaticObjects(
  shipped: ReadonlyArray<Pick<ListedAnonymizationTemplate, 'rules'>>,
): string[] {
  const objects: string[] = [];
  for (const template of shipped) {
    for (const rule of template.rules) {
      const object = rule.fieldPattern.split('.')[0];
      if (!objects.some((o) => o.toLowerCase() === object.toLowerCase())) objects.push(object);
    }
  }
  return objects;
}

/** The automatic template with the rules of one plan, as a run masks with it. */
export function withAutomaticRules(
  rules: readonly AnonymizationTemplateRule[],
): ListedAnonymizationTemplate {
  return { ...AUTO_PERSONAL_TEMPLATE, rules: [...rules] };
}

/** What one plan gives: the template with its rules, and what the page and the run say of it. */
export interface PlannedAutomaticTemplate {
  template: ListedAnonymizationTemplate;
  plan: AutomaticMaskingPlan;
}

/**
 * Plan the automatic template's rules in an org: one inventory of the
 * objects, every field the mode `everything` covers listed, a rule for each
 * one a run can write.
 *
 * @param conn - The org.
 * @param detector - The pre-flight detector.
 * @param request - The org, and the objects the run names; none, the
 *   objects of `shippedObjects`.
 * @param shippedObjects - The objects the templates that ship mask.
 * @param tooling - The org's Tooling reads, for its classification.
 */
export async function planAutomaticTemplate(
  conn: Pick<OrgSession, 'describe' | 'query'>,
  detector: InventoryDetector,
  request: { orgId: string; objects?: readonly string[] },
  shippedObjects: readonly string[],
  tooling?: ToolingRead,
): Promise<PlannedAutomaticTemplate> {
  const defaultObjects = request.objects === undefined || request.objects.length === 0;
  const objects = defaultObjects ? [...shippedObjects] : [...(request.objects ?? [])];
  const inventory = await inventoryPersonalData(
    conn,
    detector,
    { orgId: request.orgId, objects, everything: true },
    undefined,
    tooling,
  );
  const rules: AnonymizationTemplateRule[] = [];
  const plan: AutomaticMaskingPlan = {
    objects: [],
    defaultObjects,
    rules: [],
    hidden: [],
    unwritable: [],
    unread: [],
    classificationRefused: [],
    toolingRequests: inventory.classificationRequests ?? 0,
  };
  for (const result of inventory.objects) {
    if (result.status !== 'scanned') {
      plan.unread.push({ objectApiName: result.objectApiName, message: result.message });
      continue;
    }
    const scan: PiiInventoryObjectScan = result;
    plan.objects.push(scan.objectApiName);
    if (scan.classificationError !== undefined) {
      plan.classificationRefused.push({
        objectApiName: scan.objectApiName,
        message: scan.classificationError,
      });
    }
    for (const hidden of scan.hiddenClassified ?? []) {
      plan.hidden.push({ objectApiName: scan.objectApiName, fieldApiName: hidden.fieldApiName });
    }
    // The order of the describe, as a template's rules read: the inventory
    // sorts by how filled a field is, which a second plan could change.
    const fields = [...scan.fields].sort((a, b) => a.fieldApiName.localeCompare(b.fieldApiName));
    for (const field of fields) {
      if (field.suggestedRule === undefined) {
        plan.unwritable.push({
          objectApiName: scan.objectApiName,
          fieldApiName: field.fieldApiName,
        });
        continue;
      }
      rules.push({
        fieldPattern: `${scan.objectApiName}.${field.fieldApiName}`,
        ruleType: field.suggestedRule.ruleType,
        description: '',
        ...(field.suggestedRule.config ? { config: { ...field.suggestedRule.config } } : {}),
      });
    }
  }
  plan.rules = rules.map((r) => ({ fieldPattern: r.fieldPattern, ruleType: r.ruleType }));
  return { template: withAutomaticRules(rules), plan };
}

/**
 * The plan of rules kept with where a run stopped, as a resume masks with
 * them: the same rules, said to be those of the run it resumes.
 *
 * @param rules - The rules the checkpoint keeps.
 */
export function frozenAutomaticTemplate(
  rules: readonly AnonymizationTemplateRule[],
): PlannedAutomaticTemplate {
  const objects: string[] = [];
  for (const rule of rules) {
    const object = rule.fieldPattern.split('.')[0];
    if (!objects.includes(object)) objects.push(object);
  }
  return {
    template: withAutomaticRules(rules),
    plan: {
      objects,
      defaultObjects: false,
      rules: rules.map((r) => ({ fieldPattern: r.fieldPattern, ruleType: r.ruleType })),
      hidden: [],
      unwritable: [],
      unread: [],
      classificationRefused: [],
      toolingRequests: 0,
      frozen: true,
    },
  };
}
